import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * Whether a social list built before still fits its person. The lists
 * (`soc:<uid>:<key>`: people near, people of a cell, plans; kv-cache, ten
 * minutes) are too many to name, one per cell and purpose, so what changed
 * for the person is noted in one mark they are all compared with.
 */

/** Longer than any list built before the mark is kept. */
const OUTDATED_KEEP_SECONDS = 900;

/** Whether a list built at `builtAt` is newer than the person's mark (`soco:<uid>` as it was read; null: none). */
export function socialListServes(builtAt: number, outdated: string | null | undefined): boolean {
  return !outdated || builtAt > Number(outdated);
}

/**
 * The social lists of these people no longer fit them: the next read asks
 * for new ones, and their map counts anew who is on it. One round trip.
 */
export async function outdateSocialLists(cache: Redis, keys: KeyBuilder, userIds: readonly string[], now: number = Date.now()): Promise<void> {
  if (userIds.length === 0) return;
  const pipeline = cache.pipeline();
  for (const uid of userIds) pipeline.set(keys.socialOutdated(uid), now, 'EX', OUTDATED_KEEP_SECONDS).del(keys.socialHome(uid));
  const failed = (await pipeline.exec())?.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}
