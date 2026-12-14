import { clearViewOnce, isTransientDatabaseError, markViewOnceOpened, type ViewOnceClearItem } from '@app/db';
import {
  addListFlags,
  chatMediaKey,
  FLAG,
  parseViewOnceDueMember,
  readWatermark,
  VIEW_ONCE_CLEAR_DELAY_MS,
  VIEW_ONCE_EXPIRED_MARK,
  VIEW_ONCE_HOLD_RECHECK_MS,
  VIEW_ONCE_MARK_TTL_SECONDS,
  VIEW_ONCE_RECORD_TTL_SECONDS,
  VIEW_ONCE_SWEEP_BATCH,
  viewOnceClearJobSchema,
  viewOnceDueMember,
  viewOnceJobIds,
  viewOnceJobNames,
  viewOnceKeys,
  viewOnceOpenedAt,
  viewOnceOpenedJobSchema,
  type ViewOnceClearJob,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { deckSettingsOf } from '../deck/settings.js';
import { takeLease } from '../lease.js';
import { queueJob } from '../social/jobs.js';
import type { JobContext } from './types.js';

/**
 * View-once photos (queue `chat`; the keys and the flow are described with
 * `viewOnceKeys`):
 *
 * - `view-once`: queued by the first opening. Once `wb:msg`'s watermark has
 *   passed the message (checked every two seconds, for ten minutes at
 *   most), the row gets flag 32 with one UPDATE, the list's copy of the
 *   newest message the same bit, and `view-once-clear` is queued for 24 h
 *   after the opening.
 * - `view-once-clear`: flags 32 and 64 on the row (one UPDATE), then the
 *   file is deleted. While a legal hold names the conversation or either
 *   person, the row and the file stay as they are and the job looks again a
 *   day later (the record is kept as long, so the media link still refuses
 *   the file).
 * - `view-once-sweep` (daily, under a lease): photos in `vo:due` older than
 *   `chat.view_once_days` get the `x` mark (`SET NX`: one opened meanwhile
 *   keeps its opening), flag 64 (one UPDATE per 500) and their files
 *   deleted. Held ones keep their file and their place in `vo:due`.
 *
 * PostgreSQL unreachable delays the first two without using an attempt.
 */

const RECHECK_MS = 2_000;
const OUTAGE_RECHECK_MS = 5_000;
/** The opened job waits this long for the stream at most, then marks what PostgreSQL has (the clear marks it again). */
export const VIEW_ONCE_MAX_WAIT_MS = 10 * 60_000;
const SWEEP_LEASE_MS = 3_600_000;
const DAY_MS = 86_400_000;

async function later(job: Job, context: JobContext, at: number): Promise<never> {
  if (!context.token) throw new Error('a delayed retry needs the job token');
  await job.moveToDelayed(at, context.token);
  throw new DelayedError();
}

export type ViewOnceOpenedResult = { outcome: 'marked' | 'nothing'; waitedMs: number };

export async function viewOnceOpenedJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<ViewOnceOpenedResult> {
  const { services, redis, log } = context;
  const data = viewOnceOpenedJobSchema.parse(job.data);
  const waited = now() - data.openedAtMs;
  const watermark = await readWatermark(redis, services.keys, 'msg');
  if ((watermark === null || watermark <= BigInt(data.messageId)) && waited < VIEW_ONCE_MAX_WAIT_MS) return later(job, context, now() + RECHECK_MS);
  let outcome: 'marked' | 'nothing';
  try {
    outcome = await markViewOnceOpened(services.pg, data.matchId, data.messageId);
  } catch (error) {
    if (isTransientDatabaseError(error)) return later(job, context, now() + OUTAGE_RECHECK_MS);
    throw error;
  }
  await addListFlags(redis, services.keys, data.matchId, data.messageId, FLAG.viewOnceOpened).catch((error: unknown) =>
    log.warn({ err: error, matchId: data.matchId }, 'view-once: list copy not marked opened'),
  );
  const clear: ViewOnceClearJob = { matchId: data.matchId, messageId: data.messageId, mediaId: data.mediaId };
  await queueJob(redis, context.config.queuePrefix, {
    queue: 'chat',
    name: viewOnceJobNames.clear,
    id: viewOnceJobIds.clear(data.mediaId),
    data: clear,
    delayMs: Math.max(1, data.openedAtMs + VIEW_ONCE_CLEAR_DELAY_MS - now()),
    attempts: 10,
    backoffMs: 60_000,
  });
  return { outcome, waitedMs: waited };
}

export type ViewOnceClearResult = { outcome: 'cleared'; file: 'deleted' | 'no_store' };

export async function viewOnceClearJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<ViewOnceClearResult> {
  const { services, redis, log } = context;
  const data = viewOnceClearJobSchema.parse(job.data);
  let held: ViewOnceClearItem[];
  try {
    ({ held } = await clearViewOnce(services.pg, [{ matchId: data.matchId, messageId: data.messageId }], FLAG.viewOnceOpened | FLAG.viewOnceCleared));
  } catch (error) {
    if (isTransientDatabaseError(error)) return later(job, context, now() + OUTAGE_RECHECK_MS);
    throw error;
  }
  if (held.length > 0) {
    await redis.expire(viewOnceKeys(services.keys).record(data.mediaId), VIEW_ONCE_RECORD_TTL_SECONDS).catch((error: unknown) =>
      log.warn({ err: error, matchId: data.matchId }, 'view-once: record of a held photo not kept longer'),
    );
    return later(job, context, now() + VIEW_ONCE_HOLD_RECHECK_MS);
  }
  await addListFlags(redis, services.keys, data.matchId, data.messageId, FLAG.viewOnceOpened | FLAG.viewOnceCleared).catch((error: unknown) =>
    log.warn({ err: error, matchId: data.matchId }, 'view-once: list copy not marked cleared'),
  );
  const media = services.media;
  if (!media) return { outcome: 'cleared', file: 'no_store' };
  // A failure throws: the retry finds the row marked and deletes the file again.
  await media.storage.deleteObject(media.privateBucket, chatMediaKey(data.matchId, data.mediaId));
  return { outcome: 'cleared', file: 'deleted' };
}

export interface ViewOnceSweepResult {
  leased: boolean;
  /** Photos found unopened past their days and marked expired (their files deleted, or kept for a hold). */
  expired: number;
  /** Of those, the ones a legal hold keeps. */
  held: number;
  /** Photos in the set that had been opened meanwhile (left to their clear job). */
  opened: number;
  statements: number;
}

export async function viewOnceSweepJob(context: JobContext, now: () => number = Date.now): Promise<ViewOnceSweepResult> {
  const { services, redis, log } = context;
  const result: ViewOnceSweepResult = { leased: false, expired: 0, held: 0, opened: 0, statements: 0 };
  if (!(await takeLease(redis, services.keys.jobLease('view-once-sweep'), SWEEP_LEASE_MS, context.config.workerId))) return result;
  result.leased = true;
  const days = (await deckSettingsOf(services, redis, log).get()).viewOnceDays;
  const cutoff = now() - days * DAY_MS;
  const v = viewOnceKeys(services.keys);
  // Held photos stay at the front of the set: each batch starts past those already kept.
  let skip = 0;
  for (;;) {
    const members = await redis.zrangebyscore(v.due(), '-inf', cutoff, 'LIMIT', skip, VIEW_ONCE_SWEEP_BATCH);
    if (members.length === 0) break;
    const parsed = members.map((member) => ({ member, item: parseViewOnceDueMember(member) }));
    const bad = parsed.filter((p) => p.item === null).map((p) => p.member);
    if (bad.length > 0) await redis.zrem(v.due(), ...bad);
    const items = parsed.flatMap((p) => (p.item ? [p.item] : []));
    // The expiry mark first: from here on the open answers 410, and a photo opened meanwhile keeps its opening.
    const marking = redis.pipeline();
    for (const item of items) marking.set(v.mark(item.mediaId), VIEW_ONCE_EXPIRED_MARK, 'EX', VIEW_ONCE_MARK_TTL_SECONDS, 'NX');
    const marked = (await marking.exec()) ?? [];
    const lost = items.filter((_, i) => marked[i]?.[1] !== 'OK');
    const current = lost.length > 0 ? await redis.mget(...lost.map((item) => v.mark(item.mediaId))) : [];
    const opened = new Set(lost.filter((_, i) => viewOnceOpenedAt(current[i]) !== null).map((item) => item.mediaId));
    const expiring = items.filter((item) => !opened.has(item.mediaId));
    if (opened.size > 0) {
      await redis.zrem(v.due(), ...items.filter((item) => opened.has(item.mediaId)).map((item) => viewOnceDueMember(item.matchId, item.mediaId, item.messageId)));
      result.opened += opened.size;
    }
    const { held } = await clearViewOnce(services.pg, expiring, FLAG.viewOnceCleared);
    if (expiring.length > 0) result.statements += 1;
    const keep = new Set(held.map((h) => `${h.matchId}:${h.messageId}`));
    const media = services.media;
    for (const item of expiring) {
      if (keep.has(`${item.matchId}:${item.messageId}`)) {
        await redis.expire(v.record(item.mediaId), VIEW_ONCE_RECORD_TTL_SECONDS).catch(() => undefined);
        continue;
      }
      await addListFlags(redis, services.keys, item.matchId, item.messageId, FLAG.viewOnceCleared).catch(() => undefined);
      // A failure throws: the next run finds the mark its own and deletes the file again.
      if (media) await media.storage.deleteObject(media.privateBucket, chatMediaKey(item.matchId, item.mediaId));
      await redis.zrem(v.due(), viewOnceDueMember(item.matchId, item.mediaId, item.messageId));
    }
    result.expired += expiring.length;
    result.held += held.length;
    skip += held.length;
    if (members.length < VIEW_ONCE_SWEEP_BATCH) break;
  }
  if (result.expired > 0 || result.opened > 0) log.info(result, 'view-once sweep: done');
  return result;
}
