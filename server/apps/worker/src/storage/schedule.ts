import { STORAGE_CTL_QUEUE, STORAGE_QUEUE, newStorageWalkId, storageDailyDataSchema, storageJobIds, utcDay, type StorageView } from '@app/shared/server';
import type { Job } from 'bullmq';
import { releaseLease, takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';
import type { LaterJob } from '../social/jobs.js';
import { addStorageJob, addStorageJobs, isoWeek, mirrorsOn, storageOf, type StorageQueueName } from './common.js';
import { wakeDeletes } from './deletes.js';
import { startWalk } from './walk.js';

/**
 * The control lane's schedulers (`storage-ctl`):
 *
 * - `daily` (03:17 UTC): the check of every mirror that is on and of the
 *   primary (`check.<m>.<day>`), and the sweep of every member that is not
 *   retired (`sweep.<m>.<day>`) half an hour later. "Run now" (no part) adds
 *   both at once. A lease per day and part makes a second trigger a no-op.
 * - `weekly` (Sundays 04:17 UTC, the tick's fallback after 06:00): the orphan
 *   walk of every member that is not abandoned (the primary's only
 *   reports), the weekly retry of abandoned members' deletes, and on the
 *   first Sunday of a month a sync walk of every mirror at half its rate.
 *
 * No statement: everything comes from the view.
 */

const SWEEP_AFTER_CHECK_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

export interface ScheduleResult {
  outcome: 'queued' | 'skipped';
  /** false: every part's lease was held already (another run did it; the jobs page shows the run as skipped). */
  leased?: false;
  checks?: number;
  sweeps?: number;
  walks?: number;
  retries?: number;
}

function memberJobs(view: StorageView, kind: 'check' | 'sweep', day: string, delayMs: number): LaterJob<StorageQueueName>[] {
  const members =
    kind === 'check'
      ? [view.members.get(view.primaryId)!, ...mirrorsOn(view)]
      : [...view.members.values()].filter((m) => m.source !== 'retired' && m.status !== 'abandoned');
  return members.map((member) => ({
    queue: STORAGE_QUEUE,
    name: kind,
    id: kind === 'check' ? storageJobIds.check(member.id, day) : storageJobIds.sweep(member.id, day),
    data: { memberId: member.id, run: 0 },
    delayMs,
    attempts: 2,
    backoffMs: 60_000,
  }));
}

export async function dailyJob(job: Job, context: JobContext): Promise<ScheduleResult> {
  const data = storageDailyDataSchema.parse(job.data ?? {});
  const found = storageOf(context);
  if (!found) return { outcome: 'skipped' };
  const { view } = found;
  const now = Date.now();
  const day = utcDay(now);
  const parts = data.part ? [data.part] : (['check', 'sweep'] as const);
  let checks = 0;
  let sweeps = 0;
  let leased = false;
  for (const part of parts) {
    const lease = context.services.keys.jobLease(`storage-${part}-${day}`);
    if (!(await takeLease(context.redis, lease, DAY_MS - 3_600_000, context.config.workerId))) continue;
    leased = true;
    // A scheduled check is followed by the sweep half an hour later; a run started by hand does both now.
    const delay = part === 'sweep' && !data.part && job.repeatJobKey ? SWEEP_AFTER_CHECK_MS : 0;
    const jobs = memberJobs(view, part, day, delay);
    try {
      await addStorageJobs(context, jobs);
    } catch (error) {
      // A run that failed gives its lease back: the retry queues them (the ids are the day's, so nothing twice).
      await releaseLease(context.redis, lease, context.config.workerId).catch(() => undefined);
      throw error;
    }
    if (part === 'check') checks = jobs.length;
    else sweeps = jobs.length;
  }
  if (!leased) return { outcome: 'skipped', leased: false };
  return { outcome: 'queued', checks, sweeps };
}

/** Queues the weekly run (the tick's fallback when Sunday's did not happen). */
export async function addWeeklyJob(context: JobContext, nowMs: number): Promise<void> {
  await addStorageJob(context, { queue: STORAGE_CTL_QUEUE, name: 'weekly', id: `weekly.fallback.${isoWeek(nowMs)}`, data: {}, attempts: 3, backoffMs: 60_000 });
}

/**
 * The weekly run. Its lease is the ISO week's for the scheduled run and the tick's fallback, so one of them runs per
 * week; a "Run now" takes a lease of its own day instead and never uses up the week's. A run that fails gives its
 * lease back (a retry runs again; walk and wake ids keep anything from being queued twice).
 */
export async function weeklyJob(job: Job | null, context: JobContext): Promise<ScheduleResult> {
  const found = storageOf(context);
  if (!found) return { outcome: 'skipped' };
  const { view } = found;
  const now = Date.now();
  const byHand = job !== null && !job.repeatJobKey && !String(job.id ?? '').startsWith('weekly.fallback.');
  const lease = context.services.keys.jobLease(byHand ? `storage-weekly-now-${utcDay(now)}` : `storage-weekly-${isoWeek(now)}`);
  if (!(await takeLease(context.redis, lease, byHand ? DAY_MS : 8 * DAY_MS, context.config.workerId))) {
    return { outcome: 'skipped', leased: false };
  }
  try {
    let walks = 0;
    let retries = 0;
    for (const member of view.members.values()) {
      if (member.source === 'retired' || member.source === 'unreadable') continue;
      if (member.status === 'abandoned') {
        await wakeDeletes(context, member.id, now, { weekly: true });
        retries += 1;
        continue;
      }
      // A running walk is never replaced (an empty walk, a fill that takes weeks).
      if (!member.driver || member.status === 'emptying' || (await context.redis.exists(context.services.keys.storageWalkLease(member.id))) > 0) continue;
      await startWalk(context, member.id, newStorageWalkId(now), 'orphans', 'weekly');
      walks += 1;
    }
    // The first Sunday of a month: a full sync walk of every mirror, at half its rate (the net for any copy no trigger
    // caught). It never takes over a walk: its first run waits until the member's walk (this week's orphan walk
    // included) has ended, then runs.
    if (!byHand && new Date(now).getUTCDate() <= 7) {
      for (const member of mirrorsOn(view)) {
        if (!member.driver) continue;
        await startWalk(context, member.id, newStorageWalkId(now), 'sync', 'monthly');
        walks += 1;
      }
    }
    return { outcome: 'queued', walks, retries };
  } catch (error) {
    await releaseLease(context.redis, lease, context.config.workerId).catch(() => undefined);
    throw error;
  }
}
