import type { Redis } from 'ioredis';

/**
 * A periodic job's lease (`lease:<job>`): the first run of a period takes
 * it, and a finished run keeps it, so a second trigger inside the TTL
 * (another process's schedule, a stalled job picked up again) does nothing.
 * It expires on its own. A run that fails gives it back (`releaseLease`) so
 * that the queue's retry of the same job can run.
 */
export async function takeLease(redis: Redis, key: string, ttlMs: number, holder: string): Promise<boolean> {
  return (await redis.set(key, holder, 'PX', ttlMs, 'NX')) === 'OK';
}

/** DEL while the key still holds the caller's value: a lease taken over meanwhile is left to its holder. */
const RELEASE_IF_HELD = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/** Gives back a lease this holder took (true), unless another holder has it now (false). */
export async function releaseLease(redis: Redis, key: string, holder: string): Promise<boolean> {
  return Number(await redis.eval(RELEASE_IF_HELD, 1, key, holder)) === 1;
}

const RENEW_IF_HELD = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;

/** Extends a lease this holder took (true), unless another holder has it now or it expired (false). */
export async function renewLease(redis: Redis, key: string, holder: string, ttlMs: number): Promise<boolean> {
  return Number(await redis.eval(RENEW_IF_HELD, 1, key, holder, String(Math.floor(ttlMs)))) === 1;
}
