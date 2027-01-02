import { z } from 'zod';
import { storageArvanRegions, storageBucketSchema, storageEndpointSchema } from './adminStorage.js';

/**
 * Where the apps' pictures, voices and videos are kept (app_config
 * `providers.media`): one store is the main one, every new file is written
 * there and read from there; a store may hold a copy of everything beside
 * it. `server` is the deployment's own store, always there; the others are
 * set up in the panel, one per service.
 */

export const mediaHomeVendors = ['server', 'bunny', 'r2', 'arvan', 'minio', 's3'] as const;
export type MediaHomeVendor = (typeof mediaHomeVendors)[number];
export const mediaRemoteVendors = ['bunny', 'r2', 'arvan', 'minio', 's3'] as const;
export type MediaRemoteVendor = (typeof mediaRemoteVendors)[number];
export type MediaS3Vendor = Exclude<MediaRemoteVendor, 'bunny'>;

export const MEDIA_HOMES_KEY = 'providers.media';

/** Bunny's storage regions and the host of each. */
export const bunnyRegions = ['de', 'uk', 'se', 'ny', 'la', 'sg', 'syd', 'br', 'jh'] as const;
export type BunnyRegion = (typeof bunnyRegions)[number];
export function bunnyHost(region: BunnyRegion): string {
  return region === 'de' ? 'storage.bunnycdn.com' : `${region}.storage.bunnycdn.com`;
}

const zone = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{2,58}[a-z0-9]$/i);
const buckets = { mediaBucket: storageBucketSchema, privateBucket: storageBucketSchema };
const ownEndpoint = z.strictObject({ endpoint: storageEndpointSchema, region: z.string().regex(/^[a-z0-9-]{2,40}$/).default('us-east-1'), ...buckets });

/**
 * Where a store is. Two places each: one for what the apps show (pictures,
 * voice prompts, videos), one for what is sent in a conversation, which no
 * CDN ever reaches.
 */
export const mediaHomeLocationSchemas = {
  bunny: z.strictObject({
    region: z.enum(bunnyRegions),
    mediaBucket: zone,
    privateBucket: zone,
    /** The pull zone of `mediaBucket` (`https://name.b-cdn.net`); null: the files come through the media host. */
    pullUrl: z.string().max(300).nullable().default(null),
  }),
  r2: z.strictObject({ accountId: z.string().trim().regex(/^[0-9a-f]{32}$/), jurisdiction: z.enum(['none', 'eu', 'fedramp']).default('none'), ...buckets }),
  arvan: z.strictObject({ region: z.enum(storageArvanRegions), ...buckets }),
  minio: ownEndpoint,
  s3: ownEndpoint,
} as const;
export type MediaHomeLocation<V extends MediaRemoteVendor> = z.output<(typeof mediaHomeLocationSchemas)[V]>;

const secret = z.string().trim().min(1).max(512).regex(/^\S+$/);
const s3Secrets = z.strictObject({ accessKeyId: secret, secretAccessKey: secret });
export const mediaHomeSecretSchemas = {
  bunny: z.strictObject({
    /** The two storage zones' passwords. */
    mediaPassword: secret,
    privatePassword: secret,
    /** The pull zone's token authentication key. */
    tokenKey: secret.optional(),
    /** The account's API key: a deleted picture leaves Bunny's cache at once. */
    apiKey: secret.optional(),
  }),
  r2: s3Secrets,
  arvan: s3Secrets,
  minio: s3Secrets,
  s3: s3Secrets,
} as const;
export type MediaHomeSecrets<V extends MediaRemoteVendor> = z.output<(typeof mediaHomeSecretSchemas)[V]>;

export const mediaHomeSecretFields = {
  bunny: ['mediaPassword', 'privatePassword', 'tokenKey', 'apiKey'],
  r2: ['accessKeyId', 'secretAccessKey'],
  arvan: ['accessKeyId', 'secretAccessKey'],
  minio: ['accessKeyId', 'secretAccessKey'],
  s3: ['accessKeyId', 'secretAccessKey'],
} as const satisfies Record<MediaRemoteVendor, readonly string[]>;

/** One store as it is kept: its secrets sealed, and only the names of those set readable. */
const storedHome = z.object({
  location: z.record(z.string(), z.unknown()),
  secrets: z.string().max(8_000),
  set: z.array(z.string()).max(8),
  /** Every file is kept here as well (always true of the main one). */
  copy: z.boolean(),
  /** Being emptied: nothing new is written, our files are taken away. */
  leaving: z.boolean().default(false),
});
export type StoredMediaHome = z.infer<typeof storedHome>;

export const mediaHomeSettingsSchema = z.object({
  main: z.enum(mediaHomeVendors),
  /** While another store is the main one: whether the deployment's own keeps a copy. */
  keepOnServer: z.boolean(),
  stores: z.partialRecord(z.enum(mediaRemoteVendors), storedHome),
});
export type MediaHomeSettings = z.infer<typeof mediaHomeSettingsSchema>;
export const MEDIA_HOMES_DEFAULT: MediaHomeSettings = { main: 'server', keepOnServer: true, stores: {} };

export function mediaHomesOf(value: unknown): MediaHomeSettings {
  const read = mediaHomeSettingsSchema.safeParse(value);
  if (!read.success) return MEDIA_HOMES_DEFAULT;
  const { main, stores } = read.data;
  return main !== 'server' && !stores[main] ? { ...read.data, main: 'server', keepOnServer: true } : read.data;
}

/** Why a store is not taken. */
export const mediaHomeProblems = [
  /** No answer: the name, the certificate or the connection. */
  'unreachable',
  /** The keys are refused. */
  'keys',
  /** The bucket or zone is not there. */
  'missing',
  /** It answers with other bytes, or a deleted file is still there. */
  'changed',
  /** A file can be read without a key or a signature. */
  'open',
  /** The signed link at the pull zone is refused. */
  'link',
  /** Anything else it refuses. */
  'refused',
] as const;
export type MediaHomeProblem = (typeof mediaHomeProblems)[number];

/** A store being filled or emptied. */
export const mediaHomeJobSchema = z.object({
  kind: z.enum(['fill', 'empty']),
  /** When it started; also its name. */
  at: z.number().int(),
  /** The main store it was filled from. */
  main: z.enum(mediaHomeVendors),
  /** The next prefix and the last key handled in it. */
  step: z.number().int().nonnegative(),
  after: z.string().nullable(),
  seen: z.number().int().nonnegative(),
  moved: z.number().int().nonnegative(),
  doneAt: z.number().int().nullable(),
  error: z.string().max(60).nullable(),
});
export type MediaHomeJob = z.infer<typeof mediaHomeJobSchema>;

const version = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

export const mediaHomeViewSchema = z.object({
  vendor: z.enum(mediaHomeVendors),
  state: z.enum(['main', 'copy', 'saved', 'leaving', 'none']),
  location: z.record(z.string(), z.unknown()).nullable(),
  /** The names of the secrets that are set. */
  set: z.array(z.string()),
  job: mediaHomeJobSchema.pick({ kind: true, seen: true, moved: true, error: true }).extend({ done: z.boolean() }).nullable(),
  /** Files still owed to it (a copy or a delete). */
  owed: z.number().int().nonnegative(),
  /** Holds everything the main store does: it can become the main one. */
  ready: z.boolean(),
});
export type MediaHomeView = z.infer<typeof mediaHomeViewSchema>;

/** `backup`: one now, besides the daily one. `restore`: what the app still names and the main store lost comes back. */
export const mediaBackupActions = ['backup', 'restore'] as const;
export type MediaBackupAction = (typeof mediaBackupActions)[number];
export const mediaBackupActionSchema = z.strictObject({ action: z.enum(mediaBackupActions) });

/** Why a run stopped: no folder to write to, a disk nearly full, or files that could not be read or written. */
export const mediaBackupProblems = ['no_folder', 'full', 'failed'] as const;
export type MediaBackupProblem = (typeof mediaBackupProblems)[number];

const count = z.number().int().nonnegative();
/** How the backup of the files stands, as the worker writes it. Times in epoch milliseconds. */
export const mediaBackupStateSchema = z.object({
  /** On the server's own disk, where the worker can tell: the backup's folder and the own store's. */
  paths: z.object({ backup: z.string().nullable(), store: z.string().nullable() }),
  running: z.object({ kind: z.enum(mediaBackupActions), seen: count, moved: count }).nullable(),
  /** The last whole backup: what the main store held, what the backup holds of it, and what the main store lacks though the app names it. */
  last: z.object({ at: z.number().int(), stored: count, storedBytes: count, files: count, bytes: count, missing: count }).nullable(),
  restored: z.object({ at: z.number().int(), files: count }).nullable(),
  triedAt: z.number().int().nullable(),
  error: z.enum(mediaBackupProblems).nullable(),
});
export type MediaBackupState = z.infer<typeof mediaBackupStateSchema>;

/** The deployment's own store: where it answers, where the apps read its files, and its two buckets. */
export const mediaOwnPlaceSchema = z.object({
  endpoint: z.string().nullable(),
  servedFrom: z.string().nullable(),
  mediaBucket: z.string(),
  privateBucket: z.string(),
  path: z.string().nullable(),
});
export const mediaBackupViewSchema = mediaBackupStateSchema.omit({ paths: true, triedAt: true }).extend({
  path: z.string().nullable(),
  asked: z.enum(mediaBackupActions).nullable(),
  /** What was deleted in the app leaves the backup after this many days. */
  keepDays: z.number().int().positive(),
});
export type MediaBackupView = z.infer<typeof mediaBackupViewSchema>;

export const mediaHomesViewSchema = z.object({
  version,
  main: z.enum(mediaHomeVendors),
  /** Whether files can be kept elsewhere at all (the media host signs its links, and secrets can be sealed). */
  available: z.boolean(),
  homes: z.array(mediaHomeViewSchema),
  /** Null without a store of the deployment's own. */
  own: mediaOwnPlaceSchema.nullable(),
  backup: mediaBackupViewSchema.nullable(),
});
export type MediaHomesView = z.infer<typeof mediaHomesViewSchema>;

export const mediaHomeVendorParam = z.object({ vendor: z.enum(mediaHomeVendors) });
export const mediaRemoteVendorParam = z.object({ vendor: z.enum(mediaRemoteVendors) });

/** A secret left out keeps the stored one; null takes an optional one away. */
export const mediaHomePutSchema = z.strictObject({
  baseVersion: version,
  location: z.record(z.string(), z.unknown()),
  secrets: z.record(z.string().max(40), z.string().max(600).nullable()),
});
export type MediaHomePut = z.infer<typeof mediaHomePutSchema>;

/**
 * `main`: becomes the main store (only a ready one). `copy`: holds a copy of
 * everything from now on. `stop`: no more; what it holds is taken away.
 * `fill`: compared with the main store again from the start. `forget`: its
 * keys are dropped, though files of ours may still be there.
 */
export const mediaHomeActions = ['main', 'copy', 'stop', 'fill', 'forget'] as const;
export const mediaHomeActionSchema = z.strictObject({ baseVersion: version, action: z.enum(mediaHomeActions) });
export type MediaHomeAction = (typeof mediaHomeActions)[number];

export const mediaHomeCheckResultSchema = z.object({ problem: z.enum(mediaHomeProblems).nullable(), ms: z.number().int().nonnegative().nullable() });
export type MediaHomeCheckResult = z.infer<typeof mediaHomeCheckResultSchema>;
