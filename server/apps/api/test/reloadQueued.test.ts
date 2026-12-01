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

  /** Resolves after `ms` (a moment for anything that would settle without a load to settle). */
  const moment = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

  it('configuration: an awaited reload asked after a commit serves it, though a load that read before it was running; round after round', async () => {
    h = await startHarness(db);
    const harness = h;
    const privacy = async () => configSchema.parse((await call(harness, '/v1/config?store=bazaar&locale=en')).json()).legal.versions.privacy;
    expect(await privacy()).toBe(1);
    const setPrivacy = (value: number) =>
      db.sql.query(`UPDATE public.app_config SET value = jsonb_build_object('terms', 1, 'privacy', $1::int, 'guidelines', 1) WHERE key = 'legal.versions'`, [value]);
    /** One round: a load reads, a change is committed, two asks, then the load answers. */
    async function round(value: number) {
      const gate = holdFirstAnswer(harness, /'appConfig'/);
      try {
        const running = harness.app.cfg.reload();
        await gate.firstReadDone;
        // Committed after the running load read the rows, before the asks below.
        await setPrivacy(value);
        const asked = [harness.app.cfg.reload(), harness.app.cfg.reload()];
        let settled = false;
        void Promise.all(asked).then(() => (settled = true));
        await moment();
        // The asks wait for the running load and for the one more load after it.
        expect(settled).toBe(false);
        gate.release();
        await running;
        const stale = harness.app.cfg.get().fingerprint;
        await Promise.all(asked);
        // Read at once: the asks' own load holds the change (nothing else could have loaded it by now).
        expect(harness.app.cfg.get().fingerprint).not.toBe(stale);
        expect(await privacy()).toBe(value);
        // Both asks shared one more load.
        expect(gate.reads()).toBe(2);
      } finally {
        gate.release();
        gate.restore();
      }
    }
    try {
      await round(4);
      // Again: the first round's shared load is done with and never handed out again.
      await round(5);
    } finally {
      await setPrivacy(1);
    }
  });

  it('RTC settings: an awaited reload asked after a commit holds it, though a load that read before it was running; round after round', async () => {
    const livekit = new FakeLiveKit();
    h = await startHarness(db, { ...LIVEKIT_ENV }, { calls: { livekit: livekit.client() } });
    const rtc = h.app.calls.rtc;
    const harness = h;
    const stored = await db.sql.query<{ value: unknown }>(`SELECT value FROM public.app_config WHERE key = 'providers.rtc'`);
    const setWsUrl = (url: string) =>
      db.sql.query(
        `INSERT INTO public.app_config (key, value) VALUES ('providers.rtc', jsonb_build_object('wsUrl', $1::text))
         ON CONFLICT (key) DO UPDATE SET value = public.app_config.value || jsonb_build_object('wsUrl', $1::text)`,
        [url],
      );
    async function round(before: string, url: string) {
      const gate = holdFirstAnswer(harness, /FROM app_config c WHERE c\.key =/);
      try {
        const running = rtc.reload();
        await gate.firstReadDone;
        await setWsUrl(url);
        const asked = [rtc.reload(), rtc.reload()];
        let settled = false;
        void Promise.all(asked).then(() => (settled = true));
        await moment();
        expect(settled).toBe(false);
        gate.release();
        await running;
        expect(rtc.get().wsUrl).toBe(before);
        await Promise.all(asked);
        expect(rtc.get().wsUrl).toBe(url);
        expect(gate.reads()).toBe(2);
      } finally {
        gate.release();
        gate.restore();
      }
    }
    try {
      await setWsUrl('wss://old.example.com');
      await rtc.reload();
      expect(rtc.get().wsUrl).toBe('wss://old.example.com');
      await round('wss://old.example.com', 'wss://new.example.com');
      await round('wss://new.example.com', 'wss://newer.example.com');
    } finally {
      if (stored.rows[0]) await db.sql.query(`UPDATE public.app_config SET value = $1::jsonb WHERE key = 'providers.rtc'`, [JSON.stringify(stored.rows[0].value)]);
      else await db.sql.query(`DELETE FROM public.app_config WHERE key = 'providers.rtc'`);
    }
  });
});
