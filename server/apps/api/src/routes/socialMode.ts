import { hideReceivedWave, profileCards, receivedWaves, saveSocialProfile, socialHomeOf, socialProfileOf, socialWave } from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  publicUidSchema,
  socialMapQuerySchema,
  socialMapSchema,
  socialPeoplePageSchema,
  socialListKey,
  socialPeopleQuerySchema,
  socialProfileBodySchema,
  socialProfileSchema,
  socialPurposeBits,
  socialPurposeIds,
  socialWaveBodySchema,
  socialWaveResultSchema,
  socialWavesPageSchema,
  SOCIAL_LIMITS,
  SOCIAL_PAGE_MAX,
  wireTime,
  type SocialCard,
  type SocialProfile,
} from '@app/shared';
import { NOBODY, cellCentre, cellResolution, hexToCellId, holdsContactDetails, jobId, loadCards, socialListServes, useCounter, utcDay, type CardSource } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { nextId } from '../auth/sessions.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount, type ActiveAccount } from '../services/active.js';
import { textRejectText } from '../services/me.js';
import { requireScope } from '../services/session.js';
import { announceSocialMatch } from '../services/socialMatch.js';
import {
  decodeOwnMap,
  enabledPurposeIds,
  encodeOwnMap,
  mapResolution,
  ownMapOf,
  parseBbox,
  readSocialMap,
  renderSocialCard,
  socialContactProblem,
  type OwnMap,
  type SocialSettings,
} from '../services/socialMode.js';

/**
 * Social mode, for an active account (`auth active`) while the panel's
 * switch is on (409 `social_disabled` otherwise):
 *
 *   GET    /v1/me/social             the switch and the social profile (1 statement)
 *   PUT    /v1/me/social             both written (1 statement: the profile row and profiles.mode_social); 422
 *                                    field_invalid (no purpose while on, an unknown or turned-off one, one twice),
 *                                    422 line_rejected (a banned term; with `reason` `contact` and a pointer
 *                                    at /line, a link or a contact in a line changed, or in the line of a save
 *                                    that turns social mode on; never when it turns it off)
 *   GET    /v1/social/map?bbox=      counts per cell from the worker's snapshot (no statement; the viewer's own
 *                                    r5 cell, and the cells of who is not counted to them, are cached 10 minutes,
 *                                    one statement to read them again); 400 bbox_invalid
 *   GET    /v1/social/people         a page of the list the worker builds (`soc:<uid>:<key>`, job `social`);
 *                                    `building: true` until it exists; the page's missing cards in one statement
 *   POST   /v1/social/waves {to}     a wave (1 statement); a wave back opens the conversation (source 5)
 *   GET    /v1/social/waves          the waves received, newest first (1 statement, and the missing cards)
 *   DELETE /v1/social/waves/{id}     the person waved at hides a wave (1 statement)
 *
 * The map, the list and the waves answer 409 `social_off` while the
 * viewer's own mode is off. Distances are rounded from cell centres and
 * left out when either side hides them; nobody's cell, position or birth
 * date is ever sent.
 */

const BUILD_SLOT_MS = 30_000;
/** Clock slack between the API and the worker when comparing change times with the list's build time. */
const CHANGE_SLACK_MS = 60_000;
const HOME_TTL_SECONDS = 600;
const STATS_TTL_SECONDS = 100 * 86_400;
const WAVE_PUSH_GAP_SECONDS = 3_600;
const MAP_PER_MINUTE = SOCIAL_LIMITS.mapPerMinute;

const listSchema = z.object({
  b: z.number().int(),
  e: z.array(
    z.tuple([
      z.string().regex(/^[1-9][0-9]{0,18}$/),
      z.number().int(),
      z.number().nullable(),
      z.number().int(),
      z.number().int(),
      z.string().nullable(),
    ]),
  ),
});
/** A list entry's flag: the person waved at the viewer. */
export const SOCIAL_LIST_WAVED = 1;

const peopleCursorSchema = z.object({ b: z.number().int(), o: z.number().int().min(0) });
const wavesCursorSchema = z.object({ t: z.number().int(), i: z.string().regex(/^[1-9][0-9]{0,18}$/) });
const wavesQuerySchema = z.object({
  cursor: socialPeopleQuerySchema.shape.cursor,
  limit: z.coerce.number().int().min(1).max(SOCIAL_PAGE_MAX).default(20),
});
const waveParamsSchema = z.object({ publicId: publicUidSchema });

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

function fieldProblem(where: 'body' | 'query', pointer: string, message: string): HttpProblem {
  return new HttpProblem('field_invalid', { detail: message, errors: [{ in: where, pointer, code: 'invalid', message }] });
}

function settingsOf(app: FastifyInstance): SocialSettings {
  const settings = app.cfg.get().app['social.settings'];
  if (!settings.enabled) throw new HttpProblem('social_disabled', { detail: 'Social mode is not available.' });
  return settings;
}

/** The active account in social mode (the switch on and the viewer's own mode on). */
async function socialAccount(app: FastifyInstance, request: FastifyRequest): Promise<{ account: ActiveAccount; settings: SocialSettings }> {
  const settings = settingsOf(app);
  const account = await activeAccount(app, request);
  if (account.view.profile?.modeSocial !== true) throw new HttpProblem('social_off', { detail: 'Turn social mode on first.' });
  return { account, settings };
}

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export const socialModeRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tags = ['social'];
  const renderer = () => ({ publicIds: app.publicIds, cities: app.cities, media: app.mediaCdn.media, catalogue: app.cfg.get() });

  /** Counts a social day counter (kv-core); a failure only costs a number in the panel. */
  const countDay = (request: FastifyRequest, name: 'waves' | 'chats') => {
    const key = app.keys.socialDay(name, utcDay(Date.now()));
    return app.redis
      .multi()
      .incr(key)
      .expire(key, STATS_TTL_SECONDS)
      .exec()
      .catch((error: unknown) => request.log.warn({ err: error }, 'social: day counter not counted'));
  };

  /** Cards of `refs` from the card cache, the misses built in one statement. */
  const cardsOf = async (request: FastifyRequest, refs: { userId: string; version: number }[]): Promise<Map<string, CardSource>> => {
    if (refs.length === 0) return new Map();
    const catalogue = (await app.redis.get(app.keys.catalogueVersion())) ?? '0';
    return (
      await loadCards(
        app.cache,
        app.keys,
        refs,
        catalogue,
        (ids) => profileCards(app.pg, ids),
        (error) => request.log.warn({ err: error }, 'social: cards not cached'),
      )
    ).cards;
  };

  // ─── The own social profile ─────────────────────────────────────────────

  const profileAnswer = (
    request: FastifyRequest,
    on: boolean,
    profile: { purposes: number; onMap: boolean; line: string | null; lineRejectReason: number | null } | null,
  ): SocialProfile => ({
    on,
    purposes: profile ? socialPurposeIds(profile.purposes) : [],
    ...(profile?.line ? { line: profile.line } : {}),
    onMap: profile?.onMap ?? true,
    ...(profile && !profile.line && profile.lineRejectReason !== null
      ? { lineRejectReason: textRejectText(app.cfg.get(), profile.lineRejectReason, request.locale) }
      : {}),
  });

  app.get(
    '/v1/me/social',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The own social mode: on or off, purposes, line, on the map', response: { 200: socialProfileSchema } },
    },
    async (request, reply) => {
      const { session } = await activeAccount(app, request, { allowSnoozed: true });
      const state = await scrubbed(() => socialProfileOf(app.pg, session.userId));
      reply.header('cache-control', 'private, no-store');
      return profileAnswer(request, state?.on ?? false, state?.profile ?? null);
    },
  );

  app.put(
    '/v1/me/social',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Turn social mode on or off and edit its profile', body: socialProfileBodySchema, response: { 200: socialProfileSchema } },
    },
    async (request, reply) => {
      const settings = settingsOf(app);
      const { session, view } = await activeAccount(app, request, { allowSnoozed: true });
      const body = request.body;
      const offered = enabledPurposeIds(settings);
      const known = new Set(settings.purposes.map((p) => p.id));
      if (new Set(body.purposes).size !== body.purposes.length) throw fieldProblem('body', '/purposes', 'A purpose is named twice.');
      let purposes: number | null;
      if (body.on) {
        if (body.purposes.length === 0) throw fieldProblem('body', '/purposes', 'Choose at least one purpose.');
        const refused = body.purposes.findIndex((id) => !offered.has(id));
        if (refused >= 0) throw fieldProblem('body', `/purposes/${refused}`, 'This purpose is not offered.');
        purposes = socialPurposeBits(body.purposes);
      } else {
        // Turning it off never fails on a purpose the panel removed since: those are dropped, and none keeps the stored ones.
        const kept = body.purposes.filter((id) => known.has(id) && offered.has(id));
        purposes = kept.length > 0 ? socialPurposeBits(kept) : null;
      }
      const line = body.line ? body.line : null;
      if (line !== null && /[\r\n]/.test(line)) throw fieldProblem('body', '/line', 'One line only.');
      if (line !== null && app.cfg.get().bannedTerms.severity(line, 'about', [request.locale, view.locale]) >= 2) {
        throw new HttpProblem('line_rejected', { detail: 'This line cannot be used.' });
      }
      // Contact details are refused at an edit of the line, or when the save turns social mode on: a line kept as
      // stored while social mode stays on, and a save that turns it off, go through (the statement compares).
      const lineContact = line !== null && holdsContactDetails(line);
      const saved = await scrubbed(() => saveSocialProfile(app.pg, { userId: session.userId, on: body.on, purposes, onMap: body.onMap, line, lineContact }));
      if (saved === 'contact') throw socialContactProblem('/line', 'This line cannot hold a link or a contact.');
      if (!saved) throw new HttpProblem('onboarding_incomplete');
      // The own view carries the switch; the deck card does not change.
      await app.account.changed(session.userId, undefined, { card: false });
      // Lists built before keep no stale line.
      await app.redis
        .multi()
        .zadd(app.keys.socialLineChanged(), Date.now(), session.userId)
        .zremrangebyscore(app.keys.socialLineChanged(), '-inf', Date.now() - 15 * 60_000)
        .exec()
        .catch((error: unknown) => request.log.warn({ err: error }, 'social: line change not noted'));
      reply.header('cache-control', 'private, no-store');
      return profileAnswer(request, saved.on, saved.profile);
    },
  );

  // ─── The map ────────────────────────────────────────────────────────────

  app.get(
    '/v1/social/map',
    {
      preHandler: fullOnly,
      // The snapshot is in kv-cache; the viewer's own cell is read again only when its cache ran out (budget raised then).
      config: {
        pgBudget: 0,
        rateLimit: { max: MAP_PER_MINUTE, timeWindow: 60_000, keyGenerator: (request: FastifyRequest) => `social-map:${request.principal?.subject ?? request.ip}` },
      },
      schema: { tags, summary: 'People in social mode per H3 cell of a box', querystring: socialMapQuerySchema, response: { 200: socialMapSchema } },
    },
    async (request, reply) => {
      const { account } = await socialAccount(app, request);
      const box = parseBbox(request.query.bbox);
      if (!box) throw new HttpProblem('bbox_invalid', { detail: 'The box is west,south,east,north in degrees, west below east and south below north.' });
      const res = mapResolution(box);

      const homeKey = app.keys.socialHome(account.session.userId);
      const stored = await app.cache.get(homeKey);
      let own: OwnMap;
      if (stored === null) {
        budget(request, 1);
        own = ownMapOf(await scrubbed(() => socialHomeOf(app.pg, account.session.userId)));
        await app.cache.set(homeKey, encodeOwnMap(own), 'EX', HOME_TTL_SECONDS).catch((error: unknown) => request.log.warn({ err: error }, 'social: home cell not cached'));
      } else {
        own = decodeOwnMap(stored);
      }
      const cells = await readSocialMap(app.cache, app.keys, box, res, own.without);
      let me: { lat: number; lng: number } | undefined;
      if (own.home !== null) {
        try {
          const centre = cellCentre(hexToCellId(own.home));
          me = { lat: Math.round(centre.lat * 1e5) / 1e5, lng: Math.round(centre.lng * 1e5) / 1e5 };
        } catch {
          me = undefined;
        }
      }
      reply.header('cache-control', 'private, max-age=60');
      return { res, cells, ...(me ? { me } : {}) };
    },
  );

  // ─── People ─────────────────────────────────────────────────────────────

  app.get(
    '/v1/social/people',
    {
      preHandler: fullOnly,
      // The page's missing cards (one statement, a second when cards of the page are gone); the own view raises it itself.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'People in social mode: nearby, or in one cell', querystring: socialPeopleQuerySchema, response: { 200: socialPeoplePageSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await socialAccount(app, request);
      const { cell, purpose, limit } = request.query;
      if (cell !== undefined) {
        let res: number;
        try {
          res = cellResolution(hexToCellId(cell));
        } catch {
          throw fieldProblem('query', '/cell', 'Not an H3 cell.');
        }
        if (res !== 3 && res !== 5 && res !== 7) throw fieldProblem('query', '/cell', 'The cell must be of resolution 3, 5 or 7.');
      }
      const offered = enabledPurposeIds(settings);
      if (purpose !== undefined && !offered.has(purpose)) throw fieldProblem('query', '/purpose', 'This purpose is not offered.');
      const userId = account.session.userId;
      const listKey = socialListKey(cell, purpose);
      const now = Date.now();
      reply.header('cache-control', 'private, no-store');

      const [stored, outdated] = await app.cache.mget(app.keys.socialList(userId, listKey), app.keys.socialOutdated(userId));
      let list: z.infer<typeof listSchema> | null = null;
      if (stored) {
        try {
          const parsed = listSchema.safeParse(JSON.parse(stored));
          if (parsed.success && socialListServes(parsed.data.b, outdated)) list = parsed.data;
        } catch {
          list = null;
        }
      }
      const cursor = request.query.cursor === undefined ? null : decodeCursor(peopleCursorSchema, request.query.cursor);
      if (request.query.cursor !== undefined && !cursor) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      if (!list) {
        if (cursor) return { cards: [] };
        try {
          await app.jobs.add('deck', 'social', jobId('social', userId, cell ?? 'near', purpose ?? 0, Math.floor(now / BUILD_SLOT_MS)), {
            userId,
            ...(cell !== undefined ? { cell } : {}),
            ...(purpose !== undefined ? { purpose } : {}),
          });
        } catch (error) {
          request.log.warn({ err: error }, 'social: list build not queued');
        }
        return { cards: [], building: true as const };
      }
      if (cursor && cursor.b !== list.b) return { cards: [] };

      const start = cursor?.o ?? 0;
      const window = list.e.slice(start, start + limit + 10);
      const ids = window.map(([id]) => id);
      const [hidden, changed] =
        ids.length > 0
          ? await Promise.all([app.redis.zmscore(app.keys.accountsHidden(), ...ids), app.redis.zmscore(app.keys.socialLineChanged(), ...ids)])
          : [[], []];
      const visible = new Set(
        ids.filter((_, i) => {
          const at = hidden[i];
          return at === null || at === undefined || Number(at) < list.b - CHANGE_SLACK_MS;
        }),
      );
      const lineStale = new Set(ids.filter((_, i) => changed[i] !== null && changed[i] !== undefined && Number(changed[i]) >= list.b - CHANGE_SLACK_MS));
      const head = window.filter(([id]) => visible.has(id)).slice(0, limit);
      const loaded = await cardsOf(request, head.map(([id, version]) => ({ userId: id, version })));
      const missing = head.filter(([id]) => !loaded.has(id)).length;
      if (missing > 0) {
        const extra = window.filter(([id]) => visible.has(id)).slice(limit, limit + missing + 2);
        for (const [id, card] of await cardsOf(request, extra.map(([id, version]) => ({ userId: id, version })))) loaded.set(id, card);
      }
      const hidesDistance = account.view.profile?.hideDistance === true;
      const deps = renderer();
      const cards: SocialCard[] = [];
      let consumed = 0;
      for (const [id, , km, purposes, flags, line] of window) {
        if (cards.length >= limit) break;
        const card = visible.has(id) ? loaded.get(id) : undefined;
        consumed += 1;
        if (!card) continue;
        cards.push(
          renderSocialCard(
            deps,
            offered,
            id,
            card,
            { km: hidesDistance ? null : km, purposes, line: lineStale.has(id) ? null : line, wavedAtYou: (flags & SOCIAL_LIST_WAVED) !== 0 },
            request.locale,
          ),
        );
      }
      const next = start + consumed;
      return { cards, ...(next < list.e.length ? { nextCursor: encodeCursor({ b: list.b, o: next }) } : {}) };
    },
  );

  // ─── Waves ──────────────────────────────────────────────────────────────

  app.post(
    '/v1/social/waves',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Wave at someone; a wave back opens the conversation', body: socialWaveBodySchema, response: { 200: socialWaveResultSchema } },
    },
    async (request) => {
      const { account, settings } = await socialAccount(app, request);
      const userId = account.session.userId;
      const toId = app.publicIds.user.decodeId(request.body.to);
      if (!toId || toId === userId) throw new HttpProblem('not_found');
      const now = Date.now();
      const quotaKey = app.keys.quota('waves', userId, utcDay(now));
      let counted = false;
      if (!account.test) {
        const used = await useCounter(app.redis, quotaKey, settings.daily_waves, 2 * 86_400);
        if (!used.allowed) {
          throw new HttpProblem('quota_exceeded', { extensions: { feature: 'social_waves', resetsAt: wireTime(nextUtcMidnight(now)), canBuy: false } });
        }
        counted = true;
      }
      const giveBack = async () => {
        if (counted) await useCounter(app.redis, quotaKey, -1, 1, -1).catch(() => undefined);
      };

      let outcome;
      try {
        outcome = await scrubbed(() => socialWave(app.pg, { fromId: userId, toId, matchId: nextId(app) }));
      } catch (error) {
        await giveBack();
        throw error;
      }
      switch (outcome.outcome) {
        case 'not_found':
          await giveBack();
          throw new HttpProblem('not_found');
        case 'already':
          await giveBack();
          throw new HttpProblem('already_waved', { detail: 'You waved at this person already.' });
        case 'chat':
          await giveBack();
          return { chat: { conversationId: outcome.matchId } };
        case 'waved': {
          await countDay(request, 'waves');
          await notifyWave(request, toId, outcome.notify);
          return {};
        }
        case 'matched': {
          await countDay(request, 'waves');
          await countDay(request, 'chats');
          await announceSocialMatch(app, request, outcome.match, userId, toId, { matchPush: true });
          return { chat: { conversationId: outcome.match.id } };
        }
      }
    },
  );

  /**
   * One push an hour at most per person waved at (`socw:<uid>`, kv-core), the waves grouped under one tag. Someone who
   * may not see the sender is not told, which the sender's wait must not show: the gap is taken for nobody, and the
   * push is not waited for.
   */
  async function notifyWave(request: FastifyRequest, toId: string, told: boolean): Promise<void> {
    const failed = (error: unknown) => request.log.warn({ err: error }, 'social: wave push not queued');
    try {
      const first = await app.redis.set(app.keys.socialWavePush(told ? toId : NOBODY), '1', 'EX', WAVE_PUSH_GAP_SECONDS, 'NX');
      if (!told || first !== 'OK') return;
      void app.jobs
        .add('push', 'send', jobId('send', 'social', toId, Math.floor(Date.now() / (WAVE_PUSH_GAP_SECONDS * 1_000))), { type: 'social', userId: toId, kind: 'wave' }, {
          attempts: 3,
          backoffMs: 5_000,
        })
        .catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  app.get(
    '/v1/social/waves',
    {
      preHandler: fullOnly,
      // The page (1) and its missing cards (1).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The waves received, newest first', querystring: wavesQuerySchema, response: { 200: socialWavesPageSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await socialAccount(app, request);
      const userId = account.session.userId;
      const { limit } = request.query;
      const cursor = request.query.cursor === undefined ? null : decodeCursor(wavesCursorSchema, request.query.cursor);
      if (request.query.cursor !== undefined && !cursor) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      const rows = await scrubbed(() => receivedWaves(app.pg, { userId, before: cursor ? { atMs: cursor.t, fromId: cursor.i } : null, limit }));
      const page = rows.slice(0, limit);
      const loaded = await cardsOf(request, page.map((r) => ({ userId: r.fromId, version: r.profileVer })));
      const hidesDistance = account.view.profile?.hideDistance === true;
      const offered = enabledPurposeIds(settings);
      const deps = renderer();
      const cards: SocialCard[] = [];
      for (const r of page) {
        const card = loaded.get(r.fromId);
        if (!card) continue;
        cards.push(
          renderSocialCard(
            deps,
            offered,
            r.fromId,
            card,
            { km: hidesDistance || r.distanceM === null ? null : r.distanceM / 1_000, purposes: r.purposes, line: r.line, wavedAtYou: true },
            request.locale,
          ),
        );
      }
      const last = page.at(-1);
      reply.header('cache-control', 'private, no-store');
      return { cards, ...(rows.length > limit && last ? { nextCursor: encodeCursor({ t: last.atMs, i: last.fromId }) } : {}) };
    },
  );

  app.delete(
    '/v1/social/waves/:publicId',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Hide a wave received (the sender is not told)', params: waveParamsSchema },
    },
    async (request, reply) => {
      const { session } = await activeAccount(app, request);
      const fromId = app.publicIds.user.decodeId(request.params.publicId);
      if (!fromId) throw new HttpProblem('not_found');
      await scrubbed(() => hideReceivedWave(app.pg, session.userId, fromId));
      return reply.code(204).send();
    },
  );
};
