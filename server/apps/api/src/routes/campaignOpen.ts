import { recordCampaignOpen } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `POST /v1/campaigns/{id}/opened`: the app opened a campaign push. The
 * person goes into the campaign's openers (a HyperLogLog in kv-core) only
 * when the campaign sent; nothing is stored about the person otherwise, and
 * the answer is always 204 (no oracle of campaign ids). No statement.
 */

const paramsSchema = z.object({ id: z.string().regex(/^[1-9][0-9]{0,9}$/) });

export const campaignOpenRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  app.post(
    '/v1/campaigns/:id/opened',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0, rateLimit: { max: 20, timeWindow: 60_000 } },
      schema: { tags: ['campaigns'], summary: 'A campaign push was opened', params: paramsSchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await recordCampaignOpen(app.redis, app.keys, request.params.id, session.userId).catch((error: unknown) =>
        request.log.warn({ err: error }, 'campaign open not recorded'),
      );
      return reply.code(204).send();
    },
  );
};
