import { createHash } from 'node:crypto';
import { storageDeleteError, type StorageDeleteError } from '@app/shared';
import {
  ProviderError,
  StorageDeadlineError,
  type STORAGE_QUEUE,
  type STORAGE_CTL_QUEUE,
  classifyS3Error,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { queueJob, queueJobsBulk, type LaterJob } from '../social/jobs.js';
import type { StoragePool } from './pool.js';

/**
 * What every storage job shares: the pool and the view it read at its start,
 * the re-arm that neither counts an attempt nor logs a failure, the queue
 * helpers, and the codes a failed call leaves (never a key, bucket, host,
 * folder or key id).
 */

/** Without a view loaded a job comes back after this long. */
export const NO_VIEW_RETRY_MS = 30_000;
/** A run that found no permit or slot (or a slow member) comes back after this long. */
export const BUSY_RETRY_MS = 30_000;
/** Reads of the primary's variants and of copies: a variant is far smaller. */
export const VARIANT_MAX_BYTES = 4 * 1024 * 1024;

/** The pool of this process and the view a job keeps to its end; null without a pool or before the first load. */
export function storageOf(context: JobContext): { pool: StoragePool; view: StorageView } | null {
  const pool = context.services.storage;
  const view = context.services.storagePool ?? pool?.view() ?? null;
  if (!pool || !view) return null;
  return { pool, view };
}

/** Puts the running job back in the delayed set (no attempt counted, no failure logged). */
export async function later(job: Job, context: JobContext, delayMs: number, data?: Record<string, unknown>): Promise<never> {
  if (!context.token) throw new Error('a delayed retry needs the job token');
  if (data) await job.updateData(data);
  await job.moveToDelayed(Date.now() + Math.max(0, Math.floor(delayMs)), context.token);
  throw new DelayedError();
}

export type StorageQueueName = typeof STORAGE_QUEUE | typeof STORAGE_CTL_QUEUE;

export async function addStorageJob(context: JobContext, job: LaterJob<StorageQueueName>): Promise<void> {
  await queueJob(context.redis, context.config.queuePrefix, job);
}

export async function addStorageJobs(context: JobContext, jobs: readonly LaterJob<StorageQueueName>[]): Promise<void> {
  await queueJobsBulk(context.redis, context.config.queuePrefix, jobs);
}

/** Whether a member's keys or settings changed since its last passing Test (no call, no proof, no walk until one passes). */
export function memberNeedsTest(member: StorageViewMember): boolean {
  return member.testedVersion !== member.settingsVersion;
}

/** The mirrors that are on (copies go to these), with a driver or not. */
export function mirrorsOn(view: StorageView): StorageViewMember[] {
  return [...view.members.values()].filter((m) => m.id !== view.primaryId && m.status === 'on').sort((a, b) => a.id - b.id);
}

/** The members that may hold a photo (the primary, members ever on): whose delete chains a delete wakes. */
export function deleteOwedMembers(view: StorageView, kind: 1 | 2): StorageViewMember[] {
  return [...view.members.values()].filter((m) => (kind === 1 && m.id === view.primaryId) || (m.id !== view.primaryId && m.everOn)).sort((a, b) => a.id - b.id);
}

/** A failed call's code (a class word, never its text): what counters, walks and targets keep. */
export function failureCode(type: StorageViewMember['type'], error: unknown): string {
  if (error instanceof StorageDeadlineError) return 'deadline';
  if (error instanceof ProviderError) {
    const c = classifyS3Error(type === 'ftp' ? 'generic' : type, error);
    return c.cls;
  }
  const code = (error as { code?: unknown; outboundCode?: unknown } | null)?.outboundCode ?? (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code)) return code;
  return 'other';
}

/** A failure's `storage_delete_targets.last_error` code. */
export function deleteErrorOf(code: string): number {
  const known: Record<string, StorageDeleteError> = {
    connection: 'connection',
    address_refused: 'connection',
    dns: 'connection',
    timeout: 'connection',
    auth: 'auth',
    rate_or_auth: 'rate_or_auth',
    bucket_missing: 'bucket_missing',
    clock_skew: 'clock_skew',
    throttle: 'throttle',
    redirect_refused: 'redirect_refused',
    versioning: 'versioning',
    mark_missing: 'mark_missing',
    temp_left: 'temp_left',
    deadline: 'deadline',
    aborted: 'deadline',
    not_proven: 'not_proven',
  };
  return storageDeleteError.code(known[code] ?? 'other');
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The current ISO week of a time (`2026W48`): an orphan candidate's first sighting, the weekly run's lease. */
export function isoWeek(ms: number): string {
  const date = new Date(Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}W${String(week).padStart(2, '0')}`;
}

/** A process's report in `prov:applied` counts while it is this fresh. */
const APPLIED_FRESH_MS = 3 * 60_000;

/**
 * The pool rev every live process (API and worker) reported applying (`prov:applied`, field `storage.rev`), for a
 * walk's readiness: a member is in sync only from a walk that started after each of them held its turn-on rev.
 */
export async function appliedRevs(context: Pick<JobContext, 'redis' | 'services'>, nowMs = Date.now()): Promise<number[]> {
  const hash = await context.redis.hgetall(context.services.keys.providersApplied());
  const revs: number[] = [];
  for (const [field, raw] of Object.entries(hash)) {
    if (!field.startsWith('api:') && !field.startsWith('worker:')) continue;
    try {
      const parsed = JSON.parse(raw) as { atMs?: unknown; storage?: { rev?: unknown } };
      if (typeof parsed.atMs !== 'number' || nowMs - parsed.atMs > APPLIED_FRESH_MS) continue;
      const rev = parsed.storage?.rev;
      revs.push(typeof rev === 'number' && Number.isSafeInteger(rev) ? rev : -1);
    } catch {
      // A malformed report counts as a process that has applied nothing.
      revs.push(-1);
    }
  }
  return revs;
}
