import {
  BodyLimitError,
  discardBody,
  fetchWithTimeout,
  isRetryableStatus,
  networkErrorCode,
  ProviderError,
  readCapped,
  readPrefixBytes,
  type Fetch,
} from '../clients/http.js';
import { S3_LIMITS, type GetObjectOptions, type ListedObject, type ListObjectsOptions, type ListObjectsResult, type PutObjectOptions, type StorageCallOptions, type StoredObjectInfo } from '../clients/s3.js';
import type { BlobStore, OpenedObject } from './homes.js';

/**
 * Bunny's storage zones. Its API knows files and folders, one folder a
 * listing, so a listing under a prefix walks the folders in key order.
 */

const LISTING_BYTES = 64 * 1024 * 1024;
const KEY = /^(?!\/)(?!.*(?:\/\/|\/$))[A-Za-z0-9._/-]{1,512}$/;

interface Entry {
  name: string;
  folder: boolean;
  size: number;
  type: string | null;
}

export class BunnyStorage implements BlobStore {
  constructor(private readonly options: { host: string; /** Each zone's password. */ zones: Readonly<Record<string, string>>; fetch: Fetch; timeoutMs?: number | undefined }) {}

  private async send(label: string, method: string, zone: string, path: string, init: { body?: Uint8Array; headers?: Record<string, string>; signal?: AbortSignal | undefined } = {}): Promise<Response> {
    const password = this.options.zones[zone];
    if (password === undefined) throw new TypeError('not a zone of this store');
    let response: Response;
    try {
      response = await fetchWithTimeout(
        this.options.fetch,
        `https://${this.options.host}/${zone}/${path}`,
        { method, headers: { ...init.headers, AccessKey: password }, redirect: 'manual', ...(init.body ? { body: init.body } : {}), ...(init.signal ? { signal: init.signal } : {}) },
        this.options.timeoutMs ?? 20_000,
      );
    } catch (error) {
      const code = networkErrorCode(error, init.signal);
      throw new ProviderError('bunny', `${label} unreachable ${code}`, { retryable: code !== 'redirect_refused', code });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderError('bunny', `${label} ${response.status} redirect_refused`, { status: response.status, retryable: false, code: 'redirect_refused' });
    }
    return response;
  }

  private async fail(label: string, response: Response): Promise<never> {
    await response.body?.cancel().catch(() => undefined);
    throw new ProviderError('bunny', `${label} ${response.status}`, { status: response.status, retryable: isRetryableStatus(response.status) });
  }

  private static key(key: string): string {
    if (!KEY.test(key) || key.split('/').some((part) => part === '.' || part === '..')) throw new TypeError('not an object key');
    return key;
  }

  /** One folder's entries in key order (a folder sorts by its name with the slash). `folder`: '' or `a/b/`. */
  private async entries(zone: string, folder: string, signal?: AbortSignal): Promise<Entry[]> {
    const response = await this.send('LIST', 'GET', zone, folder, { headers: { accept: 'application/json' }, signal });
    if (response.status === 404) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return [];
    }
    if (!response.ok) return this.fail('LIST', response);
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.from(await readCapped(response, LISTING_BYTES)).toString('utf8'));
    } catch {
      raw = null;
    }
    if (!Array.isArray(raw)) throw new ProviderError('bunny', 'LIST bad_response', { status: response.status, retryable: true, code: 'bad_response' });
    return raw
      .map((item: unknown): Entry => {
        const entry = item as { ObjectName?: unknown; IsDirectory?: unknown; Length?: unknown; ContentType?: unknown };
        if (typeof entry?.ObjectName !== 'string' || typeof entry.IsDirectory !== 'boolean') {
          throw new ProviderError('bunny', 'LIST bad_response', { status: response.status, retryable: true, code: 'bad_response' });
        }
        return { name: entry.ObjectName, folder: entry.IsDirectory, size: Number(entry.Length ?? 0), type: typeof entry.ContentType === 'string' && entry.ContentType !== '' ? entry.ContentType : null };
      })
      .sort((a, b) => {
        const x = a.folder ? `${a.name}/` : a.name;
        const y = b.folder ? `${b.name}/` : b.name;
        return x < y ? -1 : x > y ? 1 : 0;
      });
  }

  async headObject(zone: string, key: string, options: StorageCallOptions = {}): Promise<StoredObjectInfo | null> {
    const at = BunnyStorage.key(key).lastIndexOf('/') + 1;
    const found = (await this.entries(zone, key.slice(0, at), options.signal)).find((entry) => !entry.folder && entry.name === key.slice(at));
    return found ? { size: found.size, contentType: found.type } : null;
  }

  async getObject(zone: string, key: string, options: GetObjectOptions = {}): Promise<Uint8Array | null> {
    const first = options.firstBytes;
    const response = await this.send('GET', 'GET', zone, BunnyStorage.key(key), { signal: options.signal, ...(first === undefined ? {} : { headers: { range: `bytes=0-${first - 1}` } }) });
    if (response.status === 404) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return null;
    }
    if (!response.ok) return this.fail('GET', response);
    if (first !== undefined) return readPrefixBytes(response, first);
    try {
      return await readCapped(response, options.maxBytes ?? S3_LIMITS.defaultMaxBytes);
    } catch (error) {
      if (error instanceof BodyLimitError) throw new ProviderError('bunny', 'GET too_large', { status: 200, retryable: false, code: 'too_large' });
      const code = networkErrorCode(error, options.signal);
      throw new ProviderError('bunny', `GET unreachable ${code}`, { retryable: true, code });
    }
  }

  async openObject(zone: string, key: string, options: { range?: string | undefined; signal?: AbortSignal | undefined } = {}): Promise<OpenedObject | null> {
    const response = await this.send('GET', 'GET', zone, BunnyStorage.key(key), { signal: options.signal, ...(options.range ? { headers: { range: options.range } } : {}) });
    if (response.status === 404) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return null;
    }
    if (!response.ok && response.status !== 416) return this.fail('GET', response);
    return { status: response.status, headers: response.headers, body: response.body };
  }

  async putObject(zone: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void> {
    const response = await this.send('PUT', 'PUT', zone, BunnyStorage.key(key), {
      body,
      // The type a file without an extension (a voice) is served with.
      headers: { 'content-type': 'application/octet-stream', 'Override-Content-Type': options.contentType },
      signal: options.signal,
    });
    if (!response.ok) await this.fail('PUT', response);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async deleteObject(zone: string, key: string, options: StorageCallOptions = {}): Promise<void> {
    const response = await this.send('DELETE', 'DELETE', zone, BunnyStorage.key(key), { signal: options.signal });
    if (!response.ok && response.status !== 404) await this.fail('DELETE', response);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async listObjects(zone: string, options: ListObjectsOptions = {}): Promise<ListObjectsResult> {
    const prefix = options.prefix ?? '';
    if (prefix !== '' && !prefix.endsWith('/')) throw new TypeError('a listing here starts at a folder');
    const after = options.startAfter ?? '';
    const max = options.maxKeys ?? S3_LIMITS.maxKeys;
    const items: ListedObject[] = [];
    /** False once the page is full and one more file was seen. */
    const walk = async (folder: string): Promise<boolean> => {
      for (const entry of await this.entries(zone, folder, options.signal)) {
        const path = `${folder}${entry.name}${entry.folder ? '/' : ''}`;
        if (entry.folder) {
          // A whole folder before the last key seen is not opened again.
          if (path < after && !after.startsWith(path)) continue;
          if (!(await walk(path))) return false;
        } else if (path > after) {
          if (items.length === max) return false;
          items.push({ key: path, size: entry.size });
        }
      }
      return true;
    };
    return { truncated: !(await walk(prefix)), items };
  }
}
