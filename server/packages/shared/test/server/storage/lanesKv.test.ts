import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BREAKER_CLOSED,
  StorageBreaker,
  StorageRateLimiter,
  StorageRepairSet,
  StorageSemaphore,
  breakerStep,
  createKeys,
  semaphoreHolder,
  tokenBucketStep,
  type BreakerEvent,
  type BreakerOutcome,
  type BreakerState,
} from '../../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from '../support.js';

const MIN = 60_000;
const T0 = Date.parse('2026-11-30T00:00:00Z');

describe.skipIf(!hasRedis)('storage lanes in Valkey (Lua)', () => {
  let redis: Redis;
  const prefix = testPrefix();
  const keys = createKeys(prefix);

  beforeAll(() => {
    redis = testRedis();
  });
  afterAll(async () => {
    await dropPrefix(redis, prefix);
    await redis.quit();
  });

  it('applies the breaker table atomically, event for event', async () => {
    const breaker = new StorageBreaker(redis, keys);
    const outcomes: BreakerOutcome[] = ['ok', 'connection', 'connection', 'auth', 'rate_or_auth', 'throttle', 'other', 'bucket_missing', 'mark_missing'];
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    for (let sequence = 0; sequence < 6; sequence += 1) {
      const memberId = 100 + sequence;
      let model: BreakerState = { ...BREAKER_CLOSED };
      let now = T0;
      for (let step = 0; step < 120; step += 1) {
        now += Math.floor(random() * 3 * MIN);
        const pick = random();
        const event: BreakerEvent =
          pick < 0.7
            ? { type: 'report', outcome: outcomes[Math.floor(random() * outcomes.length)]!, code: 'timeout' }
            : pick < 0.85
              ? { type: 'probe' }
              : pick < 0.97
                ? { type: 'probe_result', ok: random() < 0.5 }
                : { type: 'close' };
        const expected = breakerStep(model, event, now);
        model = expected.state;
        let got: BreakerState;
        if (event.type === 'report') got = await breaker.report(memberId, event.outcome, event.code ?? null, now);
        else if (event.type === 'probe') {
          expect(await breaker.claimProbe(memberId, now)).toBe(expected.probe);
          got = await breaker.read(memberId, now);
        } else if (event.type === 'probe_result') got = await breaker.probeResult(memberId, event.ok, now);
        else got = await breaker.close(memberId, now);
        expect(got).toEqual(model);
      }
    }
  });

  it('lets one process take the half-open probe at a time', async () => {
    const breaker = new StorageBreaker(redis, keys);
    await breaker.report(7, 'auth', null, T0);
    const claims = await Promise.all(Array.from({ length: 8 }, () => breaker.claimProbe(7, T0 + 5 * MIN)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('keeps a member to its permits across processes, expires lost holders after 6 minutes and keeps renewed ones', async () => {
    const sem = new StorageSemaphore(redis, keys);
    const [a, b, c] = [semaphoreHolder('w1'), semaphoreHolder('w2'), semaphoreHolder('w3')];
    expect(await sem.acquire(1, a, 2, T0)).toBe(true);
    expect(await sem.acquire(1, b, 2, T0)).toBe(true);
    expect(await sem.acquire(1, c, 2, T0)).toBe(false);
    expect(await sem.acquire(1, a, 2, T0)).toBe(true); // a holder asking again keeps its own permit
    expect(await sem.inUse(1, T0)).toBe(2);
    await sem.release(1, a, T0);
    expect(await sem.acquire(1, c, 2, T0 + 1)).toBe(true);
    // b renews at 3 minutes; c is lost (never renewed).
    expect(await sem.renew(1, b, T0 + 3 * MIN)).toBe(true);
    expect(await sem.inUse(1, T0 + 6 * MIN + 2)).toBe(1);
    expect(await sem.renew(1, c, T0 + 6 * MIN + 2)).toBe(false);
    expect(await sem.acquire(1, a, 2, T0 + 6 * MIN + 2)).toBe(true);
    expect(await sem.inUse(1, T0 + 6 * MIN + 2)).toBe(2);
    expect(await redis.pttl(keys.storageSemaphore(1))).toBeGreaterThan(0);
  });

  it('waits for a permit no longer than asked', async () => {
    const sem = new StorageSemaphore(redis, keys);
    const holder = semaphoreHolder('w1');
    expect(await sem.acquire(2, holder, 1)).toBe(true);
    const started = Date.now();
    expect(await sem.acquireWait(2, semaphoreHolder('test'), 1, { timeoutMs: 200, pollMs: 50 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
    setTimeout(() => void sem.release(2, holder), 50);
    expect(await sem.acquireWait(2, semaphoreHolder('test'), 1, { timeoutMs: 2_000, pollMs: 25 })).toBe(true);
  });

  it('hands out tokens as the bucket rule says', async () => {
    const rate = new StorageRateLimiter(redis, keys);
    let model = null as ReturnType<typeof tokenBucketStep>['bucket'] | null;
    for (const [at, r] of [[T0, 5], [T0, 5], [T0, 5], [T0, 5], [T0, 5], [T0, 5], [T0 + 250, 5], [T0 + 260, 5], [T0 + 2_000, 5]] as const) {
      const expected = tokenBucketStep(model, at, r);
      model = expected.bucket;
      expect(await rate.tryTake(3, r, at)).toBe(expected.waitMs);
    }
    expect(await redis.pttl(keys.storageRate(3))).toBeGreaterThan(0);
    // take() waits for the next token.
    const live = new StorageRateLimiter(redis, keys);
    for (let i = 0; i < 2; i += 1) await live.take(4, 2);
    const started = Date.now();
    await live.take(4, 2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
  });

  it('stops the repair set at its cap and flags the overflow once', async () => {
    const repair = new StorageRepairSet(redis, keys, 3);
    const entry = (n: number) => ({ photoId: `12873902349234100${String(n).padStart(2, '0')}`, blobVer: 1 });
    expect(await repair.add(5, [entry(1), entry(2)])).toEqual({ added: 2, overflowed: false });
    expect(await repair.add(5, [entry(2), entry(3), entry(4), entry(5)])).toEqual({ added: 1, overflowed: true });
    expect(await repair.add(5, [entry(6)])).toEqual({ added: 0, overflowed: false });
    expect(await repair.add(5, [entry(1)])).toEqual({ added: 0, overflowed: false });
    expect(await repair.size(5)).toBe(3);
    expect(await repair.overflowed(5)).toBe(true);
    const sample = await repair.sample(5, 10);
    expect(sample).toHaveLength(3);
    await repair.remove(5, sample.slice(0, 2));
    expect(await repair.size(5)).toBe(1);
    await repair.clearOverflow(5);
    expect(await repair.overflowed(5)).toBe(false);
    expect(await repair.add(5, [])).toEqual({ added: 0, overflowed: false });
  });
});
