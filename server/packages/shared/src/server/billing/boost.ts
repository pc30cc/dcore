import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { BoostKind } from '../../api/common.js';
import { cellDisk, parentCell } from '../geo/h3.js';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';
import { boostPeriod, boostStamp, parseBoostStamp, type RunningBoost } from './entitlements.js';

/**
 * Boosts and spotlights in Valkey (kv-core), never in PostgreSQL unless the
 * wallet pays:
 *
 * - `boost:<uid>`: what runs, expiring with it: `<end ms>` for a boost,
 *   `<end ms>:s` for a spotlight (a bare number is a boost, so a value
 *   written before spotlights had their own stamp reads as one). One runs at
 *   a time, either kind;
 * - `bst:<h3_r5>`: the boosted people of a cell (uid → end ms), and
 *   `spt:<h3_r5>` the spotlighted ones, each trimmed of ended entries in the
 *   same MULTI that adds one; the deck worker reads
 *   `ZRANGEBYSCORE bst:<cell> <now> +inf` and `spt:<cell>` over the
 *   viewer's cells;
 * - `q:boost:<uid>:<yyyymm>`: the month's allowance used (the plan's
 *   `monthly_boosts`), counted with the shared quota script;
 * - `boost:lock:<uid>`: one start at a time, so two taps never spend twice.
 */

export const BOOST_DURATION_MS = 30 * 60_000;
const LOCK_MS = 15_000;

const quotaScript = luaScript(new URL('../social/quota.lua', import.meta.url), 'quota', 1);

/** What runs on the person, or null. */
export async function runningBoost(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<RunningBoost | null> {
  return parseBoostStamp(await redis.get(keys.boostActive(userId)), now);
}

/** Counts one boost of the month's allowance when it fits under `limit` (-1 unlimited, 0 none). */
export async function useBoostAllowance(redis: Redis, keys: KeyBuilder, userId: string, limit: number, now: number = Date.now()): Promise<{ allowed: boolean; used: number }> {
  if (limit === 0) return { allowed: false, used: 0 };
  const period = boostPeriod(now);
  const reply = await runScript(redis, quotaScript, [keys.quota('boost', userId, period.period)], [limit, period.ttlSeconds, 1]);
  if (!Array.isArray(reply) || reply.length !== 2) throw new TypeError('quota script returned an unexpected reply');
  return { allowed: Number(reply[0]) === 1, used: Number(reply[1]) };
}

/** Gives back what `useBoostAllowance` counted (the boost could not start). */
export async function giveBackBoostAllowance(redis: Redis, keys: KeyBuilder, userId: string, now: number = Date.now()): Promise<void> {
  const period = boostPeriod(now);
  await runScript(redis, quotaScript, [keys.quota('boost', userId, period.period)], [-1, period.ttlSeconds, -1]);
}

/**
 * Starts a boost or a spotlight: its stamp on the person and, when the
 * person's r5 cell is known, the person in that cell's zset of its kind
 * (`bst:` or `spt:`), trimmed of ended entries in the same MULTI. The r3 cells
 * around are told ({@link KeyBuilder.boostNews}), so the decks people are
 * swiping there already meet the person too.
 */
export async function startBoost(
  redis: Redis,
  keys: KeyBuilder,
  userId: string,
  kind: BoostKind,
  cellR5: string | null,
  endMs: number,
  now: number = Date.now(),
): Promise<void> {
  const ttl = Math.max(1, endMs - now);
  const multi = redis.multi().set(keys.boostActive(userId), boostStamp(endMs, kind), 'PX', ttl);
  if (cellR5 !== null) {
    const cell = kind === 'spotlight' ? keys.spotlighted(cellR5) : keys.boosted(cellR5);
    multi.zadd(cell, endMs, userId).zremrangebyscore(cell, '-inf', now).pexpire(cell, ttl + 60_000, 'GT').pexpire(cell, ttl + 60_000, 'NX');
    for (const around of cellDisk(parentCell(cellR5, 3), 1)) multi.set(keys.boostNews(around), String(now), 'PX', ttl);
  }
  const replies = await multi.exec();
  const failed = replies?.find(([error]) => error !== null);
  if (!replies || failed) throw failed?.[0] ?? new Error('boost: MULTI was discarded');
}

export async function lockBoost(redis: Redis, keys: KeyBuilder, userId: string): Promise<string | null> {
  const value = randomBytes(9).toString('base64url');
  return (await redis.set(keys.boostLock(userId), value, 'PX', LOCK_MS, 'NX')) === 'OK' ? value : null;
}

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

export async function unlockBoost(redis: Redis, keys: KeyBuilder, userId: string, value: string): Promise<void> {
  await redis.eval(RELEASE, 1, keys.boostLock(userId), value);
}
