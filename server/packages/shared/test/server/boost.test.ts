import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOOST_DURATION_MS, cellDisk, createKeys, homeCell, parentCell, readQuotaUse, runningBoost, startBoost } from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

/**
 * Boosts and spotlights in Valkey: the start's MULTI writes the stamp on the
 * person and the cell's zset of its kind, trimmed of ended entries; what runs
 * is read back with its kind, a bare end (written before spotlights had a
 * stamp) as a boost.
 */

describe.skipIf(!hasRedis)('boosts and spotlights in Valkey', () => {
  let redis: Redis;
  const prefix = testPrefix();
  const keys = createKeys(prefix);
  const cell = parentCell(homeCell({ lat: 41.01, lng: 28.97 }), 5);
  const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);

  beforeAll(() => {
    redis = testRedis();
  });

  afterAll(async () => {
    await dropPrefix(redis, prefix);
    await redis.quit();
  });

  it('a spotlight: the `:s` stamp and `spt:<r5>`, trimmed in the same MULTI, never `bst:`', async () => {
    const now = Date.now();
    const endMs = now + BOOST_DURATION_MS;
    // An ended entry in the cell is trimmed by the start.
    await redis.zadd(keys.spotlighted(cell), now - 1_000, '7');
    await startBoost(redis, keys, '42', 'spotlight', cell, endMs, now);
    expect(await redis.get(keys.boostActive('42'))).toBe(`${endMs}:s`);
    expect(await redis.pttl(keys.boostActive('42'))).toBeGreaterThan(BOOST_DURATION_MS - 5_000);
    expect(await redis.zrange(keys.spotlighted(cell), '0', '-1', 'WITHSCORES')).toEqual(['42', String(endMs)]);
    expect(await redis.pttl(keys.spotlighted(cell))).toBeGreaterThan(BOOST_DURATION_MS);
    expect(await redis.exists(keys.boosted(cell))).toBe(0);
    expect(await runningBoost(redis, keys, '42', now)).toEqual({ endsMs: endMs, kind: 'spotlight' });
    expect(await runningBoost(redis, keys, '42', endMs)).toBeNull();
    const use = await readQuotaUse(redis, keys, '42', now);
    expect(use).toMatchObject({ boostEndsMs: endMs, boostKind: 'spotlight' });
  });

  it('a boost: a bare end and `bst:<r5>`; without a cell only the stamp', async () => {
    const now = Date.now();
    const endMs = now + BOOST_DURATION_MS;
    await startBoost(redis, keys, '43', 'boost', cell, endMs, now);
    expect(await redis.get(keys.boostActive('43'))).toBe(String(endMs));
    expect(Number(await redis.zscore(keys.boosted(cell), '43'))).toBe(endMs);
    // The decks in the r3 cell and beside it are told when.
    for (const around of cellDisk(parentCell(cell, 3), 1)) expect(await redis.get(keys.boostNews(around))).toBe(String(now));
    expect(await redis.zscore(keys.spotlighted(cell), '43')).toBeNull();
    expect(await runningBoost(redis, keys, '43', now)).toEqual({ endsMs: endMs, kind: 'boost' });
    await startBoost(redis, keys, '44', 'spotlight', null, endMs, now);
    expect(await redis.get(keys.boostActive('44'))).toBe(`${endMs}:s`);
    expect(await redis.zscore(keys.spotlighted(cell), '44')).toBeNull();
  });

  it('reads a running boost written before spotlights had a stamp as a boost', async () => {
    await redis.set(keys.boostActive('45'), String(NOW + 60_000), 'PX', 60_000);
    expect(await runningBoost(redis, keys, '45', NOW)).toEqual({ endsMs: NOW + 60_000, kind: 'boost' });
    expect(await readQuotaUse(redis, keys, '45', NOW)).toMatchObject({ boostEndsMs: NOW + 60_000, boostKind: 'boost' });
    // Nothing running: neither.
    expect(await readQuotaUse(redis, keys, '46', NOW)).toMatchObject({ boostEndsMs: null, boostKind: null });
  });
});
