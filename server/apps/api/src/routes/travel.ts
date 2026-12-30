import { endTravel, writeTravel } from '@app/db';
import { brandServes, signupAllowed, TRAVEL_DEFAULT_DAYS, travelResultSchema, travelUpdateSchema } from '@app/shared';
import { cellCentre, dropPrepared, homeCell } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount } from '../services/active.js';
import { planHasFeature } from '../services/entitlements.js';
import { accountLocationOf } from '../services/me.js';
import { requireScope } from '../services/session.js';

/**
 * `PUT` and `DELETE /v1/me/travel`: a stay in another city (the
 * `travel_mode` plan feature).
 *
 * Until the stay ends the account is placed at the city's cell for its own
 * deck and everyone else's (the discovery row follows the location row's
 * trigger), and its card names that city and says it is travelling. Only a
 * city is taken, never a position. A new stay replaces the running one; the
 * worker clears a stay that has ended (`travel-expire`), and until then
 * `/v1/me` and the cards already ignore it.
 *
 * A start or a change is one statement, at most one a minute and
 * {@link TRAVEL_CHANGES_PER_DAY} a day; ending a stay is always allowed and
 * needs no plan. Either one empties the prepared deck, so the next page is
 * built around the new place.
 */

const CHANGE_SECONDS = 60;
export const TRAVEL_CHANGES_PER_DAY = 10;
const DAY_SECONDS = 24 * 3_600;

export const travelRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  app.put(
    '/v1/me/travel',
    {
      preHandler: fullOnly,
      // The write (1); the own view and the plan on a cold cache raise it themselves.
      config: { pgBudget: 1 },
      schema: { tags: ['me'], summary: 'Travel to a city for a few days (premium)', body: travelUpdateSchema, response: { 200: travelResultSchema } },
    },
    async (request) => {
      const { session, view } = await activeAccount(app, request, { allowSnoozed: true });
      const loc = view.location;
      if (!loc) throw new HttpProblem('location_required');
      const cfg = app.cfg.get();
      if (!(await planHasFeature(request, cfg, session.userId, session.storeCode, 'travel_mode'))) {
        throw new HttpProblem('entitlement_required', { extensions: { feature: 'travel_mode' } });
      }
      const city = app.cities.get(request.body.cityId);
      if (!city) throw new HttpProblem('field_invalid', { detail: 'Unknown city.', errors: [{ in: 'body', pointer: '/cityId', code: 'unknown', message: 'Unknown city.' }] });
      // A country closed to sign-up is closed to visitors too: nobody there is meant to be met.
      if (!brandServes(app.brand, city.country) || !signupAllowed(cfg.app['signup.countries'], city.country)) {
        throw new HttpProblem('country_not_supported', { detail: 'This country is not served.' });
      }
      await spendChange(app, request, session.userId);

      const now = Date.now();
      const until = new Date(now + (request.body.days ?? TRAVEL_DEFAULT_DAYS) * DAY_SECONDS * 1_000);
      const cell = homeCell({ lat: city.lat, lng: city.lng });
      const written = await scrubbed(() =>
        writeTravel(app.pg, session.userId, { cell, centre: cellCentre(cell), cityId: city.id, country: city.country, until }),
      );
      if (!written) throw new HttpProblem('location_required');
      await changed(app, request, session.userId);
      return accountLocationOf(
        { ...loc, travel: { cityId: city.id, country: city.country, untilMs: until.getTime() } },
        app.cities,
        request.locale,
        now,
      );
    },
  );

  app.delete(
    '/v1/me/travel',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags: ['me'], summary: 'End the stay elsewhere now', response: { 200: travelResultSchema } },
    },
    async (request) => {
      const { session, view } = await activeAccount(app, request, { allowSnoozed: true });
      const loc = view.location;
      if (!loc) throw new HttpProblem('location_required');
      const ended = await scrubbed(() => endTravel(app.pg, session.userId));
      if (ended) await changed(app, request, session.userId);
      const { travel: _ended, ...home } = loc;
      return accountLocationOf(home, app.cities, request.locale, Date.now());
    },
  );
};

/** One change a minute and {@link TRAVEL_CHANGES_PER_DAY} a day; a limiter that cannot be reached lets it through. */
async function spendChange(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<void> {
  const minute = app.keys.raw('rl', 'travel', userId);
  const day = app.keys.raw('rl', 'travel', 'd', userId);
  try {
    const used = Number(await app.redis.get(day)) || 0;
    if (used >= TRAVEL_CHANGES_PER_DAY) {
      const ttl = await app.redis.ttl(day);
      throw new HttpProblem('rate_limited', { detail: 'The trip changes too often today.', retryAfterSeconds: Math.max(1, ttl) });
    }
    if ((await app.redis.set(minute, '1', 'EX', CHANGE_SECONDS, 'NX')) === null) {
      const ttl = await app.redis.ttl(minute);
      throw new HttpProblem('rate_limited', { detail: 'The trip changes at most once a minute.', retryAfterSeconds: Math.max(1, ttl) });
    }
    await app.redis.multi().incr(day).expire(day, DAY_SECONDS, 'NX').exec();
  } catch (error) {
    if (error instanceof HttpProblem) throw error;
    request.log.warn({ err: error }, 'travel: change limiter unavailable');
  }
}

/** The own view and card are new, and what was prepared was built around the old place. */
async function changed(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<void> {
  await app.account.changed(userId);
  await dropPrepared(app.cache, app.keys, [userId]).catch((error: unknown) => request.log.warn({ err: error }, 'travel: prepared people not dropped'));
}
