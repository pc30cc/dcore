import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';
import { jobId } from '../queues.js';

/**
 * What a change to the field and prompt catalogues costs outside the
 * database, kept small and bounded:
 *
 * - The deck's filter columns (`discovery.attrs`, `height_cm`) are walked
 *   again by one job, `maint/fields-resync`, with a fixed id: the first
 *   edit that needs it marks the catalogue dirty (`cat:dirty`, the time of
 *   the latest such edit) and arms the job two minutes later; edits meanwhile
 *   add nothing (the job already waits) and an edit during the walk leaves
 *   the marker moved, which arms the job again when it ends.
 * - Cached cards carry the catalogue version (`card:<uid>:<ver>:<catv>`);
 *   a bump makes every cached card miss once, so bumps are coalesced to one
 *   per ten minutes (`cat:catv:gate`); one asked for meanwhile waits
 *   (`cat:catv:pending`) for the job, armed for when the gate opens. Cards
 *   served meanwhile are filtered against the catalogue in memory, so a
 *   field made private or a prompt turned off leaves them at once anyway.
 */

export const FIELDS_RESYNC_JOB = 'fields-resync';
export const FIELDS_RESYNC_JOB_ID = jobId(FIELDS_RESYNC_JOB);
/** The quiet time before a walk: edits in a row are walked once. */
export const FIELDS_RESYNC_DELAY_MS = 120_000;
/** People per `discovery_resync()` call. */
export const FIELDS_RESYNC_CHUNK = 1_000;
/** At most one catalogue version bump this often. */
export const CATALOGUE_BUMP_GAP_MS = 600_000;
export const FIELDS_RESYNC_ATTEMPTS = { attempts: 3, backoffMs: 60_000 } as const;

const bumpScript = luaScript(new URL('./catvBump.lua', import.meta.url), 'catv-bump', 3);

export interface CatalogueBump {
  bumped: boolean;
  /** When not bumped: how long until the gate opens (the pending bump is due then). */
  dueInMs: number;
  /** A bump waits for the gate. */
  pending: boolean;
}

function bumpOf(reply: unknown): CatalogueBump {
  const [bumped, due, pending] = (Array.isArray(reply) ? reply : []).map(Number) as [number?, number?, number?];
  return { bumped: bumped === 1, dueInMs: Math.max(0, due ?? 0), pending: pending === 1 };
}

function bumpKeys(keys: KeyBuilder): string[] {
  return [keys.catalogueVersion(), keys.catalogueBumpGate(), keys.catalogueBumpPending()];
}

/** After a change cards show differently (a field turned off or made private, a prompt turned off): bump now, or once the gate opens. */
export async function requestCatalogueBump(redis: Redis, keys: KeyBuilder, now: number = Date.now()): Promise<CatalogueBump> {
  return bumpOf(await runScript(redis, bumpScript, bumpKeys(keys), [now, CATALOGUE_BUMP_GAP_MS, 'request']));
}

/** The job's side: a pending bump applied when the gate is open (nothing when none is pending). */
export async function applyCatalogueBump(redis: Redis, keys: KeyBuilder, now: number = Date.now()): Promise<CatalogueBump> {
  return bumpOf(await runScript(redis, bumpScript, bumpKeys(keys), [now, CATALOGUE_BUMP_GAP_MS, 'apply']));
}

/** A catalogue edit changed what discovery's filter columns hold: the walk is due. */
export async function markFieldsDirty(redis: Redis, keys: KeyBuilder, now: number = Date.now()): Promise<void> {
  await redis.set(keys.catalogueDirty(), String(now));
}
