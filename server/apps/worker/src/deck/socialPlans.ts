import { profileCards, socialPlanCandidates, socialViewer } from '@app/db';
import { socialPlansListKey } from '@app/shared';
import { SOCIAL_PLANS_LIST_TTL_SECONDS, loadCards, type SocialPlansList } from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { deckArea } from './search.js';
import { deckSettingsOf } from './settings.js';

/**
 * A plans list (queue `deck`, job `social` with `plans: true`), asked for by
 * `GET /v1/social/plans` while the viewer has no list of that key:
 *
 * 1. One read of the viewer (`socialViewer`): the effective cell, the test
 *    flag and the mode.
 * 2. One statement: `social_plan_candidates()` (migration 0055), open and
 *    full plans not started within the settings' `list_radius_km` of the
 *    viewer, soonest first, their hosts through the visibility rule and the
 *    membership of social_discovery, no block either way and no ended
 *    conversation between them.
 * 3. The hosts' cards (cached ones from one MGET, the rest built in one
 *    statement), then the list (`soc:<uid>:plans:<purpose|all>`, kv-cache)
 *    for {@link SOCIAL_PLANS_LIST_TTL_SECONDS}.
 *
 * Distances are between cell centres, left out for hosts who hide theirs.
 * Statements: 1 + 1 + 1 when cards are missing.
 */

export interface SocialPlansData {
  userId: string;
  purpose?: number | undefined;
}

export type SocialPlansResult =
  | { outcome: 'disabled' }
  | { outcome: 'not_eligible'; reason: 'no_account' | 'mode_off' }
  | { outcome: 'built'; listed: number; pool: number; cardsBuilt: number };

/** Plans a list keeps. */
export const SOCIAL_PLANS_LIST_SIZE = 100;
/** Candidates read per build (some hosts have no card any more). */
const POOL_ROWS = 120;

export async function buildSocialPlansList(context: JobContext, data: SocialPlansData, options: { now?: number } = {}): Promise<SocialPlansResult> {
  const { services, redis, log } = context;
  const { cache, keys, pg } = services;
  const settings = await deckSettingsOf(services, redis, log).get();
  if (!settings.social.enabled || !settings.social.plans.enabled) return { outcome: 'disabled' };
  const now = options.now ?? Date.now();
  const listKey = keys.socialList(data.userId, socialPlansListKey(data.purpose));

  const viewer = await socialViewer(pg, data.userId);
  if (!viewer) return { outcome: 'not_eligible', reason: 'no_account' };
  if (!viewer.on) return { outcome: 'not_eligible', reason: 'mode_off' };

  const write = async (list: SocialPlansList) => {
    await cache.set(listKey, JSON.stringify(list), 'EX', SOCIAL_PLANS_LIST_TTL_SECONDS);
  };
  // No place yet: an empty list, not a build asked for again and again.
  if (viewer.cell === null) {
    await write({ b: now, e: [] });
    return { outcome: 'built', listed: 0, pool: 0, cardsBuilt: 0 };
  }
  const area = deckArea(viewer.cell, settings.social.list_radius_km, false);
  const rows = await socialPlanCandidates(pg, {
    viewerId: data.userId,
    res: area.res as 3 | 5,
    cells: area.cells,
    center: area.center,
    radiusM: area.radiusM ?? Math.round(settings.social.list_radius_km * 1_000),
    purpose: data.purpose ?? null,
    limit: POOL_ROWS,
  });

  const catalogue = (await redis.get(keys.catalogueVersion())) ?? '0';
  const hosts = new Map(rows.map((r) => [r.hostId, { userId: r.hostId, version: r.hostVer }]));
  const loaded = await loadCards(
    cache,
    keys,
    [...hosts.values()],
    catalogue,
    (ids) => profileCards(pg, ids),
    (error) => log.warn({ err: error }, 'social plans: cards not cached'),
  );
  const entries: SocialPlansList['e'] = [];
  for (const row of rows) {
    const card = loaded.cards.get(row.hostId);
    if (!card) continue;
    // A host who hides their distance (the card's `hd`): neither distance is kept.
    const hides = card.hd === true;
    entries.push({
      i: row.id,
      h: row.hostId,
      v: card.v,
      hk: hides || row.hostDistanceM === null ? null : row.hostDistanceM / 1_000,
      hp: row.hostPurposes,
      hl: row.hostLine,
      p: row.purpose,
      t: row.title,
      n: row.note,
      s: row.startsAtMs,
      c: row.cityId,
      k: hides || row.distanceM === null ? null : row.distanceM / 1_000,
      cap: row.capacity,
      g: row.going,
      st: row.status,
      r: row.myRequest ?? 0,
    });
    if (entries.length >= SOCIAL_PLANS_LIST_SIZE) break;
  }
  await write({ b: now, e: entries });
  log.info({ listed: entries.length, pool: rows.length, built: loaded.built }, 'social plans list built');
  return { outcome: 'built', listed: entries.length, pool: rows.length, cardsBuilt: loaded.built };
}
