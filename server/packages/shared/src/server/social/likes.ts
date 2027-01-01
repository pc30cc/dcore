import type { Redis } from 'ioredis';
import { likeWeek, likeWeeks, type KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';

/**
 * Likes received, kept in Valkey (kv-core) so that mutual-like detection and
 * "who liked me" cost no statement:
 *
 * - `lkin:<uid>:<w>`: the people who liked `uid` in week `w` and are still
 *   unanswered (a set of raw ids), five weekly buckets (`w-4 … w`), each
 *   capped at `likes.bucket_cap`; at the cap `lkin:<uid>:<w>:full` is set and
 *   nothing more is added, so a popular person's mutual likes are looked up in
 *   PostgreSQL instead (`check`).
 * - `lkin:<uid>:<w>:s`: the super likers among them (not capped).
 * - `lk:ready`: present while the buckets are complete. After a loss it is
 *   absent until the worker rebuilt them from `likes`; meanwhile every like is
 *   a `check`.
 *
 * The like itself goes to the write-behind stream `wb:like` (one multi-row
 * INSERT per batch in the worker). A match goes to `wb:match` inside the same
 * script, with the ids the caller minted, before the caller's INSERT.
 */

/** A bucket lives this long after its first like (five weekly buckets, plus a margin). */
export const LIKE_BUCKET_TTL_SECONDS = 36 * 86_400;

/**
 * How long `lkm:<lo>:<hi>` says that a pair matched. Matched people leave
 * each other's buckets, so without it a like sent again after the match (an
 * app resending a like whose answer it lost, or a card it showed before the
 * match) would count as a new pending like and tell the other person about
 * it. A week outlives every resend and every card a client keeps.
 */
export const MATCHED_PAIR_TTL_SECONDS = 7 * 86_400;

export type LikeScriptOutcome = 'match' | 'duplicate' | 'check' | 'liked';

export interface LikeScriptInput {
  actorId: string;
  targetId: string;
  likeId: string;
  /** 1 like, 2 super like. */
  kind: 1 | 2;
  /** 0 the profile, 1 a photo, 2 a prompt. */
  itemKind: 0 | 1 | 2;
  itemRef?: string | undefined;
  comment?: string | undefined;
  /** Minted before the call: used only when the script answers `match`. */
  matchId: string;
  noteIds: readonly [string, string];
  /** The like row is already in PostgreSQL (a super like paid from the wallet). */
  prepaid: boolean;
  /** `likes.bucket_cap`. */
  bucketCap: number;
  now?: number | undefined;
}

const likeScript = luaScript(new URL('./like.lua', import.meta.url), 'like', 35);
const passScript = luaScript(new URL('./pass.lua', import.meta.url), 'pass', 12);
const countScript = luaScript(new URL('./likeCount.lua', import.meta.url), 'like-count', 15);

/** The 35 keys of the like script, in its order. */
export function likeScriptKeys(keys: KeyBuilder, actorId: string, targetId: string, now: number): string[] {
  const weeks = likeWeeks(now);
  const current = likeWeek(now);
  return [
    ...weeks.map((w) => keys.likesIn(actorId, w)),
    ...weeks.map((w) => keys.likesIn(targetId, w)),
    keys.stream('like'),
    keys.stream('match'),
    keys.likesInFull(targetId, current),
    ...weeks.map((w) => keys.likesInFull(actorId, w)),
    ...weeks.map((w) => keys.likesInSuper(actorId, w)),
    keys.likesInSuper(targetId, current),
    keys.likesReady(),
    keys.likesMatched(actorId, targetId),
    ...weeks.map((w) => keys.likesInSuper(targetId, w)),
    keys.likesBlocked(actorId, targetId),
    keys.likesPassed(actorId),
    keys.likesPassed(targetId),
    keys.quickPasses(actorId),
  ];
}

/** Runs the like script (one round trip). */
export async function runLikeScript(redis: Redis, keys: KeyBuilder, input: LikeScriptInput): Promise<LikeScriptOutcome> {
  if (input.actorId === input.targetId) throw new RangeError('a like needs two people');
  if (!Number.isInteger(input.bucketCap) || input.bucketCap < 1) throw new RangeError('bucketCap must be a positive integer');
  const now = input.now ?? Date.now();
  const reply = await runScript(redis, likeScript, likeScriptKeys(keys, input.actorId, input.targetId, now), [
    input.targetId,
    input.actorId,
    input.likeId,
    input.kind,
    input.itemKind,
    input.itemRef ?? '',
    input.comment ?? '',
    LIKE_BUCKET_TTL_SECONDS,
    input.bucketCap,
    input.matchId,
    input.noteIds[0],
    input.noteIds[1],
    input.prepaid ? '1' : '0',
    MATCHED_PAIR_TTL_SECONDS,
    Math.floor(now - SECOND_LOOK_TTL_SECONDS * 1000),
  ]);
  const outcome = String(reply);
  if (outcome !== 'match' && outcome !== 'duplicate' && outcome !== 'check' && outcome !== 'liked') {
    throw new TypeError(`like script answered ${outcome.slice(0, 20)}`);
  }
  return outcome;
}

/**
 * Whether `actorId` is among the pending likers of `targetId`: in a bucket,
 * or among the super likers (a super like to a bucket at its cap is kept
 * only there). A read: no change.
 */
export async function isLikePending(redis: Redis, keys: KeyBuilder, actorId: string, targetId: string, now: number = Date.now()): Promise<boolean> {
  const pipeline = redis.pipeline();
  for (const w of likeWeeks(now)) pipeline.sismember(keys.likesIn(targetId, w), actorId).sismember(keys.likesInSuper(targetId, w), actorId);
  const replies = (await pipeline.exec()) ?? [];
  return replies.some(([error, value]) => {
    if (error) throw error;
    return Number(value) === 1;
  });
}

/**
 * Whether a like of `targetId` by `actorId` would change nothing: it is still
 * pending, or the two have matched (the like script answers `duplicate`).
 * Read before anything is charged for a like. One round trip.
 */
export async function isLikeAnswered(redis: Redis, keys: KeyBuilder, actorId: string, targetId: string, now: number = Date.now()): Promise<boolean> {
  const [matched, pending] = await Promise.all([redis.exists(keys.likesMatched(actorId, targetId)), isLikePending(redis, keys, actorId, targetId, now)]);
  return matched === 1 || pending;
}

/**
 * Removes `likerIds` from the pending likers of `userId` (a pass on someone
 * who liked them, a block, a match made another way). One round trip.
 */
export async function dropPendingLikers(redis: Redis, keys: KeyBuilder, userId: string, likerIds: readonly string[], now: number = Date.now()): Promise<void> {
  if (likerIds.length === 0) return;
  const pipeline = redis.pipeline();
  for (const w of likeWeeks(now)) {
    pipeline.srem(keys.likesIn(userId, w), ...likerIds);
    pipeline.srem(keys.likesInSuper(userId, w), ...likerIds);
  }
  const replies = (await pipeline.exec()) ?? [];
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

/** How long Second Look keeps a liker after the pass: the likes window's 30 days. */
export const SECOND_LOOK_TTL_SECONDS = 30 * 86_400;

/** The most likers Second Look keeps (the newest passes). */
export const SECOND_LOOK_CAP = 200;

/** How long a quick pass is kept (`qp:<uid>`). */
export const QUICK_PASSES_TTL_SECONDS = 7 * 86_400;

/** The most quick passes a person's list keeps (the newest). */
export const QUICK_PASSES_CAP = 100;

/**
 * Passes of `userId` on `passedIds`: those who were pending likers leave the
 * buckets and are kept for Second Look (`lk2:<uid>`); the others leave
 * Second Look (a second no is final). A pass in `quickIds` on someone who was
 * neither is kept among the quick passes (`qp:<uid>`); every other pass
 * removes the person from them. One round trip; answers how many were kept
 * for Second Look.
 */
export async function passLikers(
  redis: Redis,
  keys: KeyBuilder,
  userId: string,
  passedIds: readonly string[],
  now: number = Date.now(),
  quickIds: ReadonlySet<string> = new Set(),
): Promise<number> {
  if (passedIds.length === 0) return 0;
  const weeks = likeWeeks(now);
  const reply = await runScript(
    redis,
    passScript,
    [...weeks.map((w) => keys.likesIn(userId, w)), ...weeks.map((w) => keys.likesInSuper(userId, w)), keys.likesPassed(userId), keys.quickPasses(userId)],
    [
      Math.floor(now),
      SECOND_LOOK_TTL_SECONDS,
      SECOND_LOOK_CAP,
      QUICK_PASSES_TTL_SECONDS,
      QUICK_PASSES_CAP,
      ...passedIds.flatMap((id) => [id, quickIds.has(id) ? '1' : '0']),
    ],
  );
  return Number(reply);
}

export interface PassedLiker {
  id: string;
  /** When the pass was, in ms. */
  at: number;
}

/** Second Look: the likers `userId` passed and may still match, newest pass first, within the keep window. One round trip. */
export async function readPassedLikers(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<PassedLiker[]> {
  const reply = await redis.zrevrangebyscore(keys.likesPassed(userId), '+inf', Math.floor(now - SECOND_LOOK_TTL_SECONDS * 1000), 'WITHSCORES');
  const out: PassedLiker[] = [];
  for (let i = 0; i + 1 < reply.length; i += 2) out.push({ id: reply[i]!, at: Number(reply[i + 1]) });
  return out;
}

/** The quick passes of `userId`, newest first, within the keep window. One round trip. */
export async function readQuickPasses(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<PassedLiker[]> {
  const reply = await redis.zrevrangebyscore(keys.quickPasses(userId), '+inf', Math.floor(now - QUICK_PASSES_TTL_SECONDS * 1000), 'WITHSCORES');
  const out: PassedLiker[] = [];
  for (let i = 0; i + 1 < reply.length; i += 2) out.push({ id: reply[i]!, at: Number(reply[i + 1]) });
  return out;
}

/** The most priority likers a person's list keeps (the newest). */
export const PRIORITY_LIKES_CAP = 500;

/**
 * A like from an actor whose plan has `priority_likes`: the target sees it
 * first (after super likes), in their likes and their deck. The set is only
 * a ranking hint read against the pending likers, so a pass or a match
 * needs no clean-up; it lives as long as the like buckets.
 */
export async function markPriorityLike(redis: Redis, keys: KeyBuilder, actorId: string, targetId: string, now: number = Date.now()): Promise<void> {
  const key = keys.likesPriority(targetId);
  const replies = (await redis.multi().zadd(key, Math.floor(now), actorId).zremrangebyrank(key, 0, -(PRIORITY_LIKES_CAP + 1)).expire(key, LIKE_BUCKET_TTL_SECONDS).exec()) ?? [];
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

/** The priority likers of `userId` within the buckets' lifetime, with when they liked (ms). */
export async function readPriorityLikers(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<Map<string, number>> {
  const reply = await redis.zrangebyscore(keys.likesPriority(userId), Math.floor(now - LIKE_BUCKET_TTL_SECONDS * 1000), '+inf', 'WITHSCORES');
  const out = new Map<string, number>();
  for (let i = 0; i + 1 < reply.length; i += 2) out.set(reply[i]!, Number(reply[i + 1]));
  return out;
}

/** A matched (or blocked) pair is nobody's pending liker any more, nor in Second Look or the quick passes: both directions. */
export async function clearPairLikes(redis: Redis, keys: KeyBuilder, a: string, b: string, now: number = Date.now()): Promise<void> {
  const pipeline = redis.pipeline();
  for (const w of likeWeeks(now)) {
    pipeline.srem(keys.likesIn(a, w), b);
    pipeline.srem(keys.likesInSuper(a, w), b);
    pipeline.srem(keys.likesIn(b, w), a);
    pipeline.srem(keys.likesInSuper(b, w), a);
  }
  pipeline.zrem(keys.likesPassed(a), b);
  pipeline.zrem(keys.likesPassed(b), a);
  pipeline.zrem(keys.quickPasses(a), b);
  pipeline.zrem(keys.quickPasses(b), a);
  const replies = (await pipeline.exec()) ?? [];
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

export interface LikeBucket {
  week: number;
  likers: string[];
  superLikers: string[];
  full: boolean;
}

export interface PendingLikes {
  /** Newest week first. */
  buckets: LikeBucket[];
  /** Likers across the buckets (each person once). */
  total: number;
  /** A bucket reached its cap: the total is a lower bound ("N+"). */
  capped: boolean;
  /** `lk:ready` was present: the buckets are complete. */
  ready: boolean;
}

/** Every pending liker of `userId`, in one round trip. */
export async function readPendingLikes(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<PendingLikes> {
  const weeks = likeWeeks(now).reverse();
  const pipeline = redis.pipeline();
  for (const w of weeks) {
    pipeline.smembers(keys.likesIn(userId, w));
    pipeline.smembers(keys.likesInSuper(userId, w));
    pipeline.exists(keys.likesInFull(userId, w));
  }
  pipeline.exists(keys.likesReady());
  const replies = (await pipeline.exec()) ?? [];
  const value = (index: number): unknown => {
    const entry = replies[index];
    if (!entry) throw new Error('pending likes: missing reply');
    if (entry[0]) throw entry[0];
    return entry[1];
  };
  const seen = new Set<string>();
  const buckets: LikeBucket[] = weeks.map((week, i) => {
    const supers = (value(i * 3 + 1) as string[]).filter((id) => !seen.has(id));
    const likers = [...new Set([...(value(i * 3) as string[]), ...supers])].filter((id) => !seen.has(id));
    for (const id of likers) seen.add(id);
    return { week, likers, superLikers: supers, full: Number(value(i * 3 + 2)) === 1 };
  });
  return {
    buckets,
    total: seen.size,
    capped: buckets.some((b) => b.full),
    ready: Number(value(weeks.length * 3)) === 1,
  };
}

/**
 * How many people liked `userId` and wait for an answer (for the `like`
 * event and push), counted in Valkey without reading the members: per week
 * the bucket's size plus the super likers kept apart from it. A liker found
 * in two weeks' buckets (a bucket rebuild after a loss can do that) counts
 * twice; the likes page ({@link readPendingLikes}) counts each person once.
 * `without` are left out: the people who have hidden the person's number,
 * whose likes wait unseen in the buckets. So are the likers whose own photos
 * are not approved yet ({@link holdNews}).
 */
export async function countPendingLikes(
  redis: Redis,
  keys: KeyBuilder,
  userId: string,
  now: number = Date.now(),
  without: readonly string[] = [],
): Promise<{ total: number; capped: boolean }> {
  const held = await redis.smembers(keys.likesHeld(userId));
  const weeks = likeWeeks(now);
  const reply = await runScript(redis, countScript, [
    ...weeks.map((w) => keys.likesIn(userId, w)),
    ...weeks.map((w) => keys.likesInSuper(userId, w)),
    ...weeks.map((w) => keys.likesInFull(userId, w)),
  ], [...new Set([...without, ...held])]);
  if (!Array.isArray(reply) || reply.length !== 2) throw new TypeError('like-count returned an unexpected reply');
  return { total: Number(reply[0]), capped: Number(reply[1]) === 1 };
}
