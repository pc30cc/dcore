import { adminApplyModeration, type AdminActionRow, type AdminApplyOutcome, type AdminUserDetailRow, type PoolClient } from '@app/db';
import { PENALTY_MAX_DAYS, moderationReason, type AdminPenaltyKind, type AuditAction, type ModerationReason, type Permission, type SideEffects } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { scrubbed } from '../lib/dbErrors.js';
import type { AuditTrail } from './audit.js';
import { adminModeration, afterCommit, worst } from './effects.js';
import { fieldInvalid } from './problems.js';
import { accountStateOf, noSuchUser } from './refs.js';

/**
 * A warning, suspension, ban or shadowban written with its audit row, in
 * the caller's transaction: the panel's penalty routes (one person, or each
 * person of a bulk action), and the automatic detectors' shadowban (the
 * system: no admin, the trail's actor null). The Valkey and realtime side
 * follows the commit ({@link penaltyAfterCommit}).
 */

/** A penalty route's statements: the write with the view and the record (1), its audit row (1), a report's check (1). */
export const PENALTY_PG_BUDGET = 3;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** The end of a period: at least a minute ahead, at most ten years (422 at `/endsAt` otherwise). */
export function checkPenaltyEnd(endsAt: string | undefined, now: number): Date | undefined {
  if (endsAt === undefined) return undefined;
  const at = Date.parse(endsAt);
  if (at < now + MINUTE_MS) throw fieldInvalid('/endsAt', 'ends_in_past', 'The end must be in the future.');
  if (at > now + PENALTY_MAX_DAYS * DAY_MS) throw fieldInvalid('/endsAt', 'ends_too_far', 'The end is too far ahead.');
  return new Date(at);
}

export const PENALTY_KIND: Record<AdminPenaltyKind, 1 | 2 | 3 | 4> = { warn: 1, suspend: 2, ban: 3, shadowban: 4 };
export const PENALTY_ACTION = { warn: 'user.warn', suspend: 'user.suspend', ban: 'user.ban', shadowban: 'user.shadowban' } as const satisfies Record<AdminPenaltyKind, AuditAction>;
/** The permission each penalty needs, for one person or for each of many. */
export const PENALTY_PERMISSION = { warn: 'users.warn', suspend: 'users.suspend', ban: 'users.ban', shadowban: 'users.shadowban' } as const satisfies Record<AdminPenaltyKind, Permission>;

export interface PenaltyInput {
  actionId: string;
  userId: string;
  kind: AdminPenaltyKind;
  reason: ModerationReason;
  /** What the person reads; a shadowban stores the reason's English label and is never shown. */
  reasonText: string;
  note?: string | undefined;
  endsAt?: Date | undefined;
  /** Null: the system (an automatic rule). */
  adminId: number | null;
  reportId?: string | undefined;
  /** The bulk action this penalty is one step of (its audit row names it). */
  bulkId?: string | undefined;
}

export interface PenaltyWritten {
  outcome: Extract<AdminApplyOutcome, { outcome: 'applied' }>;
  view: AdminUserDetailRow;
  action: AdminActionRow;
}

/** Applies the penalty (one statement) and records its audit row; a missing account is a 404 (the transaction rolls back). */
export async function recordPenalty(tx: PoolClient, trail: AuditTrail, input: PenaltyInput): Promise<PenaltyWritten> {
  const { kind } = input;
  const written = await scrubbed(() =>
    adminApplyModeration(tx, {
      actionId: input.actionId,
      userId: input.userId,
      kind: PENALTY_KIND[kind],
      reasonCode: moderationReason.code(input.reason),
      reasonText: input.reasonText,
      endsAt: input.endsAt,
      adminId: input.adminId ?? undefined,
      reportId: input.reportId,
      note: input.note,
    }),
  );
  if (written.outcome.outcome !== 'applied' || !written.view || !written.action) throw noSuchUser();
  const outcome = written.outcome;
  trail.record({
    action: PENALTY_ACTION[kind],
    target: 'user',
    targetId: input.userId,
    detail: {
      actionId: input.actionId,
      reason: input.reason,
      ...(kind === 'shadowban' ? {} : { reasonText: input.reasonText }),
      note: input.note ?? null,
      endsAt: input.endsAt ? input.endsAt.toISOString() : null,
      reportId: input.reportId ?? null,
      before: accountStateOf(outcome.before),
      after: accountStateOf(outcome.after),
      ended: outcome.ended.length,
      ...(input.bulkId === undefined ? {} : { bulkId: input.bulkId }),
    },
  });
  return { outcome, view: written.view, action: written.action };
}

/**
 * After the penalty's commit: its Valkey and realtime side, and the job that
 * ends a period. `publicId` names the person in the log of a failed step.
 */
export async function penaltyAfterCommit(
  app: FastifyInstance,
  request: FastifyRequest,
  written: Pick<PenaltyWritten, 'outcome'>,
  input: { actionId: string; userId: string; publicId: string; endsAt?: Date | undefined },
): Promise<SideEffects> {
  const { actionId, userId, endsAt } = input;
  const actions = adminModeration(app);
  const effects = await afterCommit(request, 'moderation effects', () => actions.effects(written.outcome), { userId: input.publicId, actionId });
  const end = endsAt ? await afterCommit(request, 'period end job', () => actions.scheduleEnd(actionId, userId, endsAt), { actionId }) : 'done';
  return worst(effects, end);
}
