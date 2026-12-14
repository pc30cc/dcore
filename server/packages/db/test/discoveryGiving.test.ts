import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deckCandidates, runMigrations, shadowbannedIds, writeDiscoveryRates, type MigrationLog } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0067 on a database at 0066 with people in discovery, one of them
 * with a quality the job wrote: the dry run changes nothing, the real run
 * adds discovery.giving (500 on every row, its CHECK NOT VALID) and keeps
 * quality, and the file run again changes nothing (the same column,
 * constraint and function), and app_ro reads neither rate (its other
 * columns of discovery as before). Then what it promises: the CHECK refuses
 * values outside 0-1000, a re-sync keeps quality and giving,
 * deck_candidates() returns giving beside quality; and the quality job's two
 * statements (`shadowbannedIds`, without purged accounts;
 * `writeDiscoveryRates`, which sends its batch sorted by id, writes only rows
 * whose values change and leaves out people not in discovery).
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0067_discovery_giving.sql';
const CHECK = 'discovery_giving_check';
const CANDIDATES = 'deck_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, date, bigint, integer, bigint[])';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

// A resolution-7 H3 cell and a point near its centre.
const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';

describe.skipIf(!hasDatabase)('migration 0067: discovery.giving', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let ready = false;
  let viewer = '';
  let candidate = '';
  let outsider = '';
  const dir = mkdtempSync(join(tmpdir(), 'mig-0067-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  /** An active person with a profile, preferences, a location and `photos` approved photos (two make them discoverable). */
  async function person(gender: 1 | 2, interestedIn: number, photos = 2): Promise<string> {
    const id = await value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, $1, 50, 'TR') RETURNING id::text`,
      [gender],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, completeness) VALUES ($1, 'p', 80)`, [id]);
    await client.query(`INSERT INTO preferences (user_id, interested_in) VALUES ($1, $2)`, [id, interestedIn]);
    await client.query(`INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'TR', ${POINT})`, [id, CELL]);
    for (let position = 0; position < photos; position += 1) {
      await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, $2, 3)`, [id, position]);
    }
    return id;
  }

  /** The column as stored: type, nullability, default; none before the migration. */
  async function column(): Promise<{ type: string; notnull: boolean; def: string | null }[]> {
    const { rows } = await client.query<{ type: string; notnull: boolean; def: string | null }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull, pg_get_expr(d.adbin, d.adrelid) AS def
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.discovery'::regclass AND a.attname = 'giving' AND NOT a.attisdropped`,
    );
    return rows;
  }

  async function check(): Promise<{ oid: number; valid: boolean; def: string }[]> {
    const { rows } = await client.query<{ oid: number; valid: boolean; def: string }>(
      `SELECT c.oid::int AS oid, c.convalidated AS valid, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c WHERE c.conrelid = 'public.discovery'::regclass AND c.conname = $1`,
      [CHECK],
    );
    return rows;
  }

  const functionOid = () => value<number>(`SELECT to_regprocedure($1)::oid::int`, [CANDIDATES]);
  /** Whether app_ro may read each column of discovery; null without the role (a database without the group roles). */
  async function analystReads(...columns: string[]): Promise<boolean[] | null> {
    if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro')`))) return null;
    const out: boolean[] = [];
    for (const name of columns) out.push(await value<boolean>(`SELECT has_column_privilege('app_ro', 'public.discovery', $1, 'SELECT')`, [name]));
    return out;
  }
  const rates = async (id: string) =>
    (await client.query<{ quality: number; giving: number }>(`SELECT quality, giving FROM discovery WHERE user_id = $1`, [id])).rows[0];

  /** Writes a giving; the name of the constraint that refused it, or undefined. */
  async function write(giving: number): Promise<string | undefined> {
    try {
      await client.query(`UPDATE discovery SET giving = $2 WHERE user_id = $1`, [candidate, giving]);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  }

  async function deck(): Promise<{ user_id: string; quality: number; giving: number }[]> {
    const { rows } = await client.query<{ user_id: string; quality: number; giving: number }>(
      `SELECT user_id::text, quality, giving FROM deck_candidates($1, 5, ARRAY[h3_parent($2::bigint, 5)], 'TR', ${POINT}, 10000,
                                                                 '{}', 45, 42, NULL, NULL, 600)`,
      [viewer, CELL],
    );
    return rows;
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
    viewer = await person(1, 4);
    candidate = await person(2, 2);
    outsider = await person(2, 2, 1);
    // The job's earlier write.
    await client.query(`UPDATE discovery SET quality = 640 WHERE user_id = $1`, [candidate]);
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, adds giving at 500 with its CHECK, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    expect(await value<string>(`SELECT count(*)::text FROM discovery`)).toBe('2');
    expect(await column()).toEqual([]);
    const before = await functionOid();
    const roles = await analystReads('quality', 'gender', 'active_on');
    // 0009 granted every column of discovery not on its deny list, quality among them.
    if (roles !== null) expect(roles).toEqual([true, true, true]);

    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await column()).toEqual([]);
    expect(await functionOid()).toBe(before);
    if (roles !== null) expect(await analystReads('quality')).toEqual([true]);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await column()).toEqual([{ type: 'smallint', notnull: true, def: '500' }]);
    const [constraint, ...others] = await check();
    expect(others).toEqual([]);
    expect(constraint).toMatchObject({ valid: false, def: 'CHECK (((giving >= 0) AND (giving <= 1000))) NOT VALID' });
    expect(await rates(viewer)).toEqual({ quality: 500, giving: 500 });
    expect(await rates(candidate)).toEqual({ quality: 640, giving: 500 });
    const oid = await functionOid();
    expect(oid).not.toBe(before);
    expect(await value<string>(`SELECT col_description('public.discovery'::regclass, attnum) FROM pg_attribute WHERE attrelid = 'public.discovery'::regclass AND attname = 'giving'`)).toMatch(
      /Written by the worker's quality job only, kept by discovery_sync\(\); never shown to anyone\./,
    );
    expect(await value<string>(`SELECT col_description('public.discovery'::regclass, attnum) FROM pg_attribute WHERE attrelid = 'public.discovery'::regclass AND attname = 'quality'`)).toMatch(
      /never shown to anyone\./,
    );
    expect(await value<string>(`SELECT obj_description('public.discovery'::regclass, 'pg_class')`)).toMatch(/quality and giving \(worker\)/);
    // The analytics role reads neither rate; the other columns of discovery as before.
    if (roles !== null) expect(await analystReads('quality', 'giving', 'gender', 'active_on')).toEqual([false, false, true, true]);

    // The same file again: the same column, constraint and function; the values kept.
    await client.query(`UPDATE discovery SET giving = 120 WHERE user_id = $1`, [candidate]);
    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await check()).toEqual([constraint]);
    expect(await functionOid()).toBe(oid);
    expect(await column()).toEqual([{ type: 'smallint', notnull: true, def: '500' }]);
    expect(await rates(candidate)).toEqual({ quality: 640, giving: 120 });
    if (roles !== null) expect(await analystReads('quality', 'giving', 'gender', 'active_on')).toEqual([false, false, true, true]);
  });

  it('refuses a giving outside 0-1000', async (ctx) => {
    if (!ready) ctx.skip();
    expect(await write(1_001)).toBe(CHECK);
    expect(await write(-1)).toBe(CHECK);
    expect(await write(0)).toBeUndefined();
    expect(await write(1_000)).toBeUndefined();
    expect(await rates(candidate)).toMatchObject({ giving: 1_000 });
  });

  it('keeps quality and giving through a re-sync, and returns giving beside quality to the deck', async (ctx) => {
    if (!ready) ctx.skip();
    await client.query(`UPDATE discovery SET quality = 700, giving = 150 WHERE user_id = $1`, [candidate]);
    // The profile changes (the trigger syncs it), then a sync by hand.
    await client.query(`UPDATE profiles SET completeness = 90 WHERE user_id = $1`, [candidate]);
    expect(await value<number>(`SELECT completeness FROM discovery WHERE user_id = $1`, [candidate])).toBe(90);
    await client.query(`SELECT discovery_sync($1::bigint)`, [candidate]);
    expect(await rates(candidate)).toEqual({ quality: 700, giving: 150 });

    expect(await deck()).toEqual([{ user_id: candidate, quality: 700, giving: 150 }]);
    const [row] = await deckCandidates(
      client,
      { viewerId: viewer, res: 5, cells: [await value<string>(`SELECT h3_parent($1::bigint, 5)::text`, [CELL])], country: 'TR', center: { lat: 37.77, lng: -122.42 }, radiusM: 10_000, likers: [], seed: '42' },
      { maxIdleDays: 45, after: null, limit: 600 },
    );
    expect(row).toMatchObject({ userId: candidate, quality: 700, giving: 150 });

    // Out of discovery and back (a shadowban and its lift): the row starts again at the defaults.
    await client.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [candidate]);
    expect(await rates(candidate)).toBeUndefined();
    await client.query(`UPDATE users SET is_shadowbanned = false WHERE id = $1`, [candidate]);
    expect(await rates(candidate)).toEqual({ quality: 500, giving: 500 });
  });

  it('lists the shadowbanned ids but the purged ones, and writes only the rates that change, of people in discovery', async (ctx) => {
    if (!ready) ctx.skip();
    expect(await shadowbannedIds(client)).toEqual([]);
    await client.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [outsider]);
    expect(await shadowbannedIds(client)).toEqual([outsider]);
    // A purge keeps the flag; the account is no longer listed.
    const purged = await person(2, 2, 0);
    await client.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [purged]);
    expect((await shadowbannedIds(client)).sort()).toEqual([outsider, purged].sort());
    await client.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [purged]);
    expect(await shadowbannedIds(client)).toEqual([outsider]);

    expect(await writeDiscoveryRates(client, [])).toBe(0);
    const batch = [
      { userId: viewer, quality: 500, giving: 500 },
      { userId: candidate, quality: 812, giving: 33 },
      { userId: outsider, quality: 10, giving: 10 },
    ];
    expect(await writeDiscoveryRates(client, batch)).toBe(1);
    expect(await rates(candidate)).toEqual({ quality: 812, giving: 33 });
    expect(await rates(viewer)).toEqual({ quality: 500, giving: 500 });
    expect(await rates(outsider)).toBeUndefined();
    // The same values again: nothing written; one of the two moving is enough.
    expect(await writeDiscoveryRates(client, batch)).toBe(0);
    expect(await writeDiscoveryRates(client, [{ userId: candidate, quality: 812, giving: 34 }])).toBe(1);
    expect(await rates(candidate)).toEqual({ quality: 812, giving: 34 });

    // The batch goes out sorted by id, ascending as numbers (rows locked in key order), each person's values with them.
    const sent: unknown[][] = [];
    const watched = {
      query: (config: pg.QueryConfig) => {
        sent.push(config.values ?? []);
        return client.query(config);
      },
    } as unknown as pg.Client;
    const shuffled = [
      { userId: '900000000000000000', quality: 1, giving: 2 },
      { userId: candidate, quality: 813, giving: 35 },
      { userId: '95', quality: 3, giving: 4 },
      { userId: '1000', quality: 5, giving: 6 },
      { userId: '96', quality: 7, giving: 8 },
    ];
    expect(await writeDiscoveryRates(watched, shuffled)).toBe(1);
    expect(sent).toHaveLength(1);
    const [ids, qualities, givings] = sent[0]!.slice(0, 3) as string[][];
    expect(ids).toEqual(shuffled.map((r) => r.userId).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)));
    expect(ids!.map((id, i) => [id, qualities![i], givings![i]])).toEqual(
      ids!.map((id) => {
        const r = shuffled.find((x) => x.userId === id)!;
        return [id, r.quality, r.giving];
      }),
    );
    expect(shuffled[0]!.userId).toBe('900000000000000000');
    expect(await rates(candidate)).toEqual({ quality: 813, giving: 35 });
  });
});
