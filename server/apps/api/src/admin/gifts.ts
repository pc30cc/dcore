import { giveGift, type GiftGiven, type GiftInput, type PoolClient } from '@app/db';
import {
  FREE_PLAN_KEY,
  giftMax,
  walletItem,
  wireTime,
  type AdminGiftGiven,
  type GiftKind,
  type GiftScope,
  type SideEffects,
} from '@app/shared';
import { FOLLOW_UP_ATTEMPTS, FOLLOW_UP_BACKOFF_MS, iapJobIds } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PlanDefinition } from '../services/cfg.js';
import type { AuditTrail } from './audit.js';
import { afterCommit, worst } from './effects.js';
import { fieldInvalid } from './problems.js';

/**
 * What the routes that give something share: a gift checked against the
 * most its kind may hold and against the plans there are, given and
 * recorded in the write's transaction (the rows and the audit actions a
 * grant and a wallet gift always had), and what follows once it committed.
 */

/** Gifts and corrections share one hourly count (`billing-gift`). */
export const GIFT_LIMIT = 'billing-gift';

export interface CheckedGift {
  kind: GiftKind;
  amount: number;
  /** What {@link giveGift} takes. */
  what: GiftInput['what'];
  /** The plan's key, for days of one. */
  plan: PlanDefinition | null;
}

/** The plan a gift may be of: 422 at `pointer` for one that is unknown, archived or everybody's already. */
export function planToGive(app: FastifyInstance, key: string, pointer = '/plan'): PlanDefinition {
  const plan = app.cfg.get().plans.find((p) => p.key === key);
  if (!plan) throw fieldInvalid(pointer, 'unknown_plan', 'No such plan.');
  if (plan.key === FREE_PLAN_KEY) throw fieldInvalid(pointer, 'free_plan', 'The free plan is everyone’s already.');
  if (plan.archivedAtMs !== null) throw fieldInvalid(pointer, 'archived_plan', 'The plan is archived.');
  return plan;
}

/** The body of a gift, checked: 422 `gift_too_big` past {@link giftMax} of its scope. */
export function checkGift(app: FastifyInstance, scope: GiftScope, body: { what: GiftKind; amount: number; plan?: string | undefined }): CheckedGift {
  const most = giftMax(scope, body.what) ?? 0;
  if (body.amount > most) throw fieldInvalid('/amount', 'gift_too_big', `At most ${most} here.`);
  if (body.what === 'plan_days') {
    const plan = planToGive(app, body.plan ?? '');
    return { kind: body.what, amount: body.amount, what: { planId: plan.id }, plan };
  }
  return { kind: body.what, amount: body.amount, what: { item: walletItem.code(body.what) }, plan: null };
}

export interface GiftTo {
  /** The id of the row it leaves. */
  id: string;
  userId: string;
  adminId: number;
  /** Why, for the team. */
  note: string | null;
  /** The bulk action it is part of. */
  bulkId?: string | undefined;
}

/** Gives a person the gift and records it, in the write's transaction (at most 3 statements). */
export async function recordGift(tx: PoolClient, trail: AuditTrail, gift: CheckedGift, to: GiftTo): Promise<GiftGiven> {
  const given = await giveGift(tx, { id: to.id, userId: to.userId, what: gift.what, amount: gift.amount, adminId: to.adminId, note: to.note, giftId: null });
  const request = to.bulkId === undefined ? {} : { bulkId: to.bulkId };
  if ('balanceAfter' in given) {
    trail.record({
      action: 'wallet.gift',
      target: 'user',
      targetId: to.userId,
      detail: { ledgerId: to.id, item: gift.kind, balance: 'gifts', delta: gift.amount, balanceAfter: given.balanceAfter, note: to.note, ...request },
    });
  } else {
    trail.record({
      action: 'grant.create',
      target: 'user',
      targetId: to.userId,
      detail: { grantId: to.id, plan: gift.plan?.key, startsAt: wireTime(given.startsAtMs), endsAt: wireTime(given.endsAtMs), days: gift.amount, reason: to.note, ...request },
    });
  }
  return given;
}

/**
 * After a grant or wallet change committed: the person's entitlements move
 * to a new version and the build they use hears it (`viewStore`, read
 * before the change dropped the cached views).
 */
export function entitlementsTold(app: FastifyInstance, request: FastifyRequest, userId: string, viewStore: number): Promise<SideEffects> {
  return afterCommit(request, 'entitlements changed', () => app.store.entitlements.changed(request, userId, viewStore, { publish: viewStore !== 0 }), { user: app.publicIds.user.encode(userId) });
}

/** A grant's end, and a start still ahead, recompute the person's given plan when they come (the worker's `sub-end`). */
export function grantTimesQueued(app: FastifyInstance, request: FastifyRequest, userId: string, startsAtMs: number, endsAtMs: number): Promise<SideEffects> {
  const at = (atMs: number) =>
    app.jobs.add('iap', 'sub-end', iapJobIds.subEnd(userId, 0, atMs), { userId, store: 0, atMs }, { delayMs: Math.max(0, atMs - Date.now()), attempts: FOLLOW_UP_ATTEMPTS, backoffMs: FOLLOW_UP_BACKOFF_MS });
  return afterCommit(request, 'queue the grant times', async () => {
    await at(endsAtMs + 1_000);
    if (startsAtMs > Date.now()) await at(startsAtMs);
  });
}

/** Everything that follows one person's gift. */
export async function giftAfterCommit(app: FastifyInstance, request: FastifyRequest, userId: string, viewStore: number, given: GiftGiven): Promise<SideEffects> {
  const told = await entitlementsTold(app, request, userId, viewStore);
  return 'balanceAfter' in given ? told : worst(told, await grantTimesQueued(app, request, userId, given.startsAtMs, given.endsAtMs));
}

export function giftGivenOf(gift: CheckedGift, given: GiftGiven): AdminGiftGiven {
  return {
    what: gift.kind,
    amount: gift.amount,
    plan: gift.plan?.key ?? null,
    ...('balanceAfter' in given ? { balanceAfter: given.balanceAfter } : { startsAt: wireTime(given.startsAtMs), endsAt: wireTime(given.endsAtMs) }),
  };
}
