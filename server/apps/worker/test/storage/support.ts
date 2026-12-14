import { randomBytes } from 'node:crypto';
import { mergeMemberUpdate, prepareMemberCreate, storageMemberCodesOf, storageMemberRecordOf } from '@app/config';
import { adminStorageInsert, adminStorageUpdate, createPool, storageConfig, instrumentPool, statementCounter, type Pool } from '@app/db';
import { storagePlaceRole, type StorageType } from '@app/shared';
import {
  DataSealer,
  FakeObjectStorage,
  OutboundGuard,
  IdGenerator,
  ProviderError,
  createKeys,
  createPublicIds,
  ftpPlaceOf,
  photoUploadKey,
  photoVariantKey,
  storageMemberPlaces,
  type GetObjectOptions,
  type KeyBuilder,
  type ListObjectsOptions,
  type ListObjectsResult,
  type ListUploadsOptions,
  type ListUploadsResult,
  type MediaStore,
  type ObjectStorage,
  type PresignGetInput,
  type PresignPutInput,
  type PutObjectOptions,
  type StorageCallOptions,
  type StoredObjectInfo,
  type StreamCallOptions,
  type StreamedBody,
  type UploadedPart,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { loadConfig, type JobContext } from '../../src/index.js';
import type { WorkerServices } from '../../src/services.js';
import { closeSocialQueues } from '../../src/social/jobs.js';
import { StoragePool } from '../../src/storage/pool.js';
import { FakePhotoModerator } from '../../src/photos/moderation.js';
import { migratedDatabase, type TestDatabase } from '../db.js';
import { TEST_REDIS_URL, baseEnv, connect } from '../support.js';

/**
 * The storage pool's test bench: a migrated database, a Valkey prefix, the
 * deployment store (member 0) and every panel member over fake object
 * storages (each can be made slow, broken or never answering), a real
 * `StoragePool` with its lanes, and helpers that write what the API and the
 * app would (members, people, photos, turn-on, holds, bans).
 */

export const ENDPOINT = 'https://store.example.com';

/** A fake store whose calls can fail, hang until aborted, or wait; every call honours its signal. */
export class ControlledStorage implements ObjectStorage {
  readonly inner = new FakeObjectStorage();
  /** A call failing with this code (null: answers). */
  failing: { code: string; status: number } | null = null;
  /** When set, only these operations fail (`put`, `head`, `list`...). */
  failOn: Set<string> | null = null;
  /** Calls never answer (until their signal aborts). */
  blackhole = false;
  /** Every call waits this long first. */
  delayMs = 0;
  /** Calls made, by operation. */
  readonly calls: Record<string, number> = {};
  /** Calls waiting in their delay now, and the most at once (with `delayMs`). */
  active = 0;
  peakActive = 0;
  /** HEAD answers 404 for these keys while they are still there (a store lying about a delete). */
  readonly ghosts = new Set<string>();
  /** Deletes of these keys answer but keep the object (a bucket that keeps versions, a recycle bin). */
  readonly sticky = new Set<string>();
  /**
   * A CDN or proxy in front of the bucket that breaks signed HEADs of image names (`.webp`): `missing` refuses
   * (403, no body) the HEAD of such a key while it is absent, `all` every HEAD of one. Other names answer as usual.
   * `once`: the next HEAD of an image name is refused, then they answer (a momentary refusal, as a rate limit's).
   */
  alterImages: 'missing' | 'all' | 'once' | null = null;
  /**
   * A caching front for image names (`.webp`): a GET of one that the store answers is kept, and every later HEAD or
   * GET of that name is answered from the copy, after the store deleted the key too. Other names pass through.
   */
  cacheImages = false;
  readonly imageCache = new Map<string, Uint8Array>();
  /** A key without ListBucket: the HEAD of a missing key is refused (403, no body) instead of answering 404. */
  headMissingRefused = false;
  /** Deletes answer and keep every object (a bucket with a recycle bin): nothing deleted is ever gone. */
  keepDeleted = false;
  /** A deleted image name (`.webp`) is still found by the first HEAD after its DELETE, then gone (a delete seen late). */
  slowImageDeletes = false;
  /**
   * Replicas that agree late (sites behind a load balancer): a deleted image name (`.webp`) is still found by every
   * later HEAD, and a plain probe (`st-probe/`, not `.webp`) written after such a DELETE is answered but never seen by
   * a read (nor kept).
   */
  lateReplicas = false;
  private imageDeleted = false;
  private readonly lingering = new Map<string, number>();
  /** The headers of the last PUT of each key (`bucket/key`). */
  readonly putHeaders = new Map<string, { contentType: string; cacheControl: string | undefined }>();

  /** The next N calls of an operation fail with a retryable 503 (a store busy for a moment), then they answer. */
  readonly busy = new Map<string, number>();
  /** Runs before every call (a test changing the pool or the clock in the middle of a run). */
  beforeCall: ((op: string) => Promise<void> | void) | null = null;

  private async gate(op: string, signal?: AbortSignal): Promise<void> {
    this.calls[op] = (this.calls[op] ?? 0) + 1;
    if (this.beforeCall) await this.beforeCall(op);
    // What the real client raises: `aborted` whenever the signal it was handed ended (the driver tells its own timeout apart).
    const abort = () => new ProviderError('s3', `${op} unreachable aborted`, { status: 0, retryable: true, code: 'aborted' });
    // A call handed a signal that already ended is refused at once, as a real client does.
    if (signal?.aborted) throw abort();
    if (this.blackhole) {
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) reject(abort());
        signal?.addEventListener('abort', () => reject(abort()), { once: true });
      });
    }
    if (this.delayMs > 0) {
      this.active += 1;
      this.peakActive = Math.max(this.peakActive, this.active);
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, this.delayMs);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(abort());
            },
            { once: true },
          );
        });
      } finally {
        this.active -= 1;
      }
    }
    if (this.failing && (this.failOn === null || this.failOn.has(op))) throw new ProviderError('s3', `${op} ${this.failing.status} ${this.failing.code}`, { status: this.failing.status, retryable: false, code: this.failing.code });
    const busy = this.busy.get(op) ?? 0;
    if (busy > 0) {
      this.busy.set(op, busy - 1);
      throw new ProviderError('s3', `${op} 503 SlowDown`, { status: 503, retryable: true, code: 'SlowDown' });
    }
  }

  presignPut(input: PresignPutInput) {
    return this.inner.presignPut(input);
  }

  presignGet(input: PresignGetInput) {
    return this.inner.presignGet(input);
  }

  async headObject(bucket: string, key: string, options?: StorageCallOptions): Promise<StoredObjectInfo | null> {
    await this.gate('head', options?.signal);
    if (this.alterImages && key.endsWith('.webp') && (this.alterImages !== 'missing' || !this.has(bucket, key))) {
      if (this.alterImages === 'once') this.alterImages = null;
      throw new ProviderError('s3', 'HEAD 403', { status: 403, retryable: false, code: null });
    }
    const cached = this.cacheImages && key.endsWith('.webp') ? this.imageCache.get(`${bucket}/${key}`) : undefined;
    if (cached) return { size: cached.length, contentType: 'image/webp' };
    const late = this.lingering.get(`${bucket}/${key}`);
    if (late !== undefined) {
      if (!this.lateReplicas) this.lingering.delete(`${bucket}/${key}`);
      return { size: late, contentType: 'image/webp' };
    }
    if (this.ghosts.has(`${bucket}/${key}`)) return null;
    if (this.headMissingRefused && !this.has(bucket, key)) throw new ProviderError('s3', 'HEAD 403', { status: 403, retryable: false, code: null });
    return this.inner.headObject(bucket, key);
  }

  async getObject(bucket: string, key: string, options?: GetObjectOptions): Promise<Uint8Array | null> {
    await this.gate('get', options?.signal);
    if (!this.cacheImages || !key.endsWith('.webp')) return this.inner.getObject(bucket, key, options);
    const cached = this.imageCache.get(`${bucket}/${key}`);
    if (cached) return cached;
    const body = await this.inner.getObject(bucket, key, options);
    if (body) this.imageCache.set(`${bucket}/${key}`, body);
    return body;
  }

  async putObject(bucket: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void> {
    await this.gate('put', options.signal);
    this.putHeaders.set(`${bucket}/${key}`, { contentType: options.contentType, cacheControl: options.cacheControl });
    if (this.lateReplicas && this.imageDeleted && key.startsWith('st-probe/') && !key.endsWith('.webp')) return;
    await this.inner.putObject(bucket, key, body, options);
  }

  async deleteObject(bucket: string, key: string, options?: StorageCallOptions): Promise<void> {
    await this.gate('delete', options?.signal);
    if (this.keepDeleted || this.sticky.has(`${bucket}/${key}`)) return;
    const size = (this.slowImageDeletes || this.lateReplicas) && key.endsWith('.webp') ? (await this.inner.headObject(bucket, key))?.size : undefined;
    if (size !== undefined) this.lingering.set(`${bucket}/${key}`, size);
    if (this.lateReplicas && key.endsWith('.webp')) this.imageDeleted = true;
    await this.inner.deleteObject(bucket, key);
  }

  async listObjects(bucket: string, options?: ListObjectsOptions): Promise<ListObjectsResult> {
    await this.gate('list', options?.signal);
    return this.inner.listObjects(bucket, options);
  }

  async getBucketVersioning(bucket: string, options?: StorageCallOptions) {
    await this.gate('bucket', options?.signal);
    return this.inner.getBucketVersioning(bucket);
  }

  async getObjectLockConfiguration(bucket: string, options?: StorageCallOptions) {
    await this.gate('bucket', options?.signal);
    return this.inner.getObjectLockConfiguration(bucket);
  }

  /** The streamed bodies' chunk sizes, the largest seen (a backup file is never read whole). */
  largestChunk = 0;
  /** Parts sent, by upload id and part number, with their sizes. */
  readonly partSizes: number[] = [];
  /** Multipart uploads aborted. */
  aborted = 0;

  /** A streamed body read through, as the store reads it: its chunk sizes noted. */
  private watched(body: StreamedBody): StreamedBody {
    const open = body.open.bind(body);
    const noteChunk = (length: number): void => {
      this.largestChunk = Math.max(this.largestChunk, length);
    };
    return {
      size: body.size,
      sha256: body.sha256,
      open: () =>
        (async function* () {
          for await (const chunk of open()) {
            noteChunk(chunk.length);
            yield chunk;
          }
        })(),
    };
  }

  async putObjectStream(bucket: string, key: string, body: StreamedBody, options: PutObjectOptions & StreamCallOptions): Promise<void> {
    await this.gate('put', options.signal);
    this.putHeaders.set(`${bucket}/${key}`, { contentType: options.contentType, cacheControl: options.cacheControl });
    await this.inner.putObjectStream(bucket, key, this.watched(body), options);
  }

  async createMultipartUpload(bucket: string, key: string, options: PutObjectOptions): Promise<string> {
    await this.gate('multipart', options.signal);
    return this.inner.createMultipartUpload(bucket, key, options);
  }

  async uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: StreamedBody, options?: StreamCallOptions): Promise<string> {
    await this.gate('part', options?.signal);
    this.partSizes.push(body.size);
    return this.inner.uploadPart(bucket, key, uploadId, partNumber, this.watched(body));
  }

  async completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: readonly UploadedPart[], options?: StorageCallOptions): Promise<void> {
    await this.gate('complete', options?.signal);
    await this.inner.completeMultipartUpload(bucket, key, uploadId, parts);
  }

  async abortMultipartUpload(bucket: string, key: string, uploadId: string, options?: StorageCallOptions): Promise<void> {
    this.aborted += 1;
    await this.gate('abort', options?.signal);
    await this.inner.abortMultipartUpload(bucket, key, uploadId);
  }

  async listMultipartUploads(bucket: string, options: ListUploadsOptions): Promise<ListUploadsResult> {
    await this.gate('uploads', options.signal);
    return this.inner.listMultipartUploads(bucket, options);
  }

  keys(bucket: string, prefix = ''): string[] {
    return this.inner.keys(bucket, prefix);
  }

  has(bucket: string, key: string): boolean {
    return this.inner.objects.has(`${bucket}/${key}`);
  }
}

export type FakeJob<T> = Job<T> & { delayedUntil?: number };

export function fakeJob<T>(name: string, data: T, options: { attempts?: number; attemptsMade?: number; timestamp?: number } = {}): FakeJob<T> {
  const job = {
    name,
    data,
    id: `${name}.test.${randomBytes(3).toString('hex')}`,
    opts: { attempts: options.attempts ?? 1 },
    attemptsMade: options.attemptsMade ?? 0,
    timestamp: options.timestamp ?? Date.now(),
    async updateData(next: T) {
      job.data = next;
    },
    async moveToDelayed(timestamp: number) {
      job.delayedUntil = timestamp;
    },
  } as unknown as FakeJob<T>;
  return job;
}

export interface Bench {
  db: TestDatabase;
  pg: Pool;
  redis: Redis;
  keys: KeyBuilder;
  prefix: string;
  ids: IdGenerator;
  sealer: DataSealer;
  /** member 0's store (`uploads` and `media` buckets). */
  primary: ControlledStorage;
  media: MediaStore;
  /** Panel members' stores by id. */
  stores: Map<number, ControlledStorage>;
  /** Panel members reached through a given client instead (a real store with session credentials). */
  injected: Map<number, ObjectStorage>;
  /** Ports of the scripted FTP servers the outbound guard admits (at 127.0.0.1, as `ftp.example.com`). */
  ftpPorts: Set<number>;
  pool: StoragePool;
  services: WorkerServices;
  context: JobContext;
  /** Another worker process's pool over the same database, Valkey and stores (its own lanes holder and shutdown signal; it never replaces the bench's view). */
  sibling(processId: string): StoragePool;
  close(): Promise<void>;
}

const PRIVATE = 'uploads';
const MEDIA = 'media';

/** A step of the bench's close that has not ended this soon is left behind (the database and the keys still go). */
export const CLOSE_STEP_MS = 20_000;

/** `work`, or a rejection naming `what` once `ms` pass without an answer. */
async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not end within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function bench(
  options: {
    concurrency?: number;
    repairCap?: number;
    ftpVerifyCa?: readonly string[];
    /** Real stores on this machine (the storage integration suite): addresses and ports the guard also admits, `localhost` resolved, http allowed. */
    local?: { admit: (address: string, port: number) => boolean } | undefined;
    /** The jobs' and the pool's logger (silent by default). */
    log?: pino.Logger;
    /** How long each step of `close()` may take ({@link CLOSE_STEP_MS} by default). */
    closeStepMs?: number;
  } = {},
): Promise<Bench> {
  const db = await migratedDatabase();
  const pg = instrumentPool(createPool({ connectionString: db.url, applicationName: 'worker-storage-test', max: 6 }), statementCounter);
  const redis = connect();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const ids = new IdGenerator({ redis, keyPrefix: prefix });
  await ids.start();
  const providerKey = randomBytes(32);
  const providerKeys = JSON.stringify({ '1': providerKey.toString('base64url') });
  const env = baseEnv();
  const config = loadConfig({
    ...env,
    DATABASE_URL: db.url,
    REDIS_URL: TEST_REDIS_URL ?? '',
    REDIS_KEY_PREFIX: prefix,
    WORKER_ID: 'storage-test',
    PROVIDER_KEYS: providerKeys,
    STORAGE_CONCURRENCY: String(options.concurrency ?? 8),
    S3_ENDPOINT: 'https://primary.example.com',
    S3_INTERNAL_ENDPOINT: 'http://minio:9000',
    S3_REGION: 'us-east-1',
    S3_BUCKET_PRIVATE: PRIVATE,
    S3_BUCKET_MEDIA: MEDIA,
    S3_ACCESS_KEY_ID: 'test-key-id',
    S3_SECRET_ACCESS_KEY: 'test-secret',
  });
  const sealer = new DataSealer(new Map([[1, providerKey]]), 1);
  const primary = new ControlledStorage();
  const media: MediaStore = { storage: primary, privateBucket: PRIVATE, mediaBucket: MEDIA, urls: null };
  const stores = new Map<number, ControlledStorage>();
  const injected = new Map<number, ObjectStorage>();
  const ftpPorts = new Set<number>();
  const services: WorkerServices = {
    pg,
    cache: redis,
    ids,
    keys,
    publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
    realtime: null,
    media,
    photoModerator: new FakePhotoModerator({ autoApprove: true }),
    storagePool: null,
  };
  const log = options.log ?? pino({ level: 'silent' });
  const poolOptions: ConstructorParameters<typeof StoragePool>[0] = {
    pg,
    redis,
    keys,
    log,
    processId: 'storage-test',
    flags: options.repairCap ? { ...config.storagePool, repairCap: options.repairCap } : config.storagePool,
    media,
    env: config.storage!,
    sealer,
    // Names under example.com (and ArvanCloud's derived S3 addresses) resolve to one private test address that the
    // test rule admits; nothing is dialled. The scripted FTP servers answer as ftp.example.com on 127.0.0.1, at their
    // own ports only.
    guard: new OutboundGuard({
      lookup: async (host) => {
        if (host === FTP_HOST || (options.local && host === 'localhost')) return [{ address: '127.0.0.1', family: 4 }];
        if (!host.endsWith('.example.com') && !host.endsWith('.arvanstorage.ir')) throw new Error('no such name');
        return [{ address: '10.77.0.7', family: 4 }];
      },
      rule: (address, port) => address === '10.77.0.7' || (address === '127.0.0.1' && ftpPorts.has(port)) || options.local?.admit(address, port) === true,
      allowInsecure: options.local !== undefined,
    }),
    objectStorageFor: (id) => stores.get(id) ?? injected.get(id),
    ftpVerifyCa: options.ftpVerifyCa,
  };
  const pool = new StoragePool({
    ...poolOptions,
    onView: (view) => {
      services.storagePool = view;
    },
  });
  services.storage = pool;
  const context: JobContext = { config, redis, log, services, token: 'test-token' };
  return {
    db,
    pg,
    redis,
    keys,
    prefix,
    ids,
    sealer,
    primary,
    media,
    stores,
    injected,
    ftpPorts,
    pool,
    services,
    context,
    sibling: (processId) => new StoragePool({ ...poolOptions, processId }),
    async close() {
      // Every step is tried whatever an earlier one did (a rejection, or no answer within its limit, is kept and
      // raised at the end), and the keys and the database go in any case: a `t_wk_*` database left behind is
      // removed by nobody.
      const failures: unknown[] = [];
      const attempt = async (what: string, step: () => Promise<unknown>): Promise<void> => {
        try {
          await within(step(), options.closeStepMs ?? CLOSE_STEP_MS, what);
        } catch (error) {
          failures.push(error);
        }
      };
      try {
        await attempt('ids.stop', () => ids.stop());
        await attempt('pool.close', () => pool.close());
        await attempt('closeSocialQueues', () => closeSocialQueues(redis));
        await attempt('pg.end', () => pg.end());
      } finally {
        await attempt('key cleanup', async () => {
          const left = await redis.keys(`${prefix}*`);
          if (left.length > 0) await redis.del(...left);
        });
        await attempt('redis.quit', () => redis.quit().catch((error: unknown) => {
          redis.disconnect();
          throw error;
        }));
        await db.drop();
      }
      if (failures.length > 0) throw failures[0];
    },
  };
}

/**
 * A panel member written as the API writes it (off), over its own fake store; with `real`, reached at its endpoint
 * through the outbound guard (the storage integration suite).
 */
export async function addMember(
  b: Bench,
  input: {
    type?: Exclude<StorageType, 'ftp'>;
    name?: string;
    encrypt?: boolean;
    copies?: 'all' | 'largest';
    endpoint?: string;
    buckets?: [string, string];
    concurrency?: number;
    timeoutMs?: number;
    secrets?: { accessKeyId: string; secretAccessKey: string };
    real?: boolean;
  },
): Promise<{ id: number; store: ControlledStorage }> {
  const { rows } = await b.db.admin.query<{ next: number }>(`SELECT coalesce(max(id), 0) + 1 AS next FROM storage_members`);
  const id = rows[0]!.next;
  const type = input.type ?? 'minio';
  const [privateBucket, mediaBucket] = input.buckets ?? [`priv${id}`, `med${id}`];
  const location =
    type === 'arvan'
      ? { region: 'ir-central1', privateBucket, mediaBucket, ...(input.endpoint ? { endpoint: input.endpoint } : {}), ...(input.copies ? { copies: input.copies } : {}) }
      : { endpoint: input.endpoint ?? ENDPOINT, region: 'us-east-1', privateBucket, mediaBucket, ...(input.encrypt !== undefined ? { encrypt: input.encrypt } : {}), ...(input.copies ? { copies: input.copies } : {}) };
  const prepared = prepareMemberCreate(
    id,
    {
      type,
      name: input.name ?? `store ${id}`,
      location,
      settings: { concurrency: input.concurrency ?? 2, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) },
      secrets: input.secrets ?? { accessKeyId: `key-${id}`, secretAccessKey: `secret-${id}` },
    },
    b.sealer,
  );
  const codes = storageMemberCodesOf({ type, status: 'off', copies: prepared.copies });
  const places = storageMemberPlaces(type, prepared.location as never, { allowInsecure: b.pool.guard.allowInsecure }).map((p) => ({ hash: p.hash, role: storagePlaceRole.code(p.role) }));
  await adminStorageInsert(b.db.admin, {
    id,
    kind: codes.kind,
    preset: codes.preset,
    copies: codes.copies,
    name: prepared.name,
    location: prepared.location,
    encrypt: prepared.encrypt,
    settings: prepared.settings,
    fingerprints: prepared.fingerprints as unknown as Record<string, unknown>,
    secrets: prepared.secrets,
    dataKey: prepared.dataKey,
    places,
    adminId: null,
  });
  const store = new ControlledStorage();
  if (!input.real) b.stores.set(id, store);
  return { id, store };
}

export const FTP_HOST = 'ftp.example.com';

export interface FtpMemberInput {
  port: number;
  folder?: string;
  name?: string;
  username?: string;
  password?: string;
  encrypt?: boolean;
  copies?: 'all' | 'largest';
  settings?: Record<string, unknown>;
}

/** An FTP member written as the API writes it (off), at a scripted server's port. */
export async function addFtpMember(b: Bench, input: FtpMemberInput): Promise<{ id: number }> {
  const { rows } = await b.db.admin.query<{ next: number }>(`SELECT coalesce(max(id), 0) + 1 AS next FROM storage_members`);
  const id = rows[0]!.next;
  const folder = input.folder ?? `/backup${id}`;
  const location = { host: FTP_HOST, port: input.port, folder, ...(input.encrypt !== undefined ? { encrypt: input.encrypt } : {}), ...(input.copies ? { copies: input.copies } : {}) };
  const prepared = prepareMemberCreate(
    id,
    { type: 'ftp', name: input.name ?? `ftp ${id}`, location, settings: { concurrency: 2, maxCps: 100, ...(input.settings ?? {}) }, secrets: { username: input.username ?? 'mirror', password: input.password ?? 'mirror-pass' } },
    b.sealer,
    { canon: ftpPlaceOf(FTP_HOST, input.port, folder) },
  );
  const codes = storageMemberCodesOf({ type: 'ftp', status: 'off', copies: prepared.copies });
  const places = storageMemberPlaces('ftp', prepared.location as never, { allowInsecure: false }).map((p) => ({ hash: p.hash, role: storagePlaceRole.code(p.role) }));
  await adminStorageInsert(b.db.admin, {
    id,
    kind: codes.kind,
    preset: codes.preset,
    copies: codes.copies,
    name: prepared.name,
    location: prepared.location,
    encrypt: prepared.encrypt,
    settings: prepared.settings,
    fingerprints: prepared.fingerprints as unknown as Record<string, unknown>,
    secrets: prepared.secrets,
    dataKey: prepared.dataKey,
    places,
    adminId: null,
  });
  return { id };
}

/** An edit of a member's secrets or settings as the API saves it (the member then needs a Test). */
export async function editMember(b: Bench, id: number, body: { settings?: Record<string, unknown>; secrets?: Record<string, string> }): Promise<void> {
  const row = (await storageConfig(b.db.admin)).members.find((m) => m.id === id)!;
  const merged = mergeMemberUpdate(storageMemberRecordOf(row), body, b.sealer);
  await adminStorageUpdate(b.db.admin, {
    id,
    name: merged.name,
    settings: merged.settings,
    secrets: merged.secrets,
    fingerprints: merged.fingerprints as unknown as Record<string, unknown>,
    adminId: null,
  });
}

/** Turns a member on as the API does (status on, ever on, copies until cleared, the rev recorded). */
export async function turnOn(b: Bench, memberId: number): Promise<void> {
  await b.db.admin.query(
    `WITH p AS (UPDATE storage_pool SET rev = rev + 1 WHERE id = 1 RETURNING rev)
     UPDATE storage_members SET status = 2, ever_on = true, copies_until = NULL WHERE id = $1`,
    [memberId],
  );
  await b.db.admin.query(`UPDATE storage_member_state SET on_rev = (SELECT rev FROM storage_pool WHERE id = 1) WHERE member_id = $1`, [memberId]);
}

/** Turns a member off (copies stop two minutes from now; with `now`, at once). */
export async function turnOff(b: Bench, memberId: number, options: { now?: boolean } = {}): Promise<void> {
  await b.db.admin.query(
    `UPDATE storage_members SET status = 1, copies_until = now() + ${options.now ? "interval '0'" : "interval '2 minutes'"} WHERE id = $1`,
    [memberId],
  );
  await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
}

/** Every process applied the pool's rev (the walk's readiness asks `prov:applied`). */
export async function applied(b: Bench): Promise<void> {
  const { rows } = await b.db.admin.query<{ rev: string }>(`SELECT rev FROM storage_pool WHERE id = 1`);
  await b.redis.hset(b.keys.providersApplied(), 'worker:storage-test', JSON.stringify({ atMs: Date.now(), storage: { rev: Number(rows[0]!.rev) } }));
}

export async function person(b: Bench, status = 3): Promise<string> {
  const id = b.ids.nextId();
  await b.db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, $2, DATE '1994-05-17', 2, 'IR', 30)`, [id, status]);
  await b.db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Sam')`, [id]);
  return id;
}

let positions = 0;

/** A processed photo: its row and its three variants on the primary (the upload is gone). */
export async function photo(b: Bench, userId: string, options: { status?: number; flags?: number; variants?: boolean; ageMs?: number } = {}): Promise<string> {
  const fresh = b.ids.nextId();
  const photoId = options.ageMs ? (BigInt(fresh) - (BigInt(options.ageMs) << 22n)).toString() : fresh;
  const variants = options.variants ?? true;
  positions += 1;
  await b.db.admin.query(
    `INSERT INTO photos (id, user_id, position, status, width, height, mod_flags) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [photoId, userId, positions % 6, options.status ?? 3, variants ? 1080 : null, variants ? 1350 : null, options.flags ?? 0],
  );
  if (variants) {
    for (const size of [320, 640, 1080] as const) await b.primary.inner.putObject(MEDIA, photoVariantKey(photoId, 1, size), Buffer.from(`v1-${size}-${photoId}`), { contentType: 'image/webp' });
  }
  await b.primary.inner.putObject(PRIVATE, photoUploadKey(photoId), Buffer.from(`upload-${photoId}`), { contentType: 'image/jpeg' });
  return photoId;
}

/** Makes every target of a member (or all) due now. */
export async function due(b: Bench, memberId?: number): Promise<void> {
  await b.db.admin.query(`UPDATE storage_delete_targets SET not_before = now() - interval '1 second'${memberId === undefined ? '' : ' WHERE member_id = $1'}`, memberId === undefined ? [] : [memberId]);
}

export async function targets(b: Bench, photoId: string): Promise<number[]> {
  const { rows } = await b.db.admin.query<{ member_id: number }>(`SELECT member_id FROM storage_delete_targets WHERE photo_id = $1 ORDER BY member_id`, [photoId]);
  return rows.map((r) => r.member_id);
}

export async function head(b: Bench, photoId: string): Promise<{ kind: number; sha256: Record<string, string> | null } | null> {
  const { rows } = await b.db.admin.query<{ kind: number; sha256: Record<string, string> | null }>(`SELECT kind, sha256 FROM storage_deletes WHERE photo_id = $1`, [photoId]);
  return rows[0] ?? null;
}

export async function stateOf(b: Bench, memberId: number): Promise<Record<string, unknown>> {
  const { rows } = await b.db.admin.query(`SELECT * FROM storage_member_state WHERE member_id = $1`, [memberId]);
  return rows[0] as Record<string, unknown>;
}

/** The jobs waiting or delayed in a storage queue (name, id, data). */
export async function queued(b: Bench, queue: 'storage' | 'storage-ctl'): Promise<{ name: string; id: string; data: Record<string, unknown>; delayMs: number }[]> {
  const q = new Queue(queue, { connection: b.redis, prefix: b.context.config.queuePrefix });
  try {
    const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized'], 0, 1000);
    return jobs.map((j) => ({ name: j.name, id: j.id ?? '', data: j.data as Record<string, unknown>, delayMs: j.opts.delay ?? 0 }));
  } finally {
    await q.close();
  }
}

/** Empties both storage queues (a test starts from none). */
export async function drainQueues(b: Bench): Promise<void> {
  for (const name of ['storage', 'storage-ctl']) {
    const q = new Queue(name, { connection: b.redis, prefix: b.context.config.queuePrefix });
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
}

/** A rejection by a human (photo_decide, as the moderation route calls it). */
export async function reject(b: Bench, photoId: string, reason = 7): Promise<void> {
  await b.db.admin.query(`SELECT photo_decide($1::bigint, NULL, false, $2::smallint, id_next(), 'r', NULL)`, [photoId, reason]);
}

export async function approve(b: Bench, photoId: string): Promise<void> {
  await b.db.admin.query(`SELECT photo_decide($1::bigint, NULL, true, NULL, id_next(), NULL, NULL)`, [photoId]);
}

/** A legal hold on a person (returns its id). */
export async function hold(b: Bench, userId: string): Promise<string> {
  const id = b.ids.nextId();
  await b.db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [id, userId]);
  return id;
}

export async function release(b: Bench, holdId: string): Promise<void> {
  await b.db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [holdId]);
}

/** An account's status moved (the users trigger writes the ledger or a re-copy request). */
export async function setStatus(b: Bench, userId: string, status: number): Promise<void> {
  if (status === 8) {
    // A purge's tombstone: deleted, the personal columns cleared.
    await b.db.admin.query(`UPDATE users SET status = 8, deleted_at = coalesce(deleted_at, now()), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [userId]);
    return;
  }
  await b.db.admin.query(`UPDATE users SET status = $2::smallint, deleted_at = CASE WHEN $2::smallint = 7 THEN coalesce(deleted_at, now()) ELSE NULL END WHERE id = $1`, [userId, status]);
}

/** Runs a member's Test as the panel's button does (a passing one records its settings version and mark). */
export async function runTest(b: Bench, memberId: number): Promise<{ ok?: boolean; steps?: { step: string; ok: boolean; code?: string }[] }> {
  const { testJob } = await import('../../src/storage/test.js');
  return testJob(fakeJob('test', { memberId, requestedAtMs: Date.now() }), b.context);
}

/** A mirror that passed its Test and is on (the pool's view read again). */
export async function mirror(b: Bench, input: Parameters<typeof addMember>[1] = {}): Promise<{ id: number; store: ControlledStorage }> {
  const added = await addMember(b, input);
  await b.pool.refresh(true);
  const test = await runTest(b, added.id);
  if (!test.ok) throw new Error(`the Test failed: ${JSON.stringify(test.steps)}`);
  await turnOn(b, added.id);
  await b.pool.refresh(true);
  return added;
}

/** Runs a member's delete chain once (its targets made due first). */
export async function deletes(b: Bench, memberId: number, options: { weekly?: boolean; makeDue?: boolean } = {}) {
  const { deleteJob } = await import('../../src/storage/deletes.js');
  if (options.makeDue !== false) await due(b, memberId);
  return deleteJob(fakeJob('delete', { memberId, ...(options.weekly ? { weekly: true } : {}) }), b.context);
}

/** Copies one photo version to a member through its copy job. */
export async function copy(b: Bench, memberId: number, photoId: string, options: { attempts?: number; attemptsMade?: number } = {}) {
  const { copyJob } = await import('../../src/storage/copy.js');
  return copyJob(fakeJob('copy', { memberId, photoId, blobVer: 1, origin: 'p' }, options), b.context);
}
