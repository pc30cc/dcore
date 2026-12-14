import { z } from 'zod';
import { storageDeleteError } from '../codes.js';
import { timeSchema } from './common.js';
import { adminRefSchema, sideEffectsSchema } from './adminUsers.js';

/**
 * Object stores of the storage pool as the panel enters them and the server
 * keeps them. Each member has a type (an S3 preset or FTP) and three parts:
 *
 * - `location`, fixed at creation: where the store is (an S3 endpoint or
 *   preset fields and two buckets; an FTP host, port and absolute folder)
 *   plus `encrypt` and `copies`. A save that changes any of it is refused
 *   (`location_locked`).
 * - `settings`, editable: addressing, rate, concurrency, timeouts, FTPS trust.
 * - `secrets`, write-only: an S3 key pair or an FTP user and password.
 *
 * The schemas here are strict for what the panel sends (an unknown field is
 * refused) and fill defaults; `storageStored*` read what is stored leniently
 * (unknown fields dropped, defaults for fields added later). The member 0
 * (the deployment's own store) is never described by these: its settings
 * come from the environment.
 */

export const storageKinds = ['s3', 'ftp'] as const;
export type StorageKind = (typeof storageKinds)[number];

/** S3 presets: the same driver, different endpoint rules and defaults. */
export const storageS3Presets = ['generic', 'r2', 'arvan', 'minio'] as const;
export type StorageS3Preset = (typeof storageS3Presets)[number];

/** What the panel picks when adding a member: an S3 preset or FTP. */
export const storageTypes = ['r2', 'arvan', 'minio', 'generic', 'ftp'] as const;
export type StorageType = (typeof storageTypes)[number];
export const storageTypeSchema = z.enum(storageTypes);

/** Which variant sizes a member keeps: every size, or the largest only (the others are made from it). */
export const storageCopiesValues = ['all', 'largest'] as const;
export type StorageCopies = (typeof storageCopiesValues)[number];

export const storageMemberStatuses = ['off', 'on', 'emptying', 'removed', 'abandoned'] as const;
export type StorageMemberStatus = (typeof storageMemberStatuses)[number];

/** Where a member's settings come from in a process (a retired deployment store has no credentials). */
export const storageMemberSources = ['env', 'panel', 'unreadable', 'retired'] as const;
export type StorageMemberSource = (typeof storageMemberSources)[number];

export const STORAGE_LIMITS = {
  maxMembers: 100,
  nameMax: 40,
  folderMax: 200,
  endpointMax: 300,
  s3Concurrency: { min: 1, max: 6 },
  ftpConcurrency: { min: 1, max: 4 },
  maxRps: { min: 1, max: 200 },
  ftpMaxCps: { min: 5, max: 100 },
  listCap: { min: 1_000, max: 50_000 },
  timeoutMs: { min: 1_000, max: 60_000 },
} as const;

/** Per type: the default rate (S3 requests or FTP commands per second), concurrency, timeout and copies. */
export const storageTypeDefaults = {
  r2: { maxRps: 50, concurrency: 2, timeoutMs: 15_000, encrypt: false },
  arvan: { maxRps: 25, concurrency: 2, timeoutMs: 15_000, encrypt: true },
  minio: { maxRps: 20, concurrency: 2, timeoutMs: 15_000, encrypt: false },
  generic: { maxRps: 20, concurrency: 2, timeoutMs: 15_000, encrypt: false },
  ftp: { maxRps: 20, concurrency: 2, timeoutMs: 30_000, encrypt: true },
} as const satisfies Record<StorageType, { maxRps: number; concurrency: number; timeoutMs: number; encrypt: boolean }>;

/** Encrypted members keep the largest size only (a backup); plain ones every size. */
export function storageDefaultCopies(encrypt: boolean): StorageCopies {
  return encrypt ? 'largest' : 'all';
}

export function storageKindOf(type: StorageType): StorageKind {
  return type === 'ftp' ? 'ftp' : 's3';
}

/** ArvanCloud's old region names, as older panels still show them, and the names they became. */
export const storageArvanRegionAliases: Readonly<Record<string, ArvanRegion>> = {
  'ir-thr-at1': 'ir-central1',
  'ir-tbz-sh1': 'ir-northwest1',
};
export const storageArvanRegions = ['ir-central1', 'ir-northwest1'] as const;
export type ArvanRegion = (typeof storageArvanRegions)[number];

/** Text without control characters (C0 and DEL): no CR, LF or NUL can reach a protocol line. */
function noControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** An S3 bucket name (lowercase, 3-63 characters, no `..`). */
export const storageBucketSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
  .refine((bucket) => !bucket.includes('..'), 'not a bucket name');

/**
 * An endpoint URL as typed: http(s), parsed, at most 300 characters. The server checks the rest (https unless the
 * deployment allows otherwise, no user info, query or fragment) and answers with its own codes.
 */
export const storageEndpointSchema = z
  .string()
  .trim()
  .max(STORAGE_LIMITS.endpointMax)
  .refine((text) => {
    try {
      const url = new URL(text);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'not an http(s) URL');

/** An absolute FTP folder: segments of safe characters, `/` between them, no `.` or `..` segment. The regex is linear. */
export const STORAGE_FTP_FOLDER = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]*$/;

export const storageFtpFolderSchema = z
  .string()
  .max(STORAGE_LIMITS.folderMax)
  .regex(STORAGE_FTP_FOLDER)
  .refine((folder) => !folder.split('/').some((segment) => segment === '.' || segment === '..'), 'no . or .. segment');

/** An FTP host: a DNS name (letters of any script, digits, `-`, `.`) or an IP literal (IPv6 in brackets or bare). */
export const storageFtpHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^(?:\[[0-9A-Fa-f:.]{2,45}\]|[0-9A-Fa-f:.]{2,45}|[^\s/?#@:[\]\\%]+)$/u);

const port = z.number().int().min(1).max(65_535);
const copies = z.enum(storageCopiesValues);

const r2Location = z.strictObject({
  accountId: z.string().regex(/^[0-9a-f]{32}$/),
  jurisdiction: z.enum(['none', 'eu', 'fedramp']).default('none'),
  privateBucket: storageBucketSchema,
  mediaBucket: storageBucketSchema,
  encrypt: z.boolean().default(false),
  copies: copies.optional(),
});

const arvanRegion = z.preprocess(
  (value) => (typeof value === 'string' ? (storageArvanRegionAliases[value] ?? value) : value),
  z.enum(storageArvanRegions),
);

const arvanLocation = z.strictObject({
  region: arvanRegion,
  /** A tier or region the build does not know (an https URL); unset: `https://s3.<region>.arvanstorage.ir`. */
  endpoint: storageEndpointSchema.nullable().default(null),
  privateBucket: storageBucketSchema,
  mediaBucket: storageBucketSchema,
  /** Always encrypted (a backup that no state reach can read), and of the largest size only. */
  encrypt: z.literal(true).default(true),
  copies: z.literal('largest').default('largest'),
});

const s3EndpointLocation = (region: string) =>
  z.strictObject({
    endpoint: storageEndpointSchema,
    region: z.string().regex(/^[a-z0-9-]{2,40}$/).default(region),
    privateBucket: storageBucketSchema,
    mediaBucket: storageBucketSchema,
    encrypt: z.boolean().default(false),
    copies: copies.optional(),
  });

const ftpLocation = z.strictObject({
  host: storageFtpHostSchema,
  port: port.default(21),
  folder: storageFtpFolderSchema,
  encrypt: z.boolean().default(true),
  copies: copies.optional(),
});

/** Two different buckets; `copies` defaults to `largest` for encrypted members. */
function finishLocation<T extends { encrypt: boolean; copies?: StorageCopies | undefined; privateBucket?: string; mediaBucket?: string }>(
  value: T,
  ctx: z.RefinementCtx,
): Omit<T, 'copies'> & { copies: StorageCopies } {
  if (value.privateBucket !== undefined && value.privateBucket === value.mediaBucket) {
    ctx.addIssue({ code: 'custom', path: ['mediaBucket'], message: 'the two buckets must differ' });
  }
  return { ...value, copies: value.copies ?? storageDefaultCopies(value.encrypt) };
}

/** What the panel sends as a new member's location, per type (strict). */
export const storageLocationSchemas = {
  r2: r2Location.transform(finishLocation),
  arvan: arvanLocation.transform(finishLocation),
  minio: s3EndpointLocation('us-east-1').transform(finishLocation),
  generic: s3EndpointLocation('auto').transform(finishLocation),
  ftp: ftpLocation.transform(finishLocation),
} as const;

export type StorageLocationInput<T extends StorageType> = z.input<(typeof storageLocationSchemas)[T]>;
export type StorageLocation<T extends StorageType> = z.output<(typeof storageLocationSchemas)[T]>;
export type AnyStorageLocation = StorageLocation<StorageType>;

const s3SettingsShape = (type: Exclude<StorageType, 'ftp'>) => ({
  pathStyle: z.boolean().default(true),
  maxRps: z.number().int().min(STORAGE_LIMITS.maxRps.min).max(STORAGE_LIMITS.maxRps.max).default(storageTypeDefaults[type].maxRps),
  concurrency: z.number().int().min(STORAGE_LIMITS.s3Concurrency.min).max(STORAGE_LIMITS.s3Concurrency.max).default(storageTypeDefaults[type].concurrency),
  timeoutMs: z.number().int().min(STORAGE_LIMITS.timeoutMs.min).max(STORAGE_LIMITS.timeoutMs.max).default(storageTypeDefaults[type].timeoutMs),
});

const arvanSettingsShape = {
  ...s3SettingsShape('arvan'),
  /** The SigV4 region; unset: the region itself. */
  signingRegion: z.string().regex(/^[a-z0-9-]{2,40}$/).nullable().default(null),
};

/** A SHA-256 certificate fingerprint as `openssl x509 -fingerprint -sha256` prints it (colons and case are dropped). */
export const storageCertSha256Schema = z
  .string()
  .trim()
  .transform((text) => text.replace(/^sha256\s*fingerprint\s*=\s*/i, '').replaceAll(':', '').toLowerCase())
  .pipe(z.string().regex(/^[0-9a-f]{64}$/));

const ftpSettingsShape = {
  /** Explicit FTPS (AUTH TLS), implicit FTPS, or plain FTP (only where the deployment allows insecure transport). */
  protocol: z.enum(['ftps', 'ftps_implicit', 'ftp']).default('ftps'),
  /** `verify`: a certificate chain and name that verify; `pin`: the certificate whose fingerprint the owner pasted. */
  tls: z.enum(['verify', 'pin']).default('verify'),
  certSha256: storageCertSha256Schema.nullable().default(null),
  concurrency: z.number().int().min(STORAGE_LIMITS.ftpConcurrency.min).max(STORAGE_LIMITS.ftpConcurrency.max).default(storageTypeDefaults.ftp.concurrency),
  /** Commands per second. */
  maxCps: z.number().int().min(STORAGE_LIMITS.ftpMaxCps.min).max(STORAGE_LIMITS.ftpMaxCps.max).default(storageTypeDefaults.ftp.maxRps),
  /** A listing that reaches this many entries is never taken as complete. */
  listCap: z.number().int().min(STORAGE_LIMITS.listCap.min).max(STORAGE_LIMITS.listCap.max).default(9_000),
  timeoutMs: z.number().int().min(STORAGE_LIMITS.timeoutMs.min).max(STORAGE_LIMITS.timeoutMs.max).default(storageTypeDefaults.ftp.timeoutMs),
};

function pinNeedsFingerprint(value: { protocol: string; tls: string; certSha256: string | null }, ctx: z.RefinementCtx): void {
  if (value.tls === 'pin' && value.certSha256 === null && value.protocol !== 'ftp') {
    ctx.addIssue({ code: 'custom', path: ['certSha256'], message: 'a pinned certificate needs its fingerprint' });
  }
}

/** What the panel sends as a member's settings, per type (strict; defaults filled). */
export const storageSettingsSchemas = {
  r2: z.strictObject(s3SettingsShape('r2')),
  arvan: z.strictObject(arvanSettingsShape),
  minio: z.strictObject(s3SettingsShape('minio')),
  generic: z.strictObject(s3SettingsShape('generic')),
  ftp: z.strictObject(ftpSettingsShape).superRefine(pinNeedsFingerprint),
} as const;

export type StorageSettings<T extends StorageType> = z.output<(typeof storageSettingsSchemas)[T]>;
export type AnyStorageSettings = StorageSettings<StorageType>;

const secretText = (max: number) => z.string().min(1).max(max).refine(noControl, 'no control characters');
const noSpace = (max: number) => z.string().min(1).max(max).regex(/^\S+$/, 'no spaces').refine(noControl, 'no control characters');

const s3Secrets = z.strictObject({ accessKeyId: noSpace(256), secretAccessKey: noSpace(512) });
const ftpSecrets = z.strictObject({ username: secretText(256), password: secretText(512) });

/** The write-only fields per type. */
export const storageSecretSchemas = {
  r2: s3Secrets,
  arvan: s3Secrets,
  minio: s3Secrets,
  generic: s3Secrets,
  ftp: ftpSecrets,
} as const;

export const storageSecretFields = {
  s3: ['accessKeyId', 'secretAccessKey'],
  ftp: ['username', 'password'],
} as const satisfies Record<StorageKind, readonly string[]>;

export type StorageSecrets<T extends StorageType> = z.output<(typeof storageSecretSchemas)[T]>;

/** The fields of a member that a save may never change (they are its identity and its stored form). */
export const storageLockedFields = ['location', 'encrypt', 'copies', 'type', 'kind', 'preset'] as const;

/** A member's name: 1-40 characters, no control characters. */
export const storageMemberNameSchema = z.string().trim().min(1).max(STORAGE_LIMITS.nameMax).refine(noControl, 'no control characters');

// Stored forms, read leniently (old rows may lack fields added later; unknown fields are dropped).

/** A stored location: the typed fields plus `canon` (an FTP member's canonical place string, written by the API). */
export const storageStoredLocationSchemas = {
  r2: z.object({ accountId: z.string(), jurisdiction: z.enum(['none', 'eu', 'fedramp']).catch('none'), privateBucket: z.string(), mediaBucket: z.string() }),
  arvan: z.object({ region: arvanRegion, endpoint: z.string().nullable().catch(null), privateBucket: z.string(), mediaBucket: z.string() }),
  minio: z.object({ endpoint: z.string(), region: z.string().catch('us-east-1'), privateBucket: z.string(), mediaBucket: z.string() }),
  generic: z.object({ endpoint: z.string(), region: z.string().catch('auto'), privateBucket: z.string(), mediaBucket: z.string() }),
  ftp: z.object({ host: z.string(), port: z.number().int(), folder: z.string(), canon: z.string().optional() }),
} as const;

export type StoredStorageLocation<T extends StorageType> = z.output<(typeof storageStoredLocationSchemas)[T]>;

/** Stored settings: the panel's schemas without strictness, so a field added later takes its default. */
export const storageStoredSettingsSchemas = {
  r2: z.object(s3SettingsShape('r2')),
  arvan: z.object(arvanSettingsShape),
  minio: z.object(s3SettingsShape('minio')),
  generic: z.object(s3SettingsShape('generic')),
  ftp: z.object(ftpSettingsShape).superRefine(pinNeedsFingerprint),
} as const;

// ─── What the worker records per member (storage_member_state), read leniently ───
//
// The worker writes these shapes (times in epoch ms); the API reads them for
// the panel. A field that does not parse reads as absent, never as a failed
// page. They carry codes and counts only: never a key, bucket, host, folder,
// key id or certificate.

const epochMs = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
/** A code word (an error class, a proof outcome, a step's failure). */
export const storageCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);

/** The steps of a Test (D26), S3 and FTP together. */
export const storageTestSteps = [
  'connect',
  'tls',
  'login',
  'folder',
  'versioning',
  'objectLock',
  'marks',
  'places',
  'dedicated',
  'write',
  'rename',
  'renameOver',
  'read',
  'list',
  'delete',
  'gone',
  'images',
  'rmd',
  'rate',
] as const;
export type StorageTestStep = (typeof storageTestSteps)[number];

/**
 * The code of the S3 Test's `images` step when calls on photo-named keys are refused (403) while the same calls on
 * plain names are answered, or a photo-named key still answers after its DELETE while a plain twin is proven gone:
 * something between the deployment and the bucket (a CDN, a proxy, a public bucket domain) changes signed requests
 * for image files (every copy would fail) or answers them from its cache (deletes are never proven).
 */
export const STORAGE_REQUEST_ALTERED = 'request_altered';

export const storageListModes = ['mlsd', 'list-a', 'list'] as const;

const storageStoredTestStepSchema = z.object({ step: z.enum(storageTestSteps), ok: z.boolean(), ms: count, code: storageCodeSchema.optional().catch(undefined) });

/**
 * storage_member_state.last_test: `settingsVersion` is the version the Test ran under. Its steps are read one by one:
 * a step this build does not know (written by a newer worker during a deploy) is left out, the others are kept.
 */
export const storageStoredTestSchema = z.object({
  at: epochMs,
  ok: z.boolean(),
  settingsVersion: z.string().max(64),
  steps: z
    .array(z.unknown())
    .max(40)
    .catch([])
    .transform((items) => items.flatMap((item) => {
      const step = storageStoredTestStepSchema.safeParse(item);
      return step.success ? [step.data] : [];
    })),
  listMode: z.enum(storageListModes).optional().catch(undefined),
  rateCodes: z.array(storageCodeSchema).max(10).optional().catch(undefined),
  /** false: the listing found keys outside our grammar (turning on needs the acknowledgement). */
  dedicated: z.boolean().optional().catch(undefined),
});
export type StorageStoredTest = z.infer<typeof storageStoredTestSchema>;

/** storage_member_state.last_check (the daily check; on the primary also the held check of D15). */
export const storageStoredCheckSchema = z.object({
  at: epochMs,
  sampled: count.catch(0),
  missing: count.catch(0),
  mismatched: count.catch(0),
  sourceMissing: count.catch(0),
  heldMissing: count.catch(0),
  heldRestored: count.catch(0),
  /** The primary only: when the held check last completed (every held head's recorded sizes checked). */
  heldCheckedAt: epochMs.optional().catch(undefined),
});
export type StorageStoredCheck = z.infer<typeof storageStoredCheckSchema>;

/** storage_member_state.last_sweep. */
export const storageStoredSweepSchema = z.object({
  at: epochMs,
  ok: z.boolean(),
  /** Why the member was not swept (unreadable, breaker open, needs a Test), when it was not. */
  skipped: storageCodeSchema.nullable().optional().catch(null),
  tmpStuck: count.catch(0),
});
export type StorageStoredSweep = z.infer<typeof storageStoredSweepSchema>;

export const storageWalkModes = ['sync', 'repair', 'orphans', 'empty'] as const;
export type StorageWalkMode = (typeof storageWalkModes)[number];

/** storage_member_state.walk (the cursor is the worker's own and is never shown). */
export const storageStoredWalkSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  mode: z.enum(storageWalkModes),
  startedAt: epochMs,
  scanned: count.catch(0),
  copied: count.catch(0),
  skipped: count.catch(0),
  sourceMissing: count.catch(0),
  failed: count.catch(0),
  deleted: count.catch(0),
  held: count.catch(0),
  done: z.boolean().catch(false),
  endedAt: epochMs.nullable().optional().catch(null),
  error: storageCodeSchema.nullable().optional().catch(null),
  /** A run that ended with its next run delayed (a back-off, a wait for held keys): when that run is due. */
  waitUntil: epochMs.nullable().optional().catch(null),
});
export type StorageStoredWalk = z.infer<typeof storageStoredWalkSchema>;

/** What a member's state may warn about (D5, D14, D15, D16). */
export const storageNoticeCodes = ['moved', 'place_changed', 'location_conflict', 'primary_versioning', 'orphan_brake', 'held_missing'] as const;
export type StorageNoticeCode = (typeof storageNoticeCodes)[number];

export const storageNoticeSchema = z.object({ code: z.enum(storageNoticeCodes), at: epochMs, count: count.optional().catch(undefined) });
export type StorageNotice = z.infer<typeof storageNoticeSchema>;

/** storage_member_state.notice: one notice or a list of them; unknown entries are dropped. */
export function storageNoticesOf(value: unknown): StorageNotice[] {
  const list = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  const out: StorageNotice[] = [];
  for (const entry of list) {
    const parsed = storageNoticeSchema.safeParse(entry);
    if (parsed.success && !out.some((n) => n.code === parsed.data.code)) out.push(parsed.data);
  }
  return out;
}

export const storageBucketVerdicts = ['off', 'versioning_on', 'object_lock_on', 'versioning_unknown'] as const;
export type StorageBucketVerdictWord = (typeof storageBucketVerdicts)[number];
export const storageBuckets = ['private', 'media', 'folder'] as const;

/** storage_member_state.bucket_verdict: the member's versioning and object-lock verdicts and when they were read. */
export const storageStoredVerdictSchema = z.object({
  at: epochMs,
  verdict: z.enum(storageBucketVerdicts),
  hint: z.literal('bucket_read_actions').nullable().optional().catch(null),
  buckets: z
    .array(z.object({ bucket: z.enum(storageBuckets), versioning: z.enum(storageBucketVerdicts), objectLock: z.enum(storageBucketVerdicts) }))
    .max(3)
    .catch([]),
});
export type StorageStoredVerdict = z.infer<typeof storageStoredVerdictSchema>;

/** A lenient read of one of the shapes above: anything that does not parse is null. */
export function storageStoredOf<T>(schema: z.ZodType<T>, value: unknown): T | null {
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * What each process reports of the pool in `prov:applied` (`storage`): the
 * pool rev its view holds, and (the worker) the members whose seals it could
 * not open with its keys.
 */
export const storageAppliedSchema = z.object({
  rev: z.number().int().nonnegative(),
  unreadable: z.array(z.number().int().nonnegative()).max(200).optional().catch(undefined),
});
export type StorageApplied = z.infer<typeof storageAppliedSchema>;

/** The dashboard's "recent storage changes" (`st:recent`, D25): what happened, to which member, when. */
export const storageRecentActions = ['create', 'on', 'keys', 'settings', 'mark', 'abandon'] as const;
export type StorageRecentAction = (typeof storageRecentActions)[number];
export const storageRecentSchema = z.object({ at: epochMs, action: z.enum(storageRecentActions), memberName: z.string().min(1).max(STORAGE_LIMITS.nameMax) });
export type StorageRecent = z.infer<typeof storageRecentSchema>;
/** Entries kept, and how long one is shown. */
export const STORAGE_RECENT_MAX = 20;
export const STORAGE_RECENT_MS = 7 * 24 * 3_600_000;

/** Pending deletes escalate (D27): a warning on the card after a day, a red banner after 7, a decision asked after 30. */
export const STORAGE_ALERT_MS = { warn: 24 * 3_600_000, red: 7 * 24 * 3_600_000, decide: 30 * 24 * 3_600_000 } as const;

/** Abandon needs this long of failed calls (D18, O7). */
export const STORAGE_ABANDON_AFTER_MS = 14 * 24 * 3_600_000;
/** Turning on needs a passing Test this recent (D26). */
export const STORAGE_TEST_FRESH_MS = 30 * 60_000;
/** The held check counts for this long (D15). */
export const STORAGE_HELD_CHECK_MS = 24 * 3_600_000;
/** The grace before an empty walk starts (D18). */
export const STORAGE_EMPTY_GRACE_MS = 10 * 60_000;
/** Writes per hour per admin, shared with the provider writes; Tests and resyncs have their own. */
export const STORAGE_TESTS_PER_HOUR = 10;
export const STORAGE_RESYNCS_PER_HOUR = 10;

// ─── Admin routes (/v1/admin/storage*, the owner only, with the second factor) ───

/** A member id in a path. */
export const adminStorageParamsSchema = z.object({ id: z.string().regex(/^(0|[1-9][0-9]{0,2})$/) });

/** The hash a write must name (the member row and its readiness as the panel read them). */
export const storageBaseVersionSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

/**
 * `POST /v1/admin/storage/members`: a new member, off. The location,
 * settings and secrets are checked per type by the server, field by field
 * (422 with a pointer and a code), so they are open objects here.
 */
export const adminStorageCreateSchema = z.strictObject({
  type: storageTypeSchema,
  name: z.string().max(200),
  location: z.record(z.string(), z.unknown()),
  settings: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.string().max(2_048)),
});
export type AdminStorageCreate = z.infer<typeof adminStorageCreateSchema>;

/**
 * `PUT /v1/admin/storage/members/{id}`: the name, settings and the secret
 * fields typed now (a field left out or empty keeps its seal). A location,
 * `encrypt` or `copies` field is refused (`location_locked`). A pinned
 * certificate's fingerprint is kept unless a new one is pasted. Any change of
 * settings or secrets leaves the member "Needs a Test".
 */
export const adminStorageUpdateSchema = z
  .object({
    baseVersion: storageBaseVersionSchema,
    name: z.string().max(200).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    secrets: z.record(z.string(), z.string().max(2_048)).optional(),
  })
  .catchall(z.unknown());
export type AdminStorageUpdate = z.infer<typeof adminStorageUpdateSchema>;

/** `PUT /v1/admin/storage/members/{id}/state`: on needs the typed name (and the acknowledgement when not dedicated). */
export const adminStorageStateSchema = z.strictObject({
  baseVersion: storageBaseVersionSchema,
  enabled: z.boolean(),
  confirmName: z.string().max(200).optional(),
  notDedicatedAck: z.literal(true).optional(),
});
export type AdminStorageState = z.infer<typeof adminStorageStateSchema>;

/** `PUT /v1/admin/storage/members/{id}/backups`: the database backup copies on or off (on: the store on and its current settings tested). */
export const adminStorageBackupsSchema = z.strictObject({
  baseVersion: storageBaseVersionSchema,
  on: z.boolean(),
});
export type AdminStorageBackups = z.infer<typeof adminStorageBackupsSchema>;

/** `never_on`: a store never turned on and owing no delete is removed at once, reachable or not (its Test's mark and probes may stay there). */
export const storageRemoveModes = ['empty', 'abandon', 'wiped', 'same_store', 'never_on'] as const;
export type StorageRemoveMode = (typeof storageRemoveModes)[number];

/** `POST /v1/admin/storage/members/{id}/remove`. */
export const adminStorageRemoveSchema = z.strictObject({
  baseVersion: storageBaseVersionSchema,
  confirmName: z.string().max(200),
  mode: z.enum(storageRemoveModes),
  /** Abandon: "Copies may stay on {name}". */
  copiesMayStay: z.literal(true).optional(),
  /** Wiped or same store, when held heads are owed there: "{n} photos under a legal hold were checked on the primary". */
  heldChecked: z.literal(true).optional(),
});
export type AdminStorageRemove = z.infer<typeof adminStorageRemoveSchema>;

/** `POST /v1/admin/storage/members/{id}/mark`: a new identity mark, typed name. */
export const adminStorageMarkSchema = z.strictObject({ baseVersion: storageBaseVersionSchema, confirmName: z.string().max(200) });
export type AdminStorageMark = z.infer<typeof adminStorageMarkSchema>;

/** `POST …/test` and `POST …/resync` take no fields (`baseVersion` optional on a resync). */
export const adminStorageTestSchema = z.strictObject({});
export const adminStorageResyncSchema = z.strictObject({ baseVersion: storageBaseVersionSchema.optional() });

export const storageRoles = ['primary', 'mirror', 'backup', 'off', 'emptying', 'abandoned', 'retired'] as const;
export type StorageRole = (typeof storageRoles)[number];

/** The state badge of a card (none for a member that is off or given up). */
export const storageStates = ['synced', 'copying', 'behind', 'never', 'walkNeeded', 'needsTest', 'unreadable', 'unreachable', 'heldWait'] as const;
export type StorageState = (typeof storageStates)[number];

/** Why a remove option is not offered now (null: offered). */
export const storageRemoveBlocks = [
  'primary',
  'not_off',
  'retired',
  'not_retired',
  'not_failing_long_enough',
  'test_not_failed',
  'changed_since_success',
  'held_objects',
] as const;
export type StorageRemoveBlock = (typeof storageRemoveBlocks)[number];

const counterDay = z.object({
  copied: count,
  copyFailed: count,
  deleted: count,
  deleteFailed: count,
  skipped: count,
  sourceMissing: count,
});

/** Where a member is, as the owner-only page shows it (never in an audit row or a log). */
export const adminStorageLocationViewSchema = z.object({
  endpoint: z.string().nullable(),
  region: z.string().nullable(),
  accountId: z.string().optional(),
  jurisdiction: z.string().optional(),
  privateBucket: z.string().optional(),
  mediaBucket: z.string().optional(),
  host: z.string().optional(),
  port: z.number().int().optional(),
  folder: z.string().optional(),
});
export type AdminStorageLocationView = z.infer<typeof adminStorageLocationViewSchema>;

const secretView = z.object({
  set: z.boolean(),
  fingerprint: z.string().regex(/^[0-9a-f]{12}$/).nullable(),
  unreadable: z.boolean(),
  /** A keyed fingerprint (it cannot be compared with a plain hash). */
  keyed: z.boolean(),
});

// ─── Database backup copies ─────────────────────────────────────────────────

/** Only the done backup runs that finished this recently are measured (the backup task runs nightly). */
export const STORAGE_BACKUP_RUNS_MS = 26 * 3_600_000;
/** A done run whose file is not on a marked store this long after the run ended makes that store `late`. */
export const STORAGE_BACKUP_LATE_AFTER_MS = 2 * 3_600_000;
/** A backup file is copied in parts of this size (S3 multipart; a file under it goes in one PUT). */
export const STORAGE_BACKUP_PART_BYTES = 16 * 1024 * 1024;
/** A backup file above this size is not copied (`too_large`). */
export const STORAGE_BACKUP_MAX_BYTES = 50 * 1024 ** 3;

/**
 * A marked store's backup copies: `failing` when the last attempt failed, `late` when a done run of the last 26 hours
 * is not there 2 hours after it ended, `none` without any copy, else `ok`.
 */
export const storageBackupStates = ['ok', 'late', 'failing', 'none'] as const;
export type StorageBackupState = (typeof storageBackupStates)[number];
/** Why the last attempt failed: the pool's error list, a file above the size limit, and a local file that could not be read. */
export const storageBackupCodes = [...storageDeleteError.names, 'too_large', 'local_read'] as const;
export type StorageBackupCode = (typeof storageBackupCodes)[number];

export const storageBackupViewSchema = z.object({
  /** New backup files are copied there while the store is on. */
  on: z.boolean(),
  /** The newest copy's run time (its file's stamp), or null without one. */
  newestAt: timeSchema.nullable(),
  /** The newest copy's size, or null without one. */
  sizeBytes: count.nullable(),
  /** The copies recorded there (each removed once its delete is proven). */
  copies: count,
  /** Null for a store that is not marked (its copies and newest copy still show while it holds some). */
  state: z.enum(storageBackupStates).nullable(),
  /** With `failing`: the last attempt's code. */
  code: z.enum(storageBackupCodes).nullable(),
  /** When the last attempt ended (copied or failed); null before any, and for a store that is not marked. */
  triedAt: timeSchema.nullable(),
});
export type StorageBackupView = z.infer<typeof storageBackupViewSchema>;

/** The worst of some stores' states (`failing`, then `late`, then `none`), or null without any. */
export function storageBackupWorst(states: readonly StorageBackupState[]): StorageBackupState | null {
  for (const state of ['failing', 'late', 'none', 'ok'] as const) if (states.includes(state)) return state;
  return null;
}

/** The state of a marked store's backup copies (see {@link storageBackupStates}); a run's file is there when the newest copy is not older than the run's start. */
export function storageBackupState(input: {
  newestStampMs: number | null;
  lastAttempt: { ok: boolean } | null;
  doneRuns: readonly { startedMs: number; finishedMs: number }[];
  nowMs: number;
}): StorageBackupState {
  if (input.lastAttempt !== null && !input.lastAttempt.ok) return 'failing';
  const late = input.doneRuns.some(
    (run) =>
      input.nowMs - run.finishedMs <= STORAGE_BACKUP_RUNS_MS &&
      input.nowMs - run.finishedMs > STORAGE_BACKUP_LATE_AFTER_MS &&
      (input.newestStampMs === null || input.newestStampMs < Math.floor(run.startedMs / 1_000) * 1_000),
  );
  if (late) return 'late';
  return input.newestStampMs === null ? 'none' : 'ok';
}

export const adminStorageMemberSchema = z.object({
  id: z.number().int().nonnegative(),
  kind: z.enum(storageKinds),
  type: storageTypeSchema,
  status: z.enum(storageMemberStatuses),
  name: z.string(),
  role: z.enum(storageRoles),
  source: z.enum(storageMemberSources),
  encrypt: z.boolean(),
  copies: z.enum(storageCopiesValues),
  everOn: z.boolean(),
  /** null for a retired deployment store (its old places are not listed). */
  location: adminStorageLocationViewSchema.nullable(),
  /** The settings as stored (the pinned certificate's fingerprint is never shown: `pinned` says whether one is set). */
  settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  pinned: z.boolean(),
  secrets: z.record(z.string(), secretView),
  /** The keyed fingerprint of the location (what audit rows show). */
  locationFingerprint: z.string().nullable(),
  state: z.enum(storageStates).nullable(),
  /**
   * On, and not every live process has loaded the settings that turned it on yet (readiness waits for them): shown
   * instead of `copying`, `behind` or `never` until they have. Absent from answers before this field existed.
   */
  starting: z.boolean().optional(),
  inSync: z.boolean(),
  needsTest: z.boolean(),
  markMissing: z.boolean(),
  walk: z
    .object({
      mode: z.enum(storageWalkModes),
      startedAt: timeSchema,
      endedAt: timeSchema.nullable(),
      done: z.boolean(),
      /**
       * The walk's lease is held now (a resync is refused meanwhile). A walk that waits for its next run may still hold
       * it until its time-out: `waitingUntil` tells it apart.
       */
      running: z.boolean(),
      /**
       * Its next run is delayed (a back-off after a failed run, a wait for held keys) until this time: nothing of it
       * runs meanwhile, whatever `running` says. Absent from answers before this field existed.
       */
      waitingUntil: timeSchema.nullable().optional(),
      scanned: count,
      copied: count,
      skipped: count,
      sourceMissing: count,
      failed: count,
      deleted: count,
      held: count,
      error: z.string().nullable(),
    })
    .nullable(),
  walkNeeded: z.object({ at: timeSchema, reason: z.string() }).nullable(),
  behindSince: timeSchema.nullable(),
  syncedAt: timeSchema.nullable(),
  lastTest: z
    .object({
      at: timeSchema,
      ok: z.boolean(),
      /** Run under the member's current keys and settings. */
      current: z.boolean(),
      steps: z.array(z.object({ step: z.enum(storageTestSteps), ok: z.boolean(), ms: count, code: z.string().optional() })),
      listMode: z.enum(storageListModes).nullable(),
      rateCodes: z.array(z.string()),
      dedicated: z.boolean().nullable(),
    })
    .nullable(),
  lastCheck: storageStoredCheckSchema.omit({ at: true, heldCheckedAt: true }).extend({ at: timeSchema }).nullable(),
  lastSweep: z.object({ at: timeSchema, ok: z.boolean(), skipped: z.string().nullable(), tmpStuck: count }).nullable(),
  bucketVerdict: z
    .object({
      at: timeSchema,
      verdict: z.enum(storageBucketVerdicts),
      hint: z.literal('bucket_read_actions').nullable(),
      buckets: z.array(z.object({ bucket: z.enum(storageBuckets), versioning: z.enum(storageBucketVerdicts), objectLock: z.enum(storageBucketVerdicts) })),
    })
    .nullable(),
  breaker: z.object({ state: z.enum(['closed', 'open']), since: timeSchema.nullable(), code: z.string().nullable() }),
  failingSince: timeSchema.nullable(),
  lastOkAt: timeSchema.nullable(),
  notices: z.array(z.object({ code: z.enum(storageNoticeCodes), at: timeSchema, count: count.nullable() })),
  counters: z.object({ today: counterDay, week: counterDay, lastError: z.object({ code: z.string(), at: timeSchema }).nullable() }),
  repairCount: count,
  repairOver: z.boolean(),
  /** Open delete targets (counted up to a cap), the oldest one no hold names, and the held ones; null when not read (a write's answer). */
  pendingDeletes: z.object({ count, capped: z.boolean(), oldestAt: timeSchema.nullable(), held: count }).nullable(),
  /** Why each way of removing it is not offered now (null: offered); the primary offers none. */
  remove: z.object({
    empty: z.enum(storageRemoveBlocks).nullable(),
    abandon: z.enum(storageRemoveBlocks).nullable(),
    wiped: z.enum(storageRemoveBlocks).nullable(),
    sameStore: z.enum(storageRemoveBlocks).nullable(),
  }),
  /** The database backup copies: null where they are never offered (the deployment store, an old one). Absent from answers before this field existed. */
  backups: storageBackupViewSchema.nullable().optional(),
  version: storageBaseVersionSchema,
  updatedAt: timeSchema,
  updatedBy: adminRefSchema.nullable(),
});
export type AdminStorageMember = z.infer<typeof adminStorageMemberSchema>;

const queueCounts = z.object({ waiting: count, active: count, delayed: count, failed: count });

/** `GET /v1/admin/storage`. */
export const adminStoragePoolSchema = z.object({
  primaryId: z.number().int().nonnegative(),
  rev: z.number().int().nonnegative(),
  /** The primary first, then by id. */
  members: z.array(adminStorageMemberSchema),
  /** The pool rev each live process applied (readiness waits for every one). */
  applied: z.array(z.object({ process: z.enum(['api', 'worker']), name: z.string(), rev: z.number().int().nonnegative(), at: timeSchema })),
  appliedKnown: z.boolean(),
  queue: z.object({ storage: queueCounts, control: queueCounts }).nullable(),
  /** The deployment's switches, and how long its database backups are kept (an abandon's crypto-shred completes once older ones expire). */
  flags: z.object({ insecure: z.boolean(), privateAllow: count, mfaOff: z.boolean(), backupKeepDays: count }),
  /** Members whose oldest open delete (no hold names it) waited more than a day: the 7- and 30-day banners read it. */
  alert: z.array(z.object({ id: z.number().int().nonnegative(), name: z.string(), since: timeSchema })),
  /** The held check of D15 on the primary: when it last completed, and whether a held object is missing. */
  heldCheck: z.object({ at: timeSchema.nullable(), missing: z.boolean() }),
  /** The repair sets' memory in kv-core next to its own figures (bytes; null when not readable). */
  memory: z.object({ repairBytes: count.nullable(), usedBytes: count.nullable(), maxBytes: count.nullable() }),
  /** About how many photos the primary holds (the planner's estimate), for the first-copy time of a turn-on. */
  photoEstimate: count,
  recent: z.array(z.object({ at: timeSchema, action: z.enum(storageRecentActions), memberName: z.string() })),
});
export type AdminStoragePool = z.infer<typeof adminStoragePoolSchema>;

/** A write's answer: the member as it is now (without its pending deletes, which the page reads), and the after-commit side. */
export const adminStorageWriteSchema = z.object({ member: adminStorageMemberSchema, sideEffects: sideEffectsSchema });
export type AdminStorageWrite = z.infer<typeof adminStorageWriteSchema>;

/** `POST …/test` (202): the Test is queued; the panel polls until `lastTest.at` moves. */
export const adminStorageTestQueuedSchema = z.object({ memberId: z.number().int().nonnegative(), queuedAt: timeSchema, sideEffects: sideEffectsSchema });

/** `POST …/resync` (202): a sync walk is queued. */
export const adminStorageResyncQueuedSchema = z.object({ memberId: z.number().int().nonnegative(), walkId: z.string(), sideEffects: sideEffectsSchema });

/** The dashboard's storage lines for the owner (`GET /v1/admin/stats/live`). */
export const adminStorageLiveSchema = z.object({
  alert: z.array(z.object({ id: z.number().int().nonnegative(), name: z.string(), since: timeSchema })),
  notices: z.array(z.object({ memberId: z.number().int().nonnegative(), name: z.string(), code: z.enum(storageNoticeCodes), at: timeSchema, count: count.nullable() })),
  recent: z.array(z.object({ at: timeSchema, action: z.enum(storageRecentActions), memberName: z.string() })),
});
export type AdminStorageLive = z.infer<typeof adminStorageLiveSchema>;
