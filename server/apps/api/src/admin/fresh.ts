import { ADMIN_FRESH_MINUTES } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * When an admin session last gave its password or a passkey. Signing in
 * counts; after that the session gives it again at `/v1/admin/auth/confirm*`.
 * The writes that carry `app.requireFresh` want it within the last
 * {@link ADMIN_FRESH_MINUTES} minutes, so a panel left open on a desk, or a
 * stolen access token, does not change what people pay for.
 *
 * The time is kept in kv-core under the session's id for as long as it
 * counts, by the same clock as the code check (tests move it).
 */

export const FRESH_MS = ADMIN_FRESH_MINUTES * 60_000;

/** Keeps now as the session's time; answers when it stops counting. Throws when Valkey did not take it. */
export async function keepFresh(app: FastifyInstance, sessionId: string): Promise<number> {
  const at = app.adminAuth.now();
  await app.redis.set(app.keys.adminFresh(sessionId), String(at), 'PX', FRESH_MS);
  return at + FRESH_MS;
}

/** {@link keepFresh} right after a sign-in: when it fails, the session is only asked again by the first write that wants it. */
export async function freshFromSignIn(app: FastifyInstance, request: FastifyRequest, sessionId: string): Promise<void> {
  await keepFresh(app, sessionId).catch((error: unknown) => request.log.warn({ err: error }, 'admin: the time of the sign-in was not kept; the password is asked again sooner'));
}

/** Whether the session gave its password or a passkey within the last ten minutes. Throws when Valkey cannot say. */
export async function isFresh(app: FastifyInstance, sessionId: string): Promise<boolean> {
  const kept = await app.redis.get(app.keys.adminFresh(sessionId));
  return kept !== null && app.adminAuth.now() - Number(kept) < FRESH_MS;
}
