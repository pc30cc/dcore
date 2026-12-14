import { cellCentre, haversineKm, homeCell, parentCell } from '@app/shared/server';
import { describe, expect, it } from 'vitest';
import { compileFilters, passesFilters } from '../src/deck/filters.js';
import { idleLimitOf, idleWalkOf, likersSooner, placeDraw, previewList, previewPartsOf, weightsFor, type PreviewCandidate, type PreviewEntry } from '../src/deck/refill.js';
import { DIVERSITY_PENALTY, diversify, inboundLoad, intentOverlap, jaccard, likeChance, proximity, recency, scoreOf, scoreParts, type ScoreInput } from '../src/deck/score.js';
import { decodePoolCursor, deckArea, deckSeed, diskRings, encodePoolCursor, searchFingerprint } from '../src/deck/search.js';
import { DEFAULT_WEIGHTS, planHas, type DeckSettings, type DeckWeights, type FilterField } from '../src/deck/settings.js';

/** Pure parts of the deck worker: the search cells, filters, the score and the diversity pass. */

function destination(from: { lat: number; lng: number }, km: number, bearingDeg: number): { lat: number; lng: number } {
  const r = 6371.0088;
  const d = km / r;
  const b = (bearingDeg * Math.PI) / 180;
  const lat1 = (from.lat * Math.PI) / 180;
  const lng1 = (from.lng * Math.PI) / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng2 = lng1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lng: (((lng2 * 180) / Math.PI + 540) % 360) - 180 };
}

/** A small deterministic generator (tests must not depend on Math.random). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('the search cells', () => {
  it('follow the documented ring counts at the average edge (30 km: 3 rings, 60 km: 5)', () => {
    expect(diskRings(30, 9.854)).toBe(3);
    expect(diskRings(60, 9.854)).toBe(5);
    expect(diskRings(400, 68.98)).toBe(4);
  });

  it('cover every cell whose centre is within the radius, at r5 up to 60 km and r3 beyond, anywhere', () => {
    const random = rng(7);
    const places = [
      { lat: 41.015, lng: 28.979 },
      { lat: 35.689, lng: 51.389 },
      { lat: 59.33, lng: 18.07 },
      { lat: -33.87, lng: 151.21 },
      { lat: 64.15, lng: -21.94 },
      { lat: 1.29, lng: 103.85 },
    ];
    for (const place of places) {
      for (const radiusKm of [5, 20, 50, 60, 61, 150, 400]) {
        const viewer = homeCell(destination(place, random() * 20, random() * 360));
        const area = deckArea(viewer, radiusKm, false);
        expect(area.res).toBe(radiusKm <= 60 ? 5 : 3);
        expect(area.radiusM).toBe(radiusKm * 1_000);
        const cells = new Set(area.cells);
        const centre = cellCentre(viewer);
        for (let i = 0; i < 400; i += 1) {
          const point = destination(centre, radiusKm * Math.sqrt(random()) * 1.02, random() * 360);
          const cell = homeCell(point);
          if (haversineKm(centre, cellCentre(cell)) > radiusKm) continue;
          expect(cells.has(parentCell(cell, area.res)), `${place.lat},${place.lng} r=${radiusKm}`).toBe(true);
        }
      }
    }
  });

  it('searches the whole country without cells or a cut, and measures from the viewer cell centre', () => {
    const viewer = homeCell({ lat: 35.7, lng: 51.4 });
    expect(deckArea(viewer, 50, true)).toEqual({ res: 0, cells: [], center: cellCentre(viewer), radiusM: null, k: 0 });
    expect(() => deckArea(viewer, 0, false)).toThrow();
  });

  it('seeds every viewer and day differently, and the same within a day', () => {
    expect(deckSeed('1', '20261107')).toBe(deckSeed('1', '20261107'));
    expect(deckSeed('1', '20261107')).not.toBe(deckSeed('2', '20261107'));
    expect(deckSeed('1', '20261107')).not.toBe(deckSeed('1', '20261108'));
    const seed = BigInt(deckSeed('1', '20261107'));
    expect(seed >= -(2n ** 63n) && seed < 2n ** 63n).toBe(true);
  });

  it('keeps a pool cursor only for the search it was made in', () => {
    const viewer = homeCell({ lat: 41, lng: 29 });
    const area = deckArea(viewer, 30, false);
    const fp = searchFingerprint('20261107', area, viewer, 'TR');
    expect(fp).toHaveLength(12);
    expect(searchFingerprint('20261108', area, viewer, 'TR')).not.toBe(fp);
    expect(searchFingerprint('20261107', deckArea(viewer, 31, false), viewer, 'TR')).not.toBe(fp);
    const text = encodePoolCursor({ fingerprint: fp, activeOn: '2026-11-07', tie: '-922337203685477580' });
    expect(decodePoolCursor(text)).toEqual({ fingerprint: fp, activeOn: '2026-11-07', tie: '-922337203685477580' });
    for (const bad of [null, '', 'x|2026-11-07|1', `${fp}|2026-11|1`, `${fp}|2026-11-07|1.5`]) expect(decodePoolCursor(bad)).toBeNull();
  });
});

describe('deck filters', () => {
  const fields = new Map<string, FilterField>([
    ['smoking', { kind: 'choice', slot: 3, premium: true }],
    ['languages', { kind: 'choice', slot: 4, premium: true }],
    ['height', { kind: 'height', premium: true }],
  ]);

  it('need one wanted option of every filtered field, and a height inside the range', () => {
    const filters = compileFilters({ smoking: [1, 2], languages: [7], height: [170, 160] }, fields);
    expect(passesFilters({ attrs: [3 * 256 + 2, 4 * 256 + 7], heightCm: 165 }, filters)).toBe(true);
    expect(passesFilters({ attrs: [3 * 256 + 3, 4 * 256 + 7], heightCm: 165 }, filters)).toBe(false);
    expect(passesFilters({ attrs: [3 * 256 + 1], heightCm: 165 }, filters)).toBe(false);
    expect(passesFilters({ attrs: [3 * 256 + 1, 4 * 256 + 7], heightCm: 171 }, filters)).toBe(false);
    // Unanswered is not a match.
    expect(passesFilters({ attrs: [3 * 256 + 1, 4 * 256 + 7], heightCm: null }, filters)).toBe(false);
  });

  it('ignore fields the catalogue no longer offers as filters, and empty lists', () => {
    const filters = compileFilters({ gone: [1], smoking: [] }, fields);
    expect(filters).toEqual([]);
    expect(passesFilters({ attrs: [], heightCm: null }, filters)).toBe(true);
  });

  it('apply a paid filter only with the plan, a free one always', () => {
    const mixed = new Map<string, FilterField>([
      ['smoking', { kind: 'choice', slot: 3, premium: false }],
      ['height', { kind: 'height', premium: true }],
    ]);
    const wanted = { smoking: [1], height: [160, 170] };
    expect(compileFilters(wanted, mixed, { paid: true })).toHaveLength(2);
    const free = compileFilters(wanted, mixed, { paid: false });
    expect(free).toEqual([{ kind: 'choice', codes: new Set([3 * 256 + 1]) }]);
    // Without the plan a kept height filter no longer narrows the deck; the free one still does.
    expect(passesFilters({ attrs: [3 * 256 + 1], heightCm: 190 }, free)).toBe(true);
    expect(passesFilters({ attrs: [3 * 256 + 2], heightCm: 165 }, free)).toBe(false);
  });
});

describe('the score', () => {
  const base: ScoreInput = {
    userId: '1',
    distanceKm: 10,
    idleDays: 0,
    completeness: 80,
    verified: false,
    newcomer: false,
    liker: false,
    giving: 500,
    boosted: false,
    pendingLikes: 0,
    attrs: [],
    intents: 0,
    ageBand: 6,
    cityId: 1,
  };
  const ctx = { weights: DEFAULT_WEIGHTS, radiusKm: 50, viewerAttrs: [5, 6, 7], viewerIntents: 2 };

  it('has parts in [0, 1]', () => {
    expect(proximity(0, 50)).toBe(1);
    expect(proximity(50, 50)).toBe(0);
    expect(proximity(80, 50)).toBe(0);
    expect(proximity(50, null)).toBe(0.5);
    expect(proximity(null, 50)).toBe(0);
    expect(recency(0)).toBe(1);
    expect(recency(2)).toBe(0.5);
    expect(inboundLoad(0)).toBe(0);
    expect(inboundLoad(999)).toBeCloseTo(1, 5);
    expect(inboundLoad(1e9)).toBe(1);
    expect(jaccard([1, 2], [2, 3])).toBeCloseTo(1 / 3);
    expect(jaccard([], [])).toBe(0);
    expect(intentOverlap(2 | 4, 4)).toBe(0.5);
    expect(intentOverlap(0, 4)).toBe(0);
  });

  it('prefers near, active, complete, verified, new, boosted people who liked the viewer, and spreads attention', () => {
    const s = (patch: Partial<ScoreInput>) => scoreOf({ ...base, ...patch }, ctx);
    const plain = s({});
    expect(s({ distanceKm: 2 })).toBeGreaterThan(plain);
    expect(s({ idleDays: 10 })).toBeLessThan(plain);
    expect(s({ completeness: 100 })).toBeGreaterThan(plain);
    expect(s({ verified: true })).toBeGreaterThan(plain);
    expect(s({ newcomer: true })).toBeGreaterThan(plain);
    expect(s({ boosted: true })).toBeGreaterThan(plain);
    expect(s({ liker: true })).toBeGreaterThan(plain);
    expect(s({ attrs: [5, 6] })).toBeGreaterThan(plain);
    expect(s({ pendingLikes: 500 })).toBeLessThan(plain);
    // The panel's weights decide: without the distance weight, distance changes nothing.
    const noDistance = { ...ctx, weights: { ...DEFAULT_WEIGHTS, dist: 0 } };
    expect(scoreOf({ ...base, distanceKm: 2 }, noDistance)).toBe(scoreOf(base, noDistance));
  });

  it('takes P(they like the viewer) as 1 for a liker, else half the like-giving (500 = average) and half the similarity', () => {
    expect(likeChance(true, 0, 0)).toBe(1);
    expect(likeChance(true, 1_000, 1)).toBe(1);
    expect(likeChance(false, 0, 0)).toBe(0);
    expect(likeChance(false, 1_000, 0)).toBe(0.5);
    expect(likeChance(false, 0, 1)).toBe(0.5);
    expect(likeChance(false, 400, 0.5)).toBeCloseTo(0.5 * 0.4 + 0.5 * 0.5, 12);
    // An average giver (and anyone the quality job has not rated yet) adds 0.25.
    expect(likeChance(false, 500, 0)).toBe(0.25);
    // Out of range values are held to 0-1000.
    expect(likeChance(false, 5_000, 0)).toBe(0.5);
    expect(likeChance(false, -20, 0)).toBe(0);
    // In the score: the recip term is the weight times that chance; similarity = (Jaccard of answers + intent overlap) / 2.
    const recipOnly = { ...ctx, weights: { ...DEFAULT_WEIGHTS, recip: 2 } };
    const input = { ...base, attrs: [5, 6], intents: 2 };
    const similarity = (jaccard(ctx.viewerAttrs, [5, 6]) + intentOverlap(2, 2)) / 2;
    expect(scoreParts({ ...input, giving: 300 }, recipOnly).recip).toBeCloseTo(2 * (0.5 * 0.3 + 0.5 * similarity), 12);
    expect(scoreParts({ ...input, giving: 300, liker: true }, recipOnly).recip).toBe(2);
    // A more giving person scores higher, all else equal; for a liker it changes nothing.
    expect(scoreOf({ ...base, giving: 900 }, ctx)).toBeGreaterThan(scoreOf({ ...base, giving: 100 }, ctx));
    expect(scoreOf({ ...base, liker: true, giving: 900 }, ctx)).toBe(scoreOf({ ...base, liker: true, giving: 100 }, ctx));
  });

  it('does not put very similar people one after the other when others are close in score', () => {
    const people: { input: ScoreInput; score: number }[] = [];
    for (let i = 0; i < 6; i += 1) people.push({ input: { ...base, userId: `a${i}`, ageBand: 5, cityId: 1, attrs: [1, 2] }, score: 1 - i * 0.01 });
    for (let i = 0; i < 6; i += 1) people.push({ input: { ...base, userId: `b${i}`, ageBand: 8, cityId: 2, attrs: [9] }, score: 0.95 - i * 0.01 });
    const order = diversify(people).map((p) => p.userId);
    expect(order).toHaveLength(12);
    expect(new Set(order).size).toBe(12);
    let runs = 0;
    const group = (id: string) => (id.startsWith('a') ? 'a' : 'b');
    for (let i = 1; i < order.length; i += 1) if (group(order[i]!) === group(order[i - 1]!)) runs += 1;
    expect(runs).toBeLessThanOrEqual(2);
    // A clearly better person still comes first.
    const lone = diversify([...people, { input: { ...base, userId: 'top', ageBand: 5, cityId: 1, attrs: [1, 2] }, score: 5 }]);
    expect(lone[0]!.userId).toBe('top');
  });
});

describe('plans', () => {
  const settings = {
    plans: [
      { id: 1, key: 'free', rank: 0, features: { see_likes: false } },
      { id: 2, key: 'plus', rank: 1, features: { see_likes: false } },
      { id: 3, key: 'premium', rank: 2, features: { see_likes: true } },
    ],
  } as unknown as DeckSettings;

  it('read a feature from the best plan held, the free plan without one', () => {
    expect(planHas(settings, [], 'see_likes')).toBe(false);
    expect(planHas(settings, [2], 'see_likes')).toBe(false);
    expect(planHas(settings, [2, 3], 'see_likes')).toBe(true);
  });

  it('use the trial weights only for the viewers deck.trial is on for (country, store, plan)', () => {
    const trialWeights = { ...DEFAULT_WEIGHTS, recip: 3 };
    const withTrial = (rules: Record<string, unknown>, pct = 100) =>
      ({ ...settings, weights: DEFAULT_WEIGHTS, trialWeights, trialFlag: { key: 'deck.trial', enabled: true, rolloutPct: pct, rules } }) as unknown as DeckSettings;
    const viewer = { userId: '1287390234923410099', country: 'IR', store: 2, plans: [] as number[] };
    expect(weightsFor(withTrial({}), viewer)).toEqual({ weights: trialWeights, trial: true });
    expect(weightsFor(withTrial({ countries: ['TR'] }), viewer).trial).toBe(false);
    expect(weightsFor(withTrial({ stores: [1] }), viewer).trial).toBe(false);
    expect(weightsFor(withTrial({ plans: ['premium'] }), viewer).trial).toBe(false);
    expect(weightsFor(withTrial({ plans: ['premium'] }), { ...viewer, plans: [3] }).trial).toBe(true);
    expect(weightsFor(withTrial({}, 0), viewer).trial).toBe(false);
    expect(weightsFor({ ...withTrial({}), trialWeights: null }, viewer)).toEqual({ weights: DEFAULT_WEIGHTS, trial: false });
  });
});

describe('score parts', () => {
  it('add up to the score, the load term counting against it', () => {
    const input: ScoreInput = {
      userId: '1',
      distanceKm: 3,
      idleDays: 2,
      completeness: 80,
      verified: true,
      newcomer: false,
      liker: false,
      giving: 500,
      boosted: true,
      pendingLikes: 40,
      attrs: [257, 513],
      intents: 6,
      ageBand: 6,
      cityId: 1,
    };
    const ctx = { weights: DEFAULT_WEIGHTS, radiusKm: 30, viewerAttrs: [257], viewerIntents: 2 };
    const parts = scoreParts(input, ctx);
    expect(parts.load).toBeLessThan(0);
    expect(parts.shuffle).toBe(0);
    expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBeCloseTo(scoreOf(input, ctx), 12);
  });

  it('in a preview, the distance term follows the band and a hidden distance has none', () => {
    const base: ScoreInput = { userId: '1', distanceKm: 0, idleDays: 0, completeness: 80, verified: false, newcomer: false, liker: false, giving: 500, boosted: false, pendingLikes: 0, attrs: [], intents: 0, ageBand: 6, cityId: 1 };
    const weights = { ...DEFAULT_WEIGHTS, dist: 1 };
    for (const radiusKm of [50, null]) {
      const ctx = { weights, radiusKm, viewerAttrs: [], viewerIntents: 0 };
      const shown = (km: number, hidesDistance = false) => previewPartsOf(scoreParts({ ...base, distanceKm: km }, ctx), { distanceKm: km, hidesDistance }, weights, radiusKm);
      // Every distance inside a band shows the same term and score: the band's near edge.
      const inBand = [10, 12.3, 17.8, 24.99].map((km) => shown(km));
      for (const one of inBand) {
        expect(one.distance).toBe('25');
        expect(one.parts.dist).toBe(weights.dist * proximity(10, radiusKm));
        expect(one.score).toBe(inBand[0]!.score);
      }
      expect(shown(30).parts.dist).toBe(weights.dist * proximity(25, radiusKm));
      expect(shown(4).parts.dist).toBe(weights.dist);
      expect(shown(150).distance).toBe('far');
      expect(shown(150).parts.dist).toBe(weights.dist * proximity(100, radiusKm));
      // The score is the sum of the parts shown: minus the other parts it gives the band's term back.
      for (const one of [shown(3), shown(17.8), shown(42)]) {
        let others = 0;
        for (const [key, value] of Object.entries(one.parts)) if (key !== 'dist') others += value ?? 0;
        expect(one.score - others).toBeCloseTo(one.parts.dist!, 12);
      }
      // A hidden distance: no term, no band, and the same score whatever the distance.
      const hidden = [0.4, 7, 23.6, 48].map((km) => shown(km, true));
      for (const one of hidden) {
        expect(one.parts.dist).toBeNull();
        expect(one.distance).toBeNull();
        expect(one.score).toBe(hidden[0]!.score);
      }
    }
  });
});

describe('a preview list', () => {
  const radiusKm = 30;
  const NEARBY_ONLY: DeckWeights = { dist: 10, active: 0, comp: 0, recip: 0, pref: 0, new: 0, verif: 0, load: 0, boost: 0, shuffle: 0 };

  /**
   * A candidate scored as the refill scores it. By default each one has an age band and a city
   * of its own and no answers, so the diversity pass has no likeness to act on.
   */
  function candidate(
    id: number,
    km: number | null,
    weights: DeckWeights,
    options: { hides?: boolean; tie?: bigint; input?: Partial<ScoreInput> } = {},
  ): PreviewCandidate {
    const input: ScoreInput = {
      userId: String(id),
      distanceKm: km,
      idleDays: 0,
      completeness: 80,
      verified: false,
      newcomer: false,
      liker: false,
      giving: 500,
      boosted: false,
      pendingLikes: 0,
      attrs: [],
      intents: 0,
      ageBand: id,
      cityId: id,
      ...options.input,
    };
    const parts = scoreParts(input, { weights, radiusKm, viewerAttrs: [], viewerIntents: 0 });
    return { input, parts, hidesDistance: options.hides ?? false, boosted: false, tie: String(options.tie ?? BigInt(id) * 7919n - 50_000n) };
  }

  const ids = (list: readonly PreviewEntry[]) => list.map((e) => e.userId);
  const rankOf = (list: readonly PreviewEntry[], id: number) => list.findIndex((e) => e.userId === String(id));

  /** A small deterministic generator. */
  function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
      return s / 2 ** 32;
    };
  }

  it('gives a hidden distance the same place at any distance, under weights that keep only Nearby', () => {
    // Bands 5, 10, 25 and 50 km (shown 10, 8.33, 6.67, 1.67) and an unknown distance (0).
    const visible = [candidate(1, 0.5, NEARBY_ONLY), candidate(2, 7, NEARBY_ONLY), candidate(3, 12, NEARBY_ONLY), candidate(4, 26, NEARBY_ONLY), candidate(5, null, NEARBY_ONLY)];
    const lists = [0.2, 1, 7.3, 14, 25, 29.9].map((km) => previewList([...visible, candidate(9, km, NEARBY_ONLY, { hides: true })], NEARBY_ONLY, radiusKm, 30));
    for (const list of lists) {
      expect(ids(list)).toEqual(ids(lists[0]!));
      const hidden = list.find((e) => e.userId === '9')!;
      expect(hidden.score).toBe(0);
      expect(hidden.parts.dist).toBeNull();
      // Below every visible person whose shown score is above 0, even the one 26 km away.
      for (const id of [1, 2, 3, 4]) expect(rankOf(list, 9)).toBeGreaterThan(rankOf(list, id));
    }
    // Equal shown scores (the unknown distance and the hidden one, both 0) follow the seeded hash.
    expect(ids(lists[0]!)).toEqual(['1', '2', '3', '4', '5', '9']);
    const swapped = previewList([...visible.slice(0, 4), candidate(5, null, NEARBY_ONLY, { tie: 10n ** 9n }), candidate(9, 1, NEARBY_ONLY, { hides: true, tie: -(10n ** 9n) })], NEARBY_ONLY, radiusKm, 30);
    expect(ids(swapped)).toEqual(['1', '2', '3', '4', '9', '5']);
    // Within a band the exact distance does not order people either: 5.1 km and 9.9 km show the same.
    const band = previewList([candidate(21, 9.9, NEARBY_ONLY, { tie: 1n }), candidate(22, 5.1, NEARBY_ONLY, { tie: 2n })], NEARBY_ONLY, radiusKm, 30);
    expect(ids(band)).toEqual(['21', '22']);
    expect(band[0]!.score).toBe(band[1]!.score);
  });

  it('puts two otherwise identical hidden people at 1 km and 25 km on the same side of every visible one', () => {
    const next = random(7);
    const weights = { ...DEFAULT_WEIGHTS, dist: 3 };
    const others = Array.from({ length: 40 }, (_, i) =>
      candidate(100 + i, next() * 29, weights, { hides: next() < 0.2, input: { completeness: Math.round(next() * 100), idleDays: Math.floor(next() * 10), verified: next() < 0.3 } }),
    );
    const twin = { completeness: 70, idleDays: 2, verified: true };
    const near = candidate(1, 1, weights, { hides: true, input: twin });
    const far = candidate(2, 25, weights, { hides: true, input: twin });
    const list = previewList([...others, near, far], weights, radiusKm, 60);
    expect(list.find((e) => e.userId === '1')!.score).toBe(list.find((e) => e.userId === '2')!.score);
    for (const other of others) {
      const at = rankOf(list, Number(other.input.userId));
      expect(rankOf(list, 1) < at, other.input.userId).toBe(rankOf(list, 2) < at);
    }
  });

  it('orders and cuts on the shown scores, whatever the input order', () => {
    const next = random(11);
    const weights = { ...DEFAULT_WEIGHTS, dist: 4 };
    const all = Array.from({ length: 80 }, (_, i) =>
      candidate(200 + i, next() < 0.1 ? null : next() * 30, weights, {
        hides: next() < 0.25,
        input: { completeness: Math.round(next() * 100), idleDays: Math.floor(next() * 14), newcomer: next() < 0.2, pendingLikes: Math.floor(next() * 50) },
      }),
    );
    const list = previewList(all, weights, radiusKm, 30);
    expect(list).toHaveLength(30);
    for (let i = 1; i < list.length; i += 1) expect(list[i]!.score).toBeLessThanOrEqual(list[i - 1]!.score);
    // The top 30 are the 30 best shown scores: the head of the whole list, which goes down too.
    const whole = previewList(all, weights, radiusKm, all.length);
    expect(list).toEqual(whole.slice(0, 30));
    for (let i = 1; i < whole.length; i += 1) expect(whole[i]!.score).toBeLessThanOrEqual(whole[i - 1]!.score);
    // Each shown score is the sum of its parts at 0.01 (the wire's figures).
    for (const e of whole) {
      let sum = 0;
      for (const value of Object.values(e.parts)) {
        if (value !== null) expect(Math.round(value * 100)).toBeCloseTo(value * 100, 9);
        sum += value ?? 0;
      }
      expect(e.score).toBeCloseTo(sum, 9);
    }
    // The input order changes nothing.
    const reversed = previewList([...all].reverse(), weights, radiusKm, 30);
    expect(reversed).toEqual(list);
  });

  it('lets the diversity pass move a person by no more than its penalty', () => {
    const next = random(5);
    const weights = { ...DEFAULT_WEIGHTS, dist: 4 };
    // Everyone alike (one age band, one city, the same answer): the penalty applies at every step.
    const all = Array.from({ length: 60 }, (_, i) =>
      candidate(300 + i, next() * 30, weights, { hides: next() < 0.3, input: { ageBand: 6, cityId: 1, attrs: [257], completeness: Math.round(next() * 100), idleDays: Math.floor(next() * 5) } }),
    );
    const list = previewList(all, weights, radiusKm, 30);
    const penalty = DIVERSITY_PENALTY[0] + DIVERSITY_PENALTY[1];
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) expect(list[j]!.score).toBeLessThanOrEqual(list[i]!.score + penalty + 1e-9);
  });
});

describe('the activity walk', () => {
  it('widens through the panel’s steps up to max_idle_days, or stops at the person’s "active recently" days', () => {
    expect(idleWalkOf([3, 14], idleLimitOf(45, undefined))).toEqual([3, 14, 45]);
    expect(idleWalkOf([3, 14], idleLimitOf(45, null))).toEqual([3, 14, 45]);
    expect(idleWalkOf([3, 14], idleLimitOf(45, 0))).toEqual([3, 14, 45]);
    // Steps at or above the cut are dropped, and the cut is the last step.
    expect(idleWalkOf([3, 14], idleLimitOf(45, 7))).toEqual([3, 7]);
    expect(idleWalkOf([3, 14], idleLimitOf(45, 3))).toEqual([3]);
    expect(idleWalkOf([3, 14], idleLimitOf(45, 1))).toEqual([1]);
    // Never past the panel's limit.
    expect(idleLimitOf(5, 7)).toBe(5);
    expect(idleWalkOf([3, 14], idleLimitOf(5, 7))).toEqual([3, 5]);
  });
});

describe('likers sooner', () => {
  const ordered = ['n1', 'n2', 'L1', 'n3', 'L2', 'n4', 'n5', 'L3', 'n6'];
  const isLiker = (id: string) => id.startsWith('L');
  const SEED = '-4242424242424242';

  it('draws a fixed number in [0, 1) for each place of a seed (splitmix64, as an independent implementation gives)', () => {
    expect(placeDraw(SEED, 0)).toBe(0.9332756654986843);
    expect(placeDraw(SEED, 2)).toBe(0.039958976293627435);
    expect(placeDraw(SEED, 5)).toBe(0.46244060935861875);
    expect(placeDraw('0', 0)).toBe(0.8833108082136426);
    expect(placeDraw('9223372036854775807', 3)).toBe(0.12549123740300183);
    const draws = Array.from({ length: 20_000 }, (_, place) => placeDraw('99', place));
    expect(draws.every((d) => d >= 0 && d < 1)).toBe(true);
    expect(draws.reduce((a, b) => a + b, 0) / draws.length).toBeCloseTo(0.5, 1);
    expect(draws.filter((d) => d < 0.3).length / draws.length).toBeCloseTo(0.3, 1);
  });

  it('keeps the order at 0, and the room', () => {
    expect(likersSooner(ordered, isLiker, 20, 0, SEED)).toEqual(ordered);
    expect(likersSooner(ordered, isLiker, 4, 0, SEED)).toEqual(ordered.slice(0, 4));
    expect(likersSooner(ordered, isLiker, 0, 1, SEED)).toEqual([]);
  });

  it('puts every liker first at 1, each in its own order, then the rest in theirs', () => {
    expect(likersSooner(ordered, isLiker, 20, 1, SEED)).toEqual(['L1', 'L2', 'L3', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
    expect(likersSooner(ordered, isLiker, 2, 1, SEED)).toEqual(['L1', 'L2']);
    expect(likersSooner(ordered, () => false, 20, 1, SEED)).toEqual(ordered);
  });

  it('takes a liker at a place only when that place draws under the chance; a liker left over keeps its place', () => {
    // The draws of the places: 0.93, 0.80, 0.04, 0.91, 0.96, 0.46, 0.91, 0.37, 0.11.
    expect(likersSooner(ordered, isLiker, 20, 0.5, SEED)).toEqual(['n1', 'n2', 'L1', 'n3', 'L2', 'L3', 'n4', 'n5', 'n6']);
    expect(likersSooner(ordered, isLiker, 5, 0.5, SEED)).toEqual(['n1', 'n2', 'L1', 'n3', 'L2']);
    // At 0.2 only place 2 draws under it, where L1 already stands: the order as by score.
    expect(likersSooner(ordered, isLiker, 20, 0.2, SEED)).toEqual(ordered);
    // The same seed and chance give the same places; another day's seed may not.
    expect(likersSooner(ordered, isLiker, 20, 0.5, SEED)).toEqual(likersSooner(ordered, isLiker, 20, 0.5, SEED));
    const many = Array.from({ length: 200 }, (_, i) => (i % 10 === 9 ? `L${i}` : `n${i}`));
    const a = likersSooner(many, isLiker, 200, 0.3, SEED);
    expect(a).not.toEqual(likersSooner(many, isLiker, 200, 0.3, '17'));
    // Every place follows its own draw.
    const left = [...many];
    a.forEach((id, place) => {
      const firstLiker = left.find(isLiker);
      const expected = firstLiker !== undefined && placeDraw(SEED, place) < 0.3 ? firstLiker : left[0];
      expect(id, `place ${place}`).toBe(expected);
      left.splice(left.indexOf(id), 1);
    });
    expect([...a].sort()).toEqual([...many].sort());
  });
});
