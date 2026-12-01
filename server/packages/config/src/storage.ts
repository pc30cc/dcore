import { isIP } from 'node:net';
import { z } from 'zod';
import { ConfigError, envBoolean, envUrl, type ConfigIssue } from './env.js';

/**
 * Object storage and the CDN in front of the media bucket (API and worker).
 * The S3 variables come together or not at all; without them the photo
 * routes answer 503 and the worker's photo jobs wait (development without
 * storage). In production they are required, and so is the CDN.
 */

const bucket = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be an S3 bucket name');

export const storageEnvShape = {
  /** `https://<account>.r2.cloudflarestorage.com`, `https://s3.<region>.amazonaws.com`, ...: what phones upload to (presigned URLs). */
  S3_ENDPOINT: envUrl(['https', 'http']).optional(),
  /**
   * The same store as the servers reach it on the internal network (`http://minio:9000`), for their own
   * reads, writes and deletes; unset: S3_ENDPOINT. Presigned URLs always name S3_ENDPOINT.
   */
  S3_INTERNAL_ENDPOINT: envUrl(['https', 'http']).optional(),
  S3_REGION: z.string().regex(/^[a-z0-9-]{2,40}$/, 'must be a region name such as auto or eu-central-1').default('auto'),
  /** Uploads (`u/<photoId>`): never public, never behind the CDN. */
  S3_BUCKET_PRIVATE: bucket.optional(),
  /** Stripped variants (`p/<photoId>/<blobVer>/<size>.webp`), served by the CDN with signed links. */
  S3_BUCKET_MEDIA: bucket.optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  /** `endpoint/bucket/key` (true) or `bucket.endpoint/key` (false). */
  S3_PATH_STYLE: envBoolean(true),
  S3_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/, 'must be an integer')
    .transform(Number)
    .pipe(z.number().int().min(500).max(120_000))
    .prefault('10000'),
  /** The CDN origin of the media bucket, e.g. https://cdn.example.com. */
  CDN_BASE_URL: envUrl(['https', 'http']).optional(),
  /** The secret the CDN (or its edge function) checks link signatures with. */
  CDN_SIGNING_KEY: z.string().min(16).optional(),
  /** `hmac` (an edge function checks `exp` and `sig`) or `bunny` (the CDN's token authentication). */
  CDN_SIGNING_SCHEME: z.enum(['hmac', 'bunny']).default('hmac'),
};

type StorageEnv = {
  NODE_ENV: 'development' | 'test' | 'production';
  S3_ENDPOINT?: string | undefined;
  S3_INTERNAL_ENDPOINT?: string | undefined;
  S3_REGION: string;
  S3_BUCKET_PRIVATE?: string | undefined;
  S3_BUCKET_MEDIA?: string | undefined;
  S3_ACCESS_KEY_ID?: string | undefined;
  S3_SECRET_ACCESS_KEY?: string | undefined;
  S3_PATH_STYLE: boolean;
  S3_TIMEOUT_MS: number;
  CDN_BASE_URL?: string | undefined;
  CDN_SIGNING_KEY?: string | undefined;
  CDN_SIGNING_SCHEME: 'hmac' | 'bunny';
};

export interface StorageConfig {
  /** Public: presigned URLs name it. */
  endpoint: string;
  /** The servers' own route to the store; undefined: `endpoint`. */
  internalEndpoint: string | undefined;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  pathStyle: boolean;
  privateBucket: string;
  mediaBucket: string;
  timeoutMs: number;
  cdn: { baseUrl: string; signingKey: string; scheme: 'hmac' | 'bunny' } | undefined;
}

const S3_KEYS = ['S3_ENDPOINT', 'S3_BUCKET_PRIVATE', 'S3_BUCKET_MEDIA', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;

/** The storage settings, or undefined when none are set (outside production). Throws ConfigError naming the variables. */
export function storageConfigOf(env: StorageEnv): StorageConfig | undefined {
  const issues: ConfigIssue[] = [];
  const set = S3_KEYS.filter((key) => env[key] !== undefined);
  const cdnSet = [env.CDN_BASE_URL, env.CDN_SIGNING_KEY].filter((v) => v !== undefined).length;
  if (set.length > 0 && set.length < S3_KEYS.length) {
    for (const key of S3_KEYS) if (env[key] === undefined) issues.push({ variable: key, message: 'required with the other S3_* variables' });
  }
  if (cdnSet === 1) {
    issues.push({ variable: env.CDN_BASE_URL === undefined ? 'CDN_BASE_URL' : 'CDN_SIGNING_KEY', message: 'CDN_BASE_URL and CDN_SIGNING_KEY come together' });
  }
  if (env.NODE_ENV === 'production') {
    if (set.length === 0) for (const key of S3_KEYS) issues.push({ variable: key, message: 'required in production' });
    if (cdnSet === 0) issues.push({ variable: 'CDN_BASE_URL', message: 'required in production (with CDN_SIGNING_KEY)' });
  }
  if (env.S3_INTERNAL_ENDPOINT !== undefined && set.length === 0) {
    issues.push({ variable: 'S3_INTERNAL_ENDPOINT', message: 'needs the S3_* variables of the same store' });
  }
  if (set.length === S3_KEYS.length && env.S3_BUCKET_PRIVATE === env.S3_BUCKET_MEDIA) {
    issues.push({ variable: 'S3_BUCKET_MEDIA', message: 'must differ from S3_BUCKET_PRIVATE (uploads are never public)' });
  }
  if (issues.length > 0) throw new ConfigError(issues);
  if (set.length === 0) return undefined;
  return {
    endpoint: env.S3_ENDPOINT!,
    internalEndpoint: env.S3_INTERNAL_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID!,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    pathStyle: env.S3_PATH_STYLE,
    privateBucket: env.S3_BUCKET_PRIVATE!,
    mediaBucket: env.S3_BUCKET_MEDIA!,
    timeoutMs: env.S3_TIMEOUT_MS,
    cdn:
      env.CDN_BASE_URL && env.CDN_SIGNING_KEY
        ? { baseUrl: env.CDN_BASE_URL, signingKey: env.CDN_SIGNING_KEY, scheme: env.CDN_SIGNING_SCHEME }
        : undefined,
  };
}

/**
 * The storage pool's switches (API and worker; the worker reads them all, the API the first two). Kept apart from
 * `storageEnvShape` so each app adds them to its own schema with its `.env.example`.
 */
export const storagePoolEnvShape = {
  /** Plain http and FTP to pool members: development only, refused in production. */
  STORAGE_ALLOW_INSECURE: envBoolean(false),
  /**
   * Private addresses a pool member may be reached at, one by one (comma or space separated, each bare or with /32
   * or /128): never a range, so no entry can cover the Docker gateway, the stack's subnet or the host's network.
   */
  STORAGE_PRIVATE_ALLOW: z.string().max(2_000).optional(),
  /** Storage slots of a worker process (copies, deletes, walks); slow members hold at most half of them. */
  STORAGE_CONCURRENCY: z.string().regex(/^\d+$/, 'must be an integer').transform(Number).pipe(z.number().int().min(1).max(64)).prefault('8'),
  /** Slots of the control lane (Tests, the tick, marks, the schedulers). */
  STORAGE_CTL_CONCURRENCY: z.string().regex(/^\d+$/, 'must be an integer').transform(Number).pipe(z.number().int().min(1).max(16)).prefault('2'),
  /** Requests per second the copies may read from the deployment store. */
  STORAGE_PRIMARY_MAX_RPS: z.string().regex(/^\d+$/, 'must be an integer').transform(Number).pipe(z.number().int().min(1).max(1_000)).prefault('50'),
  /** Entries a member's repair set may hold (about 60 bytes each in kv-core). */
  STORAGE_REPAIR_CAP: z.string().regex(/^\d+$/, 'must be an integer').transform(Number).pipe(z.number().int().min(1_000).max(1_000_000)).prefault('50000'),
};

type StoragePoolEnv = {
  NODE_ENV: 'development' | 'test' | 'production';
  STORAGE_ALLOW_INSECURE: boolean;
  STORAGE_PRIVATE_ALLOW?: string | undefined;
  STORAGE_CONCURRENCY: number;
  STORAGE_CTL_CONCURRENCY: number;
  STORAGE_PRIMARY_MAX_RPS: number;
  STORAGE_REPAIR_CAP: number;
};

export interface StoragePoolFlags {
  allowInsecure: boolean;
  /** Single addresses (as written; the outbound guard normalizes them). */
  privateAllow: string[];
  concurrency: number;
  ctlConcurrency: number;
  primaryMaxRps: number;
  repairCap: number;
}

/** One `STORAGE_PRIVATE_ALLOW` entry: a single IPv4 (optionally /32) or IPv6 (optionally /128) address. */
export function storagePrivateAllowEntries(text: string | undefined): { entries: string[]; invalid: number } {
  const entries: string[] = [];
  let invalid = 0;
  for (const entry of (text ?? '').split(/[\s,]+/).filter(Boolean)) {
    const match = /^(\[?)([^/\]]+)(\]?)(?:\/(\d{1,3}))?$/.exec(entry);
    const address = match?.[2] ?? '';
    const family = isIP(address);
    const prefix = match?.[4];
    if (!match || family === 0 || (match[1] === '[') !== (match[3] === ']') || (prefix !== undefined && Number(prefix) !== (family === 4 ? 32 : 128))) {
      invalid += 1;
      continue;
    }
    entries.push(address);
  }
  return { entries, invalid };
}

/** The pool's switches, checked; throws ConfigError naming the variable (never a value). */
export function storagePoolFlagsOf(env: StoragePoolEnv): StoragePoolFlags {
  const issues: ConfigIssue[] = [];
  if (env.NODE_ENV === 'production' && env.STORAGE_ALLOW_INSECURE) {
    issues.push({ variable: 'STORAGE_ALLOW_INSECURE', message: 'must not be true in production' });
  }
  const allow = storagePrivateAllowEntries(env.STORAGE_PRIVATE_ALLOW);
  if (allow.invalid > 0) issues.push({ variable: 'STORAGE_PRIVATE_ALLOW', message: 'takes single addresses only (bare, /32 or /128), never a range' });
  if (issues.length > 0) throw new ConfigError(issues);
  return {
    allowInsecure: env.STORAGE_ALLOW_INSECURE,
    privateAllow: allow.entries,
    concurrency: env.STORAGE_CONCURRENCY,
    ctlConcurrency: env.STORAGE_CTL_CONCURRENCY,
    primaryMaxRps: env.STORAGE_PRIMARY_MAX_RPS,
    repairCap: env.STORAGE_REPAIR_CAP,
  };
}
