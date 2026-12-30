import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { CrashFault } from '../../crash.js';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * Crash reports on the server's side: a fault's fingerprint, and the counts
 * the alert reads. A new fault's reports are counted per ten minutes in
 * kv-core, so the check reads six small hashes a minute and nothing from the
 * database.
 */

const SLOT_MS = 600_000;
/** The current ten minutes and the five before: 50 to 60 minutes. */
const SLOTS = 6;
const SLOT_TTL_SECONDS = 7_200;

/** `app_faults.fingerprint`: the first 16 bytes of the SHA-256 of what the fault is made of. */
export function crashFingerprint(fault: Pick<CrashFault, 'key'>): Buffer {
  return createHash('sha256').update(fault.key).digest().subarray(0, 16);
}

/** Counts one report of a new fault. */
export async function countNewCrash(redis: Redis, keys: KeyBuilder, faultId: string, nowMs: number): Promise<void> {
  const key = keys.crashNew(Math.floor(nowMs / SLOT_MS));
  const replies = await redis.pipeline().hincrby(key, faultId, 1).expire(key, SLOT_TTL_SECONDS).exec();
  const failed = replies?.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
}

/** The new faults' reports of about the last hour, the most reported first. */
export async function newCrashesLastHour(redis: Redis, keys: KeyBuilder, nowMs: number): Promise<{ faultId: string; reports: number }[]> {
  const slot = Math.floor(nowMs / SLOT_MS);
  const pipeline = redis.pipeline();
  for (let i = 0; i < SLOTS; i += 1) pipeline.hgetall(keys.crashNew(slot - i));
  const totals = new Map<string, number>();
  for (const [error, counts] of (await pipeline.exec()) ?? []) {
    if (error) throw error;
    for (const [faultId, count] of Object.entries(counts as Record<string, string>)) totals.set(faultId, (totals.get(faultId) ?? 0) + Number(count));
  }
  return [...totals].map(([faultId, reports]) => ({ faultId, reports })).sort((a, b) => b.reports - a.reports || Number(a.faultId) - Number(b.faultId));
}
