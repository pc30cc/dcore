import { campaignOpenedBodySchema } from '@app/shared';
import { campaignOpenKey, campaignOpenSigMatches, recordCampaignOpen } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `POST /v1/campaigns/{id}/opened`: the app opened a campaign push. The
 * body carries the push's open proof (`openSig`, `campaignOpenedBodySchema`
 * in shared); the person goes into the campaign's openers (a HyperLogLog in
 * kv-core) only when that proof is theirs for this campaign, so only someone
 * the campaign was sent to counts, and only while the campaign's counters
 * exist. No recipient list is kept: the proof is a MAC the server can make
 * again. The answer is 204 for every body the parsers take, JSON of any
 * shape or plain text (no oracle of campaign ids or proofs); malformed JSON
 * and other media types are refused before the route, as on every route. No
 * statement.
 */

const paramsSchema = z.object({ id: z.string().regex(/^[1-9][0-9]{0,9}$/) });
// Documented as the shared body, but any body is taken: an absent one, null, an array, a string, a number, an object
// without the proof or with a malformed one all count nothing and still answer 204.
const bodySchema = z.union([campaignOpenedBodySchema, z.unknown()]);
// The proof as the shared schema reads it (its key and format); keys besides it are ignored.
const proofOf = z.object(campaignOpenedBodySchema.shape);

export const campaignOpenRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const openKey = campaignOpenKey(app.config.ids.publicKey);
  app.post(
    '/v1/campaigns/:id/opened',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0, rateLimit: { max: 20, timeWindow: 60_000 } },
      schema: { tags: ['campaigns'], summary: 'A campaign push was opened', params: paramsSchema, body: bodySchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const id = request.params.id;
      if (campaignOpenSigMatches(openKey, id, session.userId, proofOf.safeParse(request.body).data?.openSig)) {
        await recordCampaignOpen(app.redis, app.keys, id, session.userId).catch((error: unknown) => request.log.warn({ err: error }, 'campaign open not recorded'));
      }
      return reply.code(204).send();
    },
  );
};
