import { adminRevokeUserSessions, type PoolClient } from '@app/db';
import type { SideEffects } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { endRealtime } from '../realtime/end.js';
import type { AuditTrail } from './audit.js';
import { afterCommit } from './effects.js';

/**
 * A person signed out everywhere by an admin, in the caller's transaction
 * with its audit row (the panel's sign-out of one person, and each person of
 * a bulk sign-out), then the Valkey and realtime side after the commit
 * ({@link signOutAfterCommit}).
 */

/** A sign-out route's statements: the sessions revoked with the record (1), its audit row (1). */
export const SIGN_OUT_PG_BUDGET = 2;

export interface SignOutInput {
  userId: string;
  actionId: string;
  adminId: number | null;
  note: string | null;
  /** The bulk action this sign-out is one step of (its audit row names it). */
  bulkId?: string | undefined;
}

/** Every live session revoked and a kind-10 record (one statement), and the audit row; null: no such account (nothing written). */
export async function recordSignOut(tx: PoolClient, trail: AuditTrail, input: SignOutInput): Promise<string[] | null> {
  const { userId, actionId, note } = input;
  const result = await adminRevokeUserSessions(tx, { userId, actionId, adminId: input.adminId, note });
  if (!result.found) return null;
  trail.record({
    action: 'user.revoke_sessions',
    target: 'user',
    targetId: userId,
    detail: { sessions: result.sessionIds.length, actionId, note, ...(input.bulkId === undefined ? {} : { bulkId: input.bulkId }) },
  });
  return result.sessionIds;
}

/**
 * After the commit, as a sign-out everywhere: the access tokens stop at once,
 * the refresh grace is forgotten, the socket closes (or is queued to).
 * `publicId` names the person in the log of a failed step.
 */
export function signOutAfterCommit(app: FastifyInstance, request: FastifyRequest, userId: string, sessionIds: readonly string[], publicId: string): Promise<SideEffects> {
  return afterCommit(
    request,
    'sign out',
    async () => {
      await app.denyList.revokeUser(userId);
      await app.refreshGrace.forget(sessionIds);
      await endRealtime(app, request.log, userId);
    },
    { userId: publicId },
  );
}
