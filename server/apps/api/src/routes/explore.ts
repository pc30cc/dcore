import { profileCards } from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  explorePageSchema,
  exploreParamsSchema,
  exploreQuerySchema,
  exploreTabsSchema,
  localizedName,
  weekCollection,
  wireTime,
  type AppConfig,
  type ExploreTab,
  type Locale,
  type ProfileCard,
} from '@app/shared';
import { DeckFlag, SeenFilter, exploreFreshSeconds, exploreListServes, jobId, loadCards } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount } from '../services/active.js';
import { renderCard } from '../services/cards.js';
import { sessionPlan } from '../services/plans.js';
import { requireScope } from '../services/session.js';

/**
 * Explore: lists beside the deck, defined in the panel (`explore.tabs`).
 *
 * - `GET /v1/explore`: the enabled tabs in the panel's order, each named in
 *   the request's language; a tab whose plan feature the person lacks is
 *   `locked` (the app shows the paywall). No statement (the plan on a cold
 *   cache raises the budget itself).
 * - `GET /v1/explore/{tab}`: one page of the tab's list. The worker prepares
 *   the list (`deck/explore.ts`; `xpl:<uid>:<tab>`, kv-cache, at most a day);
 *   while there is none, or the person's preferences or place changed or
 *   they blocked someone since, the page is empty with `building: true` and
 *   a build is queued (one per person, tab and 30 seconds). A list some
 *   minutes old is answered with at once, less the people swiped since, and
 *   built again behind the answer. Pages are read from the list by position;
 *   a cursor of a list built again since goes on at its place in the new one
 *   (the app drops whom it already shows). People hidden since the list was
 *   built (`vis:out`) are skipped. Cards come from the card cache;
 *   the page's misses are built in one statement (a second one only when
 *   some people of the page no longer have a card). A `visitors` tab is the
 *   profile views list (`GET /v1/views`) and is not served here.
 * - A `collection` tab is this week's collection (`explore.collections`,
 *   `weekCollection`): listed, with the collection's name and `until`, only
 *   while there is one, and 404 without one. Its list records the
 *   collection it was built for (`c`); a list of another collection is
 *   treated as none (a cursor into it ends the paging, a first page asks for
 *   a build).
 */

const BUILD_SLOT_MS = 30_000;
/** Clock slack between the API and the worker when comparing hide times with the list's build time. */
const HIDDEN_SLACK_MS = 60_000;

const listSchema = z.object({
  b: z.number().int(),
  e: z.array(z.tuple([z.string().regex(/^[1-9][0-9]{0,18}$/), z.number().int(), z.number().nullable(), z.number().int()])),
  c: z.string().optional(),
});
const cursorSchema = z.object({ b: z.number().int(), o: z.number().int().min(0) });

type TabConfig = AppConfig['explore.tabs'][number];

/** The tab's name in `locale`, else English, else the first one given. */
export function tabLabel(tab: Pick<TabConfig, 'id' | 'label'>, locale: Locale): string {
  return localizedName(tab.label, locale, tab.id);
}

export const exploreRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  const planOf = async (request: Parameters<typeof sessionPlan>[1], userId: string, storeCode: number | undefined) => {
    const { plan } = await sessionPlan({ cache: app.cache, keys: app.keys, db: app.pg, log: request.log }, request, app.cfg.get(), userId, storeCode);
    return plan;
  };

  app.get(
    '/v1/explore',
    {
      preHandler: fullOnly,
      // Nothing is read from PostgreSQL; the plan on a cold cache raises the budget itself.
      config: { pgBudget: 0 },
      schema: { tags: ['deck'], summary: 'The Explore tabs', response: { 200: exploreTabsSchema } },
    },
    async (request, reply) => {
      const { session } = await activeAccount(app, request, { allowSnoozed: true });
      const config = app.cfg.get().app;
      // The collection tab is there only while a collection is this week's.
      const week = weekCollection(config['explore.collections'], Date.now());
      const tabs = config['explore.tabs'].filter((t) => t.enabled && (t.kind !== 'collection' || week !== null));
      const plan = tabs.some((t) => t.feature !== null) ? await planOf(request, session.userId, session.storeCode) : null;
      reply.header('cache-control', 'private, no-store');
      return {
        tabs: tabs.map((t): ExploreTab => {
          const locked = t.feature !== null && plan?.features[t.feature] !== true;
          const collection = t.kind === 'collection' ? week : null;
          return {
            id: t.id,
            kind: t.kind,
            label: collection ? tabLabel(collection.collection, request.locale) : tabLabel(t, request.locale),
            ...(locked ? { locked: true as const } : {}),
            ...(t.feature !== null ? { feature: t.feature } : {}),
            ...(collection ? { until: wireTime(collection.untilMs) } : {}),
          };
        }),
      };
    },
  );

  app.get(
    '/v1/explore/:tab',
    {
      preHandler: fullOnly,
      // The page's missing cards (one statement, a second when cards of the page are gone); the own view and the
      // plan on a cold cache raise it themselves.
      config: { pgBudget: 2 },
      schema: {
        tags: ['deck'],
        summary: 'One page of an Explore tab',
        params: exploreParamsSchema,
        querystring: exploreQuerySchema,
        response: { 200: explorePageSchema },
      },
    },
    async (request, reply) => {
      const { session, view } = await activeAccount(app, request);
      if (!view.preferences) throw new HttpProblem('onboarding_incomplete');
      if (!view.location) throw new HttpProblem('location_required');
      const cfg = app.cfg.get();
      const tab = cfg.app['explore.tabs'].find((t) => t.id === request.params.tab && t.enabled);
      if (!tab || tab.kind === 'visitors') throw new HttpProblem('not_found', { detail: 'No such Explore tab.' });
      const kind = tab.kind;
      const week = kind === 'collection' ? weekCollection(cfg.app['explore.collections'], Date.now()) : null;
      if (kind === 'collection' && !week) throw new HttpProblem('not_found', { detail: 'No collection this week.' });
      const userId = session.userId;
      if (tab.feature !== null && (await planOf(request, userId, session.storeCode))?.features[tab.feature] !== true) {
        throw new HttpProblem('entitlement_required', { extensions: { feature: tab.feature } });
      }
      const { keys } = app;
      const limit = request.query.limit;
      const now = Date.now();
      reply.header('cache-control', 'private, no-store');

      const [[stored, outdated], catalogue] = await Promise.all([
        app.cache.mget(keys.exploreList(userId, tab.id), keys.exploreOutdated(userId)),
        app.redis.get(keys.catalogueVersion()),
      ]);
      let list: z.infer<typeof listSchema> | null = null;
      if (stored) {
        try {
          const parsed = listSchema.safeParse(JSON.parse(stored));
          // A collection tab's list of another collection (last week's) is no list of this one.
          if (parsed.success && (!week || parsed.data.c === week.collection.id) && exploreListServes(kind, parsed.data.b, now, outdated ? Number(outdated) : null)) {
            list = parsed.data;
          }
        } catch {
          list = null;
        }
      }
      const build = () =>
        app.jobs
          .add('deck', 'explore', jobId('explore', userId, tab.id, Math.floor(now / BUILD_SLOT_MS)), {
            userId,
            tab: tab.id,
            ...(session.storeCode !== undefined ? { store: session.storeCode } : {}),
          })
          .catch((error: unknown) => request.log.warn({ err: error }, 'explore: build not queued'));
      const cursor = request.query.cursor === undefined ? null : decodeCursor(cursorSchema, request.query.cursor);
      if (request.query.cursor !== undefined && !cursor) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });

      if (!list) {
        // A later page of a list that expired ends the paging; a first page waits for the build.
        if (cursor) return { cards: [] };
        await build();
        return { cards: [], building: true as const };
      }
      // Some minutes old: the people are there at once, less those swiped since, and the next read finds a new list.
      const fresh = now - list.b < exploreFreshSeconds(kind) * 1_000;
      if (!fresh && !cursor) void build();
      const swiped = fresh
        ? null
        : await SeenFilter.load(app.cache, keys, userId, { returnDays: cfg.app['deck.pass_return_days'], now }).catch((error: unknown) => {
            request.log.warn({ err: error }, 'explore: seen filter unreadable');
            return null;
          });

      const start = cursor?.o ?? 0;
      // A few past the page, to replace people skipped on the way.
      const window = list.e.slice(start, start + limit + 10);
      const hidden = window.length > 0 ? await app.redis.zmscore(keys.accountsHidden(), ...window.map(([id]) => id)) : [];
      const visible = window.filter(([id], i) => {
        const at = hidden[i];
        return (at === null || at === undefined || Number(at) < list.b - HIDDEN_SLACK_MS) && swiped?.has(id) !== true;
      });
      // The page's cards first; the ones past it only when some of those are gone (rare: a second statement).
      const loadSome = async (part: typeof visible) =>
        (
          await loadCards(
            app.cache,
            keys,
            part.map(([id, version]) => ({ userId: id, version })),
            catalogue ?? '0',
            (ids) => profileCards(app.pg, ids),
            (error) => request.log.warn({ err: error }, 'explore: cards not cached'),
          )
        ).cards;
      const head = visible.slice(0, limit);
      const loaded = await loadSome(head);
      const missing = head.filter(([id]) => !loaded.has(id)).length;
      const extra = missing > 0 ? visible.slice(limit, limit + missing + 2) : [];
      if (extra.length > 0) for (const [id, card] of await loadSome(extra)) loaded.set(id, card);
      const triedIds = new Set([...head, ...extra].map(([id]) => id));
      const cardDeps = { publicIds: app.publicIds, cities: app.cities, media: app.mediaCdn.media, catalogue: cfg };
      const cards: ProfileCard[] = [];
      let consumed = 0;
      const visibleIds = new Set(visible.map(([id]) => id));
      for (const [id, , km, flags] of window) {
        if (cards.length >= limit) break;
        const card = visibleIds.has(id) ? loaded.get(id) : undefined;
        // A visible person whose card was not read yet ends the page here; the next page starts with them.
        if (visibleIds.has(id) && card === undefined && !triedIds.has(id)) break;
        consumed += 1;
        if (!card) continue;
        cards.push(
          renderCard(
            cardDeps,
            id,
            card,
            {
              km,
              likesYou: (flags & DeckFlag.likesYou) !== 0,
              superliked: (flags & DeckFlag.superliked) !== 0,
              activeRecently: (flags & DeckFlag.activeRecently) !== 0,
            },
            request.locale,
          ),
        );
      }
      const next = start + consumed;
      return { cards, ...(next < list.e.length ? { nextCursor: encodeCursor({ b: list.b, o: next }) } : {}) };
    },
  );
};
