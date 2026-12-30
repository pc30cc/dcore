import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, runMigrations, statsLive, type MigrationLog } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0069 on a database at 0068 with reports and preferences: the dry
 * run changes nothing; the real run gives stats_live() 'reportsOverdue' with
 * every other figure as before (same owner and grants) and clears bit 2 of
 * preferences.flags, keeping bit 1; the file run again writes no row and
 * keeps the function. Then the count itself: open reports whose id time is
 * more than 24 hours before now(), not one at exactly 24 hours, nor a
 * resolved one, up to the cap as reportsOpen.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0069_report_answer_time.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

describe.skipIf(!hasDatabase)('migration 0069: reports past their answer time, verified-only cleared', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let ready = false;
  const people: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'mig-0069-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function person(flags: number): Promise<string> {
    const id = await value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, 'TR') RETURNING id::text`,
    );
    await client.query(`INSERT INTO preferences (user_id, interested_in, flags) VALUES ($1, 4, $2)`, [id, flags]);
    return id;
  }

  /** A report on people[0] by a new reporter (one open report per pair), its id at `idSql` (an expression in now()). */
  async function report(idSql: string, status: 1 | 2 | 3 = 1): Promise<void> {
    const reporter = await value<string>(`INSERT INTO users (id, status, onboarding_step) VALUES (id_next(), 1, 0) RETURNING id::text`);
    await client.query(
      `INSERT INTO reports (id, reporter_id, target_id, context, reason, status, resolved_at)
       VALUES (${idSql}, $1, $2, 1, 1, $3::smallint, CASE WHEN $3::smallint = 3 THEN now() END)`,
      [reporter, people[0], status],
    );
  }

  /** Each person's flags, and whether a row was written since `xmins` (the rows' xmin). */
  async function preferences(): Promise<{ flags: number[]; xmins: string[] }> {
    const { rows } = await client.query<{ flags: number; x: string }>(`SELECT flags, xmin::text AS x FROM preferences WHERE user_id = ANY ($1::bigint[]) ORDER BY user_id`, [people]);
    return { flags: rows.map((r) => r.flags), xmins: rows.map((r) => r.x) };
  }

  const fn = () => client.query<{ oid: string; src: string; acl: string | null; owner: string }>(
    `SELECT p.oid::text AS oid, p.prosrc AS src, p.proacl::text AS acl, p.proowner::regrole::text AS owner FROM pg_proc p WHERE p.proname = 'stats_live'`,
  ).then((r) => r.rows);
  const live = (cap: number) => value<Record<string, unknown>>(`SELECT stats_live($1::integer) AS v`, [cap]);

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      ready = false;
    }
    requireSetup(ready, 'PostGIS cannot be created in a new database');
    if (!ready) return;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n < FILE)) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    for (const flags of [0, 1, 2, 3]) people.push(await person(flags));
    // Open and resolved reports, old and new, so every queue figure has something to count.
    await report(`id_floor(now() - interval '3 days') + 1`);
    await report(`id_floor(now() - interval '2 days') + 1`, 2);
    await report(`id_floor(now() - interval '2 days') + 2`, 3);
    await report(`id_floor(now() - interval '1 hour') + 1`);
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, adds reportsOverdue beside the same figures, clears bit 2 once, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    const before = await preferences();
    expect(before.flags).toEqual([0, 1, 2, 3]);
    const [old] = await fn();
    const figures = await live(10_000);
    expect(figures).not.toHaveProperty('reportsOverdue');
    expect(figures).toMatchObject({ reportsOpen: 3 });

    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await preferences()).toEqual(before);
    expect(await fn()).toEqual([old]);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    const after = await preferences();
    expect(after.flags).toEqual([0, 1, 0, 1]);
    // Only the rows that had bit 2 were written.
    expect(after.xmins[0]).toBe(before.xmins[0]);
    expect(after.xmins[1]).toBe(before.xmins[1]);
    expect(after.xmins[2]).not.toBe(before.xmins[2]);
    const [replaced] = await fn();
    expect(replaced).toMatchObject({ oid: old!.oid, acl: old!.acl, owner: old!.owner });
    expect(replaced!.src).not.toBe(old!.src);
    const { reportsOverdue, ...rest } = await live(10_000);
    expect(reportsOverdue).toBe(2);
    expect(rest).toEqual(figures);

    // The same file again: no row written, the same function.
    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await preferences()).toEqual(after);
    expect(await fn()).toEqual([replaced]);
  });

  it('counts open reports filed more than 24 hours ago, not one at exactly 24 hours nor a resolved one, up to the cap', async (ctx) => {
    if (!ready) ctx.skip();
    // One transaction: now() is the same instant for the rows and the count.
    await client.query('BEGIN');
    try {
      await client.query(`DELETE FROM reports`);
      await report(`id_floor(now() - interval '24 hours')`);
      await report(`id_floor(now() - interval '24 hours') + 1`, 2);
      await report(`id_floor(now() - interval '1 minute')`);
      expect(await live(10_000)).toMatchObject({ reportsOpen: 3, reportsOverdue: 0 });

      // A millisecond more than 24 hours.
      await report(`id_floor(now() - interval '24 hours') - 1`);
      expect(await live(10_000)).toMatchObject({ reportsOpen: 4, reportsOverdue: 1 });
      await report(`id_floor(now() - interval '24 hours') - 2`, 3);
      expect(await live(10_000)).toMatchObject({ reportsOpen: 4, reportsOverdue: 1 });

      await report(`id_floor(now() - interval '25 hours')`, 2);
      await report(`id_floor(now() - interval '30 days')`);
      expect(await live(10_000)).toMatchObject({ reportsOpen: 6, reportsOverdue: 3 });
      // The cap counts up to cap + 1, as reportsOpen.
      expect(await live(1)).toMatchObject({ reportsOpen: 2, reportsOverdue: 2 });
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('reads the count through the statsLive query, on the newest schema (which that query needs)', async (ctx) => {
    if (!ready) ctx.skip();
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n > FILE)) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    const pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 1 });
    try {
      expect(await statsLive(pool, 10_000)).toMatchObject({ reportsOpen: 3, reportsOverdue: 2 });
    } finally {
      await pool.end();
    }
  });
});
