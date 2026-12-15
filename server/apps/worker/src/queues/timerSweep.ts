import { overdueReportEvidence, overdueUnmatchPurges, overdueUnsendClears, purgedMediaStates, unsendClearsStep, type OverdueUnsend } from '@app/db';
import { chatJobIds, evidenceJobNames, jobId } from '@app/shared/server';
import { releaseLease, takeLease } from '../lease.js';
import { requeueJob, type LaterJob } from '../social/jobs.js';
import { purgeConversationMedia } from './chatMedia.js';
import type { JobContext } from './types.js';

/**
 * `timer-sweep` (queue `maint`, daily, under a lease): the timers the API
 * or the worker queue at their source, found overdue and queued again under
 * the same job id, so a failed enqueue (only logged where it happened) is
 * repaired within a day:
 *
 * - `account/unmatch-purge`: unmatched and blocked conversations ended more
 *   than `retention.unmatched_messages_days` ago and not purged yet
 *   (`matches.purged_at`), however long ago, newest first, but those a hold
 *   keeps (their own jobs look again every day);
 * - `chat/unsend-clear`: unsends older than `retention.unsent_body_hours`
 *   whose target still has its body and is not hidden by moderation, looking
 *   back {@link TIMER_SWEEP_LOOKBACK_DAYS} days past their due time; and a
 *   deep pass back to the messages' retention, once in
 *   {@link UNSEND_DEEP_EVERY_MS} (`ret:unsend:deep`: when the last pass
 *   completed, and where a pass in progress stands): keyset steps of
 *   {@link UNSEND_DEEP_STEP} unsends a statement, at most
 *   {@link UNSEND_DEEP_BUDGET_MS} a run, the rest the next run from the
 *   saved place. Its place moves, and its completion is recorded, only in a
 *   run whose jobs were all queued;
 * - `safety/report-evidence`: the chat filings of open reports, older than
 *   an hour, that have no snapshot of their chat, whatever `evidence_at`
 *   says; the same statement gives `evidence_at` to the open reports whose
 *   every chat filing has its snapshot but have none (a job lost after its
 *   copy). The unmatch purge waits for them.
 *
 * Each read is one statement through an index (0072), and each runs whether
 * another failed (the run fails at the end, for the queue's retry, when any
 * read or re-queue did); when nothing is due, nothing else runs. Each reads
 * at most {@link TIMER_SWEEP_LIMIT} rows (the rest the next day; a warning
 * says so). A job of the same id that waits, is delayed or runs is left
 * alone; one that finished (kept by retention) or failed for good runs
 * again: its work is still owed.
 *
 * With a media store, the files of purged conversations are settled too:
 * the unmatch purge records its conversation (`ret:purge:media`) before its
 * rows go and forgets it once `m/<matchId>/` is deleted, so a record older
 * than {@link PURGE_MEDIA_SETTLE_MS} is one whose delete failed for good (or
 * whose job was lost). Its files are deleted when the conversation is
 * purged and no hold names it or a member (the record is then forgotten);
 * a held one is kept and looked at again a day later; one not purged (its
 * purge is still owed: the job or this sweep queues it) or gone is
 * forgotten. {@link PURGE_MEDIA_BATCH} a run, oldest first.
 */

const DAY_MS = 24 * 3_600_000;
export const TIMER_SWEEP_LOOKBACK_DAYS = 7;
export const TIMER_SWEEP_LIMIT = 10_000;
export const EVIDENCE_OVERDUE_MS = 3_600_000;
export const UNSEND_DEEP_EVERY_MS = 30 * DAY_MS;
export const UNSEND_DEEP_STEP = 5_000;
export const UNSEND_DEEP_BUDGET_MS = 2 * 60_000;
export const PURGE_MEDIA_SETTLE_MS = DAY_MS;
export const PURGE_MEDIA_BATCH = 1_000;
/** The registry defaults, should a setting be missing. */
const DEFAULT_UNMATCHED_DAYS = 7;
const DEFAULT_UNSENT_HOURS = 24;
const ID = /^[1-9][0-9]{0,18}$/;

export interface TimerSweepResult {
  leased: boolean;
  /** Overdue work found, per timer. */
  unmatch: number;
  unsend: number;
  evidence: number;
  /** Open reports given `evidence_at` (every chat filing had its snapshot). */
  evidenceRepaired: number;
  /** The deep pass of the unsend read walked in this run (it may take several runs to complete). */
  unsendDeep: boolean;
  /** Jobs queued again (the rest were waiting, delayed or running). */
  queued: number;
  /** Reads that failed (the run fails at the end). */
  failedReads: number;
  /** Purged conversations whose files this run deleted (their purge's own delete had failed). */
  purgedMedia: number;
}

export interface TimerSweepOptions {
  /** Unsends a step of the deep pass reads (default {@link UNSEND_DEEP_STEP}). */
  deepStep?: number | undefined;
  /** The deep pass's time a run (default {@link UNSEND_DEEP_BUDGET_MS}); at least one step is read. */
  deepBudgetMs?: number | undefined;
  /** The clock of that budget. */
  clock?: (() => number) | undefined;
}

const EMPTY = { unmatch: 0, unsend: 0, evidence: 0, evidenceRepaired: 0, unsendDeep: false, queued: 0, failedReads: 0, purgedMedia: 0 };

export async function timerSweepJob(context: JobContext, now: Date = new Date(), options: TimerSweepOptions = {}): Promise<TimerSweepResult> {
  const { services, redis, config } = context;
  const lease = services.keys.jobLease('maint-timer-sweep');
  if (!(await takeLease(redis, lease, 3_600_000, config.workerId))) {
    return { leased: false, ...EMPTY };
  }
  try {
    return await sweep(context, now, options);
  } catch (error) {
    // The queue's retry runs again.
    await releaseLease(redis, lease, config.workerId).catch(() => undefined);
    throw error;
  }
}

type SweepJob = LaterJob<'account' | 'chat' | 'safety'>;

interface DeepState {
  doneAt: number | null;
  after: string | null;
}

function deepStateOf(raw: Record<string, string>): DeepState {
  const doneAt = raw['doneAt'] !== undefined && /^[0-9]{1,15}$/.test(raw['doneAt']) ? Number(raw['doneAt']) : null;
  const after = raw['after'] !== undefined && ID.test(raw['after']) ? raw['after'] : null;
  return { doneAt, after };
}

async function sweep(context: JobContext, now: Date, options: TimerSweepOptions): Promise<TimerSweepResult> {
  const { services, redis, log, config } = context;
  const nowMs = now.getTime();
  const clock = options.clock ?? Date.now;
  const deepStep = options.deepStep ?? UNSEND_DEEP_STEP;
  const deepBudgetMs = options.deepBudgetMs ?? UNSEND_DEEP_BUDGET_MS;
  const result: TimerSweepResult = { leased: true, ...EMPTY };
  const errors: unknown[] = [];

  /** One read on its own: a failure is logged and counted, and the others still run. */
  async function read<T>(timer: string, run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (error) {
      result.failedReads += 1;
      errors.push(error);
      log.error({ err: error, timer }, 'timer sweep: read failed; the other timers are swept all the same');
      return null;
    }
  }

  const purges = (await read('unmatch', () => overdueUnmatchPurges(services.pg, { defaultDays: DEFAULT_UNMATCHED_DAYS, limit: TIMER_SWEEP_LIMIT }))) ?? [];
  const recent =
    (await read('unsend', () =>
      overdueUnsendClears(services.pg, { defaultHours: DEFAULT_UNSENT_HOURS, lookbackDays: TIMER_SWEEP_LOOKBACK_DAYS, limit: TIMER_SWEEP_LIMIT }),
    )) ?? [];
  const overdue = (await read('evidence', () => overdueReportEvidence(services.pg, { ageMs: EVIDENCE_OVERDUE_MS, limit: TIMER_SWEEP_LIMIT }))) ?? { due: [], repaired: 0 };

  // The deep pass: due when none completed in the last 30 days, or one is in progress.
  const deepKey = services.keys.retentionUnsendDeep();
  const deepState = await read('unsendDeep', async () => deepStateOf(await redis.hgetall(deepKey)));
  const deep: { due: OverdueUnsend[]; after: string | null; complete: boolean } = { due: [], after: deepState?.after ?? null, complete: false };
  if (deepState && (deepState.after !== null || deepState.doneAt === null || nowMs - deepState.doneAt >= UNSEND_DEEP_EVERY_MS)) {
    result.unsendDeep = true;
    const started = clock();
    for (;;) {
      const step = await read('unsendDeep', () => unsendClearsStep(services.pg, { defaultHours: DEFAULT_UNSENT_HOURS, after: deep.after, limit: deepStep }));
      if (step === null) break;
      deep.due.push(...step.due);
      if (step.last === null || step.rows < deepStep) {
        deep.complete = true;
        break;
      }
      deep.after = step.last;
      if (clock() - started >= deepBudgetMs || recent.length + deep.due.length >= TIMER_SWEEP_LIMIT) break;
    }
  }
  const unsends = [...new Map([...recent, ...deep.due].map((u) => [`${u.matchId}:${u.targetId}`, u] as const)).values()];

  const evidence = overdue.due;
  result.unmatch = purges.length;
  result.unsend = unsends.length;
  result.evidence = evidence.length;
  result.evidenceRepaired = overdue.repaired;
  if (overdue.repaired > 0) log.warn({ reports: overdue.repaired }, 'timer sweep: open reports with every chat snapshot but no evidence_at; set now');

  // The same ids, data, attempts and backoff as their producers.
  const jobs: SweepJob[] = [
    ...purges.map((matchId) => ({
      queue: 'account' as const,
      name: 'unmatch-purge' as const,
      id: jobId('unmatch-purge', matchId),
      data: { matchId },
      attempts: 5,
      backoffMs: 60_000,
    })),
    ...unsends.map((u) => ({
      queue: 'chat' as const,
      name: 'unsend-clear' as const,
      id: chatJobIds.unsendClear(u.matchId, u.targetId),
      data: { matchId: u.matchId, targetId: u.targetId, senderId: u.senderId },
      attempts: 10,
      backoffMs: 60_000,
    })),
    ...evidence.map((e) => ({
      queue: 'safety' as const,
      name: evidenceJobNames.reportEvidence,
      id: chatJobIds.reportEvidence(e.filingId),
      data: {
        reportId: e.reportId,
        filingId: e.filingId,
        reporterId: e.reporterId,
        targetId: e.targetId,
        conversationId: e.conversationId,
        messageIds: e.messageIds,
        queuedAtMs: e.atMs,
      },
      attempts: 10,
      backoffMs: 30_000,
    })),
  ];
  let failed = 0;
  for (const job of jobs) {
    try {
      if ((await requeueJob(redis, config.queuePrefix, job)) === 'queued') result.queued += 1;
    } catch (error) {
      failed += 1;
      errors.push(error);
    }
  }
  // The deep pass's place, once every job it found is queued: completed (its time; the place goes) or where it stopped.
  if (result.unsendDeep && failed === 0) {
    try {
      if (deep.complete) await redis.multi().hset(deepKey, 'doneAt', String(nowMs)).hdel(deepKey, 'after').exec();
      else if (deep.after !== null && deep.after !== deepState?.after) await redis.hset(deepKey, 'after', deep.after);
    } catch (error) {
      errors.push(error);
      log.error({ err: error }, 'timer sweep: the deep unsend pass’s place not saved; it reads the same unsends again');
    }
    log.info({ complete: deep.complete, found: deep.due.length }, 'timer sweep: deep unsend pass');
  }
  if (jobs.length > 0) log.info({ ...result, failed }, 'timer sweep: overdue work queued again');
  for (const [name, n] of [['unmatch', purges.length], ['unsend', recent.length], ['evidence', evidence.length]] as const) {
    if (n >= TIMER_SWEEP_LIMIT) log.warn({ timer: name, limit: TIMER_SWEEP_LIMIT }, 'timer sweep: more overdue than one run reads; the rest tomorrow');
  }

  let mediaFailed = false;
  try {
    result.purgedMedia = await settlePurgedMedia(context, nowMs);
  } catch (error) {
    mediaFailed = true;
    errors.push(error);
    log.error({ err: error }, 'timer sweep: the files of purged conversations not settled; looked at again tomorrow');
  }

  if (result.failedReads > 0 || failed > 0 || mediaFailed) {
    throw new Error(`timer sweep: ${result.failedReads} reads failed, ${failed} of ${jobs.length} jobs not queued again${mediaFailed ? ', purged files not settled' : ''}`, {
      cause: errors.at(-1),
    });
  }
  return result;
}

/**
 * The files of purged conversations whose purge recorded them more than
 * {@link PURGE_MEDIA_SETTLE_MS} ago and never forgot them; returns the
 * conversations whose files were deleted now. A store failure throws (the
 * record stays).
 */
async function settlePurgedMedia(context: JobContext, nowMs: number): Promise<number> {
  const { services, redis, log } = context;
  const media = services.media;
  if (!media) return 0;
  const key = services.keys.retentionPurgeMedia();
  const members = await redis.zrangebyscore(key, '-inf', nowMs - PURGE_MEDIA_SETTLE_MS, 'LIMIT', 0, PURGE_MEDIA_BATCH);
  if (members.length === 0) return 0;
  const bad = members.filter((m) => !ID.test(m));
  if (bad.length > 0) await redis.zrem(key, ...bad);
  const matchIds = members.filter((m) => ID.test(m));
  if (matchIds.length === 0) return 0;
  const states = await purgedMediaStates(services.pg, matchIds);
  // Due again for the next daily run (an hour early, for a run that starts a little early), the others first meanwhile.
  const later = nowMs - 3_600_000;
  let deleted = 0;
  let held = 0;
  let failed = 0;
  let firstFailure: Error | null = null;
  for (const matchId of matchIds) {
    const state = states.get(matchId) ?? 'missing';
    if (state === 'held') {
      // Kept with its hold.
      await redis.zadd(key, 'XX', later, matchId);
      held += 1;
      continue;
    }
    if (state === 'purged') {
      try {
        await purgeConversationMedia(media, matchId);
      } catch (error) {
        // Tried again by the next run, behind the others: one store refusal never holds the rest back.
        await redis.zadd(key, 'XX', later, matchId);
        failed += 1;
        firstFailure ??= error instanceof Error ? error : new Error(String(error));
        continue;
      }
      deleted += 1;
    }
    await redis.zrem(key, matchId);
  }
  log.info({ records: matchIds.length, deleted, held, failed }, 'timer sweep: files of purged conversations settled');
  if (firstFailure !== null) throw firstFailure;
  return deleted;
}
