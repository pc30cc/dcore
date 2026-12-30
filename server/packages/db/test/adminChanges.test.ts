import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminChange,
  adminChanges,
  adminChangesSince,
  adminChangesStatement,
  configValuesDelete,
  controlRows,
  controlRowsPut,
  controlsLock,
  createPool,
  insertAuditRows,
  runMigrations,
  withTransaction,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * The history of the settings on the real migrations: it reads the audit
 * log from the index of its actions and never a partition from end to end,
 * hands out values of the keys it is asked about alone, finds every row of
 * one publish, and names who closed a brake.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const KEYS = ['control.tabs.first', 'control.open.signups', 'until.open.signups', 'calls.enabled'];

describe.skipIf(!hasDatabase)('the history of the settings', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let adminId = 0;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      requireSetup(false, 'PostGIS cannot be created in a new database');
      return;
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
    const { rows } = await client.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('h@example.com', 'Hana', '$argon2id$x') RETURNING id`);
    adminId = rows[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function id(): Promise<string> {
    return (await client.query<{ id: string }>('SELECT id_next()::text AS id')).rows[0]!.id;
  }

  /** One row of the log, as a write of the panel leaves it. */
  async function audited(action: string, detail: Record<string, unknown>, by: number | null = adminId): Promise<string> {
    const row = await id();
    await withTransaction(pool, (tx) => insertAuditRows(tx, [{ id: row, adminId: by, sessionId: null, ip: null, targetType: 12, targetId: null, action, detail }]));
    return row;
  }

  it('reads each action from its own index, and no partition from end to end', async (ctx) => {
    if (!ready) ctx.skip();
    for (const beforeId of [null, '1287390234923417600']) {
      const query = adminChangesStatement({ actions: ['config.update', 'plan.update', 'string.publish'], keys: KEYS, beforeId, limit: 61 }).toQuery();
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL enable_seqscan = off');
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
        const plan = rows.map((row) => row['QUERY PLAN']).join('\n');
        expect(plan).toMatch(/action_id_idx/);
        expect(plan).not.toMatch(/Seq Scan on audit_log/);
      } finally {
        await client.query('ROLLBACK');
      }
    }
  });

  it('gives the values of the keys it was asked about, and only names the rest', async (ctx) => {
    if (!ready) ctx.skip();
    const first = await audited('config.update', { key: 'control.tabs.first', before: 'home', after: 'discover', note: 'spring' });
    const secret = await audited('config.update', { key: 'push.service_account', before: 'old secret', after: 'new secret' });
    // A plan may be called what a setting is: its row shows no value.
    const plan = await audited('plan.update', { key: 'calls.enabled', before: { price: 1 }, after: { price: 2 } });
    await audited('user.ban', { key: 'control.tabs.first', before: 'a', after: 'b' });
    const { rows, stored } = await adminChanges(pool, { actions: ['config.update', 'plan.update'], keys: KEYS, beforeId: null, limit: 10 });
    expect(rows.map((row) => row.id)).toEqual([plan, secret, first]);
    expect(rows[2]).toMatchObject({ key: 'control.tabs.first', before: 'home', after: 'discover', note: 'spring', batch: null, admin: { displayName: 'Hana' } });
    for (const row of rows.slice(0, 2)) expect(row).toMatchObject({ before: null, after: null });
    expect(JSON.stringify(rows)).not.toContain('secret"');
    expect(Object.keys(stored)).toEqual(['calls.enabled']);
    // The next page begins under the last row of this one.
    expect((await adminChanges(pool, { actions: ['config.update', 'plan.update'], keys: KEYS, beforeId: secret, limit: 10 })).rows.map((row) => row.id)).toEqual([first]);
    expect((await adminChanges(pool, { actions: ['config.update'], keys: KEYS, beforeId: null, limit: 1 })).rows.map((row) => row.id)).toEqual([secret]);
  });

  it('finds every row of one publish by its own id, and those since about the same keys', async (ctx) => {
    if (!ready) ctx.skip();
    const batch = await id();
    const a = await audited('config.update', { key: 'control.tabs.first', before: 'discover', after: 'likes', batch });
    const b = await audited('config.update', { key: 'control.open.signups', before: null, after: false, batch, ends: { 'open.signups': { after: '2030-01-01T00:00:00.000Z' } } }, null);
    const alone = await audited('config.update', { key: 'control.tabs.first', before: 'likes', after: null });
    const whole = await adminChange(pool, batch, KEYS);
    expect(whole.rows.map((row) => row.id)).toEqual([b, a]);
    expect(whole.rows[0]).toMatchObject({ admin: null, batch, ends: { 'open.signups': { after: '2030-01-01T00:00:00.000Z' } } });
    expect((await adminChange(pool, alone, KEYS)).rows.map((row) => row.id)).toEqual([alone]);
    // The id of one of its rows is no publish's.
    expect((await adminChange(pool, a, KEYS)).rows).toEqual([]);
    expect((await adminChangesSince(pool, ['control.tabs.first'], a, 5)).map((row) => row.id)).toEqual([alone]);
    expect(await adminChangesSince(pool, ['control.tabs.first'], alone, 5)).toEqual([]);
  });

  it('writes the rows one after the other, and names who saved each and who closed a brake', async (ctx) => {
    if (!ready) ctx.skip();
    await withTransaction(pool, async (tx) => {
      await controlsLock(tx);
      await controlRowsPut(
        tx,
        [
          { key: 'control.open.signups', value: false },
          { key: 'until.open.signups', value: { until: null, since: '2030-01-01T00:00:00.000Z', by: adminId } },
          { key: 'control.tabs.first', value: 'likes' },
        ],
        null,
      );
    });
    const rows = new Map((await controlRows(pool, KEYS)).map((row) => [row.key, row]));
    expect(rows.get('control.open.signups')).toMatchObject({ value: false, updatedBy: null, endBy: null });
    expect(rows.get('until.open.signups')).toMatchObject({ endBy: { displayName: 'Hana' } });
    // Somebody's name where a number should be, or an admin who is gone: nobody.
    await withTransaction(pool, (tx) => controlRowsPut(tx, [{ key: 'until.open.signups', value: { by: 'Hana' } }], adminId));
    expect((await controlRows(pool, ['until.open.signups']))[0]).toMatchObject({ endBy: null, updatedBy: { displayName: 'Hana' } });
    await withTransaction(pool, (tx) => configValuesDelete(tx, ['control.open.signups', 'until.open.signups', 'control.tabs.first']));
    expect((await controlRows(pool, KEYS)).map((row) => row.key)).toEqual(['calls.enabled']);
  });
});
