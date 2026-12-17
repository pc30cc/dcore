import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountView, exportAccount, runMigrations, type MigrationLog } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0066 on a database at 0065 that holds an account with a stored
 * choice: the dry run changes nothing, the real run widens
 * profiles_ui_template to 0..3 under its name (validated, the row kept), and
 * running the file again changes nothing (the same constraint, not dropped
 * and added again). Then what it promises, on the database brought to the
 * end of the chain (the own view and the export are today's queries, which
 * read relations later files add): a stored 3 is accepted and read back by
 * account_view() and the export, 4 and -1 are refused.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0066_ui_template_system.sql';
const CHECK = 'profiles_ui_template';
const WIDE = 'CHECK (((ui_template >= 0) AND (ui_template <= 3)))';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

describe.skipIf(!hasDatabase)('migration 0066: the system template choice', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let user = '';
  let ready = false;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0066-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  /** The CHECK as stored: its oid, whether it is validated, and its definition. */
  async function check(): Promise<{ oid: number; valid: boolean; def: string }[]> {
    const { rows } = await client.query<{ oid: number; valid: boolean; def: string }>(
      `SELECT c.oid::int AS oid, c.convalidated AS valid, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c WHERE c.conrelid = 'public.profiles'::regclass AND c.conname = $1`,
      [CHECK],
    );
    return rows;
  }

  /** Writes a code; the name of the constraint that refused it, or undefined. */
  async function write(code: number): Promise<string | undefined> {
    try {
      await client.query(`UPDATE profiles SET ui_template = $2 WHERE user_id = $1`, [user, code]);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  }

  const stored = () => value<number>(`SELECT ui_template FROM profiles WHERE user_id = $1`, [user]);

  /** Every file of the chain applied: today's queries find what they read. */
  async function toEndOfChain(): Promise<void> {
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql'))) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
  }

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
    user = await value<string>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-01-01', 3, 2, 30, 'IR') RETURNING id::text`);
    await client.query(`INSERT INTO profiles (user_id, display_name, ui_template) VALUES ($1, 'Sam', 2)`, [user]);
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, widens the CHECK under its name, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    // 0025's CHECK: 0 to 2, added NOT VALID.
    expect(await check()).toEqual([{ oid: expect.any(Number) as number, valid: false, def: 'CHECK (((ui_template >= 0) AND (ui_template <= 2))) NOT VALID' }]);
    expect(await write(3)).toBe(CHECK);

    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await write(3)).toBe(CHECK);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    const [widened, ...others] = await check();
    expect(others).toEqual([]);
    expect(widened).toMatchObject({ valid: true, def: WIDE });
    expect(await stored()).toBe(2);
    expect(await value<string>(`SELECT col_description('public.profiles'::regclass, attnum) FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attname = 'ui_template'`)).toMatch(
      /2 white, 3 system \(/,
    );

    // The same file again: the same constraint (not dropped and added again), still valid; the stored choice kept.
    await client.query(`UPDATE profiles SET ui_template = 3 WHERE user_id = $1`, [user]);
    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await check()).toEqual([widened]);
    expect(await stored()).toBe(3);
  });

  it('accepts a stored 3, read back by the own view and the export; refuses 4 and -1', async (ctx) => {
    if (!ready) ctx.skip();
    await toEndOfChain();
    // The constraint 0066 left is the one the chain ends with.
    expect(await check()).toEqual([expect.objectContaining({ valid: true, def: WIDE })]);
    expect(await write(3)).toBeUndefined();
    expect(await stored()).toBe(3);
    expect(await value<unknown>(`SELECT account_view($1::bigint) -> 'profile' -> 'uiTemplate'`, [user])).toBe(3);
    const view = await accountView(client, user);
    expect(view.kind === 'account' && view.view.profile?.uiTemplate).toBe(3);
    expect(((await exportAccount(client, user))?.data['profile'] as Record<string, unknown>)['uiTemplate']).toBe(3);

    expect(await write(4)).toBe(CHECK);
    expect(await write(-1)).toBe(CHECK);
    expect(await stored()).toBe(3);
    for (const code of [0, 1, 2]) expect(await write(code), String(code)).toBeUndefined();
  });
});
