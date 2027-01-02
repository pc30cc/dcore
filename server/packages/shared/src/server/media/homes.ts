import type { Redis } from 'ioredis';
import type { MediaCdnSettings } from '../../api/mediaCdn.js';
import { bunnyHost, mediaHomeJobSchema, mediaHomeLocationSchemas, mediaHomeSecretSchemas, type MediaHomeJob, type MediaHomeLocation, type MediaHomeSecrets, type MediaHomeSettings, type MediaHomeVendor, type MediaRemoteVendor, type MediaS3Vendor } from '../../api/mediaHomes.js';
import { ProviderError, withoutEndSlashes, type Fetch } from '../clients/http.js';
import { S3Storage, type ListObjectsOptions, type ListObjectsResult, type ObjectStorage, type PresignGetInput, type PresignPutInput, type PutObjectOptions, type GetObjectOptions, type StorageCallOptions } from '../clients/s3.js';
import type { KeyBuilder } from '../kv/keys.js';
import { arvanEndpoint, r2Endpoint } from '../storage/presets.js';
import { BunnyStorage } from './bunnyStorage.js';
import { CdnUrlSigner } from './cdn.js';
import type { CdnPurge } from './purge.js';

/**
 * The apps' files across the stores set up in the panel
 * (`api/mediaHomes.ts`). {@link RoutedStorage} stands where the deployment's
 * own store stood, so every reader and writer of a picture, a voice or a
 * video goes through it unchanged:
 *
 * - a new file is written to the main store before the call returns;
 * - a read asks the main store, then the others, so a file is found while it
 *   is on its way from one to another;
 * - a delete takes the file from the main store and the deployment's own in
 *   the call, and is owed to every other store that may hold it.
 *
 * What is owed (a copy or a delete) is a member of a sorted set per store,
 * worked off by the worker. Only finished files move: an upload on its way
 * (`u/`, `vu/`, `pvu/`, `fcu/`), a face check, a report's evidence, a data
 * export and the database backups stay on the deployment's own store.
 */

export type MediaPlace = 'media' | 'private';

/** What moves between stores, by place; a walk goes through these in order. */
export const MEDIA_HOME_PREFIXES: readonly { place: MediaPlace; prefix: string }[] = [
  { place: 'media', prefix: 'p/' },
  { place: 'media', prefix: 'pv/' },
  { place: 'media', prefix: 'vp/' },
  { place: 'private', prefix: 'm/' },
];

/** The largest file of any kind that moves. */
export const MEDIA_HOME_MAX_BYTES = 32 * 1024 * 1024;
/** A photo or voice sent in a conversation is uploaded under its final name: it moves once its upload is surely over. */
const UPLOAD_SETTLE_MS = 20 * 60_000;
/** A copy is made a moment after its file was written. */
const COPY_DELAY_MS = 1_000;

export interface OpenedObject {
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}

/** What a store does for the files. */
export interface BlobStore extends Pick<ObjectStorage, 'headObject' | 'getObject' | 'putObject' | 'deleteObject' | 'listObjects'> {
  /** The file as the store answers it, a range of it where asked for; null when absent. */
  openObject(bucket: string, key: string, options?: { range?: string | undefined; signal?: AbortSignal | undefined }): Promise<OpenedObject | null>;
}

export interface MediaHome {
  vendor: MediaHomeVendor;
  store: BlobStore;
  buckets: Record<MediaPlace, string>;
  /** Every file is kept here as well. */
  copy: boolean;
}

export interface MediaHomePlan {
  main: MediaHome;
  /** Every other store that may hold a file, the deployment's own first. */
  others: MediaHome[];
}

export type MediaOwed = 'copy' | 'delete';
export interface OwedEntry {
  what: MediaOwed;
  place: MediaPlace;
  key: string;
}
/** A store, or the cache of the CDN in front of them. */
export type OwedTo = MediaHomeVendor | 'cdn';
export interface OwedBook {
  /** Owed from now on, due in `delayMs`; the last of a copy and a delete of one file is what counts. */
  add(to: OwedTo, entry: OwedEntry, delayMs: number): Promise<void>;
  /** No longer owed. */
  drop(to: OwedTo, entry: OwedEntry): Promise<void>;
}

/** `c:media:p/1/1/320.webp`. */
export function owedMember(entry: OwedEntry): string {
  return `${entry.what === 'copy' ? 'c' : 'd'}:${entry.place}:${entry.key}`;
}
export function parseOwed(member: string): OwedEntry | null {
  const m = /^([cd]):(media|private):(.+)$/.exec(member);
  return m ? { what: m[1] === 'c' ? 'copy' : 'delete', place: m[2] as MediaPlace, key: m[3]! } : null;
}

export function mediaHomeKeys(keys: KeyBuilder) {
  return {
    owed: (to: OwedTo) => keys.raw('mh', 'owed', to),
    job: (vendor: MediaHomeVendor) => keys.raw('mh', 'job', vendor),
    lease: () => keys.raw('mh', 'lease'),
  };
}

export function moves(place: MediaPlace, key: string): boolean {
  return MEDIA_HOME_PREFIXES.some((p) => p.place === place && key.startsWith(p.prefix));
}

const SNIFF: readonly [RegExp, string][] = [
  [/^RIFF.{4}WEBP/s, 'image/webp'],
  [/^\xff\xd8\xff/, 'image/jpeg'],
  [/^\x89PNG/, 'image/png'],
  [/^OggS/, 'audio/ogg'],
  [/^.{4}ftypM4A/s, 'audio/mp4'],
];

/** The type of a file whose store names none (or only `application/octet-stream`). */
export function mediaTypeOf(key: string, named: string | null, head: Uint8Array): string {
  if (named && named !== 'application/octet-stream' && named !== 'binary/octet-stream') return named;
  const text = Buffer.from(head.subarray(0, 16)).toString('latin1');
  const seen = SNIFF.find(([pattern]) => pattern.test(text))?.[1];
  if (seen) return seen;
  if (text.slice(4, 8) === 'ftyp') return key.startsWith('pv/') ? 'video/mp4' : 'audio/mp4';
  return 'application/octet-stream';
}

/** A file copied from one store to another; false when the first does not have it. */
export async function copyMedia(from: MediaHome, to: MediaHome, place: MediaPlace, key: string, signal?: AbortSignal): Promise<boolean> {
  const body = await from.store.getObject(from.buckets[place], key, { maxBytes: MEDIA_HOME_MAX_BYTES, signal });
  if (body === null) return false;
  const named = (await from.store.headObject(from.buckets[place], key, { signal }))?.contentType ?? null;
  await to.store.putObject(to.buckets[place], key, body, {
    contentType: mediaTypeOf(key, named, body),
    ...(place === 'media' ? { cacheControl: 'public, max-age=31536000, immutable' } : {}),
    signal,
  });
  return true;
}

export interface RoutedStorageOptions {
  /** The deployment's own store. */
  server: ObjectStorage & Pick<BlobStore, 'openObject'>;
  buckets: Record<MediaPlace, string>;
  owed: OwedBook;
  /** Signs the links of what is sent in a conversation while it is kept elsewhere; null: nothing can be. */
  signer: CdnUrlSigner | null;
}

export class RoutedStorage implements ObjectStorage {
  readonly own: MediaHome;
  private current: MediaHomePlan;
  /** Whether a CDN in front of the stores is told of deletes. */
  purges = false;

  constructor(private readonly options: RoutedStorageOptions) {
    this.own = { vendor: 'server', store: options.server, buckets: options.buckets, copy: true };
    this.current = { main: this.own, others: [] };
  }

  get plan(): MediaHomePlan {
    return this.current;
  }

  /** From the next call on. */
  set(plan: MediaHomePlan): void {
    this.current = plan;
  }

  /** Whether files can be kept elsewhere: links of conversations need the media host's own signature. */
  get movable(): boolean {
    return this.options.signer !== null;
  }

  /** The place of a file that moves; null: it stays on the deployment's own store, and nothing here looks elsewhere. */
  private placeOf(bucket: string, key: string): MediaPlace | null {
    const { buckets } = this.options;
    const place = bucket === buckets.media ? 'media' : bucket === buckets.private ? 'private' : null;
    return place !== null && moves(place, key) ? place : null;
  }

  private get alone(): boolean {
    return this.current.others.length === 0;
  }

  /** The first store that has it. A store that did not answer is passed over, unless no other has the file. */
  private async first<T>(place: MediaPlace, ask: (home: MediaHome, bucket: string) => Promise<T | null>): Promise<T | null> {
    const { main, others } = this.current;
    let failed: Error | null = null;
    for (const home of [main, ...others]) {
      try {
        const got = await ask(home, home.buckets[place]);
        if (got !== null) return got;
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'too_large') throw error;
        failed ??= error instanceof Error ? error : new Error('a media store failed');
      }
    }
    // Absent is said only when every store said so.
    if (failed !== null) throw failed;
    return null;
  }

  async headObject(bucket: string, key: string, options: StorageCallOptions = {}) {
    const place = this.placeOf(bucket, key);
    if (place === null || this.alone) return this.options.server.headObject(bucket, key, options);
    return this.first(place, (home, at) => home.store.headObject(at, key, options));
  }

  async getObject(bucket: string, key: string, options: GetObjectOptions = {}) {
    const place = this.placeOf(bucket, key);
    if (place === null || this.alone) return this.options.server.getObject(bucket, key, options);
    return this.first(place, (home, at) => home.store.getObject(at, key, options));
  }

  async openObject(place: MediaPlace, key: string, options: { range?: string | undefined; signal?: AbortSignal | undefined } = {}): Promise<OpenedObject | null> {
    if (!moves(place, key)) return null;
    return this.first(place, (home, at) => home.store.openObject(at, key, options));
  }

  async putObject(bucket: string, key: string, body: Uint8Array, options: PutObjectOptions): Promise<void> {
    const place = this.placeOf(bucket, key);
    if (place === null || this.alone) return this.options.server.putObject(bucket, key, body, options);
    const { main, others } = this.current;
    // Owed before it is written: a process that stops in between leaves a copy to be made, never one forgotten.
    for (const home of others) if (home.copy && home.vendor !== 'server') await this.options.owed.add(home.vendor, { what: 'copy', place, key }, COPY_DELAY_MS);
    // The same name written again: a delete still owed is of the file before it.
    if (main.vendor !== 'server') await this.options.owed.drop(main.vendor, { what: 'delete', place, key });
    await main.store.putObject(main.buckets[place], key, body, options);
    if (main.vendor === 'server') return;
    // The upload it was made from may lie here under the same name.
    const own = others.find((home) => home.vendor === 'server');
    if (own?.copy) await own.store.putObject(own.buckets[place], key, body, options);
    else await this.own.store.deleteObject(this.own.buckets[place], key, options.signal ? { signal: options.signal } : {});
  }

  async deleteObject(bucket: string, key: string, options: StorageCallOptions = {}): Promise<void> {
    const place = this.placeOf(bucket, key);
    if (place === null) return this.options.server.deleteObject(bucket, key, options);
    if (!this.alone) {
      const { main, others } = this.current;
      // The main one too: a copy to it may be on its way (an upload, a process with the settings of a moment ago).
      for (const home of [main, ...others]) if (home.vendor !== 'server') await this.options.owed.add(home.vendor, { what: 'delete', place, key }, 0);
      if (main.vendor !== 'server') await main.store.deleteObject(main.buckets[place], key, options);
    }
    await this.own.store.deleteObject(this.own.buckets[place], key, options);
    if (this.purges && place === 'media') await this.options.owed.add('cdn', { what: 'delete', place, key }, 0);
  }

  async listObjects(bucket: string, options: ListObjectsOptions = {}): Promise<ListObjectsResult> {
    const place = this.placeOf(bucket, options.prefix ?? '');
    const { main } = this.current;
    const own = await this.options.server.listObjects(bucket, options);
    if (place === null || main.vendor === 'server') return own;
    const there = await main.store.listObjects(main.buckets[place], options);
    // Past the end of a page that goes on, the other store's keys wait for the next one.
    const ends = [own, there].filter((page) => page.truncated && page.items.length > 0).map((page) => page.items.at(-1)!.key);
    const end = ends.length > 0 ? ends.reduce((a, b) => (a < b ? a : b)) : null;
    const sizes = new Map([...own.items, ...there.items].map((item) => [item.key, item]));
    const items = [...sizes.values()].filter((item) => end === null || item.key <= end).sort((a, b) => (a.key < b.key ? -1 : 1));
    return { items, truncated: end !== null };
  }

  async presignPut(input: PresignPutInput) {
    const place = this.placeOf(input.bucket, input.key);
    if (place !== null && !this.alone) {
      const { main, others } = this.current;
      for (const home of [main, ...others]) {
        if (home.vendor !== 'server' && (home === main || home.copy)) await this.options.owed.add(home.vendor, { what: 'copy', place, key: input.key }, UPLOAD_SETTLE_MS);
      }
    }
    return this.options.server.presignPut(input);
  }

  async presignGet(input: PresignGetInput) {
    const place = this.placeOf(input.bucket, input.key);
    const { signer } = this.options;
    if (place !== 'private' || this.current.main.vendor === 'server' || !signer) return this.options.server.presignGet(input);
    const expiresAt = new Date((Math.floor(Date.now() / 1_000) + input.expiresInSeconds) * 1_000);
    return { url: signer.privateUrl(input.key, expiresAt), method: 'GET' as const, headers: {}, expiresAt };
  }

  // The rest is the deployment's own store's: its bucket settings and the database backups.
  getBucketVersioning: ObjectStorage['getBucketVersioning'] = (...args) => this.options.server.getBucketVersioning(...args);
  getObjectLockConfiguration: ObjectStorage['getObjectLockConfiguration'] = (...args) => this.options.server.getObjectLockConfiguration(...args);
  putObjectStream: ObjectStorage['putObjectStream'] = (...args) => this.options.server.putObjectStream(...args);
  createMultipartUpload: ObjectStorage['createMultipartUpload'] = (...args) => this.options.server.createMultipartUpload(...args);
  uploadPart: ObjectStorage['uploadPart'] = (...args) => this.options.server.uploadPart(...args);
  completeMultipartUpload: ObjectStorage['completeMultipartUpload'] = (...args) => this.options.server.completeMultipartUpload(...args);
  abortMultipartUpload: ObjectStorage['abortMultipartUpload'] = (...args) => this.options.server.abortMultipartUpload(...args);
  listMultipartUploads: ObjectStorage['listMultipartUploads'] = (...args) => this.options.server.listMultipartUploads(...args);
}

// ─── The stores of the panel ──────────────────────────────────────────────

export interface MediaHomeSealer {
  seal(plaintext: Uint8Array | string, purpose: string): Buffer;
  openText(sealed: Uint8Array, purpose: string): string;
}

const purposeOf = (vendor: MediaRemoteVendor) => `media.home.${vendor}`;

export function sealMediaSecrets(sealer: MediaHomeSealer, vendor: MediaRemoteVendor, secrets: Record<string, string>): string {
  return sealer.seal(JSON.stringify(secrets), purposeOf(vendor)).toString('base64');
}

/** The kept secrets; null when they cannot be opened (another PROVIDER_KEYS). */
export function openMediaSecrets(sealer: MediaHomeSealer, vendor: MediaRemoteVendor, sealed: string): Record<string, string> | null {
  try {
    return JSON.parse(sealer.openText(Buffer.from(sealed, 'base64'), purposeOf(vendor))) as Record<string, string>;
  } catch {
    return null;
  }
}

function s3Endpoint(vendor: MediaS3Vendor, location: unknown): { endpoint: string; region: string } {
  if (vendor === 'r2') {
    const l = location as MediaHomeLocation<'r2'>;
    return { endpoint: r2Endpoint(l.accountId, l.jurisdiction), region: 'auto' };
  }
  if (vendor === 'arvan') {
    const l = location as MediaHomeLocation<'arvan'>;
    return { endpoint: arvanEndpoint(l.region, null), region: l.region };
  }
  const l = location as MediaHomeLocation<'s3'>;
  return { endpoint: withoutEndSlashes(l.endpoint), region: l.region };
}

/** The address a store's keys are sent to. */
export function mediaHomeHost(vendor: MediaRemoteVendor, location: unknown): string {
  return vendor === 'bunny' ? bunnyHost((location as MediaHomeLocation<'bunny'>).region) : new URL(s3Endpoint(vendor, location).endpoint).host;
}

/** A store from its settings; null when what is kept does not make one. */
export function buildMediaHome(vendor: MediaRemoteVendor, rawLocation: unknown, rawSecrets: unknown, options: { fetch: Fetch; copy: boolean; allowInsecure?: boolean | undefined }): MediaHome | null {
  const location = mediaHomeLocationSchemas[vendor].safeParse(rawLocation);
  const secrets = mediaHomeSecretSchemas[vendor].safeParse(rawSecrets);
  if (!location.success || !secrets.success) return null;
  const { mediaBucket, privateBucket } = location.data;
  const home = { vendor, buckets: { media: mediaBucket, private: privateBucket }, copy: options.copy };
  if (vendor === 'bunny') {
    const keys = secrets.data as MediaHomeSecrets<'bunny'>;
    return { ...home, store: new BunnyStorage({ host: mediaHomeHost('bunny', location.data), zones: { [privateBucket]: keys.privatePassword, [mediaBucket]: keys.mediaPassword }, fetch: options.fetch }) };
  }
  const { endpoint, region } = s3Endpoint(vendor, location.data);
  if (!endpoint.startsWith('https://') && options.allowInsecure !== true) return null;
  return { ...home, store: new S3Storage({ endpoint, region, credentials: secrets.data as MediaHomeSecrets<'s3'>, pathStyle: true, fetch: options.fetch, timeoutMs: 20_000 }) };
}

export interface MediaHomesBuilt {
  plan: MediaHomePlan;
  /** Stores whose kept settings or keys could not be read. */
  unreadable: MediaRemoteVendor[];
  /** The links of pictures and videos straight from the main store's own CDN; null: through the media host. */
  direct: CdnUrlSigner | null;
  /** The account key that empties that CDN's cache of a deleted file. */
  directPurgeKey: string | null;
}

/** What the saved settings make of the stores. A main store that cannot be read leaves every file where it was written last: nothing is written to another in its name. */
export function planMediaHomes(settings: MediaHomeSettings, own: MediaHome, input: { sealer: MediaHomeSealer | null; fetch: Fetch; allowInsecure?: boolean | undefined }): MediaHomesBuilt {
  const unreadable: MediaRemoteVendor[] = [];
  const homes = new Map<MediaHomeVendor, MediaHome>();
  let direct: CdnUrlSigner | null = null;
  let directPurgeKey: string | null = null;
  for (const [name, stored] of Object.entries(settings.stores)) {
    if (!stored) continue;
    const vendor = name as MediaRemoteVendor;
    const secrets = input.sealer ? openMediaSecrets(input.sealer, vendor, stored.secrets) : null;
    const home = secrets ? buildMediaHome(vendor, stored.location, secrets, { fetch: input.fetch, copy: stored.copy, allowInsecure: input.allowInsecure }) : null;
    if (!home) {
      unreadable.push(vendor);
      continue;
    }
    homes.set(vendor, home);
    if (vendor === 'bunny' && settings.main === 'bunny') {
      const pullUrl = stored.location.pullUrl;
      if (typeof pullUrl === 'string' && secrets!.tokenKey && secrets!.tokenKey.length >= 16) {
        direct = new CdnUrlSigner({ baseUrl: pullUrl, signingKey: secrets!.tokenKey, scheme: 'bunny' });
        directPurgeKey = secrets!.apiKey ?? null;
      }
    }
  }
  if (settings.main === 'server') return { plan: { main: own, others: [...homes.values()] }, unreadable, direct: null, directPurgeKey: null };
  const main = homes.get(settings.main);
  if (!main) throw new MainStoreUnreadable(settings.main);
  homes.delete(settings.main);
  return { plan: { main, others: [settings.keepOnServer ? own : { ...own, copy: false }, ...homes.values()] }, unreadable, direct, directPurgeKey };
}

export class MainStoreUnreadable extends Error {
  constructor(readonly vendor: MediaHomeVendor) {
    super(`the main media store (${vendor}) cannot be read from its saved settings`);
    this.name = 'MainStoreUnreadable';
  }
}

// ─── In a process ─────────────────────────────────────────────────────────

const cdnPurpose = 'media.cdn';
export function sealCdnKey(sealer: MediaHomeSealer, key: string): string {
  return sealer.seal(key, cdnPurpose).toString('base64');
}

/** The kept key; null when it cannot be opened (another PROVIDER_KEYS). */
export function openCdnKey(sealer: MediaHomeSealer, sealed: string): string | null {
  try {
    return sealer.openText(Buffer.from(sealed, 'base64'), cdnPurpose);
  } catch {
    return null;
  }
}

export interface MediaHomesOptions {
  routed: RoutedStorage;
  /** The media host's signer, where it is the `hmac` one. */
  source: CdnUrlSigner | null;
  /** Read at each change: an API process builds its sealer after this. */
  sealer: () => MediaHomeSealer | null;
  /** Reaches the stores and the CDNs' own APIs: guarded, no redirect. */
  fetch: Fetch;
  /** Reads again which addresses are never reached (the stack's own may have moved). */
  refresh?: (() => Promise<void>) | undefined;
  allowInsecure?: boolean | undefined;
  log: { error(fields: object, text: string): void };
}

/** The stores and the CDN as the settings have them now, in an API or worker process. */
export class MediaHomes {
  /** Pictures and videos straight from the main store's own CDN. */
  direct: CdnUrlSigner | null = null;
  purges: CdnPurge[] = [];
  unreadable: readonly MediaRemoteVendor[] = [];

  constructor(readonly options: MediaHomesOptions) {}

  apply(settings: MediaHomeSettings, cdn: MediaCdnSettings): void {
    const { routed, source, log, fetch, allowInsecure } = this.options;
    const sealer = this.options.sealer();
    this.direct = null;
    this.purges = [];
    try {
      const built = planMediaHomes(settings, routed.own, { sealer, fetch, allowInsecure });
      routed.set(built.plan);
      this.unreadable = built.unreadable;
      this.direct = built.direct;
      if (built.direct && built.directPurgeKey) this.purges.push({ provider: 'bunny', key: built.directPurgeKey, zoneId: null, urls: built.direct });
      if (built.unreadable.length > 0) log.error({ vendors: built.unreadable }, 'media stores: saved settings that cannot be read (PROVIDER_KEYS changed?)');
    } catch (error) {
      if (!(error instanceof MainStoreUnreadable)) throw error;
      // New files wait on the deployment's own store, where every reader finds them.
      routed.set({ main: routed.own, others: [] });
      this.unreadable = [error.vendor as MediaRemoteVendor];
      log.error({ vendor: error.vendor }, 'media stores: the main one cannot be read from its saved settings (PROVIDER_KEYS changed?); new files stay on the deployment\'s own');
    }
    if (source && sealer && cdn.provider !== 'off' && cdn.origin !== null && cdn.purge) {
      const key = openCdnKey(sealer, cdn.purge.key);
      if (key !== null) this.purges.push({ provider: cdn.provider, key, zoneId: cdn.purge.zoneId, urls: source.at(cdn.origin) });
      else {
        log.error({ provider: cdn.provider }, 'media cdn: its kept key cannot be read (PROVIDER_KEYS changed?); deleted files leave its cache by their age');
      }
    }
    routed.purges = this.purges.length > 0;
  }
}

export function owedIn(redis: Redis, keys: KeyBuilder): OwedBook {
  const names = mediaHomeKeys(keys);
  return {
    async add(to, entry, delayMs) {
      const answers = await redis
        .multi()
        .zadd(names.owed(to), Date.now() + delayMs, owedMember(entry))
        .zrem(names.owed(to), owedMember({ ...entry, what: entry.what === 'copy' ? 'delete' : 'copy' }))
        .exec();
      const failed = answers?.find(([error]) => error)?.[0];
      if (!answers || failed) throw failed ?? new Error('what is owed to a media store was not written');
    },
    async drop(to, entry) {
      await redis.zrem(names.owed(to), owedMember(entry));
    },
  };
}

export interface MediaHomeProgress {
  job: MediaHomeJob | null;
  owed: number;
}

/** How each store stands: its job and what is owed to it. */
export async function mediaHomeProgress(redis: Redis, keys: KeyBuilder, vendors: readonly MediaHomeVendor[]): Promise<Map<MediaHomeVendor, MediaHomeProgress>> {
  const names = mediaHomeKeys(keys);
  const out = new Map<MediaHomeVendor, MediaHomeProgress>();
  await Promise.all(
    vendors.map(async (vendor) => {
      const [raw, owed] = await Promise.all([redis.get(names.job(vendor)), redis.zcard(names.owed(vendor))]);
      out.set(vendor, { job: readMediaHomeJob(raw), owed });
    }),
  );
  return out;
}

export function readMediaHomeJob(raw: string | null): MediaHomeJob | null {
  if (!raw) return null;
  try {
    const parsed = mediaHomeJobSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Whether a store holds everything the main one does. */
export function mediaHomeReady(progress: MediaHomeProgress | undefined, main: MediaHomeVendor): boolean {
  return progress?.job?.kind === 'fill' && progress.job.doneAt !== null && progress.job.main === main && progress.owed === 0;
}

export function newMediaHomeJob(kind: MediaHomeJob['kind'], main: MediaHomeVendor, done = false): MediaHomeJob {
  const at = Date.now();
  return { kind, at, main, step: 0, after: null, seen: 0, moved: 0, doneAt: done ? at : null, error: null };
}
