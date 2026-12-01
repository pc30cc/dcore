import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';
import { sleep } from './deadline.js';

/**
 * A member's permits across every worker process and the Test
 * (`st:sem:<id>`, a sorted set of holder → expiry). Permits = the member's
 * concurrency (S3 1-6, FTP 1-4; FTP connections live only while a permit is
 * held). A holder expires 6 minutes after its last renewal, longer than the
 * longest run deadline of the data lane (the check's 5 minutes), and is
 * renewed per page, batch or provider call, so a long run keeps its permit
 * while a crashed one gives it back by itself.
 */

export const SEMAPHORE_HOLDER_MS = 6 * 60_000;

/** A Test waits at most this long for a permit, then fails `member_busy`. */
export const SEMAPHORE_TEST_WAIT_MS = 20_000;

const script = luaScript(new URL('./semaphore.lua', import.meta.url), 'storage-semaphore', 1);

/** A holder name unique to one run in one process. */
export function semaphoreHolder(processId: string): string {
  return `${processId}:${randomBytes(6).toString('hex')}`;
}

export class StorageSemaphore {
  constructor(
    private readonly redis: Redis,
    private readonly keys: KeyBuilder,
    private readonly holderMs = SEMAPHORE_HOLDER_MS,
  ) {}

  private async run(memberId: number, op: string, holder: string, permits: number, now: number): Promise<number> {
    return Number(await runScript(this.redis, script, [this.keys.storageSemaphore(memberId)], [op, holder, Math.floor(now), permits, this.holderMs]));
  }

  /** Takes a permit if one is free (or renews one this holder already has). */
  async acquire(memberId: number, holder: string, permits: number, now = Date.now()): Promise<boolean> {
    if (!Number.isInteger(permits) || permits < 1) throw new RangeError('permits must be at least 1');
    return (await this.run(memberId, 'acquire', holder, permits, now)) === 1;
  }

  /** Waits for a permit up to `timeoutMs` (the Test: 20 s), polling; false when none came free. */
  async acquireWait(memberId: number, holder: string, permits: number, options: { timeoutMs: number; pollMs?: number; signal?: AbortSignal | undefined }): Promise<boolean> {
    const until = Date.now() + options.timeoutMs;
    for (;;) {
      if (await this.acquire(memberId, holder, permits)) return true;
      const left = until - Date.now();
      if (left <= 0) return false;
      await sleep(Math.min(options.pollMs ?? 500, left), options.signal);
    }
  }

  /** Extends the holder's permit; false when it was lost (expired), and the caller must stop. */
  async renew(memberId: number, holder: string, now = Date.now()): Promise<boolean> {
    return (await this.run(memberId, 'renew', holder, 1, now)) === 1;
  }

  async release(memberId: number, holder: string, now = Date.now()): Promise<void> {
    await this.run(memberId, 'release', holder, 1, now);
  }

  /** Permits held now. */
  async inUse(memberId: number, now = Date.now()): Promise<number> {
    return this.run(memberId, 'count', '-', 1, now);
  }
}
