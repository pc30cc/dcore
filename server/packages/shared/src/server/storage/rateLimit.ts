import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';
import { sleep } from './deadline.js';

/**
 * A token bucket per pool member (`st:rl:<id>`, 10 s): every provider call
 * takes a token first. Rates: R2 50/s, ArvanCloud 25/s (it answers excess
 * with 403), MinIO and generic 20/s, FTP 20 commands/s, the deployment store
 * `STORAGE_PRIMARY_MAX_RPS` for copies; editable 1-200. The bucket holds one
 * second of tokens.
 */

export interface TokenBucket {
  tokens: number;
  ts: number;
}

/** The bucket's rule: refill since `ts`, take one token or say how long to wait. */
export function tokenBucketStep(bucket: TokenBucket | null, now: number, rate: number): { bucket: TokenBucket; waitMs: number } {
  let tokens = bucket?.tokens ?? rate;
  let ts = bucket?.ts ?? now;
  if (now > ts) {
    tokens = Math.min(rate, tokens + ((now - ts) * rate) / 1_000);
    ts = now;
  }
  if (tokens >= 1) return { bucket: { tokens: tokens - 1, ts }, waitMs: 0 };
  return { bucket: { tokens, ts }, waitMs: Math.ceil(((1 - tokens) * 1_000) / rate) };
}

const script = luaScript(new URL('./rateLimit.lua', import.meta.url), 'storage-rate', 1);

export class StorageRateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly keys: KeyBuilder,
  ) {}

  /** One attempt: 0 when a token was taken, else the milliseconds to wait. */
  async tryTake(memberId: number, rate: number, now = Date.now()): Promise<number> {
    if (!(rate > 0)) throw new RangeError('a rate is positive');
    return Number(await runScript(this.redis, script, [this.keys.storageRate(memberId)], [Math.floor(now), rate]));
  }

  /** Waits for a token (the run's signal ends the wait). */
  async take(memberId: number, rate: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const wait = await this.tryTake(memberId, rate);
      if (wait === 0) return;
      await sleep(Math.min(wait, 1_000), signal);
    }
  }
}
