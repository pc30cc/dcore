import { configSchema } from '@app/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, migratedDatabase, startHarness, type Harness, type TestDatabase } from './accountSupport.js';
import { FakeLiveKit, LIVEKIT_ENV } from './callsSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * A reload asked for while another load runs resolves only after a load that
 * started after the ask, so a caller that committed a change and then awaits
 * a reload reads that change, never the earlier load's rows (the
 * configuration and the RTC settings). Every ask made during one load shares
 * the one load that follows it.
 */
describe.skipIf(!hasInfrastructure)('reloads asked for while a load runs (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness | undefined;

  beforeAll(async () => {
    db = await migratedDatabase();
  }, 60_000);
  afterAll(async () => {
    await db?.drop();
  });
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  /**
   * Lets the statements whose text matches `pattern` run as usual, but holds the answer of the first one (its read
   * is done) until `release()`; counts the matching statements.
   */
  function holdFirstAnswer(harness: Harness, pattern: RegExp) {
    const pool = harness.app.pg as unknown as { query: (...args: unknown[]) => Promise<unknown> };
    const original = pool.query.bind(pool);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let firstRead!: () => void;
    const firstReadDone = new Promise<void>((resolve) => (firstRead = resolve));
    let reads = 0;
    const spy = vi.spyOn(pool, 'query').mockImplementation(async (...args: unknown[]) => {
      const first = args[0];
      const given = typeof first === 'string' ? first : (first as { text?: unknown } | undefined)?.text;
      const text = typeof given === 'string' ? given : '';
      if (!pattern.test(text)) return original(...args);
      reads += 1;
      const mine = reads;
      const answer = await original(...args);
      if (mine === 1) {
        firstRead();
        await released;
      }
      return answer;
    });
    return { firstReadDone, release, reads: () => reads, restore: () => spy.mockRestore() };
  }

  it('configuration: an awaited reload asked after a commit serves it, though a load that read before it was running', async () => {
    h = await startHarness(db);
    const harness = h;
    const privacy = async () => configSchema.parse((await call(harness, '/v1/config?store=bazaar&locale=en')).json()).legal.versions.privacy;
    expect(await privacy()).toBe(1);
    const gate = holdFirstAnswer(h, /'appConfig'/);
    try {
      const running = h.app.cfg.reload();
      await gate.firstReadDone;
      // Committed after the running load read the rows, before the asks below.
      await db.sql.query(`UPDATE public.app_config SET value = '{"terms": 1, "privacy": 4, "guidelines": 1}' WHERE key = 'legal.versions'`);
      const asked = [h.app.cfg.reload(), h.app.cfg.reload()];
      let settled = false;
      void Promise.all(asked).then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The asks wait for the running load and for the one more load after it.
      expect(settled).toBe(false);
      gate.release();
      await running;
      await Promise.all(asked);
      expect(await privacy()).toBe(4);
      // Both asks shared one more load.
      expect(gate.reads()).toBe(2);
    } finally {
      gate.restore();
      await db.sql.query(`UPDATE public.app_config SET value = '{"terms": 1, "privacy": 1, "guidelines": 1}' WHERE key = 'legal.versions'`);
    }
  });

  it('RTC settings: an awaited reload asked after a commit holds it, though a load that read before it was running', async () => {
    const livekit = new FakeLiveKit();
    h = await startHarness(db, { ...LIVEKIT_ENV }, { calls: { livekit: livekit.client() } });
    const stored = await db.sql.query<{ value: unknown }>(`SELECT value FROM public.app_config WHERE key = 'providers.rtc'`);
    const setWsUrl = (url: string) =>
      db.sql.query(
        `INSERT INTO public.app_config (key, value) VALUES ('providers.rtc', jsonb_build_object('wsUrl', $1::text))
         ON CONFLICT (key) DO UPDATE SET value = public.app_config.value || jsonb_build_object('wsUrl', $1::text)`,
        [url],
      );
    await setWsUrl('wss://old.example.com');
    await h.app.calls.rtc.reload();
    expect(h.app.calls.rtc.get().wsUrl).toBe('wss://old.example.com');
    const gate = holdFirstAnswer(h, /FROM app_config c WHERE c\.key =/);
    try {
      const running = h.app.calls.rtc.reload();
      await gate.firstReadDone;
      await setWsUrl('wss://new.example.com');
      const asked = [h.app.calls.rtc.reload(), h.app.calls.rtc.reload()];
      gate.release();
      await running;
      expect(h.app.calls.rtc.get().wsUrl).toBe('wss://old.example.com');
      await Promise.all(asked);
      expect(h.app.calls.rtc.get().wsUrl).toBe('wss://new.example.com');
      expect(gate.reads()).toBe(2);
    } finally {
      gate.restore();
      if (stored.rows[0]) await db.sql.query(`UPDATE public.app_config SET value = $1::jsonb WHERE key = 'providers.rtc'`, [JSON.stringify(stored.rows[0].value)]);
      else await db.sql.query(`DELETE FROM public.app_config WHERE key = 'providers.rtc'`);
    }
  });
});
