import { gifIdSchema, gifPageSchema, gifQuerySchema } from '@app/shared';
import { gifVariants } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireChatMedia } from '../services/chat.js';
import { GifService, type GifOptions } from '../services/gif/index.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * GIF search and its files (services/gif):
 *
 * - `GET /v1/gifs?q=&cursor=&limit=` (no `q`: trending): a full session,
 *   no statement, 30 a minute per person. 503 `gif_unavailable` while GIFs
 *   are off, past the day's provider calls without a cached answer, or when
 *   the provider fails or takes over 3 s; 403 `chat_media_not_allowed`
 *   (`kind` `gif`) when the session's plan turns GIFs off, before any answer
 *   is read (no read while every plan allows them; else the plan, cached or
 *   one statement). Request lines never carry the query (lib/requestLog.ts
 *   logs the route's pattern only).
 * - `GET /gif/:id/:variant` (`still`, `anim`): no session, no statement, no
 *   cookie; a listed GIF's file, cached by the CDN for 30 days. 404 for an
 *   id no answer listed.
 */

const SEARCHES_PER_MINUTE = 30;
/** Per address: the CDN keeps the files, so its origin fetches are few. */
const FILES_PER_MINUTE = 600;
const FILE_CACHE = 'public, max-age=2592000, immutable';

export const gifMediaParamsSchema = z.object({ id: gifIdSchema, variant: z.enum(gifVariants) });

export const gifRoutes: FastifyPluginAsyncZod<GifOptions> = async (app, options) => {
  const gifs = new GifService(app, options);
  const fullOnly = requireScope(app, app.account, ['full']);

  app.get(
    '/v1/gifs',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: SEARCHES_PER_MINUTE,
          timeWindow: 60_000,
          keyGenerator: (request) => `gifs:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['gifs'],
        summary: 'GIF search (no q: trending)',
        querystring: gifQuerySchema,
        response: { 200: gifPageSchema },
      },
    },
    async (request) => gifs.search(request.query, request.log, () => requireChatMedia(app, request, app.cfg.get(), sessionOf(app, request), 'gif')),
  );

  app.get(
    '/gif/:id/:variant',
    {
      config: {
        pgBudget: 0,
        rateLimit: { max: FILES_PER_MINUTE, timeWindow: 60_000, keyGenerator: (request) => `gif-file:${request.clientIp ?? request.ip}` },
      },
      schema: { tags: ['gifs'], summary: 'A listed GIF\'s still or animation', params: gifMediaParamsSchema },
    },
    async (request, reply) => {
      const file = await gifs.media(request.params.id, request.params.variant, request.log);
      reply
        .header('cache-control', FILE_CACHE)
        .header('cross-origin-resource-policy', 'cross-origin')
        .header('x-content-type-options', 'nosniff')
        .type(file.type);
      if (file.length !== null) reply.header('content-length', String(file.length));
      return reply.send(file.body);
    },
  );
};
