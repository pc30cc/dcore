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

/**
 * A body read from its source in chunks (a file), of a known length and SHA-256 (hex, signed with the request):
 * `open()` is called once per request that sends it and yields the bytes in order, never the whole body at once.
 */
export interface StreamedBody {
  size: number;
  sha256: string;
  open(): AsyncIterable<Uint8Array>;
}

export interface StreamCallOptions extends StorageCallOptions {
  /** This call's own time limit in place of the client's (a large body takes longer to send). */
  timeoutMs?: number | undefined;
}

/** A part of a multipart upload as its PUT answered it. */
export interface UploadedPart {
  partNumber: number;
  etag: string;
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

export interface ListUploadsOptions extends StorageCallOptions {
  /** Only uploads of keys under this prefix. */
  prefix: string;
  /** The page after this key and upload id (a previous page's `next`). */
  after?: { keyMarker: string; uploadIdMarker: string } | undefined;
}

/** A multipart upload in progress (started, neither completed nor aborted). */
export interface ListedUpload {
  key: string;
  uploadId: string;
}

export interface ListUploadsResult {
  /** In key order, then by upload id. */
  uploads: ListedUpload[];
  /** The next page's markers, or null when this was the last page. */
  next: { keyMarker: string; uploadIdMarker: string } | null;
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
  /** One PUT of a streamed body (its length and digest signed; nothing is held whole in memory). */
  putObjectStream(bucket: string, key: string, body: StreamedBody, options: PutObjectOptions & StreamCallOptions): Promise<void>;
  /** `POST ?uploads`: a multipart upload's id. */
  createMultipartUpload(bucket: string, key: string, options: PutObjectOptions): Promise<string>;
  /** `PUT ?partNumber&uploadId` of a streamed part (1-10000): its ETag. */
  uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: StreamedBody, options?: StreamCallOptions): Promise<string>;
  /** `POST ?uploadId` with the parts in order; an error in a 200 answer's body is thrown as well. */
  completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: readonly UploadedPart[], options?: StreamCallOptions): Promise<void>;
  /** `DELETE ?uploadId`: the parts sent so far are dropped (an upload already gone answers 404, taken as done). */
  abortMultipartUpload(bucket: string, key: string, uploadId: string, options?: StorageCallOptions): Promise<void>;
  /** `GET ?uploads`: one page (up to 1,000) of the multipart uploads in progress under a prefix. */
  listMultipartUploads(bucket: string, options: ListUploadsOptions): Promise<ListUploadsResult>;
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
const UPLOAD_ID = /<UploadId>([^<]{1,1024})<\/UploadId>/;
/** A multipart upload's id as the store answered it: printable, without spaces. */
const UPLOAD_ID_OK = /^[\x21-\x7e]{1,1024}$/;
/** A listing's key marker as sent back: printable, at most a key's length. */
const MARKER = /^[\x20-\x7e]{1,1024}$/;
const MAX_PARTS = 10_000;

/** Caps of what this client reads (D24). */
export const S3_LIMITS = {
  /** An object read without a cap of its own (the callers pass tighter ones: uploads 15 MB, variants 4 MB). */
  defaultMaxBytes: 16 * 1024 * 1024,
  /** A ListObjectsV2 page, or a page of multipart uploads. */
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

/** A ListMultipartUploads answer, read as strictly as a listing (`bad_response` otherwise). */
export function parseListUploads(xml: string): ListUploadsResult {
  const body = xml.replace(/^\uFEFF/, '').replace(/^\s*<\?xml[^>]*\?>/, '').trimStart();
  const bad = () => new ProviderError('s3', 'UPLOADS bad_response', { retryable: false, code: 'bad_response' });
  if (!body.startsWith('<ListMultipartUploadsResult') || !/<\/ListMultipartUploadsResult>\s*$/.test(body)) throw bad();
  const encoded = body.includes('<EncodingType>url</EncodingType>');
  const text = (raw: string): string => {
    const value = xmlText(raw);
    if (!encoded) return value;
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '));
    } catch {
      throw bad();
    }
  };
  const uploads: ListedUpload[] = [];
  for (const match of body.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
    const block = match[1] ?? '';
    const key = /<Key>([^<]*)<\/Key>/.exec(block)?.[1];
    const uploadId = /<UploadId>([^<]{1,1024})<\/UploadId>/.exec(block)?.[1];
    if (key === undefined || uploadId === undefined) throw bad();
    uploads.push({ key: text(key), uploadId: xmlText(uploadId) });
  }
  if (!body.includes('<IsTruncated>true</IsTruncated>')) return { uploads, next: null };
  const keyMarker = /<NextKeyMarker>([^<]*)<\/NextKeyMarker>/.exec(body)?.[1];
  const uploadIdMarker = /<NextUploadIdMarker>([^<]*)<\/NextUploadIdMarker>/.exec(body)?.[1];
  if (keyMarker === undefined || uploadIdMarker === undefined) throw bad();
  return { uploads, next: { keyMarker: text(keyMarker), uploadIdMarker: xmlText(uploadIdMarker) } };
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
  /** A body streamed from its source (in place of `body`): its digest is signed, its length sent as `content-length`. */
  stream?: StreamedBody | undefined;
  headers?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
  /** This request's time limit in place of the client's. */
  timeoutMs?: number | undefined;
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
    const payloadHash = input.stream ? input.stream.sha256 : hexSha256(input.body ?? new Uint8Array());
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
          ...(input.stream ? { body: ReadableStream.from(input.stream.open()), duplex: 'half' } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        },
        input.timeoutMs ?? this.timeoutMs,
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

  /** An object as the store answers it (a range of it where asked for), its body not read; null when absent. */
  async openObject(bucket: string, key: string, options: { range?: string | undefined; signal?: AbortSignal | undefined } = {}): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> | null } | null> {
    const response = await this.objectRequest('GET', 'GET', bucket, key, { signal: options.signal, ...(options.range ? { headers: { range: options.range } } : {}) });
    if (response.status === 404) {
      await discardBody(response, S3_LIMITS.errorBytes);
      return null;
    }
    if (!response.ok && response.status !== 416) return this.fail('GET', response, options.signal);
    return { status: response.status, headers: response.headers, body: response.body };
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

  /** The object's URL with a query (a multipart call's), written RFC 3986 encoded as the signature reads it back. */
  private objectQueryUrl(bucket: string, key: string, query: readonly (readonly [string, string | null])[]): URL {
    const url = this.objectUrl(bucket, key, true);
    url.search = query.map(([name, value]) => (value === null ? encode(name) : `${encode(name)}=${encode(value)}`)).join('&');
    return url;
  }

  async putObjectStream(bucket: string, key: string, body: StreamedBody, options: PutObjectOptions & StreamCallOptions): Promise<void> {
    checkStreamed(body);
    const headers: Record<string, string> = { 'content-type': options.contentType, 'content-length': String(body.size) };
    if (options.cacheControl) headers['cache-control'] = options.cacheControl;
    const response = await this.send({ label: 'PUT', method: 'PUT', url: this.objectUrl(bucket, key, true), stream: body, headers, signal: options.signal, timeoutMs: options.timeoutMs });
    if (!response.ok) await this.fail('PUT', response, options.signal);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async createMultipartUpload(bucket: string, key: string, options: PutObjectOptions): Promise<string> {
    const headers: Record<string, string> = { 'content-type': options.contentType };
    if (options.cacheControl) headers['cache-control'] = options.cacheControl;
    const response = await this.send({ label: 'MULTIPART', method: 'POST', url: this.objectQueryUrl(bucket, key, [['uploads', null]]), headers, signal: options.signal });
    if (!response.ok) return this.fail('MULTIPART', response, options.signal);
    const text = new TextDecoder().decode(await this.readBody('MULTIPART', response, S3_LIMITS.bucketBytes, options.signal));
    const match = UPLOAD_ID.exec(text);
    const uploadId = match ? xmlText(match[1]!) : '';
    if (!UPLOAD_ID_OK.test(uploadId)) throw new ProviderError('s3', 'MULTIPART 200 invalid_answer', { status: 200, retryable: false, code: 'invalid_answer' });
    return uploadId;
  }

  async uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: StreamedBody, options: StreamCallOptions = {}): Promise<string> {
    checkUpload(uploadId, partNumber);
    checkStreamed(body);
    const url = this.objectQueryUrl(bucket, key, [
      ['partNumber', String(partNumber)],
      ['uploadId', uploadId],
    ]);
    const response = await this.send({ label: 'PART', method: 'PUT', url, stream: body, headers: { 'content-length': String(body.size) }, signal: options.signal, timeoutMs: options.timeoutMs });
    if (!response.ok) return this.fail('PART', response, options.signal);
    await discardBody(response, S3_LIMITS.errorBytes);
    const etag = response.headers.get('etag');
    if (etag === null || !/^[\x20-\x7e]{1,256}$/.test(etag)) throw new ProviderError('s3', 'PART 200 invalid_answer', { status: 200, retryable: false, code: 'invalid_answer' });
    return etag;
  }

  async completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: readonly UploadedPart[], options: StreamCallOptions = {}): Promise<void> {
    if (parts.length === 0) throw new RangeError('a multipart upload has at least one part');
    parts.forEach((part, i) => {
      checkUpload(uploadId, part.partNumber);
      if (part.partNumber !== i + 1) throw new RangeError('parts are numbered from 1, in order');
    });
    const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
    const body = new TextEncoder().encode(xml);
    const url = this.objectQueryUrl(bucket, key, [['uploadId', uploadId]]);
    const response = await this.send({
      label: 'COMPLETE',
      method: 'POST',
      url,
      body,
      headers: { 'content-type': 'application/xml', 'content-length': String(body.length) },
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
    if (!response.ok) return this.fail('COMPLETE', response, options.signal);
    // A store may answer 200 and say in the body that the upload failed.
    const text = new TextDecoder().decode(await this.readBody('COMPLETE', response, S3_LIMITS.bucketBytes, options.signal));
    if (text.includes('<Error>')) {
      const code = CODE.exec(text)?.[1] ?? null;
      throw new ProviderError('s3', `COMPLETE 200${code ? ` ${code}` : ''}`, { status: 200, code, retryable: code === 'SlowDown' || code === 'InternalError' });
    }
  }

  async abortMultipartUpload(bucket: string, key: string, uploadId: string, options: StorageCallOptions = {}): Promise<void> {
    checkUpload(uploadId, 1);
    const response = await this.send({ label: 'ABORT', method: 'DELETE', url: this.objectQueryUrl(bucket, key, [['uploadId', uploadId]]), signal: options.signal });
    if (!response.ok && response.status !== 404) await this.fail('ABORT', response, options.signal);
    await discardBody(response, S3_LIMITS.errorBytes);
  }

  async listMultipartUploads(bucket: string, options: ListUploadsOptions): Promise<ListUploadsResult> {
    if (!PREFIX.test(options.prefix) || options.prefix.includes('//')) throw new TypeError('not a key prefix');
    const query: [string, string | null][] = [
      ['uploads', null],
      ['encoding-type', 'url'],
      ['max-uploads', String(S3_LIMITS.maxKeys)],
    ];
    if (options.prefix !== '') query.push(['prefix', options.prefix]);
    if (options.after) {
      if (!MARKER.test(options.after.keyMarker) || !UPLOAD_ID_OK.test(options.after.uploadIdMarker)) throw new TypeError('not a page marker');
      query.push(['key-marker', options.after.keyMarker], ['upload-id-marker', options.after.uploadIdMarker]);
    }
    const response = await this.send({ label: 'UPLOADS', method: 'GET', url: this.bucketUrl(bucket, query), signal: options.signal });
    if (!response.ok) return this.fail('UPLOADS', response, options.signal);
    const body = await this.readBody('UPLOADS', response, S3_LIMITS.listBytes, options.signal);
    return parseListUploads(new TextDecoder().decode(body));
  }
}

function checkStreamed(body: StreamedBody): void {
  if (!Number.isSafeInteger(body.size) || body.size < 0) throw new RangeError('a streamed body has a whole length');
  if (!/^[0-9a-f]{64}$/.test(body.sha256)) throw new TypeError('a streamed body carries its SHA-256 (hex)');
}

function checkUpload(uploadId: string, partNumber: number): void {
  if (!UPLOAD_ID_OK.test(uploadId)) throw new TypeError('not an upload id');
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) throw new RangeError('a part number is 1-10000');
}

function xmlEscape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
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

  async openObject(bucket: string, key: string, options: { range?: string | undefined } = {}): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> | null } | null> {
    const object = this.objects.get(FakeObjectStorage.id(bucket, key));
    if (!object) return null;
    const range = /^bytes=(\d+)-(\d*)$/.exec(options.range ?? '');
    const from = range ? Number(range[1]) : 0;
    const body = range ? object.body.slice(from, range[2] ? Number(range[2]) + 1 : undefined) : object.body;
    const headers: Record<string, string> = { 'content-type': object.contentType, 'content-length': String(body.length) };
    if (range) headers['content-range'] = `bytes ${from}-${from + body.length - 1}/${object.body.length}`;
    const response = new Response(Buffer.from(body), { status: range ? 206 : 200, headers });
    return { status: response.status, headers: response.headers, body: response.body };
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

  /** Multipart uploads in progress, by id (dropped by their completion or abort). */
  readonly uploads = new Map<string, { bucket: string; key: string; contentType: string; parts: Map<number, Uint8Array> }>();
  /**
   * How ListMultipartUploads reads its prefix: `prefix` (every key under it) or `exact` (as MinIO answers it: a prefix
   * lists only the uploads of that exact key, a folder prefix none; no prefix lists all).
   */
  uploadListing: 'prefix' | 'exact' = 'prefix';

  /** Reads a streamed body as a store would: its length and digest must be the ones announced and signed. */
  private static async drain(body: StreamedBody): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body.open()) {
      chunks.push(chunk);
      size += chunk.length;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    if (size !== body.size) throw new ProviderError('s3', 'PUT 400 IncompleteBody', { status: 400, retryable: false, code: 'IncompleteBody' });
    if (hexSha256(bytes) !== body.sha256) throw new ProviderError('s3', 'PUT 400 XAmzContentSHA256Mismatch', { status: 400, retryable: false, code: 'XAmzContentSHA256Mismatch' });
    return bytes;
  }

  async putObjectStream(bucket: string, key: string, body: StreamedBody, options: PutObjectOptions & StreamCallOptions): Promise<void> {
    this.objects.set(FakeObjectStorage.id(bucket, key), { body: await FakeObjectStorage.drain(body), contentType: options.contentType });
  }

  async createMultipartUpload(bucket: string, key: string, options: PutObjectOptions): Promise<string> {
    this.counter += 1;
    const uploadId = `up-${this.counter}`;
    this.uploads.set(uploadId, { bucket, key, contentType: options.contentType, parts: new Map() });
    return uploadId;
  }

  async uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: StreamedBody): Promise<string> {
    const upload = this.uploads.get(uploadId);
    if (upload?.bucket !== bucket || upload.key !== key) throw new ProviderError('s3', 'PART 404 NoSuchUpload', { status: 404, retryable: false, code: 'NoSuchUpload' });
    const bytes = await FakeObjectStorage.drain(body);
    upload.parts.set(partNumber, bytes);
    return `"${hexSha256(bytes).slice(0, 32)}"`;
  }

  async completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<void> {
    const upload = this.uploads.get(uploadId);
    if (upload?.bucket !== bucket || upload.key !== key) throw new ProviderError('s3', 'COMPLETE 404 NoSuchUpload', { status: 404, retryable: false, code: 'NoSuchUpload' });
    const chosen = parts.map((part) => {
      const bytes = upload.parts.get(part.partNumber);
      if (!bytes || `"${hexSha256(bytes).slice(0, 32)}"` !== part.etag) throw new ProviderError('s3', 'COMPLETE 400 InvalidPart', { status: 400, retryable: false, code: 'InvalidPart' });
      return bytes;
    });
    // S3 refuses a part under 5 MiB that is not the last.
    if (chosen.slice(0, -1).some((bytes) => bytes.length < 5 * 1024 * 1024)) throw new ProviderError('s3', 'COMPLETE 400 EntityTooSmall', { status: 400, retryable: false, code: 'EntityTooSmall' });
    const total = new Uint8Array(chosen.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const bytes of chosen) {
      total.set(bytes, at);
      at += bytes.length;
    }
    this.uploads.delete(uploadId);
    this.objects.set(FakeObjectStorage.id(bucket, key), { body: total, contentType: upload.contentType });
  }

  async abortMultipartUpload(_bucket: string, _key: string, uploadId: string): Promise<void> {
    this.uploads.delete(uploadId);
  }

  async listMultipartUploads(bucket: string, options: ListUploadsOptions): Promise<ListUploadsResult> {
    const uploads = [...this.uploads.entries()]
      .filter(([, u]) => u.bucket === bucket && (options.prefix === '' || (this.uploadListing === 'exact' ? u.key === options.prefix : u.key.startsWith(options.prefix))))
      .map(([uploadId, u]) => ({ key: u.key, uploadId }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.uploadId < b.uploadId ? -1 : 1));
    return { uploads, next: null };
  }

  /** Keys stored in a bucket under a prefix, sorted. */
  keys(bucket: string, prefix = ''): string[] {
    return [...this.objects.keys()]
      .filter((id) => id.startsWith(`${bucket}/${prefix}`))
      .map((id) => id.slice(bucket.length + 1))
      .sort();
  }
}
