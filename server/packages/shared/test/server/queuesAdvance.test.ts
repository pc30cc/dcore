import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVANCE_MIN_MS, advanceDelayed } from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

/**
 * Moving a delayed BullMQ job earlier, on Valkey, against a delayed set laid
 * out as BullMQ keeps it (score: due ms times 4096): it moves only when that
 * brings its run at least a second sooner, never later; a job no longer
 * delayed is left; the move writes what BullMQ's own `changeDelay` writes
 * (the job's delay, the `delayed` event, the workers' marker); and two arms
 * at once leave the earlier time whatever their order. The BullMQ round trip
 * (a real worker runs the moved job) is in the API's jobs test.
 */

const NOW = 1_800_000_000_000;
const ID = 'fields-resync';

describe.skipIf(!hasRedis)('advancing a delayed job (Valkey)', () => {
  let redis: Redis;
  const prefixes: string[] = [];

  beforeAll(() => {
    redis = testRedis();
  });

  afterAll(async () => {
    for (const prefix of prefixes) await dropPrefix(redis, prefix);
    await redis.quit();
  });

  /** A queue with the fixed job delayed until `dueAt` (and, optionally, another job due the same millisecond as `sameAs`). */
  async function queueWith(dueAt: number, sameAs?: number) {
    const prefix = testPrefix();
    prefixes.push(prefix);
    const queue = { toKey: (type: string) => `${prefix}bull:maint:${type}` };
    await redis.hset(queue.toKey(ID), 'name', 'fields-resync', 'delay', String(dueAt - NOW), 'timestamp', String(NOW));
    await redis.zadd(queue.toKey('delayed'), dueAt * 0x1000 + 7, ID);
    if (sameAs !== undefined) {
      await redis.hset(queue.toKey('other'), 'name', 'sessions-cleanup');
      await redis.zadd(queue.toKey('delayed'), sameAs * 0x1000, 'other');
    }
    const due = async () => {
      const score = await redis.zscore(queue.toKey('delayed'), ID);
      return score === null ? null : Math.floor(Number(score) / 0x1000);
    };
    return { queue, due };
  }

  it('moves it to the delay asked when that is sooner, as BullMQ moves it, and never later', async () => {
    const { queue, due } = await queueWith(NOW + 600_000);
    expect(await advanceDelayed(redis, queue, ID, 120_000, NOW)).toBe(true);
    expect(await due()).toBe(NOW + 120_000);
    expect(await redis.hget(queue.toKey(ID), 'delay')).toBe('120000');
    const events = await redis.xrange(queue.toKey('events'), '-', '+');
    expect(events.at(-1)?.[1]).toEqual(['event', 'delayed', 'jobId', ID, 'delay', String(NOW + 120_000)]);
    // The workers' marker names the earliest delayed job's time, so a waiting worker wakes for it.
    expect(Number(await redis.zscore(queue.toKey('marker'), '1'))).toBe(NOW + 120_000);

    // Later, the same, or less than a second sooner: kept, nothing written.
    for (const delay of [600_000, 120_000, 120_000 - ADVANCE_MIN_MS + 1]) {
      expect(await advanceDelayed(redis, queue, ID, delay, NOW)).toBe(false);
      expect(await due()).toBe(NOW + 120_000);
    }
    expect(await redis.xlen(queue.toKey('events'))).toBe(1);
    expect(await advanceDelayed(redis, queue, ID, 120_000 - ADVANCE_MIN_MS, NOW)).toBe(true);
    expect(await due()).toBe(NOW + 120_000 - ADVANCE_MIN_MS);
  });

  it('keeps the order of jobs due the same millisecond', async () => {
    const { queue } = await queueWith(NOW + 600_000, NOW + 120_000);
    expect(await advanceDelayed(redis, queue, ID, 120_000, NOW)).toBe(true);
    expect(await redis.zrange(queue.toKey('delayed'), '0', '-1', 'WITHSCORES')).toEqual(['other', String((NOW + 120_000) * 0x1000), ID, String((NOW + 120_000) * 0x1000 + 1)]);
  });

  it('leaves a job that is no longer delayed, or gone', async () => {
    const running = await queueWith(NOW + 600_000);
    await redis.zrem(running.queue.toKey('delayed'), ID);
    expect(await advanceDelayed(redis, running.queue, ID, 120_000, NOW)).toBe(false);
    expect(await running.due()).toBeNull();
    const gone = await queueWith(NOW + 600_000);
    await redis.del(gone.queue.toKey(ID));
    expect(await advanceDelayed(redis, gone.queue, ID, 120_000, NOW)).toBe(false);
    expect(await gone.due()).toBe(NOW + 600_000);
  });

  it('keeps the earlier time when two arms for different times come at once, in either order', async () => {
    for (const order of [
      [600_000, 120_000],
      [120_000, 600_000],
    ]) {
      // Delayed for twenty minutes; a gate arm (ten minutes) and a purge arm (two) at the same moment.
      const { queue, due } = await queueWith(NOW + 1_200_000);
      const results = await Promise.all(order.map((delay) => advanceDelayed(redis, queue, ID, delay, NOW)));
      expect(await due()).toBe(NOW + 120_000);
      expect(results.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    }
  });
});
