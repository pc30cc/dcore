import { writeHomeLocation } from '@app/db';
import { accountStatus, brandServes, citiesQuerySchema, cityListSchema, locationResultSchema, locationSource, locationUpdateSchema, searchedCountries, signupAllowed } from '@app/shared';
import { cellCentre, dropPrepared, homeCell } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { COUNTRY_RADIUS_KM, type CityRecord } from '../services/cities.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * `PUT /v1/me/location` and `GET /v1/cities`.
 *
 * The position becomes its H3 r7 cell in memory; only the cell and the
 * cell's centre are kept, and the city and country are looked up for the
 * centre (never for the position). Nothing here logs the body. `loc:<uid>`
 * holds what was last written (cell, source, city, country): a report from
 * the same cell costs no statement and counts against no limit; a new cell
 * is one statement, at most one a minute. A city picked by hand after
 * sign-up is held to one a week ({@link MANUAL_CITY_CHANGE_SECONDS}).
 */

/** What was last written for the account, so an unchanged cell writes nothing. */
const LOCATION_TTL_SECONDS = 30 * 24 * 3_600;
export const LOCATION_CHANGE_SECONDS = 60;
/**
 * Once sign-up is over, a city picked by hand moves the home at most once in
 * this long (a stay elsewhere is the `travel_mode` feature's); a position
 * from the phone is never held back by it. Sign-up and its review pick freely.
 */
export const MANUAL_CITY_CHANGE_SECONDS = 7 * 24 * 3_600;

export const locationRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  app.put(
    '/v1/me/location',
    {
      preHandler: fullOnly,
      // The write (1); in a country closed to sign-up, the own view first (1).
      config: { pgBudget: 2 },
      schema: { tags: ['me'], summary: 'Report the home location (kept as a coarse cell)', body: locationUpdateSchema, response: { 200: locationResultSchema } },
    },
    async (request) => {
      const session = sessionOf(app, request);
      const body = request.body;
      const cities = app.cities;

      let position: { lat: number; lng: number };
      let city: CityRecord | undefined;
      let country: string;
      if (body.source === 'city') {
        city = body.cityId === undefined ? undefined : cities.get(body.cityId);
        if (!city) throw new HttpProblem('field_invalid', { detail: 'Unknown city.', errors: [{ in: 'body', pointer: '/cityId', code: 'unknown', message: 'Unknown city.' }] });
        position = { lat: city.lat, lng: city.lng };
        country = city.country;
      } else {
        position = { lat: body.lat!, lng: body.lng! };
      }
      const cell = homeCell(position);
      const centre = cellCentre(cell);
      if (body.source !== 'city') {
        // A brand for some countries only names their cities: across a border a town of theirs a few kilometres off is still near.
        city = cities.cityAt(centre, app.brand.countries);
        const near = city ?? cities.nearest(centre, COUNTRY_RADIUS_KM)?.city;
        if (!near) throw new HttpProblem('field_invalid', { detail: 'This place is not served.' });
        country = near.country;
      } else {
        country = (city!).country;
      }
      // The brand is not for people there: the home stays what it was, and the app offers the list of cities instead.
      if (!brandServes(app.brand, country)) throw new HttpProblem('country_not_supported', { detail: 'This place is outside the countries served.' });
      // Sign-up is closed in some countries (app_config signup.countries): an account still signing up cannot place
      // itself there. An account that finished sign-up is never held back (the view is read only for a closed country).
      if (!signupAllowed(app.cfg.get().app['signup.countries'], country)) {
        const loaded = await scrubbed(() => app.account.load(session.userId));
        if (loaded.result.kind === 'account' && loaded.result.view.status === accountStatus.code('onboarding')) {
          throw new HttpProblem('country_not_supported', { detail: 'Sign-up is not open in this country.' });
        }
      }
      const cityId = city?.id;
      const result = { ...(city ? { city: { id: city.id, name: cities.nameOf(city, request.locale) } } : {}), country };
      const source = locationSource.code(body.source);
      const stamp = `${cell}:${source}:${cityId ?? ''}:${country}`;
      const key = app.keys.location(session.userId);

      let known: string | null = null;
      try {
        known = await app.redis.get(key);
      } catch (error) {
        request.log.warn({ err: error }, 'location: last cell unreadable');
      }
      if (known === stamp) return result;

      // A city by hand after sign-up: once a week (the own view, warm on any request after the first, says which).
      const manualKey = app.keys.raw('rl', 'locm', session.userId);
      let manualHeld = false;
      if (body.source === 'city') {
        const tally = request.pgTally;
        if (tally?.budget !== undefined) tally.budget += 1;
        const loaded = await scrubbed(() => app.account.load(session.userId));
        if (loaded.cached && tally?.budget !== undefined) tally.budget -= 1;
        const status = loaded.result.kind === 'account' ? loaded.result.view.status : undefined;
        manualHeld = status === accountStatus.code('active') || status === accountStatus.code('snoozed');
        if (manualHeld) {
          const ttl = await app.redis.ttl(manualKey).catch((error: unknown) => {
            request.log.warn({ err: error }, 'location: manual change limiter unavailable');
            return -2;
          });
          if (ttl > 0) throw new HttpProblem('rate_limited', { detail: 'A city picked by hand changes at most once a week.', retryAfterSeconds: ttl });
        }
      }

      try {
        const allowed = await app.redis.set(app.keys.raw('rl', 'loc', session.userId), '1', 'EX', LOCATION_CHANGE_SECONDS, 'NX');
        if (allowed === null) {
          const ttl = await app.redis.ttl(app.keys.raw('rl', 'loc', session.userId));
          throw new HttpProblem('rate_limited', { detail: 'The location changes at most once a minute.', retryAfterSeconds: Math.max(1, ttl) });
        }
      } catch (error) {
        if (error instanceof HttpProblem) throw error;
        request.log.warn({ err: error }, 'location: change limiter unavailable');
      }

      await scrubbed(() => writeHomeLocation(app.pg, session.userId, { cell, centre, cityId: cityId ?? null, source, country }));
      await app.redis.set(key, stamp, 'EX', LOCATION_TTL_SECONDS).catch((error: unknown) => request.log.warn({ err: error }, 'location: last cell not cached'));
      if (manualHeld) {
        await app.redis.set(manualKey, '1', 'EX', MANUAL_CITY_CHANGE_SECONDS).catch((error: unknown) => request.log.warn({ err: error }, 'location: manual change not noted'));
      }
      await app.account.changed(session.userId);
      // What was prepared was built around the old cell; the next page is built around the new one.
      await dropPrepared(app.cache, app.keys, [session.userId]).catch((error: unknown) => request.log.warn({ err: error }, 'location: prepared people not dropped'));
      return result;
    },
  );

  app.get(
    '/v1/cities',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: { tags: ['me'], summary: 'Search the city table', querystring: citiesQuerySchema, response: { 200: cityListSchema } },
    },
    async (request) => {
      const { q, country } = request.query;
      return { items: app.cities.search(q, request.locale, searchedCountries(app.brand, country)) };
    },
  );
};
