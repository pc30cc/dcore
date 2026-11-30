import { Queue, Worker } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { BullJobProducer, MemoryJobProducer } from '../src/services/jobs.js';
import { TEST_REDIS_URL } from './support.js';

/**
 * Arming a fixed-id job on BullMQ (redis-server): added when none is kept,
 * a delayed one made to run now for "now", moved earlier when asked for a
 * shorter delay than it has left and never later, one waiting or running
 * left as it is, and one the queue kept as failed replaced rather than
 * silently kept. The in-memory producer the route tests use does the same.
 */

const MINUTE = 60_000;

describe('arming a fixed-id job (in memory)', () => {
  it('moves a delayed job earlier for a shorter delay, never later, and promotes it for now', async () => {
    let now = 1_000_000;
    const jobs = new MemoryJobProducer(() => now);
    const arm = (delayMs: number) => jobs.arm('maint', 'fields-resync', 'fields-resync', {}, { delayMs, attempts: 3, transient: true });
    // Delayed for the card version gate (ten minutes).
    expect(await arm(10 * MINUTE)).toBe('added');
    // A save that needs a run in two minutes: moved to then.
    expect(await arm(2 * MINUTE)).toBe('advanced');
    expect(jobs.dueAt('maint', 'fields-resync')).toBe(now + 2 * MINUTE);
    // Longer, the same, or less than a second sooner: kept.
    expect(await arm(5 * MINUTE)).toBe('waiting');
    now += 30_000;
    expect(await arm(2 * MINUTE)).toBe('waiting');
    expect(jobs.dueAt('maint', 'fields-resync')).toBe(1_000_000 + 2 * MINUTE);
    expect(await arm(MINUTE)).toBe('advanced');
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', MINUTE]]);
    // "Now", then a later arm: waiting, kept as it is.
    expect(await arm(0)).toBe('promoted');
    expect(await arm(2 * MINUTE)).toBe('waiting');
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 0]]);
  });
});

describe.skipIf(!TEST_REDIS_URL)('arming a fixed-id job (redis-server)', () => {
  it('adds, promotes for now, keeps a waiting one, and replaces a failed one', async () => {
    const { Redis } = await import('ioredis');
    const prefix = `t${Math.random().toString(36).slice(2, 8)}:`;
    const redis = new Redis(TEST_REDIS_URL ?? '', { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    await new Promise((resolve) => redis.once('ready', resolve));
    const producer = new BullJobProducer({ redis, keyPrefix: prefix });
    const queue = new Queue('maint', { connection: redis, prefix: `${prefix}bull` });
    const options = { attempts: 1, transient: true } as const;
    try {
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 120_000 })).toBe('added');
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('delayed');
      // A second save meanwhile: the job keeps its time.
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 120_000 })).toBe('waiting');
      expect(await queue.getDelayedCount()).toBe(1);
      // "Now": the delayed job runs at once.
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 0 })).toBe('promoted');
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('waiting');
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 0 })).toBe('waiting');

      // Running: left as it is, whatever is asked.
      let finish: () => void = () => undefined;
      const running = new Promise<void>((resolve) => (finish = resolve));
      const busy = redis.duplicate({ maxRetriesPerRequest: null, enableOfflineQueue: true });
      const holder = new Worker('maint', () => running, { connection: busy, prefix: `${prefix}bull` });
      try {
        await expect.poll(async () => (await queue.getJob('fields-resync'))?.getState(), { timeout: 15_000 }).toBe('active');
        expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 120_000 })).toBe('waiting');
        expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('active');
      } finally {
        finish();
        await holder.close();
        await busy.quit();
      }
      // Done and gone (removed on completion): armed again for the failure below.
      await expect.poll(async () => queue.getJob('fields-resync'), { timeout: 15_000 }).toBeUndefined();
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 0 })).toBe('added');

      // It fails its attempts and is kept as failed under its id.
      const connection = redis.duplicate({ maxRetriesPerRequest: null, enableOfflineQueue: true });
      const worker = new Worker('maint', () => Promise.reject(new Error('statement timeout')), { connection, prefix: `${prefix}bull` });
      try {
        await expect.poll(async () => (await queue.getJob('fields-resync'))?.getState(), { timeout: 15_000 }).toBe('failed');
      } finally {
        await worker.close();
        await connection.quit();
      }
      // A plain add is swallowed by the kept id; arming replaces it.
      await producer.add('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 0 });
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('failed');
      expect(await producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs: 0 })).toBe('added');
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('waiting');
    } finally {
      await queue.close();
      await producer.close();
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    }
  }, 60_000);

  it('moves a delayed job earlier when asked for a shorter delay than it has left, and never later', async () => {
    const { Redis } = await import('ioredis');
    const prefix = `t${Math.random().toString(36).slice(2, 8)}:`;
    const redis = new Redis(TEST_REDIS_URL ?? '', { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    await new Promise((resolve) => redis.once('ready', resolve));
    const producer = new BullJobProducer({ redis, keyPrefix: prefix });
    const queue = new Queue('maint', { connection: redis, prefix: `${prefix}bull` });
    const options = { attempts: 3, backoffMs: 60_000, transient: true } as const;
    const arm = (delayMs: number) => producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs });
    /** When the delayed job runs (ms), from BullMQ's delayed set. */
    const dueAt = async () => {
      const score = await redis.zscore(queue.toKey('delayed'), 'fields-resync');
      return score === null ? null : Math.floor(Number(score) / 0x1000);
    };
    try {
      // Delayed for the card version gate, as the worker leaves it.
      const t0 = Date.now();
      expect(await arm(10 * MINUTE)).toBe('added');
      const gate = (await dueAt())!;
      expect(gate).toBeGreaterThanOrEqual(t0 + 10 * MINUTE);
      // A save that needs a run within two minutes (a field made sensitive): moved to then, still delayed.
      const t1 = Date.now();
      expect(await arm(2 * MINUTE)).toBe('advanced');
      const advanced = (await dueAt())!;
      expect(advanced).toBeGreaterThanOrEqual(t1 + 2 * MINUTE);
      expect(advanced).toBeLessThanOrEqual(Date.now() + 2 * MINUTE);
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('delayed');
      // A longer delay, or the same one again: its time is kept.
      expect(await arm(10 * MINUTE)).toBe('waiting');
      expect(await arm(2 * MINUTE)).toBe('waiting');
      expect(await dueAt()).toBe(advanced);
      expect(await queue.getDelayedCount()).toBe(1);
      // Its options (attempts, backoff, removal) are the ones it was added with.
      const job = (await queue.getJob('fields-resync'))!;
      expect(job.opts).toMatchObject({ attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: true });
      // Shorter again: earlier again; "now" promotes it.
      expect(await arm(MINUTE)).toBe('advanced');
      expect((await dueAt())!).toBeLessThan(advanced);
      expect(await arm(0)).toBe('promoted');
      expect(await dueAt()).toBeNull();
      expect(await (await queue.getJob('fields-resync'))?.getState()).toBe('waiting');
    } finally {
      await queue.close();
      await producer.close();
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    }
  }, 60_000);

  it('runs a moved job at its new time on an idle worker, and two arms at once keep the earlier time', async () => {
    const { Redis } = await import('ioredis');
    const prefix = `t${Math.random().toString(36).slice(2, 8)}:`;
    const redis = new Redis(TEST_REDIS_URL ?? '', { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    await new Promise((resolve) => redis.once('ready', resolve));
    const producer = new BullJobProducer({ redis, keyPrefix: prefix });
    const queue = new Queue('maint', { connection: redis, prefix: `${prefix}bull` });
    const options = { attempts: 3, transient: true } as const;
    const arm = (delayMs: number) => producer.arm('maint', 'fields-resync', 'fields-resync', {}, { ...options, delayMs });
    const dueAt = async () => {
      const score = await redis.zscore(queue.toKey('delayed'), 'fields-resync');
      return score === null ? null : Math.floor(Number(score) / 0x1000);
    };
    const connection = redis.duplicate({ maxRetriesPerRequest: null, enableOfflineQueue: true });
    const ran: number[] = [];
    let worker: Worker | null = null;
    try {
      // Twenty minutes out; a gate arm (ten minutes) and a purge arm (two) at the same moment: two minutes, whatever lands last.
      expect(await arm(20 * MINUTE)).toBe('added');
      const t0 = Date.now();
      await Promise.all([arm(10 * MINUTE), arm(2 * MINUTE)]);
      const due = (await dueAt())!;
      expect(due).toBeGreaterThanOrEqual(t0 + 2 * MINUTE);
      expect(due).toBeLessThanOrEqual(Date.now() + 2 * MINUTE);
      // A worker waiting for that time is woken for a move to 1.5 s from now and runs the job then, not at its old time.
      worker = new Worker('maint', async () => void ran.push(Date.now()), { connection, prefix: `${prefix}bull` });
      await worker.waitUntilReady();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const moved = Date.now();
      expect(await arm(1_500)).toBe('advanced');
      await expect.poll(() => ran.length, { timeout: 10_000, interval: 50 }).toBe(1);
      expect(ran[0]!).toBeGreaterThanOrEqual(moved + 1_400);
      expect(ran[0]!).toBeLessThan(moved + 6_000);
    } finally {
      await worker?.close();
      await connection.quit();
      await queue.close();
      await producer.close();
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    }
  }, 60_000);
});
