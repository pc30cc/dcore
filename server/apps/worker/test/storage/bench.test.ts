import { createPool } from '@app/db';
import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, hasDatabase } from '../db.js';
import { connect, hasRedis } from '../support.js';
import { bench, type Bench } from './support.js';

/**
 * The storage test bench's close: a stop that fails, or never answers, does
 * not keep the bench's database or its keys behind (nothing else removes
 * them); the failure is still raised.
 */

async function databaseExists(name: string): Promise<boolean> {
  const server = createPool({ connectionString: TEST_DATABASE_URL ?? '', applicationName: 'worker-bench-test', max: 1 });
  try {
    return (await server.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1;
  } finally {
    await server.end();
  }
}

async function keysLeft(b: Bench): Promise<string[]> {
  const redis = connect();
  try {
    return await redis.keys(`${b.prefix}*`);
  } finally {
    await redis.quit();
  }
}

describe.skipIf(!hasDatabase || !hasRedis)('the storage test bench (PostgreSQL, Valkey)', () => {
  it('drops its database and removes its keys when a stop fails, and raises the failure', async () => {
    const b = await bench();
    await b.redis.set(b.keys.raw('bench', 'probe'), '1');
    expect(await databaseExists(b.db.name)).toBe(true);
    // The pool closes (nothing of it keeps running), then the step fails.
    const closePool = b.pool.close.bind(b.pool);
    b.pool.close = async () => {
      await closePool();
      throw new Error('pool close refused');
    };
    await expect(b.close()).rejects.toThrow('pool close refused');
    expect(await databaseExists(b.db.name)).toBe(false);
    expect(await keysLeft(b)).toEqual([]);
  }, 60_000);

  it('drops its database when a stop never answers, once that step\'s limit has passed', async () => {
    const b = await bench({ closeStepMs: 300 });
    const closePool = b.pool.close.bind(b.pool);
    b.pool.close = async () => {
      await closePool();
      await new Promise<void>(() => undefined);
    };
    await expect(b.close()).rejects.toThrow('pool.close did not end within 300 ms');
    expect(await databaseExists(b.db.name)).toBe(false);
    expect(await keysLeft(b)).toEqual([]);
  }, 60_000);
});
