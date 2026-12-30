import { BROADCAST_CHANNEL, realtimeTokenSchema, userChannel } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { connectionTokens } from '../realtime/connectionToken.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `POST /v1/realtime/token`: a Centrifugo connection token for the person's
 * one channel, `user:#<publicUid>` (realtime/connectionToken.ts). Such a
 * token still connects until it expires (the open-source server checks a JWT
 * itself), and while it lasts the connection can still hold the shared
 * channel, which asks no check: it receives only the config versions
 * published there, never anything of a person. The answer also names that
 * shared channel (`broadcast`, BROADCAST_CHANNEL), which any connected
 * client may subscribe to without a check; it is the namespace's only
 * channel (`channel_regex` in deploy/centrifugo/config.json refuses any
 * other `cfg:` name) and carries only `config` events. No statement, no
 * Valkey.
 */
export const realtimeRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tokens = connectionTokens(app);
  if (!tokens.configured) app.log.warn('realtime: CENTRIFUGO_TOKEN_HMAC_SECRET or the realtime host is not set; POST /v1/realtime/token answers 503');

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
      const { publicUid } = sessionOf(app, request);
      return { ...(await tokens.mint(request)), channel: userChannel(publicUid), broadcast: BROADCAST_CHANNEL };
    },
  );
};
