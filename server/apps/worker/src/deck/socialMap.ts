import { deleteSocialPlans, endSocialPlans, socialMapCounts, sweepSocialWaves } from '@app/db';
import { SOCIAL_LIMITS } from '@app/shared';
import { cellIdToHex, parentCell, utcDay } from '@app/shared/server';
import { takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';
import { deckSettingsOf } from './settings.js';

/**
 * Social mode's maintenance (queue `maint`, each run under a lease):
 *
 * - `social-map` (every {@link SOCIAL_MAP_EVERY_MS}): one GROUP BY over
 *   `social_discovery` (`socialMapCounts`), written to kv-cache in one
 *   MULTI so a reader never sees half a snapshot: `socmap:idx` (r3 cell →
 *   people on the map), `socmap:<r3>` (r7 → count) and `socmap:<r3>:r5`
 *   (r5 → count), every cell as h3-js writes it, only cells with someone on
 *   the map, kept {@link SOCIAL_MAP_TTL_SECONDS}; `socmap:meta` holds the
 *   totals. The day's member count goes to kv-core (`socd:members:<day>`)
 *   for the panel's stats. The API's map reads only these keys.
 * - `social-sweep` (hourly): waves older than {@link WAVE_KEEP_DAYS} days
 *   deleted, plans open or full 6 h past their start ended (status 4), and
 *   plans deleted with their requests 30 days after their end, each in
 *   chunks of {@link SWEEP_CHUNK}. Every read already treats a plan 6 h past
 *   its start as ended; the sweep only writes it down.
 */

export const SOCIAL_MAP_EVERY_MS = 5 * 60_000;
/** Three periods: a missed run or two leaves the last snapshot readable. */
export const SOCIAL_MAP_TTL_SECONDS = 15 * 60;
const STATS_TTL_SECONDS = 100 * 86_400;
export const WAVE_KEEP_DAYS = 30;
export const SWEEP_CHUNK = 5_000;
/** A sweep stops after this many chunks of each kind; the next run takes the rest. */
const SWEEP_MAX_CHUNKS = 40;

export interface SocialMapResult {
  leased: boolean;
  /** The panel's switch was off: nothing written. */
  skipped?: true;
  members: number;
  onMap: number;
  r3: number;
  r7: number;
}

function add(hash: Map<string, number>, key: string, n: number): void {
  hash.set(key, (hash.get(key) ?? 0) + n);
}

export async function socialMapJob(context: JobContext, now: number = Date.now()): Promise<SocialMapResult> {
  const { services, redis, log } = context;
  const { cache, keys, pg } = services;
  if (!(await takeLease(redis, keys.jobLease('maint-social-map'), 4 * 60_000, context.config.workerId))) {
    return { leased: false, members: 0, onMap: 0, r3: 0, r7: 0 };
  }
  const settings = await deckSettingsOf(services, redis, log).get();
  if (!settings.social.enabled) return { leased: true, skipped: true, members: 0, onMap: 0, r3: 0, r7: 0 };

  const rows = await socialMapCounts(pg);
  const index = new Map<string, number>();
  const r7 = new Map<string, Map<string, number>>();
  const r5 = new Map<string, Map<string, number>>();
  let members = 0;
  let onMap = 0;
  let cells = 0;
  for (const row of rows) {
    members += row.members;
    if (row.onMap === 0) continue;
    onMap += row.onMap;
    cells += 1;
    const r3Hex = cellIdToHex(row.r3);
    add(index, r3Hex, row.onMap);
    if (!r7.has(r3Hex)) r7.set(r3Hex, new Map());
    if (!r5.has(r3Hex)) r5.set(r3Hex, new Map());
    add(r7.get(r3Hex)!, cellIdToHex(row.r7), row.onMap);
    add(r5.get(r3Hex)!, cellIdToHex(parentCell(row.r7, 5)), row.onMap);
  }

  const write = cache.multi();
  for (const [r3Hex, hash] of r7) {
    write.del(keys.socialMapCells(r3Hex)).hset(keys.socialMapCells(r3Hex), Object.fromEntries(hash)).expire(keys.socialMapCells(r3Hex), SOCIAL_MAP_TTL_SECONDS);
  }
  for (const [r3Hex, hash] of r5) {
    write.del(keys.socialMapCells(r3Hex, 5)).hset(keys.socialMapCells(r3Hex, 5), Object.fromEntries(hash)).expire(keys.socialMapCells(r3Hex, 5), SOCIAL_MAP_TTL_SECONDS);
  }
  // The index last within the transaction: it names only the hashes just written.
  write.del(keys.socialMapIndex());
  if (index.size > 0) write.hset(keys.socialMapIndex(), Object.fromEntries(index)).expire(keys.socialMapIndex(), SOCIAL_MAP_TTL_SECONDS);
  write.set(keys.socialMapMeta(), JSON.stringify({ at: now, members, onMap }), 'EX', SOCIAL_MAP_TTL_SECONDS);
  const replies = await write.exec();
  const failed = replies?.find(([error]) => error !== null)?.[0];
  if (!replies || failed) throw failed ?? new Error('social-map: the snapshot transaction was aborted');

  await redis
    .set(keys.socialDay('members', utcDay(now)), String(members), 'EX', STATS_TTL_SECONDS)
    .catch((error: unknown) => log.warn({ err: error }, 'social-map: the day count not kept'));
  log.info({ members, onMap, r3: index.size, r7: cells }, 'social-map: snapshot written');
  return { leased: true, members, onMap, r3: index.size, r7: cells };
}

export interface SocialSweepResult {
  leased: boolean;
  /** Waves deleted. */
  deleted: number;
  /** Chunks walked, every kind counted. */
  chunks: number;
  plansEnded: number;
  plansDeleted: number;
}

export async function socialSweepJob(context: JobContext): Promise<SocialSweepResult> {
  const { services, redis, log } = context;
  if (!(await takeLease(redis, services.keys.jobLease('maint-social-sweep'), 50 * 60_000, context.config.workerId))) {
    return { leased: false, deleted: 0, chunks: 0, plansEnded: 0, plansDeleted: 0 };
  }
  let chunks = 0;
  const walk = async (step: () => Promise<number>): Promise<number> => {
    let total = 0;
    for (let n = 0; n < SWEEP_MAX_CHUNKS; n += 1) {
      const done = await step();
      chunks += 1;
      total += done;
      if (done < SWEEP_CHUNK) break;
    }
    return total;
  };
  const deleted = await walk(() => sweepSocialWaves(services.pg, WAVE_KEEP_DAYS, SWEEP_CHUNK));
  const plansEnded = await walk(() => endSocialPlans(services.pg, SOCIAL_LIMITS.planEndHours, SWEEP_CHUNK));
  const plansDeleted = await walk(() => deleteSocialPlans(services.pg, SOCIAL_LIMITS.planEndHours, SOCIAL_LIMITS.planKeepDays, SWEEP_CHUNK));
  if (deleted > 0 || plansEnded > 0 || plansDeleted > 0) log.info({ deleted, plansEnded, plansDeleted, chunks }, 'social-sweep: old waves and plans swept');
  return { leased: true, deleted, chunks, plansEnded, plansDeleted };
}
