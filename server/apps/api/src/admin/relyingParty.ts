import type { FastifyInstance, FastifyRequest } from 'fastify';
import { adminForbidden } from './problems.js';

/**
 * The WebAuthn relying party of an admin passkey ceremony: the request's
 * `Origin` must be one of the panel's (CORS_ADMIN_ORIGINS), and the relying
 * party id is that origin's host, unless ADMIN_PASSKEY_RP_ID names one (a
 * suffix of every panel host, checked at start).
 */
export interface RelyingParty {
  id: string;
  origin: string;
}

/** The relying party of this request, or 403 `origin` when it does not come from the panel's page. */
export function relyingPartyOf(app: FastifyInstance, request: FastifyRequest): RelyingParty {
  const origin = request.headers.origin;
  if (typeof origin !== 'string' || !app.config.corsAdminOrigins.includes(origin)) {
    throw adminForbidden('origin', 'Only the admin panel may use passkeys.');
  }
  return { id: app.config.admin.passkeyRpId ?? new URL(origin).hostname, origin };
}

/** The relying party id of this request when it comes from the panel's page, else null (no passkey is offered then). */
export function passkeyRpIdOf(app: FastifyInstance, request: FastifyRequest): string | null {
  const origin = request.headers.origin;
  if (typeof origin !== 'string' || !app.config.corsAdminOrigins.includes(origin)) return null;
  return app.config.admin.passkeyRpId ?? new URL(origin).hostname;
}
