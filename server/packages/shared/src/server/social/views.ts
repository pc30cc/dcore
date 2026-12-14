import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * Profile views, kept in Valkey (kv-core): `pv:<uid>` holds who opened the
 * profile of `uid` (a profile opened from a list, or a deck card opened
 * before the swipe), with the last view in ms. Nothing goes to PostgreSQL;
 * the visibility rule is applied when the list is read.
 */

/** How long a view is listed. */
export const PROFILE_VIEWS_TTL_SECONDS = 30 * 86_400;

/** The most viewers a person's list keeps (the latest). */
export const PROFILE_VIEWS_CAP = 300;

/** `viewerId` opened the profiles of `viewedIds` at `now`. One round trip. */
export async function recordViews(redis: Redis, keys: KeyBuilder, viewerId: string, viewedIds: readonly string[], now: number = Date.now()): Promise<void> {
  const viewed = [...new Set(viewedIds)].filter((id) => id !== viewerId);
  if (viewed.length === 0) return;
  const pipeline = redis.pipeline();
  for (const id of viewed) {
    const key = keys.profileViews(id);
    pipeline.zadd(key, Math.floor(now), viewerId).zremrangebyrank(key, 0, -(PROFILE_VIEWS_CAP + 1)).expire(key, PROFILE_VIEWS_TTL_SECONDS);
  }
  const replies = (await pipeline.exec()) ?? [];
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

export interface ProfileViewer {
  id: string;
  /** The last view, in ms. */
  at: number;
}

/** Who viewed `userId` within the window, the latest view first (then by id, newest first). One round trip. */
export async function readViewers(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<ProfileViewer[]> {
  const reply = await redis.zrevrangebyscore(keys.profileViews(userId), '+inf', Math.floor(now - PROFILE_VIEWS_TTL_SECONDS * 1000), 'WITHSCORES');
  const out: ProfileViewer[] = [];
  for (let i = 0; i + 1 < reply.length; i += 2) out.push({ id: reply[i]!, at: Number(reply[i + 1]) });
  return out.sort((a, b) => b.at - a.at || (BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0));
}

/** Forgets that `a` and `b` viewed each other (a block). */
export async function forgetViews(redis: Redis, keys: KeyBuilder, a: string, b: string): Promise<void> {
  await redis.pipeline().zrem(keys.profileViews(a), b).zrem(keys.profileViews(b), a).exec();
}
