import type { StorageType, StoredStorageLocation } from '../../api/adminStorage.js';
import { ProviderError } from '../clients/http.js';
import { S3Storage, S3_LIMITS, type ObjectStorage } from '../clients/s3.js';
import type { BreakerOutcome } from './breaker.js';
import { callSignal, STORAGE_DEADLINES } from './deadline.js';
import type {
  BucketReadOutcome,
  StorageBucket,
  StorageBucketState,
  StorageCallContext,
  StorageDriver,
  StorageListPage,
  StorageMarks,
} from './driver.js';
import { assertOurs, parseMarkKey } from './grammar.js';
import { checkStorageEndpoint } from './location.js';
import type { OutboundGuard } from './outbound.js';
import { s3EndpointOf } from './presets.js';

/**
 * The S3 driver of a pool member: the SigV4 client over the outbound guard's
 * fetch (panel members) or the deployment's own client (member 0), with a
 * rate token before every call, every outcome reported to the member's lane
 * (breaker, slow-member share, the Test's rate codes), errors classed by
 * their code, and the key grammar checked before every delete.
 */

export type StorageErrorClass =
  | 'auth'
  | 'rate_or_auth'
  | 'bucket_missing'
  | 'clock_skew'
  | 'throttle'
  | 'connection'
  | 'redirect_refused'
  | 'too_large'
  | 'aborted'
  | 'other';

const CONNECTION_CODES = new Set(['timeout', 'dns', 'refused', 'reset', 'tls', 'connection', 'address_refused', 'insecure_transport']);

/**
 * The class of a failed S3 call, from its code (never its body): AccessDenied, InvalidAccessKeyId and
 * SignatureDoesNotMatch are `auth`, except AccessDenied at ArvanCloud, which also answers its rate limit with it
 * (`rate_or_auth`); NoSuchBucket is `bucket_missing`; RequestTimeTooSkewed `clock_skew`; SlowDown, 429 and 503
 * `throttle`; a call that got no answer `connection` (or `aborted` when the run's own signal ended it).
 */
export function classifyS3Error(type: StorageType, error: unknown): { cls: StorageErrorClass; code: string | null; status: number } {
  if (!(error instanceof ProviderError)) return { cls: 'other', code: null, status: 0 };
  const { code, status } = error;
  if (code === 'aborted') return { cls: 'aborted', code, status };
  if (code === 'redirect_refused') return { cls: 'redirect_refused', code, status };
  if (code === 'too_large') return { cls: 'too_large', code, status };
  if (code !== null && CONNECTION_CODES.has(code)) return { cls: 'connection', code, status };
  if (code === 'AccessDenied' || (status === 403 && code === null)) return { cls: type === 'arvan' ? 'rate_or_auth' : 'auth', code: code ?? 'AccessDenied', status };
  if (code === 'InvalidAccessKeyId' || code === 'SignatureDoesNotMatch') return { cls: 'auth', code, status };
  if (code === 'NoSuchBucket') return { cls: 'bucket_missing', code, status };
  if (code === 'RequestTimeTooSkewed') return { cls: 'clock_skew', code, status };
  if (code === 'SlowDown' || status === 429 || status === 503) return { cls: 'throttle', code: code ?? String(status), status };
  return { cls: 'other', code, status };
}

/** What the breaker hears of a call (nothing for a run's own abort). */
export function breakerOutcomeOf(cls: StorageErrorClass | 'ok'): BreakerOutcome | null {
  switch (cls) {
    case 'ok':
      return 'ok';
    case 'connection':
    case 'redirect_refused':
      return 'connection';
    case 'auth':
      return 'auth';
    case 'rate_or_auth':
      return 'rate_or_auth';
    case 'bucket_missing':
      return 'bucket_missing';
    case 'throttle':
      return 'throttle';
    case 'aborted':
      return null;
    case 'clock_skew':
    case 'too_large':
    case 'other':
      return 'other';
  }
}

/**
 * The client reports `aborted` whenever the signal it was handed ended, and that signal carries the call's own
 * timeout too: a call that the member never answered within its timeout, while the run went on, is a `timeout`
 * (connection class, heard by the breaker and the health record), never the run's own abort.
 */
function ownTimeout(error: unknown, ended: AbortSignal, runSignal: AbortSignal | undefined): unknown {
  if (!(error instanceof ProviderError) || error.code !== 'aborted' || !ended.aborted || runSignal?.aborted) return error;
  const label = error.message.replace(/^s3: /, '').replace(/ unreachable aborted$| aborted$/, '');
  return new ProviderError(error.provider, `${label} unreachable timeout`, { status: error.status, retryable: true, code: 'timeout' });
}

export type StorageCallOp = 'head' | 'get' | 'put' | 'delete' | 'list' | 'bucket';

export interface StorageCallOutcome {
  memberId: number;
  op: StorageCallOp;
  ms: number;
  cls: StorageErrorClass | 'ok';
  code: string | null;
  status: number;
}

/** What surrounds every provider call of a member: a rate token before, the outcome after. */
export interface StorageDriverLane {
  beforeCall(memberId: number, signal: AbortSignal | undefined): Promise<void>;
  afterCall(outcome: StorageCallOutcome): Promise<void> | void;
}

export interface S3MemberDriverOptions {
  memberId: number;
  type: StorageType;
  storage: ObjectStorage;
  buckets: { private: string; media: string };
  /** Only the primary's `u/<id>` uploads are ours to delete. */
  primary: boolean;
  /** The member's own mark key (`st-id/<deployment>.<mark>`): the only mark it may delete. */
  ownMark: string | null;
  /** Each call's own timeout, combined with the run's signal. */
  timeoutMs: number;
  lane?: StorageDriverLane | undefined;
  onClose?: (() => Promise<void>) | undefined;
}

export class S3MemberDriver implements StorageDriver {
  readonly kind = 's3' as const;
  readonly buckets: readonly StorageBucket[] = ['private', 'media'];
  readonly memberId: number;
  private readonly options: S3MemberDriverOptions;

  constructor(options: S3MemberDriverOptions) {
    this.memberId = options.memberId;
    this.options = options;
  }

  private bucketName(bucket: StorageBucket): string {
    if (bucket === 'private') return this.options.buckets.private;
    if (bucket === 'media') return this.options.buckets.media;
    throw new TypeError('an S3 member has no folder');
  }

  private async call<T>(op: StorageCallOp, ctx: StorageCallContext | undefined, fn: (signal: AbortSignal) => Promise<T>, classify = (error: unknown) => classifyS3Error(this.options.type, error)): Promise<T> {
    await this.options.lane?.beforeCall(this.memberId, ctx?.signal);
    // The call's own timeout starts once its rate token is taken.
    const signal = callSignal(ctx?.signal, this.options.timeoutMs);
    const started = performance.now();
    const report = async (outcome: Omit<StorageCallOutcome, 'memberId' | 'op' | 'ms'>) => {
      try {
        await this.options.lane?.afterCall({ memberId: this.memberId, op, ms: performance.now() - started, ...outcome });
      } catch {
        // A lane that cannot record (Valkey away) never turns a provider's answer into another one.
      }
    };
    try {
      const value = await fn(signal);
      await report({ cls: 'ok', code: null, status: 200 });
      return value;
    } catch (caught) {
      const error = ownTimeout(caught, signal, ctx?.signal);
      await report(classify(error));
      throw error;
    }
  }

  async head(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<{ size: number } | null> {
    const info = await this.call('head', ctx, (signal) => this.options.storage.headObject(this.bucketName(bucket), name, { signal }));
    return info ? { size: info.size } : null;
  }

  async get(bucket: StorageBucket, name: string, options: StorageCallContext & { maxBytes: number }): Promise<Uint8Array | null> {
    return this.call('get', options, (signal) => this.options.storage.getObject(this.bucketName(bucket), name, { maxBytes: options.maxBytes, signal }));
  }

  async put(bucket: StorageBucket, name: string, body: Uint8Array, options: StorageCallContext & { contentType: string; cacheControl?: string | undefined }): Promise<void> {
    await this.call('put', options, (signal) =>
      this.options.storage.putObject(this.bucketName(bucket), name, body, { contentType: options.contentType, cacheControl: options.cacheControl, signal }),
    );
  }

  async delete(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<void> {
    assertOurs({ kind: 's3', primary: this.options.primary, ownMark: this.options.ownMark }, name);
    await this.call('delete', ctx, (signal) => this.options.storage.deleteObject(this.bucketName(bucket), name, { signal }));
  }

  async list(bucket: StorageBucket, prefix: string, cursor: string | null, ctx?: StorageCallContext): Promise<StorageListPage> {
    const page = await this.call('list', ctx, (signal) =>
      this.options.storage.listObjects(this.bucketName(bucket), { prefix, ...(cursor ? { startAfter: cursor } : {}), maxKeys: S3_LIMITS.maxKeys, signal }),
    );
    const last = page.items[page.items.length - 1]?.key ?? null;
    return { items: page.items.map((item) => ({ name: item.key, size: item.size })), next: page.truncated ? last : null, complete: true };
  }

  async marks(ctx?: StorageCallContext): Promise<StorageMarks> {
    const out: StorageMarks = { marks: [], others: 0 };
    for (const bucket of this.buckets) {
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const listed: StorageListPage = await this.list(bucket, 'st-id/', cursor, ctx);
        for (const item of listed.items) {
          const mark = parseMarkKey(item.name);
          if (mark) out.marks.push({ bucket, ...mark });
          else out.others += 1;
        }
        cursor = listed.next;
        if (cursor === null) break;
      }
    }
    return out;
  }

  async bucketStates(ctx?: StorageCallContext): Promise<StorageBucketState[]> {
    // AccessDenied on these two reads means the key lacks the two bucket-level read actions: a verdict, never `auth`.
    const classify = (error: unknown) => {
      const c = classifyS3Error(this.options.type, error);
      return c.cls === 'auth' || c.cls === 'rate_or_auth' ? { ...c, cls: 'other' as const } : c;
    };
    const read = async <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<BucketReadOutcome<T>> => {
      try {
        return { ok: true, value: await this.call('bucket', ctx, fn, classify) };
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, status: error.status, code: error.code };
        throw error;
      }
    };
    const states: StorageBucketState[] = [];
    for (const bucket of this.buckets) {
      const name = this.bucketName(bucket);
      states.push({
        bucket,
        versioning: await read((signal) => this.options.storage.getBucketVersioning(name, { signal })),
        objectLock: await read((signal) => this.options.storage.getObjectLockConfiguration(name, { signal })),
      });
    }
    return states;
  }

  async close(): Promise<void> {
    await this.options.onClose?.();
  }
}

/**
 * The driver of a panel S3 member: endpoint and region from its preset, https unless the deployment allows otherwise,
 * every connection through the outbound guard (no redirect, checked socket), the member's own timeout.
 */
export function createS3MemberDriver(input: {
  memberId: number;
  type: Exclude<StorageType, 'ftp'>;
  location: StoredStorageLocation<Exclude<StorageType, 'ftp'>>;
  settings: { pathStyle: boolean; timeoutMs: number; signingRegion?: string | null | undefined };
  secrets: { accessKeyId: string; secretAccessKey: string };
  guard: OutboundGuard;
  ownMark: string | null;
  lane?: StorageDriverLane | undefined;
}): S3MemberDriver {
  const { endpoint, region } = s3EndpointOf(input.type, input.location, input.settings.signingRegion ?? null);
  const url = checkStorageEndpoint(endpoint, { allowInsecure: input.guard.allowInsecure });
  const fetch = input.guard.fetch({ timeoutMs: STORAGE_DEADLINES.connectMs });
  const storage = new S3Storage({
    endpoint: url.toString(),
    region,
    credentials: { accessKeyId: input.secrets.accessKeyId, secretAccessKey: input.secrets.secretAccessKey },
    pathStyle: input.settings.pathStyle,
    fetch,
    timeoutMs: input.settings.timeoutMs,
  });
  const location = input.location as StoredStorageLocation<'minio'>;
  return new S3MemberDriver({
    memberId: input.memberId,
    type: input.type,
    storage,
    buckets: { private: location.privateBucket, media: location.mediaBucket },
    primary: false,
    ownMark: input.ownMark,
    timeoutMs: input.settings.timeoutMs,
    lane: input.lane,
    onClose: () => fetch.close(),
  });
}

/**
 * The lane every pool driver's calls go through: a rate token before each call (the member's own rate), and after it
 * the duration to the process's slow-member share, the outcome to the member's breaker (nothing for a run's own
 * abort), and the outcome to `onOutcome` (the Test collects the codes of any 403 or 429 it met).
 */
export function storageDriverLane(input: {
  rate: { take(memberId: number, rate: number, signal?: AbortSignal): Promise<void> };
  /** Requests (S3) or commands (FTP) per second for this member. */
  rps: number;
  breaker?: { report(memberId: number, outcome: BreakerOutcome, code: string | null): Promise<unknown> } | undefined;
  slowShare?: { record(memberId: number, ms: number): void } | undefined;
  onOutcome?: ((outcome: StorageCallOutcome) => void) | undefined;
}): StorageDriverLane {
  return {
    beforeCall: (memberId, signal) => input.rate.take(memberId, input.rps, signal),
    async afterCall(outcome) {
      input.slowShare?.record(outcome.memberId, outcome.ms);
      input.onOutcome?.(outcome);
      const breakerOutcome = breakerOutcomeOf(outcome.cls);
      if (breakerOutcome !== null && input.breaker) await input.breaker.report(outcome.memberId, breakerOutcome, outcome.code);
    },
  };
}
