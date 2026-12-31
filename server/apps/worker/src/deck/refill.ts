import { deckCandidates, deckViewer, profileCards, type DeckCandidate, type DeckSearch, type DeckViewer } from '@app/db';
import { deckPreviewBandNearKm, deckPreviewDistanceOf, idTime, preferenceFlags, type DeckPreviewDistance } from '@app/shared';
import {
  DeckFlag,
  SeenFilter,
  flagApplies,
  jobId,
  LIKE_BUCKET_TTL_SECONDS,
  likeWeeks,
  loadCards,
  readDeck,
  readShowCounts,
  releaseDeckLock,
  takeDeckLock,
  utcDay,
  writeDeck,
  type DeckEntry,
  parentCell,
} from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { addJob } from './enqueue.js';
import { compileFilters, passesFilters } from './filters.js';
import { diversify, proximity, scoreOf, scoreParts, type ScoreInput } from './score.js';
import { decodePoolCursor, deckArea, deckSeed, encodePoolCursor, searchFingerprint, type PoolCursor } from './search.js';
import { bestPlanKey, deckSettingsOf, planHas, type DeckSettings, type DeckWeights } from './settings.js';

/**
 * The deck refill (queue `deck`, job `refill`), run when a person's queue
 * runs low (`GET /v1/deck`) or is gone (a change of preferences):
 *
 * 1. Valkey: the refill guard (`deck:lock:<uid>`), the queue as it is, the
 *    like buckets (likers and super likers), the priority likers
 *    (`lkp:<uid>`) and `lk:ready`, the seen filter; then, in one pipeline,
 *    the boosted (`bst:<r5>`) and spotlighted (`spt:<r5>`) people of the
 *    viewer's r5 cells.
 * 2. One read of the viewer (`deck_viewer()`): cell, preferences, plans;
 *    the likers too while the buckets are being rebuilt (lk:ready absent;
 *    the rebuild is queued).
 * 3. The search cells (h3-js), then one statement: a page of the pool
 *    (`deck_candidates()`, the shortest activity window first, widened only
 *    while the page comes back short, never past the person's "active
 *    recently" days when set) together with the injected people
 *    under the same rules: the queued entries (re-checked, their versions
 *    refreshed), super likers, priority likers, a sample of likers, people boosted
 *    or spotlighted in the viewer's r5 cells. The pool's keyset cursor is kept with the queue, so
 *    the next refill continues where this one stopped; at the end of the
 *    pool it starts over (seen people are dropped by the filter).
 * 4. In memory: seen people dropped, advanced filters, the daily show cap
 *    (`daily_show_cap`, when above 0: today's shows of the candidates from
 *    `shw:<day>:<bucket>` in kv-cache, one `HMGET` per bucket, read beside
 *    the kv-core lookups; people at or over it are left out, except likers
 *    and people boosted or spotlighted now), the score
 *    with the panel's weights (inbound load from the candidates' like
 *    buckets, boosts from `bst:<r5>`), the diversity pass. The spotlighted
 *    people who pass every filter go first, nearest first, at most
 *    `SPOTLIGHT_FIRST`; then super likers, then priority likers (the newest
 *    `INJECT_PRIORITY`), then one place at a time until the queue holds
 *    `queue_size`: with the chance `liker_chance` (drawn per place from the
 *    viewer's seed) the best remaining liker, else the best remaining
 *    candidate ({@link likersSooner}). A
 *    spotlighted person beyond those is queued only as the page would have
 *    queued them anyway; every spotlighted person carries the boosted flag.
 * 5. The cards of everyone queued: cached ones from one MGET, the rest built
 *    in one statement and cached.
 * 6. One transaction on kv-cache writes the queue and its metadata.
 *
 * Statements: 1 (viewer) + 1 per pool page (usually 1) + 1 when cards are
 * missing; the configuration snapshot when `cfg:v` moved.
 */

export interface RefillData {
  userId: string;
  /** The session's store code (plans of that store count, with admin grants). */
  store?: number | undefined;
}

/**
 * Each weighted term of a previewed score. `dist` is computed at the near
 * edge of the distance band, and is null for someone who hides their
 * distance.
 */
export type PreviewParts = Omit<Record<keyof DeckWeights, number>, 'dist'> & { dist: number | null };

/** One entry of a preview list (`previewList`), with each weighted term of the score shown (at 0.01). */
export interface PreviewEntry {
  userId: string;
  /** The sum of `parts` (a hidden distance counts nothing). */
  score: number;
  parts: PreviewParts;
  /** The distance band; null when unknown or hidden by the candidate. */
  distance: DeckPreviewDistance | null;
  boosted: boolean;
  /** The candidate's like-giving (`discovery.giving`, 0-1000, 500 at everyone's average): shown beside the parts, no part of the score of its own. */
  giving: number;
}

/** A preview's parts and score: the distance term follows the band, so neither tells more than the band. */
export function previewPartsOf(
  parts: Record<keyof DeckWeights, number>,
  candidate: { distanceKm: number | null; hidesDistance: boolean },
  weights: DeckWeights,
  radiusKm: number | null,
): { parts: PreviewParts; score: number; distance: DeckPreviewDistance | null } {
  const distance = candidate.hidesDistance ? null : deckPreviewDistanceOf(candidate.distanceKm);
  const dist = candidate.hidesDistance ? null : weights.dist * proximity(distance === null ? null : deckPreviewBandNearKm(distance), radiusKm);
  const shown: PreviewParts = { ...parts, dist };
  let score = 0;
  for (const value of Object.values(shown)) if (value !== null) score += value;
  return { parts: shown, score, distance };
}

/** A candidate of a preview list. */
export interface PreviewCandidate {
  input: ScoreInput;
  /** Each weighted term of the deck's score, the shuffle's included. */
  parts: Record<keyof DeckWeights, number>;
  hidesDistance: boolean;
  boosted: boolean;
  /** The per-viewer seeded hash (`deck_candidates().tie`): the order of equal shown scores. */
  tie: string;
}

/** A previewed figure at the wire's precision. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function byTie(a: PreviewCandidate, b: PreviewCandidate): number {
  const x = BigInt(a.tie);
  const y = BigInt(b.tie);
  if (x !== y) return x < y ? -1 : 1;
  return a.input.userId < b.input.userId ? -1 : a.input.userId > b.input.userId ? 1 : 0;
}

/**
 * One list of a preview, ordered and cut on the figures it shows: each
 * candidate's parts (the band's distance term, none for a hidden distance)
 * at 0.01, the score their sum; the diversity pass and the top run on that
 * score, and equal scores follow the seeded hash, never the input order. A
 * rank therefore follows from the rows shown (and the diversity pass's
 * likeness penalty), not from an exact distance; within a band the order may
 * differ from the deck's.
 */
export function previewList(candidates: readonly PreviewCandidate[], weights: DeckWeights, radiusKm: number | null, top: number): PreviewEntry[] {
  const shown = [...candidates].sort(byTie).map((c) => {
    const { parts, distance } = previewPartsOf(c.parts, { distanceKm: c.input.distanceKm, hidesDistance: c.hidesDistance }, weights, radiusKm);
    // At the wire's precision, so the order follows the very figures the panel shows.
    const rounded = Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, value === null ? null : round2(value)])) as PreviewParts;
    let score = 0;
    for (const value of Object.values(rounded)) if (value !== null) score += value;
    return { c, parts: rounded, score: round2(score), distance };
  });
  const byId = new Map(shown.map((s) => [s.c.input.userId, s]));
  return diversify(shown.map((s) => ({ input: s.c.input, score: s.score })))
    .slice(0, top)
    .map((input) => {
      const s = byId.get(input.userId)!;
      return { userId: input.userId, score: s.score, parts: s.parts, distance: s.distance, boosted: s.c.boosted, giving: input.giving };
    });
}

export interface RefillOptions {
  now?: number;
  /**
   * A dry run for the panel's preview: no lock, the person's prepared deck
   * read as empty (a fresh deck from the top), no job queued, no card built,
   * nothing written; the lists under the person's weights and, when given,
   * the proposed ones, with the parts of each score.
   */
  preview?: { weights: DeckWeights | null; top: number };
}

/** The weights a viewer's deck uses: the trial weights while `deck.trial` is on for them. */
export function weightsFor(settings: DeckSettings, viewer: { userId: string; country: string | null | undefined; store: number | undefined; plans: readonly number[] }): { weights: DeckWeights; trial: boolean } {
  if (settings.trialWeights && settings.trialFlag) {
    const on = flagApplies(settings.trialFlag, { userId: viewer.userId, country: viewer.country, storeCode: viewer.store, planKey: bestPlanKey(settings, viewer.plans) });
    if (on) return { weights: settings.trialWeights, trial: true };
  }
  return { weights: settings.weights, trial: false };
}

export type RefillResult =
  | { outcome: 'locked' }
  | {
      outcome: 'preview';
      trial: boolean;
      pool: number;
      seenDropped: number;
      filteredOut: number;
      likersHidden: number;
      capped: number;
      current: PreviewEntry[];
      proposed: PreviewEntry[] | null;
    }
  | { outcome: 'not_eligible'; reason: string }
  | {
      outcome: 'refilled';
      kept: number;
      dropped: number;
      added: number;
      front: number;
      poolRows: number;
      injectedRows: number;
      seenDropped: number;
      filteredOut: number;
      capped: number;
      cardsBuilt: number;
      pages: number;
      exhausted: boolean;
      lkReady: boolean;
    };

/** Likers sampled into the injected part (the rest still arrive through the pool). */
export const INJECT_LIKERS = 300;
/** Priority likers injected and put in front per refill (the newest likes). */
export const INJECT_PRIORITY = 50;
/** Boosted people injected per refill. */
export const INJECT_BOOSTED = 300;
/** Spotlighted people read per r5 cell (`spt:<cell>`). */
export const SPOTLIGHT_READ = 20;
/** Spotlighted people put first in a refill's new entries, nearest first. */
export const SPOTLIGHT_FIRST = 3;
/** Boosted people put in front per refill, nearest first, behind the super and priority likers. */
export const BOOSTED_FIRST = 10;
const NEWCOMER_MS = 7 * 86_400_000;
/** `discovery.flags` bit of a person who hides their distance. */
const DISCOVERY_HIDE_DISTANCE = 4;
const DAY_MS = 86_400_000;
const LK_REBUILD_SLOT_MS = 10 * 60_000;

/** The longest idleness the refill reaches: the panel's `max_idle_days`, or the person's "active recently" days when shorter. */
export function idleLimitOf(maxIdleDays: number, activeWithin: number | null | undefined): number {
  return activeWithin !== null && activeWithin !== undefined && activeWithin > 0 ? Math.min(activeWithin, maxIdleDays) : maxIdleDays;
}

/** The activity windows the refill widens through: the panel's steps below the limit, then the limit. */
export function idleWalkOf(idleSteps: readonly number[], limit: number): number[] {
  return [...new Set([...idleSteps.filter((s) => s < limit), limit])].sort((a, b) => a - b);
}

export function idleDays(activeOn: string, today: string): number {
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${activeOn}T00:00:00Z`)) / DAY_MS));
}

function ageOn(birthDate: string, now: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number) as [number, number, number];
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d)) age -= 1;
  return age;
}

/** A stable sample of `n` ids under the viewer's seed (the same refill day picks the same ones). */
function sample(ids: readonly string[], n: number, seed: string): string[] {
  if (ids.length <= n) return [...ids];
  const s = BigInt(seed);
  return [...ids].sort((a, b) => Number(((BigInt(a) ^ s) % 1_000_003n) - ((BigInt(b) ^ s) % 1_000_003n)) || (a < b ? -1 : 1)).slice(0, n);
}

/** Nearest first (an unknown distance last), then the per-viewer seeded order. */
function nearestFirst(a: DeckCandidate, b: DeckCandidate): number {
  const x = a.distanceM ?? Number.POSITIVE_INFINITY;
  const y = b.distanceM ?? Number.POSITIVE_INFINITY;
  if (x !== y) return x < y ? -1 : 1;
  const p = BigInt(a.tie);
  const q = BigInt(b.tie);
  return p !== q ? (p < q ? -1 : 1) : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

/** Which of these people have a boost or a spotlight running (one pipeline by their r5 cells). */
async function runningNow(redis: JobContext['redis'], keys: JobContext['services']['keys'], rows: readonly DeckCandidate[], now: number): Promise<{ boosted: string[]; spotlit: string[] }> {
  const out = { boosted: [] as string[], spotlit: [] as string[] };
  if (rows.length === 0) return out;
  const cells = new Map<string, string[]>();
  for (const row of rows) cells.set(row.cellR5, [...(cells.get(row.cellR5) ?? []), row.userId]);
  const groups = [...cells];
  const lookups = redis.pipeline();
  for (const [cell, ids] of groups) lookups.zmscore(keys.boosted(cell), ...ids).zmscore(keys.spotlighted(cell), ...ids);
  ((await lookups.exec()) ?? []).forEach(([error, scores], i) => {
    if (error) return;
    const ids = groups[i >> 1]![1];
    (scores as (string | null)[]).forEach((score, j) => {
      if (score !== null && Number(score) > now) (i % 2 === 0 ? out.boosted : out.spotlit).push(ids[j]!);
    });
  });
  return out;
}

const GOLDEN_GAMMA = 0x9e3779b97f4a7c15n;

/** Uniform in [0, 1) for one place of a refill: splitmix64 over the viewer's seed of the day and the place. */
export function placeDraw(seed: string, place: number): number {
  let z = BigInt.asUintN(64, BigInt.asUintN(64, BigInt(seed)) + BigInt(place + 1) * GOLDEN_GAMMA);
  z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  z ^= z >> 31n;
  return Number(z >> 11n) / 2 ** 53;
}

/**
 * Fills `room` places from `ordered` (best first), one place at a time: with
 * the chance `chance` (drawn by {@link placeDraw} for that place) the place
 * takes the first remaining item `isLiker` holds for, else the first
 * remaining item. A liker not drawn forward keeps its own place in the
 * order. At 0 it is `ordered.slice(0, room)`; at 1 every liker comes first.
 */
export function likersSooner<T>(ordered: readonly T[], isLiker: (item: T) => boolean, room: number, chance: number, seed: string): T[] {
  if (room <= 0) return [];
  if (!(chance > 0)) return ordered.slice(0, room);
  const taken = new Array<boolean>(ordered.length).fill(false);
  const likerAt: number[] = [];
  ordered.forEach((item, i) => {
    if (isLiker(item)) likerAt.push(i);
  });
  const out: T[] = [];
  let liker = 0;
  let any = 0;
  for (let place = 0; out.length < room; place += 1) {
    while (liker < likerAt.length && taken[likerAt[liker]!]) liker += 1;
    while (any < ordered.length && taken[any]) any += 1;
    if (any >= ordered.length) break;
    const pick = liker < likerAt.length && placeDraw(seed, place) < chance ? likerAt[liker]! : any;
    taken[pick] = true;
    out.push(ordered[pick]!);
  }
  return out;
}

/** Uniform in [0, 1) from the row's seeded hash (`tie`): the per-viewer shuffle. */
function shuffleOf(tie: string): number {
  return Number(BigInt.asUintN(20, BigInt(tie))) / 2 ** 20;
}

/** Why a viewer gets no deck (or Explore list), or null. */
export function eligible(viewer: DeckViewer | null): string | null {
  if (!viewer) return 'missing';
  if (viewer.status !== 3) return 'status';
  if (!viewer.preferences) return 'preferences';
  if (!viewer.cell || !viewer.country) return 'location';
  if (viewer.gender === undefined || !viewer.birthDate) return 'basics';
  return null;
}

export async function refillDeck(context: JobContext, data: RefillData, options: RefillOptions = {}): Promise<RefillResult> {
  const { services, redis, log } = context;
  const { cache, keys, pg } = services;
  const userId = data.userId;
  const preview = options.preview;
  const token = preview ? null : await takeDeckLock(cache, keys, userId);
  if (!preview && !token) return { outcome: 'locked' };
  try {
    const settings = await deckSettingsOf(services, redis, log).get();
    const now = options.now ?? Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const day = utcDay(now);
    const weeks = likeWeeks(now);

    // Valkey: like buckets and lk:ready (kv-core), the queue (kv-cache), the seen filter (kv-cache).
    const core = redis.pipeline().exists(keys.likesReady()).get(keys.catalogueVersion());
    for (const w of weeks) core.smembers(keys.likesIn(userId, w));
    for (const w of weeks) core.smembers(keys.likesInSuper(userId, w));
    core.zrevrangebyscore(keys.likesPriority(userId), '+inf', Math.floor(now - LIKE_BUCKET_TTL_SECONDS * 1000), 'WITHSCORES');
    const [coreReplies, existing, seen] = await Promise.all([
      core.exec(),
      preview ? { ids: [] as string[], meta: new Map<string, never>(), cursor: null } : readDeck(cache, keys, userId),
      SeenFilter.load(cache, keys, userId, { returnDays: settings.passReturnDays, now }).catch((error: unknown) => {
        log.warn({ err: error }, 'deck refill: seen filter unreadable; nobody is hidden by it this time');
        return SeenFilter.empty();
      }),
    ]);
    if (!coreReplies) throw new Error('deck refill: Valkey pipeline aborted');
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
    // Newest priority like first.
    const priorityReply = coreReplies[2 + 2 * weeks.length]![1] as string[];
    const priorityOrder: string[] = [];
    for (let i = 0; i < priorityReply.length; i += 2) priorityOrder.push(priorityReply[i]!);
    if (!lkReady && !preview) {
      // The buckets are incomplete (Valkey lost them): rebuild them; meanwhile the likers come from PostgreSQL.
      await addJob(redis, context.config.queuePrefix, 'maint', 'lk-rebuild', jobId('lk-rebuild', Math.floor(now / LK_REBUILD_SLOT_MS)), {}).catch(
        (error: unknown) => log.warn({ err: error }, 'deck refill: the like-bucket rebuild could not be queued'),
      );
    }

    const viewer = await deckViewer(pg, userId, {
      store: data.store ?? 0,
      crossStore: settings.crossStore,
      windowDays: settings.likesWindowDays,
      withLikers: !lkReady,
    });
    const notEligible = eligible(viewer);
    if (notEligible) return { outcome: 'not_eligible', reason: notEligible };
    const v = viewer!;
    const prefs = v.preferences!;
    const wholeCountry = (prefs.flags & preferenceFlags.code('whole_country')) !== 0;
    const area = deckArea(v.cell!, prefs.maxDistanceKm, wholeCountry);
    const seed = deckSeed(userId, day);
    const likers = lkReady ? bucketLikers : new Set(v.likers ?? []);
    const superLikers = lkReady ? bucketSuper : new Set(v.superLikers ?? []);
    for (const id of superLikers) likers.add(id);
    likers.delete(userId);
    superLikers.delete(userId);
    // Priority likers who still wait for an answer (a pass or a match took the others out of the likers).
    const priorityLikers = new Set(priorityOrder.filter((id) => likers.has(id) && !superLikers.has(id) && id !== userId).slice(0, INJECT_PRIORITY));
    const seeLikes = planHas(settings, v.plans ?? [], 'see_likes');

    // Boosted and spotlighted people in the viewer's r5 cells (kv-core, one pipeline), injected whatever their activity order.
    const boostedIds = new Set<string>();
    const spotlightedIds = new Set<string>();
    if (area.res === 5 && area.cells.length > 0) {
      const boosts = redis.pipeline();
      for (const cell of area.cells) boosts.zrangebyscore(keys.boosted(cell), now, '+inf', 'LIMIT', 0, 50);
      for (const cell of area.cells) boosts.zrangebyscore(keys.spotlighted(cell), now, '+inf', 'LIMIT', 0, SPOTLIGHT_READ);
      ((await boosts.exec()) ?? []).forEach(([error, ids], i) => {
        if (!error) for (const id of ids as string[]) (i < area.cells.length ? boostedIds : spotlightedIds).add(id);
      });
      boostedIds.delete(userId);
      spotlightedIds.delete(userId);
    }

    const keptIds = existing.ids.filter((id) => existing.meta.has(id));
    const queued = new Set(existing.ids);
    const unseen = (id: string) => !queued.has(id) && !seen.has(id);
    // Who the page injects without the spotlight; the spotlighted people are checked by the same statement.
    const injectedIds = new Set([
      ...keptIds,
      ...[...superLikers].filter(unseen),
      ...[...priorityLikers].filter(unseen),
      ...sample([...likers].filter(unseen), INJECT_LIKERS, seed),
      ...[...boostedIds].filter(unseen).slice(0, INJECT_BOOSTED),
    ]);
    const only = [...new Set([...injectedIds, ...[...spotlightedIds].filter(unseen)])];

    const search: DeckSearch = {
      viewerId: userId,
      res: area.res,
      cells: area.cells,
      country: v.country!,
      center: area.center,
      radiusM: area.radiusM,
      likers: [...likers],
      seed,
    };
    const fingerprint = searchFingerprint(day, area, v.cell!, v.country!);
    const started = decodePoolCursor(existing.cursor);
    // The pool's position, moved by every page (an object: the page reader below assigns it).
    const at: { cursor: PoolCursor | null } = { cursor: started?.fingerprint === fingerprint ? started : null };
    const limit = settings.refill.fetch_limit;
    // The person's "active recently" cut ends the walk early, and bounds the injected people too.
    const maxIdleDays = idleLimitOf(settings.refill.max_idle_days, prefs.activeWithin);
    const steps = idleWalkOf(settings.refill.idle_steps, maxIdleDays);

    const pool: DeckCandidate[] = [];
    const injected: DeckCandidate[] = [];
    let pages = 0;
    let ended = false;
    const fetchPage = async (idleWindow: number, want: number): Promise<number> => {
      const rows = await deckCandidates(
        pg,
        search,
        { maxIdleDays: idleWindow, after: at.cursor ? { activeOn: at.cursor.activeOn, tie: at.cursor.tie } : null, limit: want },
        pages === 0 ? { ids: only, maxIdleDays } : null,
      );
      pages += 1;
      const page = rows.filter((r) => !r.injected);
      injected.push(...rows.filter((r) => r.injected));
      pool.push(...page);
      const last = page[page.length - 1];
      if (last) at.cursor = { fingerprint, activeOn: last.activeOn, tie: last.tie };
      return page.length;
    };
    for (const step of steps) {
      // A window that ends before the cursor's day would only return nothing.
      if (at.cursor && step !== steps[steps.length - 1] && idleDays(at.cursor.activeOn, today) > step) continue;
      const want = limit - pool.length;
      ended = (await fetchPage(step, want)) < want;
      if (!ended) break;
    }
    if (ended && started !== null && pool.length < limit) {
      // The end of the pool: once, start again from the top (seen people are dropped below).
      at.cursor = null;
      const want = limit - pool.length;
      ended = (await fetchPage(steps[steps.length - 1]!, want)) < want;
    }
    const nextCursor = ended || !at.cursor ? null : encodePoolCursor(at.cursor);

    // Merge the pool and the injected rows; the same person may be in both.
    const rowsById = new Map<string, DeckCandidate>();
    for (const row of [...injected, ...pool]) if (!rowsById.has(row.userId) && row.userId !== userId) rowsById.set(row.userId, row);

    const filters = compileFilters(prefs.filters, settings.filterFields, { paid: planHas(settings, v.plans ?? [], 'advanced_filters') });
    let seenDropped = 0;
    let filteredOut = 0;
    const kept: DeckCandidate[] = [];
    for (const id of keptIds) {
      const row = rowsById.get(id);
      if (row && passesFilters({ attrs: row.attrs, heightCm: row.heightCm }, filters)) kept.push(row);
    }
    const keptSet = new Set(kept.map((r) => r.userId));
    const passed: DeckCandidate[] = [];
    for (const row of rowsById.values()) {
      if (keptSet.has(row.userId) || queued.has(row.userId)) continue;
      if (seen.has(row.userId)) {
        seenDropped += 1;
        continue;
      }
      if (!passesFilters({ attrs: row.attrs, heightCm: row.heightCm }, filters)) {
        filteredOut += 1;
        continue;
      }
      passed.push(row);
    }
    // Who is queued already and pays to be met now is moved to the front with the others: in a small town
    // everybody is in every pile, and a boost would change nothing there.
    const running = await runningNow(redis, keys, kept, now);
    for (const id of running.boosted) boostedIds.add(id);
    for (const id of running.spotlit) spotlightedIds.add(id);
    // The spotlighted people who passed every filter: the nearest go first,
    // those not in the pile yet before those who had their turn. The others stay only where
    // the page has them anyway (the pool or another injection), so the rest of the page is as without them.
    const newFirst = (fresh: readonly DeckCandidate[], runs: ReadonlySet<string>) => [fresh, kept].flatMap((rows) => rows.filter((row) => runs.has(row.userId)).sort(nearestFirst));
    const spotlightFirst = newFirst(passed, spotlightedIds).slice(0, SPOTLIGHT_FIRST);
    const firstIds = new Set(spotlightFirst.map((row) => row.userId));
    const inPool = new Set(pool.map((row) => row.userId));
    const fresh = passed.filter((row) => firstIds.has(row.userId) || !spotlightedIds.has(row.userId) || injectedIds.has(row.userId) || inPool.has(row.userId));

    // The day's show cap (kv-cache), only while it is on: today's shows of the candidates it may leave out (no
    // liker, nobody known to be boosted or spotlighted), read beside the kv-core lookups below. Unreadable, it
    // leaves nobody out.
    const showCap = settings.refill.daily_show_cap;
    const capCandidates = showCap > 0 ? fresh.filter((row) => !likers.has(row.userId) && !boostedIds.has(row.userId) && !spotlightedIds.has(row.userId)).map((row) => row.userId) : [];
    const showsRead =
      capCandidates.length > 0
        ? readShowCounts(cache, keys, capCandidates, now).catch((error: unknown) => {
            log.warn({ err: error }, 'deck refill: show counts unreadable; nobody is capped this time');
            return new Map<string, number>();
          })
        : Promise.resolve(new Map<string, number>());

    // Inbound load (unanswered likes waiting for each candidate), running boosts and spotlights, from kv-core.
    const loads = new Map<string, number>();
    const boosted = new Set<string>(boostedIds);
    // The boosted flag of the cards (a running boost also counts in the score; a spotlight only in the flag).
    const spotlit = new Set<string>(spotlightedIds);
    if (fresh.length > 0) {
      const lookups = redis.pipeline();
      for (const row of fresh) for (const w of weeks) lookups.scard(keys.likesIn(row.userId, w));
      const byCell = new Map<string, string[]>();
      const spotByCell = new Map<string, string[]>();
      for (const row of fresh) {
        for (const [known, groups] of [
          [boosted, byCell],
          [spotlit, spotByCell],
        ] as const) {
          if (known.has(row.userId)) continue;
          const ids = groups.get(row.cellR5) ?? [];
          ids.push(row.userId);
          groups.set(row.cellR5, ids);
        }
      }
      const cells = [...byCell.entries()];
      const spotCells = [...spotByCell.entries()];
      for (const [cell, ids] of cells) lookups.zmscore(keys.boosted(cell), ...ids);
      for (const [cell, ids] of spotCells) lookups.zmscore(keys.spotlighted(cell), ...ids);
      const replies = (await lookups.exec()) ?? [];
      fresh.forEach((row, i) => {
        let n = 0;
        for (let j = 0; j < weeks.length; j += 1) {
          const [error, count] = replies[i * weeks.length + j] ?? [null, 0];
          if (!error) n += Number(count);
        }
        loads.set(row.userId, n);
      });
      let at = fresh.length * weeks.length;
      for (const [groups, into] of [
        [cells, boosted],
        [spotCells, spotlit],
      ] as const) {
        for (const [, ids] of groups) {
          const [error, scores] = replies[at] ?? [null, []];
          at += 1;
          if (error) continue;
          (scores as (string | null)[]).forEach((score, j) => {
            if (score !== null && Number(score) > now) into.add(ids[j]!);
          });
        }
      }
    }
    const flaggedBoosted = (id: string) => boosted.has(id) || spotlit.has(id);
    const shows = await showsRead;
    let capped = 0;
    const candidates =
      shows.size === 0
        ? fresh
        : fresh.filter((row) => {
            if ((shows.get(row.userId) ?? 0) < showCap || likers.has(row.userId) || flaggedBoosted(row.userId)) return true;
            capped += 1;
            return false;
          });

    const nowDate = new Date(now);
    const inputOf = (row: DeckCandidate): ScoreInput => ({
      userId: row.userId,
      distanceKm: row.distanceM === null ? null : row.distanceM / 1_000,
      idleDays: idleDays(row.activeOn, today),
      completeness: row.completeness,
      // While the check is off nobody can earn the badge and the app draws none: it lifts nobody either.
      verified: settings.faceCheck.enabled && (row.flags & 1) !== 0,
      newcomer: now - idTime(row.userId).getTime() < NEWCOMER_MS,
      liker: likers.has(row.userId),
      giving: row.giving,
      boosted: boosted.has(row.userId),
      pendingLikes: loads.get(row.userId) ?? 0,
      attrs: row.attrs,
      intents: row.intents,
      ageBand: Math.floor(ageOn(row.birthDate, nowDate) / 5),
      cityId: row.cityId,
    });
    const chosen = weightsFor(settings, { userId, country: v.country, store: data.store, plans: v.plans ?? [] });
    const ctxOf = (weights: DeckWeights) => ({ weights, radiusKm: area.radiusM === null ? null : area.radiusM / 1_000, viewerAttrs: v.attrs ?? [], viewerIntents: v.intents ?? prefs.intents });
    const ctx = ctxOf(chosen.weights);
    if (preview) {
      // People who liked the viewer (super likers, who are likers too, and incognito ones included)
      // are left out of both lists before they are ordered, and only counted. The others are
      // ordered and cut on the figures shown (`previewList`): the distance term follows the band
      // and a hidden distance has none, so a rank gives no more of a distance than its row does.
      const listed = candidates.filter((row) => !likers.has(row.userId));
      const listOf = (weights: DeckWeights): PreviewEntry[] => {
        const c = ctxOf(weights);
        const candidates = listed.map((row): PreviewCandidate => {
          const input = inputOf(row);
          return {
            input,
            parts: { ...scoreParts(input, c), shuffle: weights.shuffle * shuffleOf(row.tie) },
            hidesDistance: (row.flags & DISCOVERY_HIDE_DISTANCE) !== 0,
            boosted: flaggedBoosted(row.userId),
            tie: row.tie,
          };
        });
        return previewList(candidates, weights, c.radiusKm, preview.top);
      };
      return {
        outcome: 'preview',
        trial: chosen.trial,
        pool: pool.length + injected.length,
        seenDropped,
        filteredOut,
        likersHidden: candidates.filter((row) => likers.has(row.userId)).length,
        capped,
        current: listOf(chosen.weights),
        proposed: preview.weights ? listOf(preview.weights) : null,
      };
    }
    const scored = candidates.map((row) => {
      const input = inputOf(row);
      return { row, input, score: scoreOf(input, ctx) + chosen.weights.shuffle * shuffleOf(row.tie) };
    });
    const rowOf = new Map(candidates.map((row) => [row.userId, row]));
    const likersFirst = (id: string) => superLikers.has(id) || priorityLikers.has(id);
    const boostedFirst = newFirst(candidates, boosted)
      .filter((row) => !firstIds.has(row.userId) && !likersFirst(row.userId))
      .slice(0, BOOSTED_FIRST);
    const boostedFront = new Set(boostedFirst.map((row) => row.userId));
    const byScore = (a: { score: number }, b: { score: number }) => b.score - a.score;
    // The spotlight before any injection, then super likers, then priority likers, then the boosted.
    const front = [
      ...spotlightFirst,
      ...[
        ...scored.filter((s) => superLikers.has(s.row.userId) && !firstIds.has(s.row.userId)).sort(byScore),
        ...scored.filter((s) => priorityLikers.has(s.row.userId) && !firstIds.has(s.row.userId)).sort(byScore),
      ].map((s) => s.row),
      // Those who wait in the pile already keep their place before the boosted.
      ...(boostedFirst.length > 0 ? kept.filter((row) => likersFirst(row.userId) && !firstIds.has(row.userId)) : []),
      ...boostedFirst,
    ];
    const inFront = (id: string) => firstIds.has(id) || likersFirst(id) || boostedFront.has(id);
    const moved = new Set(front.filter((row) => keptSet.has(row.userId)).map((row) => row.userId));
    const stay = kept.filter((row) => !moved.has(row.userId));
    const room = Math.max(0, settings.refill.queue_size - stay.length - front.length);
    const ordered = diversify(scored.filter((s) => !inFront(s.row.userId)).map((s) => ({ input: s.input, score: s.score })));
    // Likers sooner: each place after the front may take the best remaining liker (`liker_chance`, seeded per place).
    const back = likersSooner(ordered, (input) => likers.has(input.userId), room, settings.refill.liker_chance, seed).map((input) => rowOf.get(input.userId)!);

    // Cards for everyone queued (kept ones are usually cached).
    const queuedRows = [...front, ...stay, ...back];
    const loaded = await loadCards(
      cache,
      keys,
      queuedRows.map((r) => ({ userId: r.userId, version: r.profileVer })),
      catalogue,
      (ids) => profileCards(pg, ids),
      (error) => log.warn({ err: error }, 'deck refill: cards not cached'),
    );
    const entryOf = (row: DeckCandidate): DeckEntry | null => {
      const card = loaded.cards.get(row.userId);
      if (!card) return null;
      const superLiker = superLikers.has(row.userId);
      const flags =
        (superLiker || (seeLikes && likers.has(row.userId)) ? DeckFlag.likesYou : 0) |
        (superLiker ? DeckFlag.superliked : 0) |
        (idleDays(row.activeOn, today) <= 1 ? DeckFlag.activeRecently : 0) |
        (flaggedBoosted(row.userId) ? DeckFlag.boosted : 0);
      return { userId: row.userId, version: card.v, km: row.distanceM === null ? null : row.distanceM / 1_000, flags };
    };
    const entries = (rows: readonly DeckCandidate[]) => rows.map(entryOf).filter((e): e is DeckEntry => e !== null);
    const keptEntries = entries(stay);
    const frontEntries = entries(front);
    const backEntries = entries(back);
    const keptIdsAfter = new Set([...keptEntries, ...frontEntries].map((e) => e.userId));
    const dropped = existing.ids.filter((id) => !keptIdsAfter.has(id));
    const added = frontEntries.filter((e) => !moved.has(e.userId)).length + backEntries.length;

    await writeDeck(cache, keys, userId, {
      kept: keptEntries,
      front: frontEntries,
      moved,
      area: parentCell(v.cell!, 3),
      back: backEntries,
      drop: dropped,
      builtAt: now,
      cursor: nextCursor,
      exhaustedAt: added === 0 ? now : null,
    });
    log.info(
      { kept: keptEntries.length, dropped: dropped.length, added, pool: pool.length, injected: injected.length, seenDropped, filteredOut, capped, pages, built: loaded.built },
      'deck refilled',
    );
    return {
      outcome: 'refilled',
      kept: keptEntries.length + moved.size,
      dropped: dropped.length,
      added,
      front: frontEntries.length,
      poolRows: pool.length,
      injectedRows: injected.length,
      seenDropped,
      filteredOut,
      capped,
      cardsBuilt: loaded.built,
      pages,
      exhausted: added === 0 && keptEntries.length + moved.size === 0,
      lkReady,
    };
  } finally {
    if (token) await releaseDeckLock(cache, keys, userId, token).catch(() => undefined);
  }
}
