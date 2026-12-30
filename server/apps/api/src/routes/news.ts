import { newsChannel, newsQuerySchema, newsSchema, newsTokenSchema, wireTime } from '@app/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HttpProblem } from '../lib/problem.js';
import { connectionTokens } from '../realtime/connectionToken.js';
import { newsFor } from '../services/news.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * News without Google (app_config `news.settings`), for a phone whose
 * registration says that it asks for its pushes itself (`PUT
 * /v1/devices/current` `news`).
 *
 * `GET /v1/devices/current/news`: what waits for this phone, and when to ask
 * again. A phone asks from a background job, from its quiet connection's
 * word that something waits, and when the app comes to the front. It is no
 * sign of use: nothing is written about the person, and an answer with
 * nothing in it costs no statement. Every build may ask, one that must be
 * upgraded too: what it asks for is what brings somebody back.
 *
 * `POST /v1/devices/current/news/token`: the token of that quiet connection
 * and its one channel, `news:#<publicUid>` (services/news.ts says what it is
 * told, realtime/subscribeProxy.ts what it may hear). A person whose phone
 * holds only this one is not online. No statement, no Valkey.
 */
export const newsRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tokens = connectionTokens(app);
  /** At most `max` an hour from one session. */
  const hourly = (name: string, max: number) => ({
    max,
    timeWindow: 3_600_000,
    keyGenerator: (request: FastifyRequest) => `${name}:${request.principal?.sessionId ?? request.clientIp ?? request.ip}`,
  });

  app.get(
    '/v1/devices/current/news',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1, activity: false, client: { minVersion: false }, rateLimit: hourly('news', 600) },
      schema: { tags: ['devices'], summary: 'The pushes that wait for this phone', querystring: newsQuerySchema, response: { 200: newsSchema } },
    },
    async (request, reply) => {
      const settings = app.cfg.get().app['news.settings'];
      if (!settings.enabled) throw new HttpProblem('news_off');
      const session = sessionOf(app, request);
      if (!session.deviceId) throw new HttpProblem('bad_request', { detail: 'This session names no device; sign in again.' });
      const items = await newsFor(app, request, session.userId, session.deviceId, request.query.after).catch((error: unknown) => {
        throw new HttpProblem('service_unavailable', { headers: { 'retry-after': '60' }, cause: error });
      });
      reply.header('cache-control', 'no-store');
      return { now: wireTime(Date.now()), nextCheckSeconds: settings.check_minutes * 60, items };
    },
  );

  app.post(
    '/v1/devices/current/news/token',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0, activity: false, client: { minVersion: false }, rateLimit: hourly('news-token', 30) },
      schema: { tags: ['devices'], summary: 'A connection token for the quiet connection', response: { 200: newsTokenSchema } },
    },
    async (request) => {
      const settings = app.cfg.get().app['news.settings'];
      if (!settings.enabled) throw new HttpProblem('news_off');
      if (!settings.live) throw new HttpProblem('news_live_off');
      const { publicUid } = sessionOf(app, request);
      return { ...(await tokens.mint(request, { background: true })), channel: newsChannel(publicUid) };
    },
  );
};
