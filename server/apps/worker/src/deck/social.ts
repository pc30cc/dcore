import { profileCards, socialCandidates, socialViewer } from '@app/db';
import { socialListKey } from '@app/shared';
import { cellCentre, cellResolution, hexToCellId, loadCards } from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { deckArea } from './search.js';
import { deckSettingsOf } from './settings.js';

/**
 * A social list (queue `deck`, job `social`), asked for by
 * `GET /v1/social/people` while the viewer has no list of that key:
 *
 * 1. One read of the viewer (`socialViewer`): the effective cell, the test
 *    flag and the mode.
 * 2. One statement: `social_candidates()` (migration 0051), the visibility
 *    rule both ways inside it. Without a cell, the people within the
 *    settings' `list_radius_km` of the viewer, nearest first (those hiding
 *    their distance last); with one, the people on the map in that cell
 *    (r3, r5 or r7), most recently active first.
 * 3. The cards (cached ones from one MGET, the rest built in one statement),
 *    then the list (`soc:<uid>:<key>`, kv-cache) for {@link SOCIAL_LIST_TTL_SECONDS}.
 *
 * Distances are between cell centres (the database's `geo` is the centre of
 * the r7 cell), left out for people who hide theirs. Statements: 1 + 1 + 1
 * when cards are missing. Nothing is locked: two builds write the same thing.
 */

export interface SocialListData {
  userId: string;
  /** The cell asked for (h3-js hex, r3, r5 or r7); absent: nearby. */
  cell?: string | undefined;
  purpose?: number | undefined;
}

export type SocialListResult =
  | { outcome: 'disabled' }
  | { outcome: 'not_eligible'; reason: 'no_account' | 'mode_off' }
  | { outcome: 'built'; listed: number; pool: number; cardsBuilt: number };

/** Entries a list keeps. */
export const SOCIAL_LIST_SIZE = 60;
/** Candidates read per build (some have no card any more). */
const POOL_ROWS = 80;
export const SOCIAL_LIST_TTL_SECONDS = 600;
/** A list entry's flag: the person waved at the viewer (the API's `SOCIAL_LIST_WAVED`). */
export const SOCIAL_LIST_WAVED = 1;
/** social_discovery.flags: the person hides their distance. */
const HIDES_DISTANCE = 4;

/** The stored list: built at (ms) and its entries `[id, card version, km or null, purposes, flags, line or null]`. */
export interface SocialList {
  b: number;
  e: [string, number, number | null, number, number, string | null][];
}

export async function buildSocialList(context: JobContext, data: SocialListData, options: { now?: number } = {}): Promise<SocialListResult> {
  const { services, redis, log } = context;
  const { cache, keys, pg } = services;
  const settings = await deckSettingsOf(services, redis, log).get();
  if (!settings.social.enabled) return { outcome: 'disabled' };
  const now = options.now ?? Date.now();
  const listKey = keys.socialList(data.userId, socialListKey(data.cell, data.purpose));

  const viewer = await socialViewer(pg, data.userId);
  if (!viewer) return { outcome: 'not_eligible', reason: 'no_account' };
  if (!viewer.on) return { outcome: 'not_eligible', reason: 'mode_off' };

  const write = async (list: SocialList) => {
    await cache.set(listKey, JSON.stringify(list), 'EX', SOCIAL_LIST_TTL_SECONDS);
  };

  let search: Parameters<typeof socialCandidates>[1];
  const purpose = data.purpose ?? null;
  if (data.cell === undefined) {
    // No place yet: an empty list, not a build asked for again and again.
    if (viewer.cell === null) {
      await write({ b: now, e: [] });
      return { outcome: 'built', listed: 0, pool: 0, cardsBuilt: 0 };
    }
    const area = deckArea(viewer.cell, settings.social.list_radius_km, false);
    search = {
      viewerId: data.userId,
      near: true,
      res: area.res as 3 | 5,
      cells: area.cells,
      center: area.center,
      radiusM: area.radiusM,
      purpose,
      limit: POOL_ROWS,
    };
  } else {
    const cell = hexToCellId(data.cell);
    const res = cellResolution(cell);
    if (res !== 3 && res !== 5 && res !== 7) throw new Error(`social: a list of a resolution-${res} cell`);
    search = {
      viewerId: data.userId,
      near: false,
      res,
      cells: [cell],
      center: viewer.cell === null ? null : cellCentre(viewer.cell),
      radiusM: null,
      purpose,
      limit: POOL_ROWS,
    };
  }
  const rows = await socialCandidates(pg, search);

  const catalogue = (await redis.get(keys.catalogueVersion())) ?? '0';
  const loaded = await loadCards(
    cache,
    keys,
    rows.map((r) => ({ userId: r.userId, version: r.profileVer })),
    catalogue,
    (ids) => profileCards(pg, ids),
    (error) => log.warn({ err: error }, 'social: cards not cached'),
  );
  const entries: SocialList['e'] = [];
  for (const row of rows) {
    const card = loaded.cards.get(row.userId);
    if (!card) continue;
    const km = row.distanceM === null || (row.flags & HIDES_DISTANCE) !== 0 ? null : row.distanceM / 1_000;
    entries.push([row.userId, card.v, km, row.purposes, row.waved ? SOCIAL_LIST_WAVED : 0, row.line]);
    if (entries.length >= SOCIAL_LIST_SIZE) break;
  }
  await write({ b: now, e: entries });
  log.info({ near: data.cell === undefined, listed: entries.length, pool: rows.length, built: loaded.built }, 'social list built');
  return { outcome: 'built', listed: entries.length, pool: rows.length, cardsBuilt: loaded.built };
}
