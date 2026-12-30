import { claimGroupGiftPerson, finishGroupGift, forgetGroupGiftPeople, giveGift, groupGiftStep, runningGroupGift, withTransaction, type GiftGiven, type GroupGiftClaim, type GroupGiftStep } from '@app/db';
import { GROUP_GIFT_EVERY_DAYS, groupGiftKind, walletItem } from '@app/shared';
import { ACCOUNT_QUEUE, FOLLOW_UP_ATTEMPTS, FOLLOW_UP_BACKOFF_MS, accountJobAttempts, accountJobIds, accountJobNames, giftGroupDataSchema, iapJobIds } from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { queueJob, requeueJob } from '../social/jobs.js';
import { walletCredited } from './referral.js';
import type { JobContext } from './types.js';

/**
 * A gift to a group (queue `account`):
 *
 * - `gift-group` (`gift-group.<giftId>`, queued by the API some seconds
 *   after the owner began it): the next GIFT_STEP people who wait, each in a
 *   transaction of their own that takes their turn and gives them theirs, so
 *   whatever breaks off, a person has all of it or nothing and is never
 *   given it twice. Each person's app hears of it after their commit. While
 *   somebody waits the job goes back to the delayed set for a moment; when
 *   nobody does the gift is done. A gift that was stopped is found over at
 *   the next person. A person whose turn fails is tried again with the next
 *   step; GIFT_FAILURES in a row end the run, and the queue tries it again
 *   later.
 * - `gift-sweep` (every ten minutes): a gift that runs and has no job waiting
 *   or running (lost, or failed for good) gets one, and who was in gifts that
 *   ended more than GROUP_GIFT_EVERY_DAYS days ago is forgotten.
 */

export const GIFT_STEP = 200;
const GIFT_PAUSE_MS = 1_000;
const GIFT_FAILURES = 5;
export const GIFT_SWEEP_EVERY_MS = 10 * 60_000;

export interface GiftGroupResult {
  /** `over`: stopped, or finished before this run. */
  outcome: 'done' | 'over';
  given: number;
  leftOut: number;
}

export interface GiftSweepResult {
  /** A running gift that had no job of its own. */
  queued: boolean;
  forgotten: number;
}

/** What each person of the gift is given, as giveGift() takes it. */
function partOf(step: GroupGiftStep): { item: number } | { planId: number } {
  if (step.planId !== null) return { planId: step.planId };
  return { item: walletItem.code(groupGiftKind.name(step.what) === 'boost' ? 'boost' : 'superlike') };
}

async function turn(context: JobContext, giftId: string, step: GroupGiftStep, userId: string): Promise<{ claim: GroupGiftClaim; given: GiftGiven | null }> {
  const { services } = context;
  return withTransaction(services.pg, async (tx) => {
    const claim = await claimGroupGiftPerson(tx, giftId, userId);
    if (claim !== 'give') return { claim, given: null };
    const given = await giveGift(tx, { id: services.ids.nextId(), userId, what: partOf(step), amount: step.amount, adminId: step.adminId, note: step.note, giftId });
    return { claim, given };
  });
}

/** After a person's turn committed: their entitlements move on and the build they used lately hears it; days of a plan end, or begin, with a job of their own. */
async function told(context: JobContext, userId: string, given: GiftGiven): Promise<void> {
  await walletCredited(context, userId, true, 'gift');
  if ('balanceAfter' in given) return;
  const { redis, config, log } = context;
  const now = Date.now();
  for (const atMs of [given.endsAtMs + 1_000, ...(given.startsAtMs > now ? [given.startsAtMs] : [])]) {
    try {
      await queueJob(redis, config.queuePrefix, {
        queue: 'iap',
        name: 'sub-end',
        id: iapJobIds.subEnd(userId, 0, atMs),
        data: { userId, store: 0, atMs },
        delayMs: Math.max(0, atMs - now),
        attempts: FOLLOW_UP_ATTEMPTS,
        backoffMs: FOLLOW_UP_BACKOFF_MS,
      });
    } catch (error) {
      // The worker's daily checks end a plan whose time has passed all the same.
      log.warn({ err: error }, 'gift: the time of a plan was not queued');
    }
  }
}

export async function giftGroupJob(job: Pick<Job, 'data' | 'moveToDelayed'>, context: JobContext, options: { step?: number } = {}): Promise<GiftGroupResult> {
  const { services, log } = context;
  const { giftId } = giftGroupDataSchema.parse(job.data);
  const step = await groupGiftStep(services.pg, giftId, options.step ?? GIFT_STEP);
  if (!step) return { outcome: 'over', given: 0, leftOut: 0 };
  let given = 0;
  let leftOut = 0;
  let failures = 0;
  for (const userId of step.people) {
    let result;
    try {
      result = await turn(context, giftId, step, userId);
    } catch (error) {
      // Nothing of this turn was written: the person still waits.
      failures += 1;
      if (failures >= GIFT_FAILURES) throw error;
      log.error({ err: error, giftId }, 'gift: a person was not given theirs; they are tried again');
      continue;
    }
    if (result.claim === 'over') return { outcome: 'over', given, leftOut };
    failures = 0;
    if (result.claim === 'left_out') leftOut += 1;
    if (result.given) {
      given += 1;
      await told(context, userId, result.given);
    }
  }
  log.info({ giftId, given, leftOut }, 'gift: a step given');
  if (await finishGroupGift(services.pg, giftId)) return { outcome: 'done', given, leftOut };
  // A step that moved nobody and still has people waiting failed for all of them: the queue's own backoff.
  if (step.people.length > 0 && given + leftOut === 0 && failures > 0) throw new Error('gift: nobody of this step could be given theirs');
  if (!context.token) throw new Error('a delayed retry needs the job token');
  await job.moveToDelayed(Date.now() + GIFT_PAUSE_MS, context.token);
  throw new DelayedError();
}

export async function giftSweepJob(context: JobContext): Promise<GiftSweepResult> {
  const { services, redis, config, log } = context;
  const giftId = await runningGroupGift(services.pg);
  let queued = false;
  if (giftId !== null) {
    const { attempts, backoffMs } = accountJobAttempts.giftGroup;
    const job = { queue: ACCOUNT_QUEUE, name: accountJobNames.giftGroup, id: accountJobIds.giftGroup(giftId), data: { giftId }, attempts, backoffMs };
    queued = (await requeueJob(redis, config.queuePrefix, job)) === 'queued';
    if (queued) log.warn({ giftId }, 'gift: its job was lost; it goes on');
  }
  return { queued, forgotten: await forgetGroupGiftPeople(services.pg, GROUP_GIFT_EVERY_DAYS) };
}
