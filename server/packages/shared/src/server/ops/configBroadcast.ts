import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';

/**
 * The deployment's `config` announcements on the shared realtime channel:
 * after a move of `cfg:v` a process waits {@link CONFIG_BROADCAST_SETTLE_MS}
 * (later moves fold into the same announcement), then claims the floor
 * (`cfg:bc`, {@link CONFIG_BROADCAST_FLOOR_MS}) and announces the current
 * `cfg:v` only when it is above the last one announced (`cfg:bv`, raised
 * only upward). Replicas that saw the same move find the floor held or the
 * version already announced, so each version goes out once and the channel
 * carries at most one announcement per floor. No statement.
 */

/** How long after the first move seen the announcement waits (later moves fold into it). */
export const CONFIG_BROADCAST_SETTLE_MS = 30_000;
/** At most one announcement per deployment this often. */
export const CONFIG_BROADCAST_FLOOR_MS = 300_000;
/** How often `cfg:v` is read, so a move whose message was missed is still announced. */
export const CONFIG_BROADCAST_LOOK_MS = 5_000;

const script = luaScript(new URL('./configBroadcast.lua', import.meta.url), 'config-broadcast', 3);

export type ConfigBroadcastClaim =
  | { state: 'claimed'; version: number }
  | { state: 'current'; version: number }
  | { state: 'floor'; version: number; waitMs: number };

function keysOf(keys: KeyBuilder): string[] {
  return [keys.configVersion(), keys.configBroadcastVersion(), keys.configBroadcastLock()];
}

function triple(reply: unknown): [number, number, number] {
  const [a, b, c] = (Array.isArray(reply) ? reply : []).map(Number) as [number?, number?, number?];
  return [a ?? 0, b ?? 0, c ?? 0];
}

/**
 * Claims the floor for the current `cfg:v`: `claimed` (announce `version`,
 * then {@link confirmConfigBroadcast}, or {@link releaseConfigBroadcast}
 * when the announcement failed), `current` (nothing newer than the last
 * announcement) or `floor` (held for `waitMs` more).
 */
export async function claimConfigBroadcast(redis: Redis, keys: KeyBuilder, token: string, floorMs: number = CONFIG_BROADCAST_FLOOR_MS): Promise<ConfigBroadcastClaim> {
  const [state, version, wait] = triple(await runScript(redis, script, keysOf(keys), ['claim', floorMs, token]));
  if (state === 1) return { state: 'claimed', version };
  if (state === -1) return { state: 'floor', version, waitMs: Math.max(1, wait) };
  return { state: 'current', version };
}

/** After the announcement went out: `cfg:bv` raised to `version` when it is higher (never lowered). True when raised. */
export async function confirmConfigBroadcast(redis: Redis, keys: KeyBuilder, version: number): Promise<boolean> {
  const [raised] = triple(await runScript(redis, script, keysOf(keys), ['done', version, '']));
  return raised === 1;
}

/** After an announcement that did not go out: the floor is given back, when this claim still holds it. */
export async function releaseConfigBroadcast(redis: Redis, keys: KeyBuilder, token: string): Promise<boolean> {
  const [released] = triple(await runScript(redis, script, keysOf(keys), ['release', 0, token]));
  return released === 1;
}

/** `cfg:v` and the last version announced (absent or unreadable values read 0). */
export async function configBroadcastVersions(redis: Redis, keys: KeyBuilder): Promise<{ version: number; announced: number }> {
  const [version, announced] = await redis.mget(keys.configVersion(), keys.configBroadcastVersion());
  const read = (value: string | null | undefined) => {
    const n = Number(value ?? '0');
    return Number.isSafeInteger(n) && n >= 0 ? n : 0;
  };
  return { version: read(version), announced: read(announced) };
}
