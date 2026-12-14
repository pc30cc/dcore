import {
  likesPageSchema,
  likesQuerySchema,
  openedProfileCardSchema,
  profileParamsSchema,
  quickPassesPageSchema,
  secondLookQuerySchema,
  viewsPageSchema,
  viewsQuerySchema,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount } from '../services/active.js';
import { LikesService } from '../services/likes.js';
import { requireScope } from '../services/session.js';

/**
 * `GET /v1/likes`: who liked the account, from its like buckets; one
 * statement for the page's visibility and cards, a second for the liked
 * items and comments with see-likes.
 *
 * `GET /v1/likes/second-look`: the likers the account passed, newest pass
 * first; the same statements (cards with `second_look`, else placeholders).
 * With `kind=quick`, the people it passed quickly in the deck (`qp:<uid>`),
 * newest first: one statement for the page's visibility and cards, none for
 * an empty list.
 *
 * `GET /v1/views`: who opened the account's profile, the latest view first;
 * one statement (none for an empty list), the cards with `profile_views`.
 *
 * `GET /v1/profiles/:publicUid`: a profile opened from chat, likes or
 * requests; one statement (the visibility rule, the card and, within an
 * active conversation, the links turned on). A person the viewer may not see
 * is `404 not_found`, as an unknown one.
 */
export const likeRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  app.get(
    '/v1/likes',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: {
        tags: ['likes'],
        summary: 'People who liked the account',
        querystring: likesQuerySchema,
        response: { 200: likesPageSchema },
      },
    },
    async (request) => {
      const account = await activeAccount(app, request);
      return new LikesService(app, request, account, app.cfg.get()).page(request.query.limit, request.query.cursor);
    },
  );

  app.get(
    '/v1/likes/second-look',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: {
        tags: ['likes'],
        summary: 'Likers the account passed (Second Look), or the people it passed quickly (kind=quick)',
        querystring: secondLookQuerySchema,
        response: { 200: z.union([likesPageSchema, quickPassesPageSchema]) },
      },
    },
    async (request) => {
      const account = await activeAccount(app, request);
      const likes = new LikesService(app, request, account, app.cfg.get());
      const { limit, cursor, kind } = request.query;
      return kind === 'quick' ? likes.quickPasses(limit, cursor) : likes.secondLook(limit, cursor);
    },
  );

  app.get(
    '/v1/views',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: {
        tags: ['likes'],
        summary: 'Who viewed the account\'s profile',
        querystring: viewsQuerySchema,
        response: { 200: viewsPageSchema },
      },
    },
    async (request) => {
      const account = await activeAccount(app, request);
      return new LikesService(app, request, account, app.cfg.get()).views(request.query.limit, request.query.cursor);
    },
  );

  app.get(
    '/v1/profiles/:publicUid',
    {
      preHandler: fullOnly,
      config: {
        // The visibility rule and the card, in one statement (none for an id that does not decode, or the viewer's own).
        pgBudget: 1,
        rateLimit: {
          max: 120,
          timeWindow: 3_600_000,
          keyGenerator: (request) => `profiles:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['likes'],
        summary: 'A profile opened from a list',
        params: profileParamsSchema,
        response: { 200: openedProfileCardSchema },
      },
    },
    async (request) => {
      const account = await activeAccount(app, request);
      const targetId = app.publicIds.user.decodeId(request.params.publicUid);
      if (targetId === null) throw new HttpProblem('not_found');
      return new LikesService(app, request, account, app.cfg.get()).profile(targetId);
    },
  );
};
