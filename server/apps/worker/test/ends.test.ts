import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { controlEndKey, controlKey, storedEnd, type ControlId } from '@app/shared';
import { IdGenerator, createKeys, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeckSettingsSource, isBraked } from '../src/deck/settings.js';
import { EndTidier } from '../src/ops/ends.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { connect, hasRedis } from './support.js';

/**
 * The switches that go back by themselves, in the worker, against PostgreSQL
 * and Valkey: what is over counts as open from its minute on although nothing
 * was saved and the rows still say otherwise, a row that cannot be read
 * closes nothing, and the tidier writes what counts already, once, with one
 * row of the history that names nobody.
 */

const HOUR = 3_600_000;
const START = Date.parse('2026-06-10T12:00:00.000Z');

describe.skipIf(!hasDatabase || !hasRedis)('worker: switches that go back by themselves (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let keys: KeyBuilder;
  let ids: IdGenerator;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const prefixes = [`t${randomBytes(4).toString('hex')}:`];
  const failures: unknown[] = [];
  const log = pino({ level: 'warn' }, { write: (line: string) => void failures.push(JSON.parse(line)) });
  let clock = START;
  const nextId = () => ids.nextId();

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'ends-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefixes[0]! });
    await ids.start();
  }, 90_000);

  afterAll(async () => {
    await ids?.stop();
    await pg?.end();
    for (const prefix of prefixes) {
      const left = await redis.keys(`${prefix}*`);
      if (left.length > 0) await redis.del(...left);
    }
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  beforeEach(async () => {
    clock = START;
    failures.length = 0;
    const prefix = `t${randomBytes(4).toString('hex')}:`;
    prefixes.push(prefix);
    keys = createKeys(prefix);
    await db.admin.query(`DELETE FROM public.app_config WHERE key LIKE 'until.%' OR key LIKE 'control.%'`);
    await write({ 'calls.enabled': { audio: true, video: true }, 'app.maintenance': { enabled: false, message: {} } });
    await db.admin.query('TRUNCATE public.audit_log');
  });

  async function write(rows: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(rows)) {
      await db.admin.query(`INSERT INTO public.app_config (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
    }
    await redis.incr(keys.configVersion());
  }

  const end = (untilMs: number | null) => storedEnd({ untilMs, sinceMs: START - HOUR, by: 7 });
  const source = () => new DeckSettingsSource({ pg, redis, keys, log, now: () => clock });
  const tidier = (settings = source()) => new EndTidier({ pg, redis, keys, settings, nextId, log, now: () => clock });
  const stored = async (...ids: ControlId[]) => {
    const { rows } = await db.admin.query<{ key: string; value: unknown }>('SELECT key, value FROM public.app_config WHERE key = ANY($1)', [ids.flatMap((id) => [controlKey(id), controlEndKey(id)])]);
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  };
  const history = async () => (await db.admin.query<{ id: string; admin_id: number | null; action: string; detail: Record<string, unknown> }>('SELECT id::text, admin_id, action, detail FROM public.audit_log ORDER BY id')).rows;

  it('counts one as open from its minute on, without a save and without a statement', async () => {
    await write({ 'control.open.campaigns': false, 'until.open.campaigns': end(START + HOUR), 'control.open.pushes': false, 'until.open.pushes': end(null) });
    const settings = source();
    const closed = await settings.get();
    expect(closed.closed).toEqual([
      { id: 'open.campaigns', untilMs: START + HOUR, sinceMs: START - HOUR, by: 7 },
      { id: 'open.pushes', untilMs: null, sinceMs: START - HOUR, by: 7 },
    ]);
    clock = START + HOUR - 1;
    expect(isBraked(await settings.get(), 'open.campaigns')).toBe(true);
    clock = START + HOUR;
    const { result, tally } = await statementCounter.measure(() => settings.get());
    expect(tally.statements).toBe(0);
    expect(isBraked(result, 'open.campaigns')).toBe(false);
    expect(isBraked(result, 'open.pushes')).toBe(true);
    expect(result.over).toEqual(['open.campaigns']);
    expect(result.version).toBe(closed.version);
    // The rows still say closed: nobody has touched them.
    expect(await stored('open.campaigns')).toMatchObject({ 'control.open.campaigns': false });
  });

  it('is closed by nothing that cannot be read, and goes on working', async () => {
    await write({ 'control.open.campaigns': 'no', 'control.open.pushes': false, 'until.open.pushes': { until: 'soon' }, 'calls.enabled': { audio: 'x', video: false }, 'app.maintenance': 'on' });
    const settings = await source().get();
    expect(settings.closed).toEqual([{ id: 'calls.video', untilMs: null, sinceMs: null, by: null }]);
    expect(settings.over).toEqual([]);
  });

  it('tidies what is over, once, and says so in the history under no name', async () => {
    await write({
      'control.open.campaigns': false,
      'until.open.campaigns': end(START + HOUR),
      'calls.enabled': { audio: false, video: false },
      'until.calls.voice': end(START + HOUR),
      'until.calls.video': end(null),
    });
    const [one, other] = [tidier(), tidier()];
    const { result: early, tally } = await statementCounter.measure(async () => {
      await one.look();
      return one.look();
    });
    expect(early).toEqual([]);
    // The settings' own load, and nothing else, while nothing is over.
    expect(tally.statements).toBe(1);
    const version = Number(await redis.get(keys.configVersion()));

    clock = START + HOUR + 5_000;
    const looks = await Promise.all([one.look(), other.look()]);
    expect(failures).toEqual([]);
    expect(looks.map((over) => over.length).sort()).toEqual([0, 2]);
    expect(await stored('open.campaigns', 'calls.voice', 'calls.video')).toEqual({
      'calls.enabled': { audio: true, video: false },
      'until.calls.video': end(null),
    });
    const rows = await history();
    expect(rows.map((row) => [row.action, row.admin_id, row.detail['key'], row.detail['before'], row.detail['after']])).toEqual([
      ['config.update', null, 'calls.enabled', { audio: false, video: false }, { audio: true, video: false }],
      ['config.update', null, 'control.open.campaigns', false, null],
    ]);
    expect(rows[0]!.detail['ends']).toEqual({ 'calls.voice': { before: new Date(START + HOUR).toISOString() } });
    // One change of the history: both carry the id that came before theirs.
    const batches = new Set(rows.map((row) => row.detail['batch']));
    expect(batches.size).toBe(1);
    expect(BigInt([...batches][0] as string)).toBeLessThan(BigInt(rows[0]!.id));
    // Told to the other processes, once.
    expect(Number(await redis.get(keys.configVersion()))).toBe(version + 1);
    expect(await one.look()).toEqual([]);
    expect(await history()).toHaveLength(2);
    expect((await source().get()).over).toEqual([]);
  });

  it('leaves alone what somebody closed again while it was looking', async () => {
    await write({ 'control.open.sales': false, 'until.open.sales': end(START + HOUR) });
    const settings = source();
    await settings.get();
    // Saved a moment ago; this process has not loaded it yet.
    await db.admin.query(`UPDATE public.app_config SET value = $1::jsonb WHERE key = 'until.open.sales'`, [JSON.stringify(end(START + 4 * HOUR))]);
    clock = START + HOUR + 1_000;
    const version = await redis.get(keys.configVersion());
    expect(await tidier(settings).look()).toEqual([]);
    expect(await stored('open.sales')).toEqual({ 'control.open.sales': false, 'until.open.sales': end(START + 4 * HOUR) });
    expect(await history()).toEqual([]);
    expect(await redis.get(keys.configVersion())).toBe(version);
  });

  it('tries again when the database did not take it, and opens on time all the same', async () => {
    await write({ 'control.open.uploads': false, 'until.open.uploads': end(START + HOUR) });
    const settings = source();
    await settings.get();
    clock = START + HOUR;
    const away = createPool({ connectionString: 'postgres://nobody:none@127.0.0.1:1/none', applicationName: 'ends-away', max: 1 });
    const failing = new EndTidier({ pg: away, redis, keys, settings, nextId, log, now: () => clock });
    expect(await failing.look()).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(isBraked(await settings.get(), 'open.uploads')).toBe(false);
    await away.end();
    expect(await tidier(settings).look()).toEqual(['open.uploads']);
    expect(await stored('open.uploads')).toEqual({});
  });
});
