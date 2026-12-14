import { ANNOUNCEMENT_LIMITS, announcementEventBodySchema } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `POST /v1/announcements/{id}/events`: the app showed an announcement, or
 * the person tapped or closed it. The person's public id goes into the
 * event's HyperLogLog in kv-core (`an:<id>:<event>`, kept until 30 days
 * after the end), only for an announcement in the loaded live list
 * (published and not past its end), so the panel reads about how many
 * people did each. The answer is 204 for every body the parsers take (no
 * oracle of ids or events); malformed JSON and other media types are
 * refused before the route, as on every route. No statement.
 */

const paramsSchema = z.object({ id: z.string().regex(/^[1-9][0-9]{0,9}$/) });
// Documented as the shared body, but any body is taken: one without a known event counts nothing and still answers 204.
const bodySchema = z.union([announcementEventBodySchema, z.unknown()]);
// The event as the shared schema reads it; keys besides it are ignored.
const eventOf = z.object(announcementEventBodySchema.shape);

const KEEP_MS = ANNOUNCEMENT_LIMITS.countsDays * 86_400_000;

export const announcementEventRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  app.post(
    '/v1/announcements/:id/events',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0, rateLimit: { max: 30, timeWindow: 60_000 } },
      schema: { tags: ['announcements'], summary: 'An announcement was shown, tapped or closed', params: paramsSchema, body: bodySchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const event = eventOf.safeParse(request.body).data?.event;
      // The snapshot the process holds (none loaded yet: nothing counts).
      const live = event === undefined ? undefined : app.cfg.peek()?.announcements.get(Number(request.params.id));
      if (event !== undefined && live !== undefined && Date.now() < live.endsAtMs) {
        const key = app.keys.announcementEvents(live.id, event);
        await app.redis
          .multi()
          .pfadd(key, session.publicUid)
          .pexpireat(key, live.endsAtMs + KEEP_MS)
          .exec()
          .catch((error: unknown) => request.log.warn({ err: error }, 'announcement event not recorded'));
      }
      return reply.code(204).send();
    },
  );
};
