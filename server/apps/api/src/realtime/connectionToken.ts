import { wireTime, type RealtimeConnectionMeta } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SignJWT } from 'jose';
import { HttpProblem } from '../lib/problem.js';
import { sessionOf } from '../services/session.js';

/**
 * Centrifugo connection tokens: HS256 with the secret Centrifugo verifies
 * them with; `sub` is the person's public id, they expire after
 * REALTIME_TOKEN_TTL_SECONDS and carry no `info`. `meta` holds the session
 * and the issue time of the access token it was minted with, and `bg` for a
 * phone's quiet connection; Centrifugo hands it to the subscribe check
 * (subscribeProxy.ts), which lets a connection into the one channel of its
 * kind and refuses it once that session or the account's tokens are revoked.
 * The claims are exactly exp, iat, meta and sub: `channels`, `subs` or
 * `channel` would pass the check by.
 */

export interface ConnectionToken {
  wsUrl: string;
  token: string;
  expiresAt: string;
}

export interface ConnectionTokens {
  /** Whether this process can make them at all (the secret and a realtime host are set). */
  configured: boolean;
  /** A token for the request's session; 503 while realtime is not configured. */
  mint(request: FastifyRequest, options?: { background?: boolean }): Promise<ConnectionToken>;
}

export function connectionTokens(app: FastifyInstance): ConnectionTokens {
  const { tokenSecret, tokenTtlSeconds } = app.config.realtime;
  const secret = tokenSecret === undefined ? undefined : new TextEncoder().encode(tokenSecret);
  const configuredWsUrl =
    app.config.realtime.wsUrl ?? (app.brand.domains.realtime ? `wss://${app.brand.domains.realtime}/connection/websocket` : undefined);
  // The panel's realtime host (the origins document), once it saved one, wins over the environment.
  const currentWsUrl = (): string | undefined => {
    const origin = app.origins.override('realtime');
    return origin ? `wss://${new URL(origin).host}/connection/websocket` : configuredWsUrl;
  };
  return {
    configured: secret !== undefined && configuredWsUrl !== undefined,
    async mint(request, { background = false } = {}) {
      const session = sessionOf(app, request);
      const wsUrl = currentWsUrl();
      if (!secret || !wsUrl) throw new HttpProblem('service_unavailable', { detail: 'Realtime is not configured.' });
      const now = Math.floor(Date.now() / 1_000);
      const exp = now + tokenTtlSeconds;
      // sessionOf answered for an app principal, so it is set.
      const issuedAt = request.principal?.issuedAt ?? new Date(0);
      const meta: RealtimeConnectionMeta = { sid: session.sessionId, ati: Math.floor(issuedAt.getTime() / 1_000), ...(background ? { bg: true as const } : {}) };
      const token = await new SignJWT({ meta })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(session.publicUid)
        .setIssuedAt(now)
        .setExpirationTime(exp)
        .sign(secret);
      return { wsUrl, token, expiresAt: wireTime(exp * 1_000) };
    },
  };
}
