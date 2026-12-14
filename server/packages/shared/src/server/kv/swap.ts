import type { Redis } from 'ioredis';
import { luaScript, runScript } from './scripts.js';

const script = luaScript(new URL('./swap.lua', import.meta.url), 'swap', 1);

/** A value with what is left of its life, as {@link swapValue} writes it back. */
export interface KeptValue {
  value: string;
  ttlMs: number;
}

/**
 * Compare-and-swap of one string key: when `key` holds `expected` (null:
 * absent), it is set to `next` for `next.ttlMs` (null: deleted). True when
 * it held what was expected and was changed; false leaves it as it is.
 */
export async function swapValue(redis: Redis, key: string, expected: string | null, next: KeptValue | null): Promise<boolean> {
  if (next && (!Number.isInteger(next.ttlMs) || next.ttlMs < 1)) throw new RangeError('swap: the time to live must be a positive integer');
  const reply = await runScript(redis, script, [key], [expected === null ? '0' : '1', expected ?? '', next ? '1' : '0', next?.value ?? '', next?.ttlMs ?? 0]);
  return Number(reply) === 1;
}
