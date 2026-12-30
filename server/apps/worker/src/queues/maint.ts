import { deleteStaleSessions, dropExpiredPartition, expiringPartitions, maintainPartitions, markActive, partitionParents, type PartitionAction } from '@app/db';
import { utcDay } from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { FIELDS_RESYNC_EVERY_MS, fieldsResyncJob } from '../content/fieldsResync.js';
import { lkRebuildJob } from '../deck/likeBuckets.js';
import { qualityJob } from '../deck/quality.js';
import { SOCIAL_MAP_EVERY_MS, socialMapJob, socialSweepJob } from '../deck/socialMap.js';
import { TRAVEL_EXPIRE_EVERY_MS, travelExpireJob } from '../deck/travelExpire.js';
import { releaseLease, takeLease } from '../lease.js';
import { recordMovedRun } from '../ops/runs.js';
import { deleteExpiredCallRows, settleDroppedMedia, sweepExpiringMedia } from './chatRetention.js';
import { crashSweepJob } from './crashSweep.js';
import { timerSweepJob } from './timerSweep.js';
import type { JobContext, QueueDefinition } from './types.js';

/**
 * Maintenance (queue `maint`), each run under a lease:
 *
 * - `partitions` (daily): for every registered parent,
 *   `partitions_maintain(parent)`, then `partition_drop_expired(parent)`
 *   again while it drops one, each its own statement (never a lock of one
 *   parent held while the next is touched). A lock timeout inside them
 *   (`*_deferred`) fails the run, which BullMQ retries two hours later, up
 *   to eight times a day. Runs as the worker's role, which is in
 *   `app_maint` (the API's is not). Before messages' drops, the expiring
 *   months' chat media are deleted, and the drops wait until that is done;
 *   after them, the files a hold kept in a month now dropped go. A store
 *   failure keeps every month (and what is left of those files) and fails
 *   the run (after the other parents) for the same retry. A media walk
 *   longer than its budget (five minutes) saves its place and moves the
 *   same job back to delayed for a minute (one job id; the queue's other
 *   jobs run in between, and no messages month is dropped until a run
 *   finishes the walk); each such run is recorded for the jobs page as a
 *   finished one (`recordMovedRun`). After the parents, the calls older
 *   than the messages' retention are deleted (`chatRetention.ts`).
 * - `timer-sweep` (daily): the unmatch purges, unsend clears and chat
 *   evidence copies that are overdue, queued again, and the files of
 *   purged conversations whose delete failed (`timerSweep.ts`).
 * - `active-drain` (daily, for yesterday): `la:<yyyymmdd>` read with SSCAN
 *   (not emptied: the stats roll-up reads it too; it expires by itself) into
 *   `users_mark_active()` in batches of up to 5,000 ids.
 * - `sessions-cleanup` (weekly): sessions revoked or expired more than 30
 *   days ago, deleted in primary-key chunks of 5,000.
 * - `lk-rebuild` (on demand, and every 15 minutes as a check that costs one
 *   EXISTS while `lk:ready` is there): the like buckets from `likes` after a
 *   Valkey loss (`deck/likeBuckets.ts`).
 * - `fields-resync` (armed by the panel's catalogue saves, and every 10
 *   minutes as a check that costs a few GETs when nothing is due): the deck's
 *   filter columns walked again, unconsented answers of a field made
 *   sensitive deleted, a held-back card version bump applied
 *   (`content/fieldsResync.ts`).
 * - `travel-expire` (every 5 minutes): stays elsewhere that have ended are
 *   cleared, so discovery goes back home (`deck/travelExpire.ts`).
 * - `social-map` (every 5 minutes): the social map's snapshot; `social-sweep`
 *   (hourly): waves older than 30 days deleted, plans 6 h past their start
 *   ended and deleted 30 days later (`deck/socialMap.ts`).
 * - `quality` (hourly): `sb:ids` rebuilt, and the like rates of discovery
 *   (`quality`, `giving`) of the people whose decision counters moved
 *   (`deck/quality.ts`).
 * - `crash-sweep` (daily): the app's faults and their stacks past
 *   `crash.reports.keep_days`, deleted (`crashSweep.ts`).
 */

export const MAINT_QUEUE = 'maint';
export const ACTIVE_BATCH = 5_000;
export const SESSIONS_CHUNK = 5_000;
export const SESSIONS_KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
const ID = /^[1-9][0-9]{0,18}$/;

export class PartitionsDeferredError extends Error {
  constructor(parents: readonly string[]) {
    super(`partition maintenance deferred by a lock timeout for ${parents.join(', ')}; retried later`);
    this.name = 'PartitionsDeferredError';
  }
}

/** The chat media of an expiring month could not all be deleted: every month is kept, and the run is retried. */
export class PartitionsMediaError extends Error {
  constructor(cause: unknown) {
    super('the chat media of an expiring messages partition were not all deleted; the partition is kept and retried later', { cause });
    this.name = 'PartitionsMediaError';
  }
}

const PARTITIONS_LEASE_MS = 15 * 60_000;
/** A partitions run whose media walk is not finished carries on this much later. */
export const PARTITIONS_CONTINUE_MS = 60_000;

export interface PartitionsResult {
  leased: boolean;
  parents: Record<string, PartitionAction[]>;
  /** Totals over every parent (the run recorder keeps a result's numbers): periods ensured, partitions dropped, actions deferred by a lock, partitions kept for a legal hold. */
  ensured: number;
  dropped: number;
  deferred: number;
  held: number;
  /** Chat media objects of expiring months deleted. */
  mediaObjects: number;
  /** Calls deleted past the messages' retention. */
  callsDeleted: number;
  /** The media walk stopped at its budget (a run without a job to move back returns this instead). */
  mediaMore: boolean;
}

/** What the partitions job needs of its BullMQ job: moving itself back to delayed, and what the run recorder reads. */
export type ContinuableJob = Pick<Job, 'id' | 'name' | 'queueName' | 'repeatJobKey' | 'attemptsMade' | 'opts' | 'processedOn' | 'finishedOn' | 'moveToDelayed'>;

export interface PartitionsOptions {
  /** The media walk's time budget (default: `RETENTION_BUDGET_MS`). */
  mediaBudgetMs?: number | undefined;
}

function partitionTotals(parents: Record<string, PartitionAction[]>): Pick<PartitionsResult, 'ensured' | 'dropped' | 'deferred' | 'held'> {
  const all = Object.values(parents).flat();
  const count = (...actions: string[]) => all.filter((a) => actions.includes(a.action)).length;
  return { ensured: count('ensure'), dropped: count('dropped'), deferred: count('ensure_deferred', 'drop_deferred'), held: count('drop_held') };
}

async function leased(context: JobContext, name: string, ttlMs: number): Promise<boolean> {
  return takeLease(context.redis, context.services.keys.jobLease(name), ttlMs, context.config.workerId);
}

export async function partitionsJob(context: JobContext, job?: ContinuableJob, options: PartitionsOptions = {}): Promise<PartitionsResult> {
  const { services, log } = context;
  if (!(await leased(context, 'maint-partitions', PARTITIONS_LEASE_MS))) {
    return { leased: false, parents: {}, ensured: 0, dropped: 0, deferred: 0, held: 0, mediaObjects: 0, callsDeleted: 0, mediaMore: false };
  }
  const lease = { key: services.keys.jobLease('maint-partitions'), holder: context.config.workerId, ttlMs: PARTITIONS_LEASE_MS };
  const parents: Record<string, PartitionAction[]> = {};
  const deferred: string[] = [];
  let mediaObjects = 0;
  let mediaFailure: unknown = null;
  let mediaMore = false;
  for (const parent of await partitionParents(services.pg)) {
    const actions = await maintainPartitions(services.pg, parent);
    if (actions.some((a) => a.action === 'ensure_deferred')) deferred.push(parent);
    // A messages month is dropped only after its chat media are gone.
    let mayDrop = true;
    let walked: ReadonlySet<string> | undefined;
    if (parent === 'messages') {
      try {
        const sweep = await sweepExpiringMedia(context, lease, { budgetMs: options.mediaBudgetMs });
        mediaObjects += sweep.objects;
        mayDrop = sweep.ready;
        walked = sweep.walked;
        mediaMore = sweep.more;
        if (sweep.more) log.info({ partitions: sweep.partitions }, 'partitions: the chat media walk used its time; it carries on in a minute');
        else if (!sweep.ready) log.warn({ partitions: sweep.partitions }, 'partitions: the chat media sweep stopped (lease lost); messages months kept');
      } catch (error) {
        mediaFailure = error;
        mayDrop = false;
        log.error({ err: error }, 'partitions: chat media of an expiring month not deleted; messages months kept');
      }
    }
    // One drop per call; a parent with a long backlog stops after 60 (five years of months).
    for (let i = 0; mayDrop && i < 60; i += 1) {
      if (walked) {
        // The retention may have been shortened since the walk read the expiring months: never drop one it did not walk.
        const unwalked = (await expiringPartitions(services.pg, parent, 0)).filter((p) => !walked.has(p.name));
        if (unwalked.length > 0) {
          log.warn({ partitions: unwalked.map((p) => p.name) }, 'partitions: a messages month became due after the media walk; it is walked and dropped by the next run');
          break;
        }
      }
      const dropped = await dropExpiredPartition(services.pg, parent);
      actions.push(...dropped);
      if (dropped.some((a) => a.action === 'drop_deferred')) {
        deferred.push(parent);
        break;
      }
      if (!dropped.some((a) => a.action === 'dropped')) break;
    }
    if (parent === 'messages') {
      // The files a hold kept in the months dropped now (or before, when a store failure kept them).
      try {
        // The held sets left without their state are looked for once a cycle (SCAN), not in its continuations.
        mediaObjects += await settleDroppedMedia(
          context,
          actions.filter((a) => a.action === 'dropped').map((a) => a.partition),
          { scan: !mediaMore },
        );
      } catch (error) {
        mediaFailure ??= error;
        log.error({ err: error }, 'partitions: chat media a hold kept in a dropped month not deleted; kept for the next run');
      }
    }
    parents[parent] = actions;
    const counts = actions.reduce<Record<string, number>>((acc, a) => ({ ...acc, [a.action]: (acc[a.action] ?? 0) + 1 }), {});
    log.info({ parent, ...counts }, 'partitions: maintained');
  }
  const callsDeleted = await deleteExpiredCallRows(context);
  if (mediaFailure !== null) throw new PartitionsMediaError(mediaFailure);
  const result: PartitionsResult = { leased: true, parents, ...partitionTotals(parents), mediaObjects, callsDeleted, mediaMore };
  if (mediaMore && job) {
    if (!context.token) throw new Error('a delayed continuation needs the job token');
    // The continuation takes the lease again.
    await releaseLease(context.redis, lease.key, lease.holder);
    await job.moveToDelayed(Date.now() + PARTITIONS_CONTINUE_MS, context.token);
    // The run ended all the same: on the jobs page like a finished one (BullMQ reports nothing for a moved job).
    await recordMovedRun(context.redis, services.keys, log, job, result);
    throw new DelayedError();
  }
  if (deferred.length > 0) throw new PartitionsDeferredError(deferred);
  return result;
}

export interface ActiveDrainResult {
  leased: boolean;
  day: string;
  ids: number;
  written: number;
  batches: number;
}

/** `YYYYMMDD` of the day before `now` (UTC). */
export function previousDay(now: number): string {
  return utcDay(now - DAY_MS);
}

export async function activeDrainJob(context: JobContext, dayArg?: string, now: number = Date.now()): Promise<ActiveDrainResult> {
  const { services, redis, log } = context;
  const day = dayArg ?? previousDay(now);
  if (!/^\d{8}$/.test(day)) throw new Error('active-drain: day must be YYYYMMDD');
  const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
  if (!(await leased(context, `maint-active-drain-${day}`, 30 * 60_000))) return { leased: false, day, ids: 0, written: 0, batches: 0 };
  const key = services.keys.activeDay(day);
  let cursor = '0';
  let pending: string[] = [];
  let ids = 0;
  let written = 0;
  let batches = 0;
  const flush = async (batch: string[]) => {
    if (batch.length === 0) return;
    written += await markActive(services.pg, batch, date);
    batches += 1;
  };
  do {
    const [next, members] = await redis.sscan(key, cursor, 'COUNT', ACTIVE_BATCH);
    cursor = next;
    for (const member of members) if (ID.test(member)) pending.push(member);
    while (pending.length >= ACTIVE_BATCH) {
      const batch = pending.slice(0, ACTIVE_BATCH);
      pending = pending.slice(ACTIVE_BATCH);
      ids += batch.length;
      await flush(batch);
    }
  } while (cursor !== '0');
  ids += pending.length;
  await flush(pending);
  log.info({ day, ids, written, batches }, 'active-drain: done');
  return { leased: true, day, ids, written, batches };
}

export interface SessionsCleanupResult {
  leased: boolean;
  deleted: number;
  chunks: number;
}

export async function sessionsCleanupJob(context: JobContext, now: number = Date.now()): Promise<SessionsCleanupResult> {
  const { services, log } = context;
  if (!(await leased(context, 'maint-sessions-cleanup', 6 * 3_600_000))) return { leased: false, deleted: 0, chunks: 0 };
  const cutoff = new Date(now - SESSIONS_KEEP_DAYS * DAY_MS);
  let after = '0';
  let deleted = 0;
  let chunks = 0;
  for (;;) {
    const chunk = await deleteStaleSessions(services.pg, after, SESSIONS_CHUNK, cutoff);
    chunks += 1;
    deleted += chunk.deleted;
    if (chunk.last === null) break;
    after = chunk.last;
  }
  log.info({ deleted, chunks }, 'sessions-cleanup: done');
  return { leased: true, deleted, chunks };
}

export const maintQueue: QueueDefinition<{ day?: string }, unknown> = {
  name: MAINT_QUEUE,
  concurrency: 1,
  schedules: [
    {
      id: 'partitions',
      name: 'partitions',
      repeat: { pattern: '17 3 * * *', tz: 'UTC' },
      opts: { attempts: 8, backoff: { type: 'fixed', delay: 2 * 3_600_000 } },
    },
    {
      id: 'active-drain',
      name: 'active-drain',
      repeat: { pattern: '23 0 * * *', tz: 'UTC' },
      opts: { attempts: 5, backoff: { type: 'exponential', delay: 60_000 } },
    },
    {
      id: 'sessions-cleanup',
      name: 'sessions-cleanup',
      repeat: { pattern: '41 4 * * 0', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 10 * 60_000 } },
    },
    {
      id: 'lk-rebuild',
      name: 'lk-rebuild',
      repeat: { every: 15 * 60_000 },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
    },
    {
      id: 'fields-resync',
      name: 'fields-resync',
      repeat: { every: FIELDS_RESYNC_EVERY_MS },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
    },
    {
      id: 'travel-expire',
      name: 'travel-expire',
      repeat: { every: TRAVEL_EXPIRE_EVERY_MS },
      opts: { attempts: 2, backoff: { type: 'fixed', delay: 60_000 } },
    },
    {
      id: 'social-map',
      name: 'social-map',
      repeat: { every: SOCIAL_MAP_EVERY_MS },
      opts: { attempts: 2, backoff: { type: 'fixed', delay: 60_000 } },
    },
    {
      id: 'social-sweep',
      name: 'social-sweep',
      repeat: { pattern: '37 * * * *', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 10 * 60_000 } },
    },
    {
      id: 'quality',
      name: 'quality',
      repeat: { pattern: '13 * * * *', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
    },
    {
      id: 'timer-sweep',
      name: 'timer-sweep',
      repeat: { pattern: '47 4 * * *', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 10 * 60_000 } },
    },
    {
      id: 'crash-sweep',
      name: 'crash-sweep',
      repeat: { pattern: '7 5 * * *', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 10 * 60_000 } },
    },
  ],
  async process(job: Job<{ day?: string }>, context) {
    switch (job.name) {
      case 'partitions':
        return partitionsJob(context, job);
      case 'active-drain':
        return activeDrainJob(context, job.data.day);
      case 'sessions-cleanup':
        return sessionsCleanupJob(context);
      case 'lk-rebuild':
        return lkRebuildJob(context);
      case 'fields-resync':
        return fieldsResyncJob(context, job);
      case 'travel-expire':
        return travelExpireJob(context);
      case 'social-map':
        return socialMapJob(context);
      case 'social-sweep':
        return socialSweepJob(context);
      case 'quality':
        return qualityJob(context);
      case 'timer-sweep':
        return timerSweepJob(context);
      case 'crash-sweep':
        return crashSweepJob(context);
      default:
        throw new Error(`the maint queue has no job named "${job.name}"`);
    }
  },
};
