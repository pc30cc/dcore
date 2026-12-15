import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationLog } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0074 on a database at 0073 with a pending request: the dry run
 * changes nothing, the real run adds message_requests.flags (0 on the
 * existing row, its CHECK NOT VALID) and replaces the nine-argument send by
 * the ten-argument one, and the file run again changes nothing (the same
 * column, constraint and functions, the stored flags kept).
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0074_request_flags.sql';
const CHECK = 'message_requests_flags_check';
const SEND_OLD = 'message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean)';
const SEND = 'message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint)';
const ACCEPT = 'message_request_accept(bigint, bigint, bigint, bigint)';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

describe.skipIf(!hasDatabase)('migration 0074: message_requests.flags', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let ready = false;
  let request = '';
  const dir = mkdtempSync(join(tmpdir(), 'mig-0074-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  const person = () =>
    value<string>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, 'TR') RETURNING id::text`);

  async function column(): Promise<{ type: string; notnull: boolean; def: string | null }[]> {
    const { rows } = await client.query<{ type: string; notnull: boolean; def: string | null }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull, pg_get_expr(d.adbin, d.adrelid) AS def
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.message_requests'::regclass AND a.attname = 'flags' AND NOT a.attisdropped`,
    );
    return rows;
  }

  async function check(): Promise<{ oid: number; valid: boolean; def: string }[]> {
    const { rows } = await client.query<{ oid: number; valid: boolean; def: string }>(
      `SELECT c.oid::int AS oid, c.convalidated AS valid, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c WHERE c.conrelid = 'public.message_requests'::regclass AND c.conname = $1`,
      [CHECK],
    );
    return rows;
  }

  /** The function's oid, or null while it does not exist. */
  const functionOid = (signature: string) => value<number | null>(`SELECT to_regprocedure($1)::oid::int`, [signature]);
  const flags = () => value<number>(`SELECT flags FROM message_requests WHERE id = $1`, [request]);
  /** Whether app_ro may read message_requests.flags; null without the role (a database without the group roles). */
  async function analystReadsFlags(): Promise<boolean | null> {
    if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro')`))) return null;
    return value<boolean>(`SELECT has_column_privilege('app_ro', 'public.message_requests', 'flags', 'SELECT')`);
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
    const from = await person();
    const to = await person();
    request = await value<string>(`INSERT INTO message_requests (id, from_id, to_id, body) VALUES (id_next(), $1, $2, 'hello') RETURNING id::text`, [from, to]);
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, adds flags at 0 with its CHECK and the ten-argument send, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    expect(await column()).toEqual([]);
    const old = await functionOid(SEND_OLD);
    expect(old).not.toBeNull();
    expect(await functionOid(SEND)).toBeNull();
    const acceptBefore = await functionOid(ACCEPT);

    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await column()).toEqual([]);
    expect(await functionOid(SEND_OLD)).toBe(old);
    expect(await functionOid(SEND)).toBeNull();

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await column()).toEqual([{ type: 'smallint', notnull: true, def: '0' }]);
    const [constraint, ...others] = await check();
    expect(others).toEqual([]);
    expect(constraint).toMatchObject({ valid: false, def: 'CHECK (((flags >= 0) AND (flags <= 255))) NOT VALID' });
    expect(await flags()).toBe(0);
    expect(await functionOid(SEND_OLD)).toBeNull();
    const send = await functionOid(SEND);
    expect(send).not.toBeNull();
    // A call with nine arguments resolves to it: p_flags has a default.
    expect(await value<number>(`SELECT pronargdefaults::int FROM pg_proc WHERE oid = $1`, [send])).toBe(1);
    // The same signature: CREATE OR REPLACE keeps the oid.
    const accept = await functionOid(ACCEPT);
    expect(accept).toBe(acceptBefore);
    const reads = await analystReadsFlags();
    if (reads !== null) expect(reads).toBe(true);

    // The same file again: the same column, constraint and functions; the stored flags kept.
    await client.query(`UPDATE message_requests SET flags = 129 WHERE id = $1`, [request]);
    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await column()).toEqual([{ type: 'smallint', notnull: true, def: '0' }]);
    expect(await check()).toEqual([constraint]);
    expect(await functionOid(SEND_OLD)).toBeNull();
    expect(await functionOid(SEND)).toBe(send);
    expect(await functionOid(ACCEPT)).toBe(accept);
    expect(await flags()).toBe(129);
    if (reads !== null) expect(await analystReadsFlags()).toBe(true);
  });

  it('refuses flags outside 0-255', async (ctx) => {
    if (!ready) ctx.skip();
    const write = async (value: number): Promise<string | undefined> => {
      try {
        await client.query(`UPDATE message_requests SET flags = $2 WHERE id = $1`, [request, value]);
        return undefined;
      } catch (error) {
        return (error as { constraint?: string }).constraint;
      }
    };
    expect(await write(256)).toBe(CHECK);
    expect(await write(-1)).toBe(CHECK);
    expect(await write(255)).toBeUndefined();
    expect(await flags()).toBe(255);
  });
});
