import { BROADCAST_CHANNEL, realtimeTokenSchema, userChannel, wireTime, type RealtimeConnectionMeta } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { SignJWT } from 'jose';
import { HttpProblem } from '../lib/problem.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `POST /v1/realtime/token`: a Centrifugo connection token for the person's
 * one channel, `user:#<publicUid>`. HS256 with the secret Centrifugo verifies
 * it with; `sub` is the public id, it expires after
 * REALTIME_TOKEN_TTL_SECONDS and carries no `info`. `meta` holds the session
 * and the issue time of the access token it was minted with; Centrifugo hands
 * it to the subscribe check (realtime/subscribeProxy.ts), which refuses its
 * subscriptions to the person's channel once that session or the account's
 * tokens are revoked. Such a token still connects until it expires (the
 * open-source server checks a JWT itself), and while it lasts the connection
 * can still hold the shared channel, which asks no check: it receives only
 * the config versions published there, never anything of a person. The
 * claims are exactly exp, iat, meta and sub: `channels`, `subs` or `channel`
 * would pass the check by. The answer also names the shared channel
 * (`broadcast`, BROADCAST_CHANNEL), which any connected client may subscribe
 * to without a check; it is the namespace's only channel (`channel_regex` in
 * deploy/centrifugo/config.json refuses any other `cfg:` name) and carries
 * only `config` events. No statement, no Valkey.
 */
export const realtimeRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const { tokenSecret, tokenTtlSeconds } = app.config.realtime;
  const secret = tokenSecret === undefined ? undefined : new TextEncoder().encode(tokenSecret);
  const configuredWsUrl =
    app.config.realtime.wsUrl ?? (app.brand.domains.realtime ? `wss://${app.brand.domains.realtime}/connection/websocket` : undefined);
  if (!secret || !configuredWsUrl) app.log.warn('realtime: CENTRIFUGO_TOKEN_HMAC_SECRET or the realtime host is not set; POST /v1/realtime/token answers 503');
  // The panel's realtime host (the origins document), once it saved one, wins over the environment.
  const currentWsUrl = (): string | undefined => {
    const origin = app.origins.override('realtime');
    return origin ? `wss://${new URL(origin).host}/connection/websocket` : configuredWsUrl;
  };

  app.post(
    '/v1/realtime/token',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: 30,
          timeWindow: 3_600_000,
          keyGenerator: (request) => `rt:${request.principal?.sessionId ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: { tags: ['realtime'], summary: 'A connection token for the personal channel', response: { 200: realtimeTokenSchema } },
    },
    async (request) => {
      const session = sessionOf(app, request);
      const wsUrl = currentWsUrl();
      if (!secret || !wsUrl) throw new HttpProblem('service_unavailable', { detail: 'Realtime is not configured.' });
      const now = Math.floor(Date.now() / 1_000);
      const exp = now + tokenTtlSeconds;
      // sessionOf answered for an app principal, so it is set.
      const issuedAt = request.principal?.issuedAt ?? new Date(0);
      const meta: RealtimeConnectionMeta = { sid: session.sessionId, ati: Math.floor(issuedAt.getTime() / 1_000) };
      const token = await new SignJWT({ meta })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(session.publicUid)
        .setIssuedAt(now)
        .setExpirationTime(exp)
        .sign(secret);
      return { wsUrl, token, expiresAt: wireTime(exp * 1_000), channel: userChannel(session.publicUid), broadcast: BROADCAST_CHANNEL };
    },
  );
};
