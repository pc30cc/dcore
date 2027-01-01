import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * What somebody sends before the team has looked at their photos: kept, and
 * told to the other person once they are shown (the `shown` job of the
 * account queue). Only the telling waits here; the like and the letter are
 * in the database, and every list leaves the sender out by itself
 * (`waits_unseen`). Lost, nothing is told and nothing else changes.
 */

/** Longer than any like counts. */
const HELD_TTL_SECONDS = 90 * 86_400;

export interface HeldNews {
  /** The people they liked. */
  liked: string[];
  /** Their letters. */
  requests: string[];
}

export async function holdLikes(redis: Redis, keys: KeyBuilder, likes: readonly { actorId: string; targetId: string }[]): Promise<void> {
  if (likes.length === 0) return;
  const pipeline = redis.pipeline();
  for (const { actorId, targetId } of likes) {
    pipeline.sadd(keys.likesHeld(targetId), actorId).expire(keys.likesHeld(targetId), HELD_TTL_SECONDS);
    pipeline.sadd(keys.heldNews(actorId), `l:${targetId}`).expire(keys.heldNews(actorId), HELD_TTL_SECONDS);
  }
  for (const [error] of (await pipeline.exec()) ?? []) if (error) throw error;
}

export async function holdRequest(redis: Redis, keys: KeyBuilder, fromId: string, requestId: string): Promise<void> {
  await redis.pipeline().sadd(keys.heldNews(fromId), `r:${requestId}`).expire(keys.heldNews(fromId), HELD_TTL_SECONDS).exec();
}

/** What waits to be told of `userId`; its likes count for the people liked from now on. */
export async function releaseHeld(redis: Redis, keys: KeyBuilder, userId: string): Promise<HeldNews> {
  const members = await redis.smembers(keys.heldNews(userId));
  const of = (kind: string) => members.filter((m) => m.startsWith(kind)).map((m) => m.slice(kind.length));
  const news = { liked: of('l:'), requests: of('r:') };
  if (news.liked.length > 0) {
    const pipeline = redis.pipeline();
    for (const targetId of news.liked) pipeline.srem(keys.likesHeld(targetId), userId);
    for (const [error] of (await pipeline.exec()) ?? []) if (error) throw error;
  }
  return news;
}

/** Everything of {@link releaseHeld} is queued: forgotten (a job that ran again before this queues the same pushes under the same names). */
export async function forgetHeld(redis: Redis, keys: KeyBuilder, userId: string, news: HeldNews): Promise<void> {
  const members = [...news.liked.map((id) => `l:${id}`), ...news.requests.map((id) => `r:${id}`)];
  if (members.length > 0) await redis.srem(keys.heldNews(userId), ...members);
}
