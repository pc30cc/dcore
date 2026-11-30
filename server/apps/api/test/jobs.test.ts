import { Queue, Worker } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { BullJobProducer } from '../src/services/jobs.js';
import { TEST_REDIS_URL } from './support.js';

/**
 * Arming a fixed-id job on BullMQ (redis-server): added when none is kept,
 * a delayed one made to run now for "now" and left waiting otherwise, and
 * one the queue kept as failed replaced rather than silently kept.
 */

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
});
