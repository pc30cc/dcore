import { HIDDEN_CONTACTS_DEFAULT, hiddenContactParamsSchema, hiddenContactSchema, hiddenContactsSchema, hideContactRequestSchema } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HiddenContactsService } from '../services/hiddenContacts.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * Hidden from people I know: a person names phone numbers, and whoever signs
 * in with one never finds them in the app, one way. Open to every signed-in
 * account with a full session (one still signing up included, so it can hide
 * before anybody sees it, and a snoozed one). 403 `hidden_contacts_off` on
 * all of them while the switch (`safety.hide`) is off.
 *
 * - `GET /v1/me/hidden-contacts`: an id and a time per number, newest first;
 *   one statement; no cursor (`safety.hide` `max` numbers at most).
 * - `POST /v1/me/hidden-contacts {phone}`: 200 with the number's row, the
 *   same one when it was hidden already; one statement, whoever the number
 *   belongs to. 400 `phone_invalid`, 422 `phone_own` (the account's own),
 *   422 `limit_reached` (`max` numbers), 429 `quota_exceeded`
 *   (`hidden_contacts`: `per_day` new ones). Requests a day are limited too.
 * - `DELETE /v1/me/hidden-contacts/:id` and `DELETE /v1/me/hidden-contacts`:
 *   one number, or all; one statement; 204 whether or not there was one.
 */

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Requests to hide a number a day (repeats and refused ones included), for each new number a day allows; never below the shipped setting's. */
const TRIES_PER_NUMBER = 5;
const REMOVALS_PER_MINUTE = 60;

export const hiddenContactRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tags = ['safety'];
  const triesPerDay = () => TRIES_PER_NUMBER * Math.max(HIDDEN_CONTACTS_DEFAULT.per_day, app.cfg.peek()?.app['safety.hide'].per_day ?? 0);

  app.get(
    '/v1/me/hidden-contacts',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The phone numbers this account hides from (ids and times)', response: { 200: hiddenContactsSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      reply.header('cache-control', 'private, no-store');
      return new HiddenContactsService(app, request).list(session.userId);
    },
  );

  app.post(
    '/v1/me/hidden-contacts',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: { max: triesPerDay, timeWindow: DAY_MS } },
      schema: { tags, summary: 'Hide from whoever signs in with a phone number', body: hideContactRequestSchema, response: { 200: hiddenContactSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      reply.header('cache-control', 'private, no-store');
      return new HiddenContactsService(app, request).add(session.userId, request.body.phone);
    },
  );

  app.delete(
    '/v1/me/hidden-contacts/:id',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: { max: REMOVALS_PER_MINUTE, timeWindow: MINUTE_MS } },
      schema: { tags, summary: 'Stop hiding from one number', params: hiddenContactParamsSchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await new HiddenContactsService(app, request).remove(session.userId, request.params.id);
      return reply.code(204).send();
    },
  );

  app.delete(
    '/v1/me/hidden-contacts',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: { max: REMOVALS_PER_MINUTE, timeWindow: MINUTE_MS } },
      schema: { tags, summary: 'Stop hiding from every number' },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await new HiddenContactsService(app, request).remove(session.userId);
      return reply.code(204).send();
    },
  );
};
