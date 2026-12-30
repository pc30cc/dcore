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
 *
 * Only what the phones read is announced: each API process notes what it
 * loaded ({@link noteConfigSeen}), and a version that left the public
 * documents as they were is passed over, so saving a setting of the server's
 * own makes no phone ask for anything.
 */

/** How long after the first move seen the announcement waits (later moves fold into it). */
export const CONFIG_BROADCAST_SETTLE_MS = 30_000;
/** At most one announcement per deployment this often. */
export const CONFIG_BROADCAST_FLOOR_MS = 300_000;
/** How often `cfg:v` is read, so a move whose message was missed is still announced. */
export const CONFIG_BROADCAST_LOOK_MS = 5_000;

const script = luaScript(new URL('./configBroadcast.lua', import.meta.url), 'config-broadcast', 4);

export type ConfigBroadcastClaim =
  | { state: 'claimed'; version: number }
  | { state: 'current'; version: number }
  | { state: 'floor'; version: number; waitMs: number };

function keysOf(keys: KeyBuilder): string[] {
  return [keys.configVersion(), keys.configBroadcastVersion(), keys.configBroadcastLock(), keys.configPublic()];
}

function triple(reply: unknown): [number, number, number] {
  const [a, b, c] = (Array.isArray(reply) ? reply : []).map(Number) as [number?, number?, number?];
  return [a ?? 0, b ?? 0, c ?? 0];
}

/**
 * What every save of the configuration ends with, after its commit: a new
 * `cfg:v`, told to every process of the server, which then loads it.
 */
export async function publishConfigChange(redis: Redis, keys: KeyBuilder): Promise<number> {
  const version = await redis.incr(keys.configVersion());
  await redis.publish(keys.configChannel(), String(version));
  return version;
}

export interface ConfigPublisherOptions {
  redis: Redis;
  keys: KeyBuilder;
  log: { info(object: Record<string, unknown>, message: string): void; warn(object: Record<string, unknown>, message: string): void };
}

/**
 * {@link publishConfigChange} that does not give up: when Valkey does not
 * take it, it is tried again in the background until it goes through. A save
 * that comes meanwhile is covered too, since every process loads everything.
 */
export class ConfigPublisher {
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  private stopped = false;
  private waiting = false;

  constructor(private readonly options: ConfigPublisherOptions) {}

  /** A saved change is not announced yet. */
  get pending(): boolean {
    return this.waiting;
  }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Never throws; false when the announcement is still to go through. */
  async announce(): Promise<boolean> {
    const { redis, keys, log } = this.options;
    try {
      const version = await publishConfigChange(redis, keys);
      if (this.waiting) log.info({ version }, 'config: the pending change is announced');
      this.waiting = false;
      this.failures = 0;
      return true;
    } catch (error) {
      this.waiting = true;
      this.failures += 1;
      log.warn({ err: error, failures: this.failures }, 'config: a saved change was not announced; retrying');
      this.schedule();
      return false;
    }
  }

  private schedule(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (!this.stopped && this.waiting) void this.announce();
      },
      Math.min(30_000, 500 * 2 ** Math.min(this.failures - 1, 6)),
    );
    this.timer.unref();
  }
}

/** Notes what an API process loaded: `hash` of what the phones read in `version`. True when it is new to them. */
export async function noteConfigSeen(redis: Redis, keys: KeyBuilder, version: number, hash: string): Promise<boolean> {
  const [changed] = triple(await runScript(redis, script, keysOf(keys), ['seen', version, hash]));
  return changed === 1;
}

/**
 * Claims the floor for the newest version with news for the phones: `claimed` (announce `version`,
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

/** The newest version with news for the phones and the last one announced (absent or unreadable values read 0). */
export async function configBroadcastVersions(redis: Redis, keys: KeyBuilder): Promise<{ version: number; announced: number }> {
  const [version, announced] = triple(await runScript(redis, script, keysOf(keys), ['news']));
  return { version, announced };
}
