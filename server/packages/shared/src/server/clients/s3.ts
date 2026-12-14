import { createHash, createHmac } from 'node:crypto';
import {
  BodyLimitError,
  defaultFetch,
  discardBody,
  fetchWithTimeout,
  isRetryableStatus,
  networkErrorCode,
  ProviderError,
  readCapped,
  readPrefix,
  readPrefixBytes,
  type Fetch,
} from './http.js';

/**
 * S3-compatible object storage: presigned URLs for the phone's upload (a PUT
 * to the private bucket whose content type and length are part of the
 * signature) and signed requests for the server's own reads, writes,
 * deletes, listings and bucket-level reads. AWS Signature Version 4, written
 * out so any S3-compatible provider works without the AWS SDK.
 *
 * What leaves this client in an error is a method, a status and a code
 * (`GET 403 AccessDenied`): never a response body (S3's error XML repeats the
 * key, the bucket, the access key id and the canonical request), a host or a
 * key. Every body is read with a cap, redirects are never followed (a 3xx is
 * `redirect_refused`), and every call takes the caller's signal.
 */

export interface PresignedRequest {
  url: string;
  method: 'PUT' | 'GET';
  /** Headers the request must carry exactly (they are signed). */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface PresignPutInput {
  bucket: string;
  key: string;
  contentType: string;
  /** The exact size: S3 refuses a body of another length. */
  contentLength: number;
  expiresInSeconds: number;
}

export interface PresignGetInput {
  bucket: string;
  key: string;
  expiresInSeconds: number;
}

export interface StoredObjectInfo {
  size: number;
  contentType: string | null;
}

/** Every call takes the caller's signal (a job's run deadline), combined with the client's own timeout. */
export interface StorageCallOptions {
  signal?: AbortSignal | undefined;
}

export interface GetObjectOptions extends StorageCallOptions {
  /** A body longer than this is refused (`too_large`): announced by `content-length`, or cut off while streaming. */
  maxBytes?: number | undefined;
  /**
   * Only the object's first bytes, at most this many (a ranged GET; a store that ignores the range is read only
   * that far). `maxBytes` does not apply then.
   */
  firstBytes?: number | undefined;
}

export interface PutObjectOptions extends StorageCallOptions {
  contentType: string;
  cacheControl?: string | undefined;
}

export interface ListObjectsOptions extends StorageCallOptions {
  /** Only keys under this prefix. */
  prefix?: string | undefined;
  /** Only keys after this one (a walk resumes from the last key it saw). */
  startAfter?: string | undefined;
  /** At most 1,000 (S3's own page size). */
  maxKeys?: number | undefined;
}

export interface ListedObject {
  key: string;
  size: number;
}

export interface ListObjectsResult {
  /** In key order. */
  items: ListedObject[];
  /** More keys follow: list again with `startAfter` = the last key. */
  truncated: boolean;
}

/** A bucket's versioning as it answers: never enabled (no `Status`), or `Enabled`, or `Suspended` (versions kept). */
export type BucketVersioningStatus = 'Enabled' | 'Suspended' | null;

/** A bucket's object lock configuration; a bucket without one answers 404 `ObjectLockConfigurationNotFoundError` (thrown). */
export interface ObjectLockState {
  enabled: boolean;
}

export interface ObjectStorage {
  presignPut(input: PresignPutInput): Promise<PresignedRequest>;
  presignGet(input: PresignGetInput): Promise<PresignedRequest>;
  headObject(bucket: string, key: string, options?: StorageCallOptions): Promise<StoredObjectInfo | null>;
  getObject(bucket: string, key: string, options?: GetObjectOptions): Promise<Uint8Array | null>;
  putObject(bucket: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void>;
  /** Deleting a key that does not exist succeeds. */
  deleteObject(bucket: string, key: string, options?: StorageCallOptions): Promise<void>;
  /** One page of a bucket's keys (ListObjectsV2). */
  listObjects(bucket: string, options?: ListObjectsOptions): Promise<ListObjectsResult>;
  /** `GET ?versioning`; an error answer is thrown (its code on the error). */
  getBucketVersioning(bucket: string, options?: StorageCallOptions): Promise<BucketVersioningStatus>;
  /** `GET ?object-lock`; an error answer, a missing configuration included, is thrown (its code on the error). */
  getObjectLockConfiguration(bucket: string, options?: StorageCallOptions): Promise<ObjectLockState>;
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
}

export interface S3Options {
  /** `https://s3.<region>.amazonaws.com` or a provider's endpoint: what presigned URLs name. */
  endpoint: string;
  /**
   * The same store as this server reaches it (an internal address such as `http://minio:9000`), for its own
   * HEAD, GET, PUT and DELETE; undefined: `endpoint`. Each request is signed for the host it goes to.
   */
  internalEndpoint?: string | undefined;
  region: string;
  credentials: S3Credentials;
  /** `endpoint/bucket/key` (default) or `bucket.endpoint/key`. */
  pathStyle?: boolean | undefined;
  fetch?: Fetch | undefined;
  timeoutMs?: number | undefined;
  now?: (() => Date) | undefined;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';
const UNSIGNED = 'UNSIGNED-PAYLOAD';
const MAX_PRESIGN_SECONDS = 7 * 24 * 3_600;

/** RFC 3986 encoding as SigV4 wants it (`/` kept in paths). */
function encode(value: string, keepSlash = false): string {
  return [...new TextEncoder().encode(value)]
    .map((byte) => {
      const char = String.fromCharCode(byte);
      if (/[A-Za-z0-9\-._~]/.test(char) || (keepSlash && char === '/')) return char;
      return `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    })
    .join('');
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function hexSha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function amzDate(date: Date): { stamp: string; day: string } {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { stamp, day: stamp.slice(0, 8) };
}

export interface SigningInput {
  method: string;
  /** Absolute URL without the signature parameters. */
  url: URL;
  /** Lowercase names; `host` is added from the URL. */
  headers: Record<string, string>;
  payloadHash: string;
  date: Date;
  region: string;
  service: string;
  credentials: S3Credentials;
}

function signingKey(secret: string, day: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), service), 'aws4_request');
}

function canonical(input: SigningInput, query: URLSearchParams): { request: string; signedHeaders: string } {
  const headers: Record<string, string> = { ...input.headers, host: input.url.host };
  const names = Object.keys(headers)
    .map((name) => name.toLowerCase())
    .sort();
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const canonicalHeaders = names.map((name) => `${name}:${String(lowered[name]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const pairs = [...query.entries()].map(([k, v]) => [encode(k), encode(v)] as const);
  pairs.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const canonicalQuery = pairs.map(([k, v]) => `${k}=${v}`).join('&');
  // The URL's path is already percent-encoded once by the caller (see objectUrl).
  const request = [input.method, input.url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, input.payloadHash].join('\n');
  return { request, signedHeaders };
}

function stringToSign(input: SigningInput, canonicalRequest: string): { text: string; scope: string } {
  const { stamp, day } = amzDate(input.date);
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  return { text: [ALGORITHM, stamp, scope, hexSha256(canonicalRequest)].join('\n'), scope };
}

/** A presigned URL (query-string authentication). Exported for the test vectors. */
export function presignUrl(input: SigningInput, expiresInSeconds: number): URL {
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > MAX_PRESIGN_SECONDS) {
    throw new RangeError('a presigned URL lives between 1 second and 7 days');
  }
  const { stamp, day } = amzDate(input.date);
  const query = new URLSearchParams(input.url.search);
  query.set('X-Amz-Algorithm', ALGORITHM);
  query.set('X-Amz-Credential', `${input.credentials.accessKeyId}/${day}/${input.region}/${input.service}/aws4_request`);
  query.set('X-Amz-Date', stamp);
  query.set('X-Amz-Expires', String(expiresInSeconds));
  if (input.credentials.sessionToken) query.set('X-Amz-Security-Token', input.credentials.sessionToken);
  const names = [...Object.keys(input.headers).map((n) => n.toLowerCase()), 'host'].sort();
  query.set('X-Amz-SignedHeaders', names.join(';'));
  const { request } = canonical(input, query);
  const { text } = stringToSign(input, request);
  const signature = hmac(signingKey(input.credentials.secretAccessKey, day, input.region, input.service), text).toString('hex');
  const url = new URL(input.url.toString());
  const pairs = [...query.entries(), ['X-Amz-Signature', signature] as const];
  url.search = pairs.map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
  return url;
}

/** The `Authorization` header of a signed request. Exported for the test vectors. */
export function authorizationHeader(input: SigningInput): string {
  const { day } = amzDate(input.date);
  const { request, signedHeaders } = canonical(input, new URLSearchParams(input.url.search));
  const { text, scope } = stringToSign(input, request);
  const signature = hmac(signingKey(input.credentials.secretAccessKey, day, input.region, input.service), text).toString('hex');
  return `${ALGORITHM} Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const KEY = /^[A-Za-z0-9!_.*'()/-]{1,1024}$/;
const PREFIX = /^[A-Za-z0-9!_.*'()/-]{0,1024}$/;
/** S3's `<Code>`: letters only. */
const CODE = /<Code>([A-Za-z]{1,64})<\/Code>/;

/** Caps of what this client reads (D24). */
export const S3_LIMITS = {
  /** An object read without a cap of its own (the callers pass tighter ones: uploads 15 MB, variants 4 MB). */
  defaultMaxBytes: 16 * 1024 * 1024,
  /** A ListObjectsV2 page. */
  listBytes: 2 * 1024 * 1024,
  /** A bucket-level answer (`?versioning`, `?object-lock`). */
  bucketBytes: 64 * 1024,
  /** An error body (only its `<Code>` is kept) or a success body we do not use. */
  errorBytes: 2 * 1024,
  maxKeys: 1_000,
} as const;

/** A bucket name, or a TypeError (never naming it). */
function checkBucket(bucket: string): string {
  if (!BUCKET.test(bucket) || bucket.includes('..')) throw new TypeError('not a bucket name');
  return bucket;
}

/** An object key this client reads, writes or deletes: safe characters, no empty or dot segment, never folder-like. */
function checkKey(key: string): string {
  // `.` and `..` segments would be resolved away by URL normalisation (and the signature would name another path).
  const dotSegment = key.split('/').some((segment) => segment === '.' || segment === '..');
  if (!KEY.test(key) || key.includes('//') || key.startsWith('/') || key.endsWith('/') || dotSegment) throw new TypeError('not an object key this client writes');
  return key;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlText(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name] ?? '');
}

/** A ListObjectsV2 answer, read strictly: anything that is not a listing is refused (`bad_response`). */
export function parseListObjects(xml: string): ListObjectsResult {
  const body = xml.replace(/^\uFEFF/, '').replace(/^\s*<\?xml[^>]*\?>/, '').trimStart();
  if (!body.startsWith('<ListBucketResult') || !/<\/ListBucketResult>\s*$/.test(body)) {
    throw new ProviderError('s3', 'LIST bad_response', { retryable: false, code: 'bad_response' });
  }
  const encoded = body.includes('<EncodingType>url</EncodingType>');
  const items: ListedObject[] = [];
  for (const match of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = match[1] ?? '';
    const keyText = /<Key>([^<]*)<\/Key>/.exec(block)?.[1];
    const sizeText = /<Size>([0-9]{1,15})<\/Size>/.exec(block)?.[1];
    if (keyText === undefined || sizeText === undefined) {
      throw new ProviderError('s3', 'LIST bad_response', { retryable: false, code: 'bad_response' });
    }
    let key = xmlText(keyText);
    if (encoded) {
      try {
        key = decodeURIComponent(key.replace(/\+/g, ' '));
      } catch {
        throw new ProviderError('s3', 'LIST bad_response', { retryable: false, code: 'bad_response' });
      }
    }
    items.push({ key, size: Number(sizeText) });
  }
  const truncated = body.includes('<IsTruncated>true</IsTruncated>');
  return { items, truncated };
}

/** A `GET ?versioning` answer: `Enabled`, `Suspended`, or null for a bucket whose versioning was never set. */
export function parseBucketVersioning(xml: string): BucketVersioningStatus {
  const body = xml.replace(/^\uFEFF/, '').replace(/^\s*<\?xml[^>]*\?>/, '').trimStart();
  if (!body.startsWith('<VersioningConfiguration')) throw new ProviderError('s3', 'VERSIONING bad_response', { retryable: false, code: 'bad_response' });
  const status = /<Status>([A-Za-z]{1,20})<\/Status>/.exec(body)?.[1];
  if (status === undefined) return null;
  if (status === 'Enabled' || status === 'Suspended') return status;
  throw new ProviderError('s3', 'VERSIONING bad_response', { retryable: false, code: 'bad_response' });
}

/** A `GET ?object-lock` answer that names a configuration: `ObjectLockEnabled` decides; a configuration without it is not one we can read. */
export function parseObjectLock(xml: string): ObjectLockState {
  const body = xml.replace(/^\uFEFF/, '').replace(/^\s*<\?xml[^>]*\?>/, '').trimStart();
  if (!body.startsWith('<ObjectLockConfiguration')) throw new ProviderError('s3', 'OBJECT_LOCK bad_response', { retryable: false, code: 'bad_response' });
  const enabled = /<ObjectLockEnabled>([A-Za-z]{1,20})<\/ObjectLockEnabled>/.exec(body)?.[1];
  if (enabled === undefined) throw new ProviderError('s3', 'OBJECT_LOCK bad_response', { retryable: false, code: 'bad_response' });
  return { enabled: enabled === 'Enabled' };
}

interface SendInput {
  /** The verb as errors name it (`GET`, `LIST`, `VERSIONING`, ...). */
  label: string;
  method: string;
  url: URL;
  body?: Uint8Array | undefined;
  headers?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
}

export class S3Storage implements ObjectStorage {
  private readonly endpoint: URL;
  private readonly internalEndpoint: URL;
  private readonly region: string;
  private readonly credentials: S3Credentials;
  private readonly pathStyle: boolean;
  private readonly fetch: Fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(options: S3Options) {
    this.endpoint = new URL(options.endpoint);
    this.internalEndpoint = new URL(options.internalEndpoint ?? options.endpoint);
    this.region = options.region;
    this.credentials = options.credentials;
    this.pathStyle = options.pathStyle ?? true;
    this.fetch = options.fetch ?? defaultFetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.now = options.now ?? (() => new Date());
  }

  /** `endpoint/bucket` (path style) or `bucket.endpoint` (virtual host; a host that already names the bucket is kept). */
  private base(bucket: string, internal: boolean): { url: URL; prefix: string } {
    const url = new URL((internal ? this.internalEndpoint : this.endpoint).toString());
    url.search = '';
    url.hash = '';
    const root = url.pathname.replace(/\/+$/, '');
    if (this.pathStyle) return { url, prefix: `${root}/${checkBucket(bucket)}` };
    if (!url.hostname.startsWith(`${checkBucket(bucket)}.`)) url.hostname = `${bucket}.${url.hostname}`;
    return { url, prefix: root };
  }

  /** The object's URL (on the internal endpoint with `internal`); keys are limited to safe characters, so nothing in them needs escaping twice. */
  objectUrl(bucket: string, key: string, internal = false): URL {
    const { url, prefix } = this.base(bucket, internal);
    url.pathname = `${prefix}/${encode(checkKey(key), true)}`;
    return url;
  }

  /**
   * A bucket-level request's URL (a listing, `?versioning`, `?object-lock`), always on the internal endpoint. The
   * query is written RFC 3986 encoded, as the signature reads it back; a parameter without a value is sent bare.
   */
  bucketUrl(bucket: string, query: readonly (readonly [string, string | null])[]): URL {
    const { url, prefix } = this.base(bucket, true);
    url.pathname = prefix === '' ? '/' : prefix;
    url.search = query.map(([name, value]) => (value === null ? encode(name) : `${encode(name)}=${encode(value)}`)).join('&');
    return url;
  }

  private signing(method: string, url: URL, headers: Record<string, string>, payloadHash: string, date: Date): SigningInput {
    return { method, url, headers, payloadHash, date, region: this.region, service: 's3', credentials: this.credentials };
  }

  async presignPut(input: PresignPutInput): Promise<PresignedRequest> {
    if (!Number.isInteger(input.contentLength) || input.contentLength < 1) throw new RangeError('contentLength must be positive');
    const date = this.now();
    const headers = { 'content-length': String(input.contentLength), 'content-type': input.contentType };
    const url = presignUrl(this.signing('PUT', this.objectUrl(input.bucket, input.key), headers, UNSIGNED, date), input.expiresInSeconds);
    return {
      url: url.toString(),
      method: 'PUT',
      headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.contentLength) },
      expiresAt: new Date(date.getTime() + input.expiresInSeconds * 1_000),
    };
  }

  async presignGet(input: PresignGetInput): Promise<PresignedRequest> {
    const date = this.now();
    const url = presignUrl(this.signing('GET', this.objectUrl(input.bucket, input.key), {}, UNSIGNED, date), input.expiresInSeconds);
    return { url: url.toString(), method: 'GET', headers: {}, expiresAt: new Date(date.getTime() + input.expiresInSeconds * 1_000) };
  }

  /**
   * One signed request. Redirects are never followed (`redirect: 'manual'`; any 3xx is `redirect_refused`: S3 answers
   * a wrong region or endpoint with 301, a configuration error, and a followed redirect could reach any host). A
   * request that got no answer is a retryable ProviderError whose code says what happened, never where.
   */
  private async send(input: SendInput): Promise<Response> {
    const date = this.now();
    const payloadHash = hexSha256(input.body ?? new Uint8Array());
    const headers: Record<string, string> = { ...(input.headers ?? {}), 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate(date).stamp };
    if (this.credentials.sessionToken) headers['x-amz-security-token'] = this.credentials.sessionToken;
    const authorization = authorizationHeader(this.signing(input.method, input.url, headers, payloadHash, date));
    let response: Response;
    try {
      response = await fetchWithTimeout(
        this.fetch,
        input.url,
        {
          method: input.method,
          headers: { ...headers, authorization },
          redirect: 'manual',
          ...(input.body ? { body: input.body } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        },
        this.timeoutMs,
      );
    } catch (error) {
      const code = networkErrorCode(error, input.signal);
      // A refused redirect or transport is a configuration error: trying again cannot help.
      const retryable = code !== 'redirect_refused' && code !== 'insecure_transport';
      throw new ProviderError('s3', `${input.label} ${retryable ? 'unreachable ' : ''}${code}`, { retryable, code });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderError('s3', `${input.label} ${response.status} redirect_refused`, { status: response.status, retryable: false, code: 'redirect_refused' });
    }
    return response;
  }

  private async objectRequest(label: string, method: string, bucket: string, key: string, options: { body?: Uint8Array; headers?: Record<string, string>; signal?: AbortSignal | undefined } = {}): Promise<Response> {
    return this.send({ label, method, url: this.objectUrl(bucket, key, true), body: options.body, headers: options.headers, signal: options.signal });
  }

  /** Throws the answer as `${label} ${status} ${code}`, the code read from at most 2 KB of the body (none for HEAD). */
  private async fail(label: string, response: Response, signal?: AbortSignal): Promise<never> {
    const code = label === 'HEAD' ? null : (CODE.exec(await readPrefix(response, S3_LIMITS.errorBytes))?.[1] ?? null);
    if (label === 'HEAD') await response.body?.cancel().catch(() => undefined);
    if (signal?.aborted) throw new ProviderError('s3', `${label} unreachable aborted`, { retryable: true, code: 'aborted' });
    throw new ProviderError('s3', `${label} ${response.status}${code ? ` ${code}` : ''}`, {
      status: response.status,
      code,
      retryable: isRetryableStatus(response.status) || code === 'SlowDown',
    });
  }

  /** Reads a success body with a cap; a body cut off or over the cap becomes a ProviderError naming no value. */
  private async readBody(label: string, response: Response, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    try {
      return await readCapped(response, maxBytes);
    } catch (error) {
      if (error instanceof BodyLimitError) throw new ProviderError('s3', `${label} too_large`, { status: response.status, retryable: false, code: 'too_large' });
      const code = networkErrorCode(error, signal);
      throw new ProviderError('s3', `${label} unreachable ${code}`, { retryable: true, code });
    }
  }

  async headObject(bucket: string, key: string, options: StorageCallOptions = {}): Promise<StoredObjectInfo | null> {
    const response = await this.objectRequest('HEAD', 'HEAD', bucket, key, { signal: options.signal });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) return this.fail('HEAD', response, options.signal);
    await response.body?.cancel().catch(() => undefined);
    return { size: Number(response.headers.get('content-length') ?? 0), contentType: response.headers.get('content-type') };
  }

  async getObject(bucket: string, key: string, options: GetObjectOptions = {}): Promise<Uint8Array | null> {
    const maxBytes = options.maxBytes ?? S3_LIMITS.defaultMaxBytes;
    if (!Number.isInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxBytes must be a whole number of bytes');
    const first = options.firstBytes;
    if (first !== undefined && (!Number.isInteger(first) || first < 1 || first > S3_LIMITS.errorBytes)) throw new RangeError('firstBytes must be 1-2048');
    const headers = first === undefined ? undefined : { range: `bytes=0-${first - 1}` };
    const response = await this.objectRequest('GET', 'GET', bucket, key, { signal: options.signal, ...(headers ? { headers } : {}) });
    if (response.status === 404) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return null;
    }
    // An empty object answers a range with 416: it has no first bytes.
    if (first !== undefined && response.status === 416) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return new Uint8Array();
    }
    if (!response.ok) return this.fail('GET', response, options.signal);
    if (first !== undefined) return readPrefixBytes(response, first);
    return this.readBody('GET', response, maxBytes, options.signal);
  }

  async putObject(bucket: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void> {
    // No x-amz-meta-*: a copy carries nothing but its bytes and these two headers.
    const headers: Record<string, string> = { 'content-type': options.contentType, 'content-length': String(body.length) };
    if (options.cacheControl) headers['cache-control'] = options.cacheControl;
    const response = await this.objectRequest('PUT', 'PUT', bucket, key, { body, headers, signal: options.signal });
    if (!response.ok) await this.fail('PUT', response, options.signal);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async deleteObject(bucket: string, key: string, options: StorageCallOptions = {}): Promise<void> {
    const response = await this.objectRequest('DELETE', 'DELETE', bucket, key, { signal: options.signal });
    if (!response.ok && response.status !== 404) await this.fail('DELETE', response, options.signal);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async listObjects(bucket: string, options: ListObjectsOptions = {}): Promise<ListObjectsResult> {
    const maxKeys = options.maxKeys ?? S3_LIMITS.maxKeys;
    if (!Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > S3_LIMITS.maxKeys) throw new RangeError('maxKeys must be 1-1000');
    const prefix = options.prefix ?? '';
    if (!PREFIX.test(prefix) || prefix.includes('//')) throw new TypeError('not a key prefix');
    const query: [string, string | null][] = [
      ['list-type', '2'],
      ['encoding-type', 'url'],
      ['max-keys', String(maxKeys)],
    ];
    if (prefix !== '') query.push(['prefix', prefix]);
    if (options.startAfter !== undefined && options.startAfter !== '') query.push(['start-after', checkKey(options.startAfter)]);
    const response = await this.send({ label: 'LIST', method: 'GET', url: this.bucketUrl(bucket, query), signal: options.signal });
    if (!response.ok) return this.fail('LIST', response, options.signal);
    const body = await this.readBody('LIST', response, S3_LIMITS.listBytes, options.signal);
    return parseListObjects(new TextDecoder().decode(body));
  }

  async getBucketVersioning(bucket: string, options: StorageCallOptions = {}): Promise<BucketVersioningStatus> {
    const response = await this.send({ label: 'VERSIONING', method: 'GET', url: this.bucketUrl(bucket, [['versioning', null]]), signal: options.signal });
    if (!response.ok) return this.fail('VERSIONING', response, options.signal);
    const body = await this.readBody('VERSIONING', response, S3_LIMITS.bucketBytes, options.signal);
    return parseBucketVersioning(new TextDecoder().decode(body));
  }

  async getObjectLockConfiguration(bucket: string, options: StorageCallOptions = {}): Promise<ObjectLockState> {
    const response = await this.send({ label: 'OBJECT_LOCK', method: 'GET', url: this.bucketUrl(bucket, [['object-lock', null]]), signal: options.signal });
    if (!response.ok) return this.fail('OBJECT_LOCK', response, options.signal);
    const body = await this.readBody('OBJECT_LOCK', response, S3_LIMITS.bucketBytes, options.signal);
    return parseObjectLock(new TextDecoder().decode(body));
  }
}

/**
 * Object storage in memory. Presigned URLs point at a host that does not
 * exist; `upload()` plays the phone's PUT against a URL it handed out,
 * checking what S3 would check (expiry, content type and length). Buckets
 * answer versioning and object lock as set in `versioning` and `objectLock`
 * (by default: never versioned, no lock configuration).
 */
export class FakeObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  /** A bucket's versioning answer (absent: never set). */
  readonly versioning = new Map<string, BucketVersioningStatus>();
  /** Buckets with an object lock configuration (the value: whether it is enabled). */
  readonly objectLock = new Map<string, boolean>();
  private readonly intents = new Map<string, { bucket: string; key: string; contentType: string; contentLength: number; expiresAt: Date }>();
  private counter = 0;
  now: () => Date = () => new Date();

  private static id(bucket: string, key: string): string {
    return `${bucket}/${key}`;
  }

  async presignPut(input: PresignPutInput): Promise<PresignedRequest> {
    this.counter += 1;
    const expiresAt = new Date(this.now().getTime() + input.expiresInSeconds * 1_000);
    const url = `https://storage.fake.invalid/${input.bucket}/${input.key}?sig=${this.counter}`;
    this.intents.set(url, { ...input, expiresAt });
    return { url, method: 'PUT', headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.contentLength) }, expiresAt };
  }

  async presignGet(input: PresignGetInput): Promise<PresignedRequest> {
    return {
      url: `https://storage.fake.invalid/${input.bucket}/${input.key}?get=1`,
      method: 'GET',
      headers: {},
      expiresAt: new Date(this.now().getTime() + input.expiresInSeconds * 1_000),
    };
  }

  /** The phone's PUT to a presigned URL. Throws as S3 would refuse it. */
  upload(url: string, body: Uint8Array, contentType: string): void {
    const intent = this.intents.get(url);
    if (!intent) throw new Error('403: not a presigned URL');
    if (this.now() > intent.expiresAt) throw new Error('403: request has expired');
    if (contentType !== intent.contentType) throw new Error('403: signature does not match (content type)');
    if (body.length !== intent.contentLength) throw new Error('403: signature does not match (content length)');
    this.objects.set(FakeObjectStorage.id(intent.bucket, intent.key), { body, contentType });
  }

  async headObject(bucket: string, key: string): Promise<StoredObjectInfo | null> {
    const object = this.objects.get(FakeObjectStorage.id(bucket, key));
    return object ? { size: object.body.length, contentType: object.contentType } : null;
  }

  async getObject(bucket: string, key: string, options: GetObjectOptions = {}): Promise<Uint8Array | null> {
    const body = this.objects.get(FakeObjectStorage.id(bucket, key))?.body ?? null;
    if (options.firstBytes !== undefined) return body === null ? null : body.slice(0, options.firstBytes);
    const maxBytes = options.maxBytes ?? S3_LIMITS.defaultMaxBytes;
    if (body !== null && body.length > maxBytes) throw new ProviderError('s3', 'GET too_large', { status: 200, retryable: false, code: 'too_large' });
    return body;
  }

  async putObject(bucket: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void> {
    this.objects.set(FakeObjectStorage.id(bucket, key), { body, contentType: options.contentType });
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    this.objects.delete(FakeObjectStorage.id(bucket, key));
  }

  async listObjects(bucket: string, options: ListObjectsOptions = {}): Promise<ListObjectsResult> {
    const maxKeys = options.maxKeys ?? S3_LIMITS.maxKeys;
    if (!Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > S3_LIMITS.maxKeys) throw new RangeError('maxKeys must be 1-1000');
    const after = options.startAfter ?? '';
    const keys = this.keys(bucket, options.prefix ?? '').filter((key) => key > after);
    const page = keys.slice(0, maxKeys);
    return {
      items: page.map((key) => ({ key, size: this.objects.get(FakeObjectStorage.id(bucket, key))?.body.length ?? 0 })),
      truncated: keys.length > page.length,
    };
  }

  async getBucketVersioning(bucket: string): Promise<BucketVersioningStatus> {
    return this.versioning.get(bucket) ?? null;
  }

  async getObjectLockConfiguration(bucket: string): Promise<ObjectLockState> {
    const enabled = this.objectLock.get(bucket);
    if (enabled === undefined) {
      throw new ProviderError('s3', 'OBJECT_LOCK 404 ObjectLockConfigurationNotFoundError', { status: 404, retryable: false, code: 'ObjectLockConfigurationNotFoundError' });
    }
    return { enabled };
  }

  /** Keys stored in a bucket under a prefix, sorted. */
  keys(bucket: string, prefix = ''): string[] {
    return [...this.objects.keys()]
      .filter((id) => id.startsWith(`${bucket}/${prefix}`))
      .map((id) => id.slice(bucket.length + 1))
      .sort();
  }
}
