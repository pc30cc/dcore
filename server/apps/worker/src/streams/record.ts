import { utcDay } from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { ConsumerLog } from './consumer.js';

/**
 * A write-behind consumer's record (`ops:wb:<stream>`, a kv-core hash, no
 * TTL), which the alert checks read:
 *
 * - `deliveries`: the highest delivery count among the stream's oldest
 *   {@link RECORD_PENDING_SAMPLE} pending entries (every consumer's, as
 *   XPENDING lists them), read after each claim pass; 0 with none pending.
 *   An entry that keeps failing stays the oldest pending one, so it is
 *   always among them.
 * - `shortfall:<YYYYMMDD>`: rows missing from a fresh batch's insert,
 *   counted per UTC day (HINCRBY); a count drops the fields older than
 *   {@link RECORD_SHORTFALL_DAYS} days.
 * - `flushedAt`: the last time a batch was written (epoch ms), at most once
 *   a second per consumer.
 *
 * Counts and times only. Every write is best effort: a failure is logged
 * and the stream carries on.
 */

export const RECORD_PENDING_SAMPLE = 100;
export const RECORD_SHORTFALL_DAYS = 7;
export const RECORD_FLUSH_EVERY_MS = 1_000;
const DAY_MS = 86_400_000;

export interface ConsumerRecord {
  /** Entries were written now. */
  flushed(): Promise<void>;
  /** After a claim pass: the highest delivery count still pending. */
  deliveries(): Promise<void>;
  /** A fresh batch inserted `rows` fewer rows than it carried. */
  shortfall(rows: number): Promise<void>;
}

const none: ConsumerRecord = {
  flushed: async () => undefined,
  deliveries: async () => undefined,
  shortfall: async () => undefined,
};

export function consumerRecord(options: {
  redis: Redis;
  key: string | undefined;
  stream: string;
  group: string;
  log: ConsumerLog;
  now?: () => number;
}): ConsumerRecord {
  const { redis, key, stream, group, log, now = Date.now } = options;
  if (!key) return none;
  let lastFlushWrite = 0;
  const warn = (error: unknown, what: string) => log.warn({ err: error, stream, what }, 'write-behind record not written');
  return {
    async flushed() {
      const at = now();
      if (at - lastFlushWrite < RECORD_FLUSH_EVERY_MS) return;
      lastFlushWrite = at;
      await redis.hset(key, 'flushedAt', String(at)).catch((error: unknown) => warn(error, 'flushedAt'));
    },
    async deliveries() {
      try {
        const rows = (await redis.xpending(stream, group, '-', '+', RECORD_PENDING_SAMPLE)) as [string, string, number, number][];
        const highest = rows.reduce((max, row) => Math.max(max, Number(row[3]) || 0), 0);
        await redis.hset(key, 'deliveries', String(highest));
      } catch (error) {
        warn(error, 'deliveries');
      }
    },
    async shortfall(rows: number) {
      if (!(rows > 0)) return;
      const at = now();
      try {
        await redis.hincrby(key, `shortfall:${utcDay(at)}`, rows);
        const oldest = utcDay(at - RECORD_SHORTFALL_DAYS * DAY_MS);
        const stale = (await redis.hkeys(key)).filter((field) => field.startsWith('shortfall:') && field.slice('shortfall:'.length) < oldest);
        if (stale.length > 0) await redis.hdel(key, ...stale);
      } catch (error) {
        warn(error, 'shortfall');
      }
    },
  };
}
