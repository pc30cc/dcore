import {
  creditWallet,
  entitlementRows,
  referralDecide,
  referralExpire,
  referralPendingLock,
  referralQualifiedPending,
  referralRecentRewards,
  referralRefuseLeft,
  withTransaction,
  type PendingReferral,
  type ReferralCursor,
} from '@app/db';
import { REFERRAL_LIMITS, accountStatus, ledgerReason, referralItemOf, referralRefuseReason, referralStatus, userChannel, walletItem, type AppConfig } from '@app/shared';
import {
  ACCOUNT_QUEUE,
  accountJobAttempts,
  accountJobIds,
  accountJobNames,
  entitlementEnvelope,
  entitlementsChanged,
  jobId,
  referralCheckDataSchema,
  type ReferralCheckData,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import { deckSettingsOf } from '../deck/settings.js';
import { billingSettingsOf, purchaseCoreOf } from '../iap/core.js';
import { releaseLease, takeLease } from '../lease.js';
import { queueJob, queueJobsBulk, type LaterJob } from '../social/jobs.js';
import type { JobContext } from './types.js';

/**
 * Invite claims (queue `account`):
 *
 * - `referral` (queued when something may qualify the invitee: the claim,
 *   a photo approved by the moderation or the panel, a profile approved, the
 *   daily sweep): one transaction reads the invitee's pending claim under
 *   its row's lock and the inviter's code row's lock (one inviter's claims
 *   are decided one at a time, so the 30-day cap counts the decision before),
 *   then decides it: invitee deleted or erased → refused (5); older than
 *   `pending_days` → expired; not qualified yet → left pending; inviter not
 *   active or shadowbanned → refused (3); an invitee who has hidden the
 *   inviter's number → refused (6), and an inviter past `cap_per_30_days` →
 *   refused (4), both with the invitee's reward and nothing for the inviter
 *   to see or hear; otherwise rewarded, both wallets
 *   credited (wallet_ledger reason 5, store 0, ref_id = the invitee; the
 *   partial unique index makes a second credit impossible). After the
 *   commit both people's entitlements move to a new version, the inviter
 *   hears `entitlement` (when a build of theirs has a cached view) and gets
 *   the `referral_reward` push. A claim no longer pending does nothing, so a
 *   retry or a second check never rewards twice.
 * - `referral-sweep` (daily, 03:17 UTC, under a lease): pending claims of
 *   deleted or erased invitees refused (5), claims pending past
 *   `pending_days` expired, and a check queued for every pending claim whose
 *   invitee looks qualified now (one a day per invitee: a lost check runs
 *   again the next day).
 *
 * Rewards are decided whatever `enabled` says: switching invites off stops
 * new claims, never those already made.
 */

export const REFERRAL_SWEEP_BATCH = 500;
export const REFERRAL_SWEEP_BATCHES = 20;
const REFERRAL_SWEEP_LEASE_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

type Settings = AppConfig['referral.settings'];

export type ReferralRefusal = 'inviter_inactive' | 'inviter_hidden' | 'cap_reached' | 'invitee_left';

export type ReferralCheckResult =
  | { outcome: 'none' }
  | { outcome: 'waiting' }
  | { outcome: 'expired' }
  | { outcome: 'refused'; reason: ReferralRefusal; inviteeRewarded: boolean }
  | { outcome: 'rewarded'; published: boolean; pushed: boolean };

export interface ReferralSweepResult {
  leased: boolean;
  /** Pending claims of invitees who left: refused. */
  refused: number;
  /** Pending claims past `pending_days`: expired. */
  expired: number;
  /** Checks queued for pending claims that look qualified. */
  queued: number;
}

const ACTIVE = new Set([accountStatus.code('active'), accountStatus.code('snoozed')]);
const LEFT = new Set([accountStatus.code('deleted'), accountStatus.code('purged')]);

/** Whether the invitee qualifies by the settings: active (or snoozed), not shadowbanned, a photo approved; verified too when asked. */
export function referralQualifies(claim: PendingReferral, qualify: Settings['qualify']): boolean {
  if (!ACTIVE.has(claim.inviteeStatus) || claim.inviteeShadowbanned || !claim.inviteeApprovedPhoto) return false;
  return qualify === 'approved' || claim.inviteeVerified;
}

type Decision =
  | { kind: 'none' | 'waiting' | 'expired' }
  | { kind: 'refused'; reason: ReferralRefusal; inviterId: string; inviteeRewarded: boolean }
  | { kind: 'rewarded'; inviterId: string };

async function decide(context: JobContext, inviteeId: string, settings: Settings, nowMs: number): Promise<Decision> {
  const { services } = context;
  return withTransaction(services.pg, async (tx) => {
    const claim = await referralPendingLock(tx, inviteeId);
    if (!claim) return { kind: 'none' };
    const refuse = async (reason: ReferralRefusal) => referralDecide(tx, inviteeId, referralStatus.code('refused') as 3, referralRefuseReason.code(reason));
    if (LEFT.has(claim.inviteeStatus)) {
      await refuse('invitee_left');
      return { kind: 'refused', reason: 'invitee_left', inviterId: claim.inviterId, inviteeRewarded: false };
    }
    if (nowMs - claim.createdAtMs > settings.pending_days * DAY_MS) {
      await referralDecide(tx, inviteeId, referralStatus.code('expired') as 4, null);
      return { kind: 'expired' };
    }
    if (!referralQualifies(claim, settings.qualify)) return { kind: 'waiting' };
    if (!ACTIVE.has(claim.inviterStatus) || claim.inviterShadowbanned) {
      await refuse('inviter_inactive');
      return { kind: 'refused', reason: 'inviter_inactive', inviterId: claim.inviterId, inviteeRewarded: false };
    }
    const credit = (userId: string, reward: Settings['inviter_reward']) =>
      creditWallet(tx, {
        userId,
        item: walletItem.code(referralItemOf(reward.item)),
        store: 0,
        quantity: reward.quantity,
        reason: ledgerReason.code('referral') as 5,
        ledgerId: services.ids.nextId(),
        refId: inviteeId,
        adminId: null,
      });
    if (claim.inviterHidden) {
      await refuse('inviter_hidden');
      await credit(inviteeId, settings.invitee_reward);
      return { kind: 'refused', reason: 'inviter_hidden', inviterId: claim.inviterId, inviteeRewarded: true };
    }
    const earned = await referralRecentRewards(tx, claim.inviterId, REFERRAL_LIMITS.capWindowDays);
    if (earned >= settings.cap_per_30_days) {
      await refuse('cap_reached');
      await credit(inviteeId, settings.invitee_reward);
      return { kind: 'refused', reason: 'cap_reached', inviterId: claim.inviterId, inviteeRewarded: true };
    }
    await referralDecide(tx, inviteeId, referralStatus.code('rewarded') as 2, null);
    await credit(claim.inviterId, settings.inviter_reward);
    await credit(inviteeId, settings.invitee_reward);
    return { kind: 'rewarded', inviterId: claim.inviterId };
  });
}

/**
 * After a credit committed: the person's entitlements move to a new version
 * and, with `publish`, the build they used lately (its cached view, read
 * before the move removes it) hears `entitlement`. Best effort: the credit is
 * durable and the next read shows it.
 */
export async function walletCredited(context: JobContext, userId: string, publish: boolean, what = 'referral'): Promise<boolean> {
  const { services, redis, log } = context;
  try {
    let view = 0;
    if (publish && services.realtime) {
      const [play, bazaar] = await services.cache.mget(services.keys.entitlements(userId, 1), services.keys.entitlements(userId, 2));
      view = play ? 1 : bazaar ? 2 : 0;
    }
    const moved = await entitlementsChanged(redis, services.cache, services.keys, userId);
    if (!services.realtime || view === 0) return false;
    const settings = await billingSettingsOf(services, redis, log).get();
    const rows = await entitlementRows(services.pg, userId);
    const { entitlements } = await purchaseCoreOf(context, settings).view(userId, rows, view, settings, moved);
    if (!entitlements) return false;
    await services.realtime.publish(userChannel(services.publicIds.user.encode(userId)), entitlementEnvelope(services.ids.nextId(), Date.now(), entitlements, view));
    return true;
  } catch (error) {
    log.warn({ err: error }, `${what}: entitlements not moved or not announced; cached ones run out within the hour`);
    return false;
  }
}

/** The inviter's push: generic words in their language, once per invitee (the job id). */
async function queueRewardPush(context: JobContext, inviterId: string, inviteeId: string): Promise<boolean> {
  const { redis, config, log } = context;
  try {
    await queueJob(redis, config.queuePrefix, {
      queue: 'push',
      name: 'send',
      id: jobId('send', 'referral', inviteeId),
      data: { type: 'referral_reward', userId: inviterId },
      attempts: 3,
      backoffMs: 5_000,
    });
    return true;
  } catch (error) {
    log.error({ err: error }, 'referral: the reward push was not queued');
    return false;
  }
}

export async function referralCheckJob(job: Pick<Job<ReferralCheckData>, 'data'>, context: JobContext, now: () => number = Date.now): Promise<ReferralCheckResult> {
  const { services, redis, log } = context;
  const data = referralCheckDataSchema.parse(job.data);
  const settings = (await deckSettingsOf(services, redis, log).get({ fresh: true })).referral;
  const decision = await decide(context, data.userId, settings, now());
  switch (decision.kind) {
    case 'none':
    case 'waiting':
    case 'expired':
      return { outcome: decision.kind };
    case 'refused':
      if (decision.inviteeRewarded) await walletCredited(context, data.userId, false);
      log.info({ reason: decision.reason }, 'referral: refused');
      return { outcome: 'refused', reason: decision.reason, inviteeRewarded: decision.inviteeRewarded };
    case 'rewarded': {
      const published = await walletCredited(context, decision.inviterId, true);
      await walletCredited(context, data.userId, false);
      const pushed = await queueRewardPush(context, decision.inviterId, data.userId);
      log.info('referral: rewarded');
      return { outcome: 'rewarded', published, pushed };
    }
  }
}

/** A check of an invitee (used by the producers in this process: the photo queue, the sweep). */
export function referralCheckJobOf(userId: string, atMs: number): LaterJob<typeof ACCOUNT_QUEUE> {
  return {
    queue: ACCOUNT_QUEUE,
    name: accountJobNames.referral,
    id: accountJobIds.referral(userId, atMs),
    data: { userId, atMs },
    attempts: accountJobAttempts.referral.attempts,
    backoffMs: accountJobAttempts.referral.backoffMs,
  };
}

async function batches(step: () => Promise<number>, batch: number, most: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < most; i += 1) {
    const done = await step();
    total += done;
    if (done < batch) break;
  }
  return total;
}

export async function referralSweepJob(context: JobContext, options: { batch?: number; batches?: number; now?: () => number } = {}): Promise<ReferralSweepResult> {
  const { services, config, log } = context;
  const lease = services.keys.jobLease(accountJobNames.referralSweep);
  if (!(await takeLease(context.redis, lease, REFERRAL_SWEEP_LEASE_MS, config.workerId))) {
    return { leased: false, refused: 0, expired: 0, queued: 0 };
  }
  try {
    return await sweep(context, options.batch ?? REFERRAL_SWEEP_BATCH, options.batches ?? REFERRAL_SWEEP_BATCHES, (options.now ?? Date.now)());
  } catch (error) {
    await releaseLease(context.redis, lease, config.workerId).catch((released: unknown) => log.warn({ err: released }, 'referral sweep: the lease was not given back'));
    throw error;
  }
}

async function sweep(context: JobContext, batch: number, most: number, nowMs: number): Promise<ReferralSweepResult> {
  const { services, redis, config, log } = context;
  const settings = (await deckSettingsOf(services, redis, log).get({ fresh: true })).referral;
  const refused = await batches(async () => (await referralRefuseLeft(services.pg, batch)).length, batch, most);
  const expired = await batches(async () => (await referralExpire(services.pg, settings.pending_days, batch)).length, batch, most);
  // One check a day per invitee: the day is part of the job id.
  const day = Math.floor(nowMs / DAY_MS) * DAY_MS;
  let after: ReferralCursor | null = null;
  let queued = 0;
  for (let i = 0; i < most; i += 1) {
    const page: { inviteeId: string; cursor: ReferralCursor }[] = await referralQualifiedPending(services.pg, { verified: settings.qualify === 'verified', after, limit: batch });
    if (page.length > 0) await queueJobsBulk(redis, config.queuePrefix, page.map((row) => referralCheckJobOf(row.inviteeId, day)));
    queued += page.length;
    if (page.length < batch) break;
    after = page[page.length - 1]!.cursor;
  }
  log.info({ refused, expired, queued }, 'referral sweep: done');
  return { leased: true, refused, expired, queued };
}
