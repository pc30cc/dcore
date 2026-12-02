import { STORAGE_REQUEST_ALTERED } from '@app/shared';
import { BREAKER_CLOSED } from '@app/shared/server';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BREAKER_OPENED_MESSAGE } from '../../src/storage/lanes.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { addMember, bench, mirror, runTest, type Bench } from './support.js';

/**
 * A Test's calls and the breakers: a Test of a store that is off (or on) never
 * opens, counts towards opening or resets any breaker, whatever it hears (a
 * refusal, no answer, a front that alters image names), on the store tested or
 * on the others its places probe reaches; a passing Test closes the tested
 * store's breaker, as before.
 */

type Line = Record<string, unknown> & { msg?: string };

const lines: Line[] = [];
const log = pino({ level: 'warn' }, { write: (chunk: string) => void lines.push(JSON.parse(chunk) as Line) });
const breakerLines = () => lines.filter((l) => l.msg === BREAKER_OPENED_MESSAGE);

describe.skipIf(!hasDatabase || !hasRedis)('a Test and the breakers (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench({ log });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    await b?.close();
  });

  beforeEach(() => {
    lines.length = 0;
  });

  const failures = [
    { name: 'refused (auth)', set: (store: Awaited<ReturnType<typeof addMember>>['store']) => void (store.failing = { code: 'AccessDenied', status: 403 }), code: 'auth' },
    { name: 'not reachable', set: (store: Awaited<ReturnType<typeof addMember>>['store']) => void (store.failing = { code: 'refused', status: 0 }), code: 'refused' },
    { name: 'behind a front that alters image names', set: (store: Awaited<ReturnType<typeof addMember>>['store']) => void (store.alterImages = 'all'), code: STORAGE_REQUEST_ALTERED },
  ] as const;

  for (const failure of failures) {
    it(`leaves the breaker of a store that is off closed when its Test fails ${failure.name}`, async () => {
      const m = await addMember(b, {});
      failure.set(m.store);
      await b.pool.refresh(true);
      const result = await runTest(b, m.id);
      expect(result.ok).toBe(false);
      expect(result.steps!.some((s) => s.code === failure.code)).toBe(true);
      expect(await b.pool.lanes.breaker.read(m.id)).toEqual(BREAKER_CLOSED);
      expect(breakerLines()).toEqual([]);
    });
  }

  it('leaves a breaker as it was, its failures counted so far and an opening alike, when a Test fails', async () => {
    const counting = await addMember(b, {});
    await b.pool.refresh(true);
    for (let i = 0; i < 3; i += 1) await b.pool.lanes.breaker.report(counting.id, 'connection', 'timeout');
    const before = await b.pool.lanes.breaker.read(counting.id);
    expect(before).toMatchObject({ state: 'closed', fails: 3 });
    counting.store.failing = { code: 'refused', status: 0 };
    expect((await runTest(b, counting.id)).ok).toBe(false);
    // Three more connection failures would have opened it (5 in a row); a Test counts none, and resets none.
    expect(await b.pool.lanes.breaker.read(counting.id)).toEqual(before);

    const open = await mirror(b);
    await b.pool.lanes.breaker.report(open.id, 'auth', 'auth');
    const opened = await b.pool.lanes.breaker.read(open.id);
    expect(opened.state).toBe('open');
    open.store.failing = { code: 'AccessDenied', status: 403 };
    expect((await runTest(b, open.id)).ok).toBe(false);
    expect(await b.pool.lanes.breaker.read(open.id)).toEqual(opened);
    open.store.failing = null;
  });

  it('closes an open breaker when the Test passes (as before)', async () => {
    const m = await mirror(b);
    await b.pool.lanes.breaker.report(m.id, 'auth', 'auth');
    expect((await b.pool.lanes.breaker.read(m.id)).state).toBe('open');
    expect((await runTest(b, m.id)).ok).toBe(true);
    expect(await b.pool.lanes.breaker.read(m.id)).toEqual(BREAKER_CLOSED);
  });

  it('reports nothing to the breakers of the other stores its places probe reaches', async () => {
    const other = await mirror(b);
    other.store.failing = { code: 'AccessDenied', status: 403 };
    const tested = await addMember(b, {});
    await b.pool.refresh(true);
    const heads = other.store.calls['head'] ?? 0;
    expect((await runTest(b, tested.id)).ok).toBe(true);
    // The probe was looked for through the other store (refused there), and its breaker heard none of it.
    expect((other.store.calls['head'] ?? 0) - heads).toBeGreaterThan(0);
    expect(await b.pool.lanes.breaker.read(other.id)).toEqual(BREAKER_CLOSED);
    expect(breakerLines()).toEqual([]);
    other.store.failing = null;
  });

  it('still lets every other call report: a copy-side refusal opens the breaker as before', async () => {
    const m = await mirror(b);
    m.store.failing = { code: 'AccessDenied', status: 403 };
    // A refusal heard through the member's driver outside a Test opens it.
    const driver = b.pool.view()!.members.get(m.id)!.driver!;
    await expect(driver.head('media', 'st-probe/none')).rejects.toThrow();
    expect((await b.pool.lanes.breaker.read(m.id)).state).toBe('open');
    expect(breakerLines()).toEqual([expect.objectContaining({ memberId: m.id, code: 'auth' })]);
    m.store.failing = null;
    await b.pool.lanes.breaker.close(m.id);
  });
});
