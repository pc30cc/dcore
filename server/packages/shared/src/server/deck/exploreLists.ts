import type { Redis } from 'ioredis';
import type { ExploreTab } from '../../api/explore.js';
import { utcDay, type KeyBuilder } from '../kv/keys.js';

/**
 * How long Explore's prepared lists serve. A list is answered with for as
 * long as it is kept, so the people are there the moment the app opens; one
 * that is no longer fresh is answered with too, and built again meanwhile.
 */

type ListedKind = Exclude<ExploreTab['kind'], 'visitors'>;

const KEEP_SECONDS = 86_400;

/** From this age a list is built again behind its answer. */
export function exploreFreshSeconds(kind: ListedKind): number {
  return kind === 'online' ? 180 : 600;
}

/** How long a list is kept: a day, but who is online changes by the quarter hour. */
export function exploreKeepSeconds(kind: ListedKind): number {
  return kind === 'online' ? 900 : KEEP_SECONDS;
}

/**
 * Whether a list built at `builtAt` still says something true: today's
 * birthdays are only today's, and none is older than a change of its
 * owner's (`outdatedAt`, {@link dropPrepared}).
 */
export function exploreListServes(kind: ListedKind, builtAt: number, now: number, outdatedAt: number | null): boolean {
  if (outdatedAt !== null && builtAt <= outdatedAt) return false;
  return kind !== 'birthday' || utcDay(builtAt) === utcDay(now);
}

/** The Explore lists of these people no longer fit them (someone was blocked): the next read asks for new ones. */
export async function outdateExploreLists(cache: Redis, keys: KeyBuilder, userIds: readonly string[], now: number = Date.now()): Promise<void> {
  if (userIds.length === 0) return;
  const pipeline = cache.pipeline();
  for (const uid of userIds) pipeline.set(keys.exploreOutdated(uid), now, 'EX', KEEP_SECONDS);
  const failed = (await pipeline.exec())?.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

/** These people want to see others from now on (other preferences, another place): their prepared deck goes, their Explore lists are out of date. */
export async function dropPrepared(cache: Redis, keys: KeyBuilder, userIds: readonly string[], now: number = Date.now()): Promise<void> {
  if (userIds.length === 0) return;
  await cache.del(...userIds.flatMap((uid) => [keys.deckQueue(uid), keys.deckMeta(uid)]));
  await outdateExploreLists(cache, keys, userIds, now);
}
