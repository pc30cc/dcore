import { deckViewer, exploreCandidates, profileCards, type ExploreCandidate, type ExploreListKind } from '@app/db';
import { collectionFieldProblem, collectionOptionProblem, isBirthday, preferenceFlags, weekCollection } from '@app/shared';
import { DeckFlag, ONLINE_WINDOW_MS, SeenFilter, likeWeeks, loadCards, utcDay } from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { compileFilters, passesFilters } from './filters.js';
import { eligible, idleDays } from './refill.js';
import { deckArea, deckSeed } from './search.js';
import { deckSettingsOf, planHas } from './settings.js';

/**
 * An Explore tab's list (queue `deck`, job `explore`), asked for by
 * `GET /v1/explore/{tab}` when the person has no fresh list of that tab:
 *
 * 1. Valkey: the like buckets (who liked the viewer: their cards say so with
 *    see-likes, and an incognito liker may be listed) and the seen filter.
 * 2. One read of the viewer (`deck_viewer()`), then one statement: the tab's
 *    candidates (`explore_candidates()`, the deck's rules with the tab's
 *    order) in the viewer's search area; nearby looks no further than
 *    {@link NEARBY_RADIUS_KM}. A collection tab lists this week's collection
 *    (`weekCollection`, the API's choice too): people who chose one of its
 *    options, ordered as top among people active within
 *    {@link COLLECTION_IDLE_DAYS}; the list records the collection's id, so a
 *    list or cursor of another week's collection is not served. A field no
 *    longer fit for a collection (private, sensitive, turned off) or no
 *    option left on gives an empty list, read from nowhere.
 *    A birthday tab lists people who show their birthday; the statement gives
 *    the days around today and step 3 keeps the ones whose day it is.
 * 3. In memory: people already swiped (the seen filter) and those the
 *    advanced filters leave out are dropped; the online tab keeps people
 *    whose app was in use in the last {@link ONLINE_WINDOW_MS} (`act:<uid>`,
 *    one MGET) and who show when they are online.
 * 4. The cards (cached ones from one MGET, the rest built in one statement),
 *    then the list (`xpl:<uid>:<tab>`, kv-cache) for {@link exploreTtlSeconds}.
 *
 * Statements: 1 (viewer) + 1 (candidates) + 1 when cards are missing.
 * Nothing is locked: two builds of one list write the same thing.
 */

export interface ExploreData {
  userId: string;
  tab: string;
  /** The session's store code (plans of that store count, with admin grants). */
  store?: number | undefined;
}

export type ExploreResult =
  | { outcome: 'no_tab' }
  | { outcome: 'locked' }
  | { outcome: 'not_eligible'; reason: string }
  | { outcome: 'built'; listed: number; pool: number; seenDropped: number; filteredOut: number; offline: number; cardsBuilt: number };

/** Entries a list keeps. */
export const EXPLORE_LIST_SIZE = 60;
/** Candidates read per build; the online tab reads more, most of them are not online. */
const POOL_ROWS = 150;
const ONLINE_POOL_ROWS = 400;
/** Nearby looks no further than this (or the person's own distance when shorter). */
export const NEARBY_RADIUS_KM = 50;
/** The new tab: accounts younger than this. */
export const NEW_ACCOUNT_DAYS = 14;
/** The top tab: people active within this many days. */
const TOP_IDLE_DAYS = 7;

/** How long a tab's list is kept: the online tab goes stale quickly. */
export function exploreTtlSeconds(kind: ExploreListKind): number {
  return kind === 'online' ? 180 : 600;
}

/** A collection tab: people active within this many days. */
export const COLLECTION_IDLE_DAYS = 30;

/** The stored list: built at (ms), its entries `[id, card version, km or null, DeckFlag bits]` and, for a collection tab, the collection's id. */
export interface ExploreList {
  b: number;
  e: [string, number, number | null, number][];
  c?: string;
}

export async function buildExplore(context: JobContext, data: ExploreData, options: { now?: number } = {}): Promise<ExploreResult> {
  const { services, redis, log } = context;
  const { cache, keys, pg } = services;
  const userId = data.userId;
  const settings = await deckSettingsOf(services, redis, log).get();
  const tab = settings.exploreTabs.find((t) => t.id === data.tab && t.enabled);
  if (!tab || tab.kind === 'visitors') return { outcome: 'no_tab' };
  const kind: ExploreListKind = tab.kind;
  const now = options.now ?? Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const weeks = likeWeeks(now);
  const week = kind === 'collection' ? weekCollection(settings.exploreCollections, now) : null;
  if (kind === 'collection' && !week) return { outcome: 'no_tab' };

  const core = redis.pipeline().exists(keys.likesReady()).get(keys.catalogueVersion());
  for (const w of weeks) core.smembers(keys.likesIn(userId, w));
  for (const w of weeks) core.smembers(keys.likesInSuper(userId, w));
  const [coreReplies, seen] = await Promise.all([
    core.exec(),
    SeenFilter.load(cache, keys, userId, { returnDays: settings.passReturnDays, now }).catch((error: unknown) => {
      log.warn({ err: error }, 'explore: seen filter unreadable; nobody is hidden by it this time');
      return SeenFilter.empty();
    }),
  ]);
  if (!coreReplies) throw new Error('explore: Valkey pipeline aborted');
  const failed = coreReplies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  const lkReady = Number(coreReplies[0]![1]) === 1;
  const catalogueReply = coreReplies[1]![1];
  const catalogue = typeof catalogueReply === 'string' ? catalogueReply : '0';
  const bucketLikers = new Set<string>();
  const bucketSuper = new Set<string>();
  weeks.forEach((_, i) => {
    for (const id of coreReplies[2 + i]![1] as string[]) bucketLikers.add(id);
    for (const id of coreReplies[2 + weeks.length + i]![1] as string[]) bucketSuper.add(id);
  });

  const viewer = await deckViewer(pg, userId, {
    store: data.store ?? 0,
    crossStore: settings.crossStore,
    windowDays: settings.likesWindowDays,
    withLikers: !lkReady,
  });
  const notEligible = eligible(viewer);
  if (notEligible) return { outcome: 'not_eligible', reason: notEligible };
  const v = viewer!;
  const plans = v.plans ?? [];
  if (tab.feature !== null && !planHas(settings, plans, tab.feature)) return { outcome: 'locked' };
  const prefs = v.preferences!;
  const wholeCountry = (prefs.flags & preferenceFlags.code('whole_country')) !== 0;
  const area =
    kind === 'nearby' ? deckArea(v.cell!, Math.min(prefs.maxDistanceKm, NEARBY_RADIUS_KM), false) : deckArea(v.cell!, prefs.maxDistanceKm, wholeCountry);
  const likers = lkReady ? bucketLikers : new Set(v.likers ?? []);
  const superLikers = lkReady ? bucketSuper : new Set(v.superLikers ?? []);
  for (const id of superLikers) likers.add(id);
  likers.delete(userId);

  let collection: { fieldId: number; options: number[] } | null = null;
  if (week) {
    const field = settings.choiceFields.get(week.collection.field);
    const problem = collectionFieldProblem(field);
    const options = field && !problem ? week.collection.options.filter((option) => collectionOptionProblem(field, option) === null) : [];
    if (!field || options.length === 0) {
      // Saved fit for a collection, changed since in the catalogue: nobody is listed by it.
      log.warn({ tab: tab.id, collection: week.collection.id, problem: problem ?? 'options_off' }, 'explore: the collection field or its options are no longer usable');
      const list: ExploreList = { b: now, e: [], c: week.collection.id };
      await cache.set(keys.exploreList(userId, tab.id), JSON.stringify(list), 'EX', exploreTtlSeconds(kind));
      return { outcome: 'built', listed: 0, pool: 0, seenDropped: 0, filteredOut: 0, offline: 0, cardsBuilt: 0 };
    }
    collection = { fieldId: field.id, options };
  }

  const rows = await exploreCandidates(pg, {
    viewerId: userId,
    res: area.res,
    cells: area.cells,
    country: v.country!,
    center: area.center,
    radiusM: area.radiusM,
    likers: [...likers],
    seed: deckSeed(userId, utcDay(now)),
    kind,
    goal: tab.goal,
    newDays: NEW_ACCOUNT_DAYS,
    collection,
    maxIdleDays: kind === 'top' ? TOP_IDLE_DAYS : kind === 'online' ? 1 : kind === 'collection' ? COLLECTION_IDLE_DAYS : settings.refill.max_idle_days,
    limit: kind === 'online' || kind === 'birthday' ? ONLINE_POOL_ROWS : POOL_ROWS,
  });

  const filters = compileFilters(prefs.filters, settings.filterFields, { paid: planHas(settings, plans, 'advanced_filters') });
  let seenDropped = 0;
  let filteredOut = 0;
  let listed: ExploreCandidate[] = [];
  for (const row of rows) {
    if (row.userId === userId) continue;
    if (kind === 'birthday' && !isBirthday(row.birthDate, now)) continue;
    if (seen.has(row.userId)) {
      seenDropped += 1;
      continue;
    }
    if (!passesFilters({ attrs: row.attrs, heightCm: row.heightCm }, filters)) {
      filteredOut += 1;
      continue;
    }
    listed.push(row);
  }

  let offline = 0;
  if (kind === 'online' && listed.length > 0) {
    const noted = await cache.mget(...listed.map((row) => keys.recentlyActive(row.userId)));
    const since = (now - ONLINE_WINDOW_MS) / 1_000;
    const online = listed.filter((_, i) => Number(noted[i] ?? 0) >= since);
    offline = listed.length - online.length;
    listed = online;
  }
  // The online tab's last cut needs the cards (show online), so it keeps a margin until then.
  listed = listed.slice(0, kind === 'online' ? EXPLORE_LIST_SIZE * 2 : EXPLORE_LIST_SIZE);

  const loaded = await loadCards(
    cache,
    keys,
    listed.map((r) => ({ userId: r.userId, version: r.profileVer })),
    catalogue,
    (ids) => profileCards(pg, ids),
    (error) => log.warn({ err: error }, 'explore: cards not cached'),
  );
  const seeLikes = planHas(settings, plans, 'see_likes');
  const entries: ExploreList['e'] = [];
  for (const row of listed) {
    const card = loaded.cards.get(row.userId);
    if (!card) continue;
    if (kind === 'online' && card.so !== true) {
      offline += 1;
      continue;
    }
    const superLiker = superLikers.has(row.userId);
    const flags =
      (superLiker || (seeLikes && likers.has(row.userId)) ? DeckFlag.likesYou : 0) |
      (superLiker ? DeckFlag.superliked : 0) |
      (idleDays(row.activeOn, today) <= 1 ? DeckFlag.activeRecently : 0);
    entries.push([row.userId, card.v, row.distanceM === null ? null : row.distanceM / 1_000, flags]);
    if (entries.length >= EXPLORE_LIST_SIZE) break;
  }
  const list: ExploreList = { b: now, e: entries, ...(week ? { c: week.collection.id } : {}) };
  await cache.set(keys.exploreList(userId, tab.id), JSON.stringify(list), 'EX', exploreTtlSeconds(kind));
  log.info(
    { tab: tab.id, ...(week ? { collection: week.collection.id } : {}), listed: entries.length, pool: rows.length, seenDropped, filteredOut, offline, built: loaded.built },
    'explore list built',
  );
  return { outcome: 'built', listed: entries.length, pool: rows.length, seenDropped, filteredOut, offline, cardsBuilt: loaded.built };
}
