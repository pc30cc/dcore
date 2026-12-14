import { endExpiredTravel } from '@app/db';
import { bumpVersion, markProfilesChanged } from '@app/shared/server';
import { takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';

/**
 * `travel-expire` (queue `maint`, every few minutes): stays elsewhere that
 * have ended are cleared, in chunks, so the discovery rows go back home
 * (the location row's trigger). For each person cleared, the own-account
 * view is rebuilt on its next read, prepared decks holding the card build it
 * again (the city and "travelling" change), and the person's own prepared
 * deck is dropped, so the next page is built around home. Until a stay is
 * cleared, `/v1/me` and the cards already ignore it; only the deck's
 * candidate search still uses the travel cell, for at most one period.
 */

export const TRAVEL_EXPIRE_EVERY_MS = 5 * 60_000;
export const TRAVEL_EXPIRE_CHUNK = 500;
/** A run stops after this many chunks; the next run takes the rest. */
const MAX_CHUNKS = 20;

export interface TravelExpireResult {
  leased: boolean;
  ended: number;
}

export async function travelExpireJob(context: JobContext): Promise<TravelExpireResult> {
  const { services, redis, log } = context;
  if (!(await takeLease(redis, services.keys.jobLease('maint-travel-expire'), 4 * 60_000, context.config.workerId))) return { leased: false, ended: 0 };
  let ended = 0;
  for (let chunk = 0; chunk < MAX_CHUNKS; chunk += 1) {
    const users = await endExpiredTravel(services.pg, TRAVEL_EXPIRE_CHUNK);
    if (users.length === 0) break;
    ended += users.length;
    for (const userId of users) {
      await bumpVersion(redis, services.keys.meVersion(userId)).catch((error: unknown) =>
        log.error({ err: error }, 'travel-expire: own-account version not bumped; the cached view is stale until it expires'),
      );
    }
    await markProfilesChanged(redis, services.keys, users).catch((error: unknown) =>
      log.warn({ err: error }, 'travel-expire: card changes not noted; prepared decks may show the old city until their next refill'),
    );
    const decks = users.flatMap((userId) => [services.keys.raw('deck', userId), services.keys.raw('deckm', userId)]);
    await services.cache.del(...decks).catch((error: unknown) => log.warn({ err: error }, 'travel-expire: deck queues not cleared'));
    if (users.length < TRAVEL_EXPIRE_CHUNK) break;
  }
  if (ended > 0) log.info({ ended }, 'travel-expire: stays ended');
  return { leased: true, ended };
}
