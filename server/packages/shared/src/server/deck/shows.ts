import type { ChainableCommander, Redis } from 'ioredis';
import { idBucket } from '../growth/flags.js';
import { utcDay, type KeyBuilder } from '../kv/keys.js';

/**
 * Shows of a person on a UTC day: the swipes they received (likes, passes
 * and super likes), kept in kv-cache as `shw:<day>:<bucket>` hashes
 * (uid → count) spread over {@link SHOW_BUCKETS} buckets by the id's hash.
 * Each bucket lives two days from its first write. The swipe route counts
 * them inside the deck pipeline it already sends; the refill reads its
 * candidates' counts with one `HMGET` per bucket touched.
 */

export const SHOW_BUCKETS = 64;

/** How long a day's bucket lives from its first write. */
export const SHOW_COUNTS_TTL_SECONDS = 172_800;

const SHOW_LABEL = 'shw';

/** The bucket of `userId`'s show count. */
export function showBucket(userId: string): number {
  return idBucket(SHOW_LABEL, userId, SHOW_BUCKETS);
}

/** Groups ids by their bucket, in first-seen order. */
export function showBucketsOf(ids: Iterable<string>): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const id of ids) {
    const bucket = showBucket(id);
    const list = out.get(bucket);
    if (list) list.push(id);
    else out.set(bucket, [id]);
  }
  return out;
}

/**
 * Queues one show of each of `ids` on `pipeline`: an `HINCRBY` per id and an
 * `EXPIRE … NX` per bucket touched. Answers how many commands it queued.
 */
export function queueShows(pipeline: ChainableCommander, keys: KeyBuilder, ids: readonly string[], now: number): number {
  const day = utcDay(now);
  let queued = 0;
  for (const [bucket, members] of showBucketsOf(ids)) {
    const key = keys.showCounts(day, bucket);
    for (const id of members) pipeline.hincrby(key, id, 1);
    pipeline.expire(key, SHOW_COUNTS_TTL_SECONDS, 'NX');
    queued += members.length + 1;
  }
  return queued;
}

/** Today's show counts of `ids` (absent ids are 0). One round trip: one pipelined `HMGET` per bucket touched. */
export async function readShowCounts(cache: Redis, keys: KeyBuilder, ids: readonly string[], now: number = Date.now()): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const day = utcDay(now);
  const groups = [...showBucketsOf(ids)];
  const pipeline = cache.pipeline();
  for (const [bucket, members] of groups) pipeline.hmget(keys.showCounts(day, bucket), ...members);
  const replies = (await pipeline.exec()) ?? [];
  for (const [i, [, members]] of groups.entries()) {
    const [error, values] = replies[i] ?? [new Error('show counts not read'), null];
    if (error) throw error;
    const counts = values as (string | null)[];
    for (const [j, id] of members.entries()) {
      const value = counts[j];
      if (value !== null && value !== undefined) out.set(id, Number(value));
    }
  }
  return out;
}
