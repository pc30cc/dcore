import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DECK_BOUNDS, DECK_QUALITY_PRIOR_DEFAULT, appConfigFallbacks, appConfigSchemas, dedicatedConfigKeys } from '../../src/index.js';
import {
  DECISIONS_TTL_SECONDS,
  SHADOWBANNED_SENTINEL,
  countSwipes,
  createKeys,
  decisionFields,
  decisionTotals,
  decisionsCall,
  likeWeek,
  markShadowbanned,
  qualityWeeks,
  replaceShadowbanned,
  spamHour,
  staleDecisionFields,
} from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

/**
 * The decision counters behind the like rates of discovery: the fields the
 * quality job reads, the counting script sent in a swipe batch's counter
 * MULTI (both sides, everyone's priors, the ids to read again, expiry,
 * nothing for a shadowbanned swiper nor while `sb:ids` does not exist, no
 * round trip of its own) and the shadowbanned ids (`sb:ids`, which always
 * hold the member 0 once built).
 */

describe('the decision fields', () => {
  const now = Date.UTC(2026, 11, 12, 10, 30);

  it('reads the current like week and the three before it, and deletes the six before those', () => {
    const w = likeWeek(now);
    expect(qualityWeeks(now)).toEqual([w - 3, w - 2, w - 1, w]);
    const fields = decisionFields(now);
    expect(fields).toHaveLength(16);
    expect(fields.slice(0, 4)).toEqual([`${w - 3}:r`, `${w - 3}:l`, `${w - 3}:m`, `${w - 3}:g`]);
    expect(fields.at(-1)).toBe(`${w}:g`);
    const stale = staleDecisionFields(now);
    expect(stale).toHaveLength(24);
    expect(stale[0]).toBe(`${w - 9}:r`);
    expect(stale.at(-1)).toBe(`${w - 4}:g`);
    expect(stale.some((f) => fields.includes(f))).toBe(false);
  });

  it('sums the fields per counter, a missing or unreadable value counting 0', () => {
    expect(decisionTotals([])).toEqual({ r: 0, l: 0, m: 0, g: 0 });
    expect(decisionTotals(['10', '4', '7', '2', null, null, null, null, '5', '1', 'x', '-3'])).toEqual({ r: 15, l: 5, m: 7, g: 2 });
  });

  it('makes no call for a batch without decisions', () => {
    expect(decisionsCall(createKeys('x:'), '41', [], now)).toBeNull();
    const call = decisionsCall(createKeys('x:'), '41', [{ targetId: '7', liked: true }], now)!;
    expect(call.keys).toEqual(['x:sb:ids', 'x:pq:all', 'x:pq:dirty', 'x:pq:41', 'x:pq:7']);
    expect(call.args).toEqual(['41', String(likeWeek(now)), String(DECISIONS_TTL_SECONDS), '7', '1']);
  });
});

describe('the prior setting', () => {
  it('is deck.quality_prior, a whole number from 1 to 1000, 20 by default, kept by the deck page', () => {
    expect(DECK_BOUNDS.qualityPrior).toEqual({ min: 1, max: 1_000 });
    expect(DECK_QUALITY_PRIOR_DEFAULT).toBe(20);
    expect(appConfigFallbacks['deck.quality_prior']).toBe(20);
    const schema = appConfigSchemas['deck.quality_prior'];
    for (const ok of [1, 20, 1_000]) expect(schema.safeParse(ok).success).toBe(true);
    for (const bad of [0, 1_001, 2.5, '20', -1]) expect(schema.safeParse(bad).success).toBe(false);
    expect(dedicatedConfigKeys).toContain('deck.quality_prior');
  });
});

/** The kv round trips `run` makes: one list of command names per pipeline or MULTI sent, one per command sent alone. */
async function roundTrips(redis: Redis, run: () => Promise<unknown>): Promise<string[][]> {
  const original = redis.sendCommand;
  const trips: string[][] = [];
  const byStream = new Map<object, string[]>();
  redis.sendCommand = function (this: Redis, ...args: Parameters<Redis['sendCommand']>) {
    const [command, stream] = args as unknown as [{ name: string }, object | undefined];
    if (stream) {
      let trip = byStream.get(stream);
      if (!trip) {
        trip = [];
        byStream.set(stream, trip);
        trips.push(trip);
      }
      trip.push(command.name);
    } else trips.push([command.name]);
    return original.apply(this, args);
  };
  try {
    await run();
  } finally {
    redis.sendCommand = original;
  }
  return trips;
}

describe.skipIf(!hasRedis)('the decision counters in Valkey', () => {
  let redis: Redis;
  const prefix = testPrefix();
  const keys = createKeys(prefix);
  const now = Date.UTC(2026, 11, 12, 10, 30);
  const w = likeWeek(now);

  beforeAll(async () => {
    redis = testRedis();
    // `sb:ids` as the hourly rebuild leaves it with nobody shadowbanned.
    await replaceShadowbanned(redis, keys, []);
  });
  afterAll(async () => {
    await dropPrefix(redis, prefix);
    await redis.quit();
  });

  const hash = async (key: string) => redis.hgetall(key);

  it('counts both sides of each accepted swipe and everyone’s, marks them to be read again, and expires', async () => {
    const counted = await countSwipes(redis, keys, '100', { like: 1, superlike: 1, pass: 1 }, now, [
      { targetId: '201', liked: true },
      { targetId: '202', liked: true },
      { targetId: '203', liked: false },
    ]);
    expect(counted).toEqual({ swipes: 3, likes: 2 });
    expect(await hash(keys.decisions('100'))).toEqual({ [`${w}:m`]: '3', [`${w}:g`]: '2' });
    expect(await hash(keys.decisions('201'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
    expect(await hash(keys.decisions('202'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
    expect(await hash(keys.decisions('203'))).toEqual({ [`${w}:r`]: '1' });
    expect(await hash(keys.decisionsAll())).toEqual({ [`${w}:r`]: '3', [`${w}:m`]: '3', [`${w}:l`]: '2', [`${w}:g`]: '2' });
    expect((await redis.smembers(keys.decisionsDirty())).sort()).toEqual(['100', '201', '202', '203']);
    for (const key of [keys.decisions('100'), keys.decisions('203'), keys.decisionsAll()]) {
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(DECISIONS_TTL_SECONDS - 10);
      expect(ttl).toBeLessThanOrEqual(DECISIONS_TTL_SECONDS);
    }

    // The next batch adds to the same week; a pass-only batch makes no like.
    await countSwipes(redis, keys, '203', { like: 0, superlike: 0, pass: 1 }, now + 60_000, [{ targetId: '100', liked: false }]);
    expect(await hash(keys.decisions('100'))).toEqual({ [`${w}:m`]: '3', [`${w}:g`]: '2', [`${w}:r`]: '1' });
    expect(await hash(keys.decisions('203'))).toEqual({ [`${w}:r`]: '1', [`${w}:m`]: '1' });
    expect(await hash(keys.decisionsAll())).toEqual({ [`${w}:r`]: '4', [`${w}:m`]: '4', [`${w}:l`]: '2', [`${w}:g`]: '2' });

    // A week later the fields are the next week's.
    await countSwipes(redis, keys, '100', { like: 1, superlike: 0, pass: 0 }, now + 7 * 86_400_000, [{ targetId: '201', liked: true }]);
    expect(await hash(keys.decisions('201'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1', [`${w + 1}:r`]: '1', [`${w + 1}:l`]: '1' });
  });

  it('counts nothing while sb:ids does not exist, and counts with it holding only its member 0', async () => {
    expect(SHADOWBANNED_SENTINEL).toBe('0');
    expect(await redis.smembers(keys.shadowbanned())).toEqual(['0']);
    await redis.del(keys.shadowbanned());
    try {
      const before = await hash(keys.decisionsAll());
      const counted = await countSwipes(redis, keys, '250', { like: 1, superlike: 0, pass: 1 }, now, [
        { targetId: '251', liked: true },
        { targetId: '252', liked: false },
      ]);
      // The day and the hour still count; the script wrote nothing and answered 0.
      expect(counted).toEqual({ swipes: 2, likes: 1 });
      expect(await redis.exists(keys.decisions('250'), keys.decisions('251'), keys.decisions('252'))).toBe(0);
      expect(await hash(keys.decisionsAll())).toEqual(before);
      expect(await redis.smismember(keys.decisionsDirty(), '250', '251', '252')).toEqual([0, 0, 0]);
      expect(await redis.exists(keys.shadowbanned())).toBe(0);
    } finally {
      await replaceShadowbanned(redis, keys, []);
    }
    expect(await redis.smembers(keys.shadowbanned())).toEqual(['0']);
    await countSwipes(redis, keys, '250', { like: 1, superlike: 0, pass: 0 }, now, [{ targetId: '251', liked: true }]);
    expect(await hash(keys.decisions('251'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
    expect(await hash(keys.decisions('250'))).toEqual({ [`${w}:m`]: '1', [`${w}:g`]: '1' });
  });

  it('counts nothing for a shadowbanned swiper, while the hour and the day are counted as before', async () => {
    // A shadowban given while the set is missing makes it, with its member 0.
    await redis.del(keys.shadowbanned());
    await markShadowbanned(redis, keys, '300', true);
    expect((await redis.smembers(keys.shadowbanned())).sort()).toEqual(['0', '300']);
    const before = await hash(keys.decisionsAll());
    const counted = await countSwipes(redis, keys, '300', { like: 2, superlike: 0, pass: 0 }, now, [
      { targetId: '301', liked: true },
      { targetId: '302', liked: true },
    ]);
    expect(counted).toEqual({ swipes: 2, likes: 2 });
    expect(await redis.exists(keys.decisions('300'), keys.decisions('301'), keys.decisions('302'))).toBe(0);
    expect(await hash(keys.decisionsAll())).toEqual(before);
    expect(await redis.sismember(keys.decisionsDirty(), '300')).toBe(0);
    expect(await redis.exists(keys.spamSwipes('300', spamHour(now)))).toBe(1);

    // Lifted: counted again (the set keeps its member 0, so it still exists).
    await markShadowbanned(redis, keys, '300', false);
    expect(await redis.smembers(keys.shadowbanned())).toEqual(['0']);
    await countSwipes(redis, keys, '300', { like: 1, superlike: 0, pass: 0 }, now, [{ targetId: '301', liked: true }]);
    expect(await hash(keys.decisions('301'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
  });

  it('sends the script in the counter MULTI: no round trip of its own, then one EVAL only after a script flush', async () => {
    const batch = { like: 1, superlike: 0, pass: 0 };
    const trips = await roundTrips(redis, () => countSwipes(redis, keys, '400', batch, now, [{ targetId: '401', liked: true }]));
    expect(trips).toHaveLength(1);
    expect(trips[0]).toContain('evalsha');
    expect(trips[0]).toContain('incrby');
    expect(trips[0]![0]).toBe('multi');
    // Without decisions, the same single MULTI without the script.
    const plain = await roundTrips(redis, () => countSwipes(redis, keys, '400', batch, now));
    expect(plain).toHaveLength(1);
    expect(plain[0]).not.toContain('evalsha');
    expect(trips[0]!.length).toBe(plain[0]!.length + 1);

    // The server lost its scripts: the counters still count (EVAL once), the next batch is one trip again.
    await redis.script('FLUSH');
    const flushed = await roundTrips(redis, () => countSwipes(redis, keys, '400', batch, now, [{ targetId: '402', liked: true }]));
    expect(flushed.map((trip) => trip.includes('evalsha') || trip.includes('eval'))).toEqual([true, true]);
    expect(await hash(keys.decisions('402'))).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
    const again = await roundTrips(redis, () => countSwipes(redis, keys, '400', batch, now, [{ targetId: '403', liked: true }]));
    expect(again).toHaveLength(1);
    expect(await hash(keys.decisions('400'))).toEqual({ [`${w}:m`]: '3', [`${w}:g`]: '3' });
  });

  it('reports a failure of the counters apart, the hour still counted', async () => {
    await redis.set(keys.decisions('501'), 'not a hash');
    const counted = await countSwipes(redis, keys, '500', { like: 1, superlike: 0, pass: 0 }, now, [{ targetId: '501', liked: true }]);
    expect(counted).toMatchObject({ swipes: 1, likes: 1 });
    expect(String(counted?.decisionsError)).toMatch(/WRONGTYPE/);
  });

  it('replaces the shadowbanned ids at once, always with the member 0, also when there are none', async () => {
    const members = async () => (await redis.smembers(keys.shadowbanned())).sort();
    await redis.sadd(keys.shadowbanned(), '900', '901');
    await replaceShadowbanned(redis, keys, ['10', '11', '12', '13', '14'], 2);
    expect(await members()).toEqual(['0', '10', '11', '12', '13', '14']);
    expect(await redis.exists(keys.shadowbannedRebuild())).toBe(0);
    // A rebuild left half-way by a crash is dropped by the next one.
    await redis.sadd(keys.shadowbannedRebuild(), '777');
    await replaceShadowbanned(redis, keys, ['12']);
    expect(await members()).toEqual(['0', '12']);
    // Nobody shadowbanned: the set stays, holding 0 only.
    await replaceShadowbanned(redis, keys, []);
    expect(await members()).toEqual(['0']);
    expect(await redis.exists(keys.shadowbannedRebuild())).toBe(0);
    // With no set to start from.
    await redis.del(keys.shadowbanned());
    await replaceShadowbanned(redis, keys, []);
    expect(await members()).toEqual(['0']);
    await redis.del(keys.shadowbanned());
    await replaceShadowbanned(redis, keys, ['15']);
    expect(await members()).toEqual(['0', '15']);
  });
});
