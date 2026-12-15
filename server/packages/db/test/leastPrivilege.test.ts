import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPool,
  instrumentPool,
  runMigrations,
  statsModeration,
  statsPut,
  statsRevenue,
  statsRollupModeration,
  statsRollupMoney,
  statsRollupPeople,
  statsSeries,
  withTransaction,
  type Pool,
  type Queryable,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0071: the statistics tables are written only through the
 * stats_* functions the worker runs (app_maint holds their writes; app_rw
 * keeps SELECT only, so the panel's reads still work), and no application
 * group, nor PUBLIC, may create temporary tables in the database.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const MIGRATION_0071 = fileURLToPath(new URL('../migrations/0071_least_privilege.sql', import.meta.url));
const GROUP_ROLES = ['app_rw', 'app_ro', 'app_maint'] as const;
const STATS_TABLES = ['stats_daily', 'stats_revenue_daily', 'stats_moderation_daily'] as const;
const DAY_MS = 86_400_000;

describe.skipIf(!hasDatabase)('least privilege (migration 0071)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let roles = true;
  /** A role made like the worker's login role: a member of app_rw and app_maint. */
  const worker = `lp_worker_${randomBytes(4).toString('hex')}`;
  /** A role in no group: what PUBLIC gives. */
  const nobody = `lp_nobody_${randomBytes(4).toString('hex')}`;
  const day = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of GROUP_ROLES) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      try {
        await client.query(`CREATE ROLE ${role} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    if (roles) {
      try {
        await client.query(`CREATE ROLE ${worker} NOLOGIN IN ROLE app_rw, app_maint`);
        await client.query(`CREATE ROLE ${nobody} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    requireSetup(roles, 'the group roles could not be made');
    // Grants made before the migrations (as an older roles.sh did): 0071's revoke from each group, not the one from
    // PUBLIC, must take them away.
    if (roles) await client.query(`GRANT TEMPORARY ON DATABASE "${db.name}" TO app_rw, app_ro`);
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    if (roles) {
      const admin = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL'] });
      await admin.connect();
      try {
        for (const role of [worker, nobody]) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      } finally {
        await admin.end();
      }
    }
  });

  /** Runs `fn` as `role` (SET LOCAL ROLE) in a transaction that is rolled back. */
  async function as<T>(role: string, fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const box: { value?: T } = {};
    await withTransaction(pool, async (tx) => {
      await tx.query(`SET LOCAL ROLE ${role}`);
      box.value = await fn(tx);
      throw new RolledBack();
    }).catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });
    return box.value as T;
  }

  /** The SQLSTATE `statement` fails with as `role`, or null when it runs. */
  async function refusedAs(role: string, statement: string): Promise<string | null> {
    try {
      await as(role, (tx) => tx.query({ text: statement }));
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  }

  const tablePrivilege = async (role: string, table: string, privilege: string) =>
    (await client.query<{ v: boolean }>('SELECT has_table_privilege($1, $2, $3) AS v', [role, table, privilege])).rows[0]!.v;

  it('leaves app_rw SELECT only on the statistics tables, and app_maint the writes of the stats_* functions', async (ctx) => {
    if (!roles) ctx.skip();
    for (const table of STATS_TABLES) {
      expect(await tablePrivilege('app_rw', table, 'SELECT'), table).toBe(true);
      for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        expect(await tablePrivilege('app_rw', table, privilege), `${table} ${privilege}`).toBe(false);
      }
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect(await tablePrivilege('app_maint', table, privilege), `${table} ${privilege}`).toBe(true);
      }
      expect(await tablePrivilege('app_maint', table, 'TRUNCATE'), table).toBe(false);
    }
    // app_ro as 0035 left it.
    expect(await tablePrivilege('app_ro', 'stats_daily', 'SELECT')).toBe(true);
    expect(await tablePrivilege('app_ro', 'stats_moderation_daily', 'SELECT')).toBe(false);
  });

  it('refuses app_rw every write on a statistics table (42501)', async (ctx) => {
    if (!roles) ctx.skip();
    const writes = (table: string) => [
      table === 'stats_daily'
        ? `INSERT INTO stats_daily (metric, day, dim, value) VALUES ('lp_probe', DATE '${day}', '', 1)`
        : `INSERT INTO ${table} SELECT * FROM ${table} LIMIT 0`,
      `UPDATE ${table} SET day = day WHERE false`,
      `DELETE FROM ${table} WHERE false`,
      `TRUNCATE ${table}`,
    ];
    for (const table of STATS_TABLES) {
      for (const statement of writes(table)) expect(await refusedAs('app_rw', statement), statement).toBe('42501');
    }
    // The API's way through the functions stays closed too (EXECUTE is app_maint's).
    expect(await refusedAs('app_rw', `SELECT stats_put('[]'::jsonb)`)).toBe('42501');
  });

  it('keeps the panel\'s statistics reads working for app_rw', async (ctx) => {
    if (!roles) ctx.skip();
    await client.query(`INSERT INTO stats_daily (metric, day, dim, value) VALUES ('signups', $1::date, '', 7), ('rollup', $1::date, '', 1)`, [day]);
    try {
      const series = await as('app_rw', (tx) => statsSeries(tx, ['signups'], day, day));
      expect(series).toMatchObject({ lastDay: day, rolledUp: [day], rows: [{ metric: 'signups', day, value: 7 }] });
      const revenue = await as('app_rw', (tx) => statsRevenue(tx, day, day, null, 10));
      expect(revenue).toBeTruthy();
      const moderation = await as('app_rw', (tx) => statsModeration(tx, day, day));
      expect(moderation).toBeTruthy();
    } finally {
      await client.query(`DELETE FROM stats_daily WHERE day = $1::date`, [day]);
    }
  });

  it('lets the worker (app_rw and app_maint) write them through the stats_* functions, and app_maint alone too', async (ctx) => {
    if (!roles) ctx.skip();
    try {
      const counted = await as(worker, async (tx) => {
        await statsRollupPeople(tx, day);
        await statsRollupMoney(tx, day, true);
        await statsRollupModeration(tx, day);
        return statsPut(tx, [{ metric: 'rollup', day, value: 1 }]);
      });
      expect(counted).toBe(1);
      expect(await as('app_maint', (tx) => statsPut(tx, [{ metric: 'lp_probe', day, value: 2 }]))).toBe(1);
    } finally {
      await client.query(`DELETE FROM stats_daily WHERE day = $1::date`, [day]);
    }
  });

  it('gives no application group, and not PUBLIC, TEMPORARY on the database', async (ctx) => {
    if (!roles) ctx.skip();
    const temporary = async (role: string) =>
      (await client.query<{ v: boolean }>(`SELECT has_database_privilege($1, current_database(), 'TEMPORARY') AS v`, [role])).rows[0]!.v;
    for (const role of ['app_rw', 'app_ro', 'app_maint', worker, nobody]) expect(await temporary(role), role).toBe(false);
    const publicGrants = await client.query<{ privilege_type: string }>(
      `SELECT a.privilege_type FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE d.datname = current_database() AND a.grantee = 0`,
    );
    expect(publicGrants.rows.map((r) => r.privilege_type).sort()).toEqual(['CONNECT']);
    for (const role of ['app_rw', 'app_ro', worker]) {
      expect(await refusedAs(role, 'CREATE TEMPORARY TABLE lp_probe (i integer) ON COMMIT DROP'), role).toBe('42501');
    }
    // The database's owner keeps it (the migrations' role).
    const owner = (await client.query<{ v: string }>(`SELECT pg_get_userbyid(datdba) AS v FROM pg_database WHERE datname = current_database()`)).rows[0]!.v;
    expect(await temporary(owner)).toBe(true);
  });

  it('runs again as a no-op', async (ctx) => {
    if (!roles) ctx.skip();
    const grants = async () =>
      (
        await client.query<{ v: string }>(
          `SELECT string_agg(c.relname || ':' || coalesce(c.relacl::text, ''), ' ' ORDER BY c.relname) || ' ' || (SELECT coalesce(datacl::text, '') FROM pg_database WHERE datname = current_database()) AS v
             FROM pg_class c WHERE c.relname = ANY ($1::text[])`,
          [[...STATS_TABLES]],
        )
      ).rows[0]!.v;
    const before = await grants();
    await client.query('BEGIN');
    try {
      await client.query(readFileSync(MIGRATION_0071, 'utf8'));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    expect(await grants()).toBe(before);
  });
});

class RolledBack extends Error {}
