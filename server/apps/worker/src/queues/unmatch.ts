import { purgeUnmatched } from '@app/db';
import { DelayedError, type Job } from 'bullmq';
import { z } from 'zod';
import { purgeConversationMedia } from './chatMedia.js';
import type { JobContext } from './types.js';

/**
 * `unmatch-purge` (queue `account`), `retention.unmatched_messages_days`
 * after an unmatch: the conversation's messages and calls are deleted in
 * one statement; the match row stays for good (it keeps the two out of
 * each other's deck). A legal hold on the conversation or on either person
 * keeps everything and the job looks again a day later; a report about the
 * conversation whose chat evidence is not copied yet keeps everything too,
 * and the job looks again an hour later (the evidence copy runs first; the
 * daily timer sweep queues it again if it was lost); a purge that has waited
 * for evidence longer than {@link UNMATCH_EVIDENCE_WARN_MS} is logged as a
 * warning, once a day per match (the wait's start and the last warning are
 * kept in the job's data). A conversation that is
 * active again (it cannot be today, but the rule is the database's) is left
 * alone. The conversation's recordings (`m/<matchId>/`) go after the rows: a
 * failure throws, and the retry purges (nothing left) and deletes again.
 * With a media store, each try records the conversation first
 * (`ret:purge:media`, scored with the try's time) and forgets it once its
 * files are gone (or the conversation is active again, or gone), so files
 * whose delete failed for good are deleted by the daily timer sweep a day
 * later, unless a hold names the conversation or a member.
 */

export const UNMATCH_HOLD_RECHECK_MS = 24 * 3_600_000;
export const UNMATCH_EVIDENCE_RECHECK_MS = 3_600_000;
export const UNMATCH_EVIDENCE_WARN_MS = 3 * 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

const dataSchema = z.object({
  matchId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  /** When the purge first found a report waiting for its chat evidence (epoch ms). */
  evidenceWaitSince: z.number().int().nonnegative().optional(),
  /** The last warning about that wait (epoch ms). */
  evidenceWarnedAt: z.number().int().nonnegative().optional(),
});

export type UnmatchPurgeResult = { outcome: 'purged' | 'active' | 'missing'; objects?: number };

export async function unmatchPurgeJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<UnmatchPurgeResult> {
  const data = dataSchema.parse(job.data);
  const { matchId } = data;
  const media = context.services.media;
  const record = context.services.keys.retentionPurgeMedia();
  // Before the rows go: should the files' delete fail for good, the sweep still finds them.
  if (media) await context.redis.zadd(record, Date.now(), matchId);
  const outcome = await purgeUnmatched(context.services.pg, matchId);
  if (outcome === 'held') {
    if (!context.token) throw new Error('a delayed retry needs the job token');
    context.log.info({ matchId }, 'unmatch purge: under a legal hold; looked at again tomorrow');
    await job.moveToDelayed(Date.now() + UNMATCH_HOLD_RECHECK_MS, context.token);
    throw new DelayedError();
  }
  if (outcome === 'evidence') {
    if (!context.token) throw new Error('a delayed retry needs the job token');
    const at = now();
    const since = data.evidenceWaitSince ?? at;
    const warn = at - since > UNMATCH_EVIDENCE_WARN_MS && (data.evidenceWarnedAt === undefined || at - data.evidenceWarnedAt >= DAY_MS);
    if (warn) {
      context.log.warn({ matchId, waitedHours: Math.floor((at - since) / 3_600_000) }, 'unmatch purge: a report has waited for its chat evidence for days; the conversation is kept');
    } else {
      context.log.info({ matchId }, 'unmatch purge: a report waits for its chat evidence; looked at again in an hour');
    }
    if (data.evidenceWaitSince === undefined || warn) {
      await job.updateData({ ...data, evidenceWaitSince: since, ...(warn ? { evidenceWarnedAt: at } : {}) });
    }
    await job.moveToDelayed(at + UNMATCH_EVIDENCE_RECHECK_MS, context.token);
    throw new DelayedError();
  }
  if (!media) return { outcome };
  if (outcome === 'purged') {
    const objects = await purgeConversationMedia(media, matchId);
    await context.redis.zrem(record, matchId);
    return { outcome, objects };
  }
  await context.redis.zrem(record, matchId);
  return { outcome };
}
