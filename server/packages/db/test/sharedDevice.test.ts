import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, many, runMigrations, sharedDeviceAccounts, sharedDeviceAccountsStatement, sql, type Pool, type SharedDeviceInput } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * The sign-up's shared-device read on the real migrations: the accounts of a
 * device key inside the window and the open-report mark of its group, and
 * its plan on an analyzed table (no planner switch turned off): a device key
 * shared by thousands of old accounts reads about the window's rows, never
 * the whole of devices_user_idx; a quiet key reads devices_fingerprint_idx.
 * And the client-side read timeout the read is sent with.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

/** A device key's hash, as the API stores it (32 bytes). */
const key = (name: string) => createHash('sha256').update(name).digest();

const OLD_ON_HOT = 5_000;
const OLD_ELSEWHERE = 20_000;
const RECENT_ELSEWHERE = 1_000;
const OLD_REPORTS = 5_000;

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: PlanNode[];
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

/** Rows a node read: those it returned and those it dropped, over all its loops. */
function rowsRead(node: PlanNode): number {
  return ((node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0)) * (node['Actual Loops'] ?? 1);
}

const DEVICE_INDEXES = new Set(['devices_user_idx', 'devices_fingerprint_idx', 'devices_pkey', 'devices_push_token_key']);
const onDevices = (n: PlanNode) => n['Relation Name'] === 'devices' || DEVICE_INDEXES.has(n['Index Name'] ?? '');

describe.skipIf(!hasDatabase)('shared-device read', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;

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
    // A device key shared by thousands of accounts made 60 days ago, many accounts of 60 days ago on keys of their
    // own, and the window's sign-ups (the last day) on keys of their own: each with one device row.
    await client.query(
      `WITH made AS (
         SELECT id_floor(now() - interval '60 days') + g AS id, CASE WHEN g <= $1::integer THEN $3::bytea ELSE sha256(('old' || g)::bytea) END AS fp
           FROM generate_series(1, $1::integer + $2::integer) g
         UNION ALL
         SELECT id_floor(now() - interval '1 day') + g, sha256(('new' || g)::bytea) FROM generate_series(1, $4::integer) g
       ), users_made AS (INSERT INTO users (id, status) SELECT id, 1 FROM made)
       INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale)
       SELECT id, id, 120, 1, 1, fp, 'en' FROM made`,
      [OLD_ON_HOT, OLD_ELSEWHERE, key('hot'), RECENT_ELSEWHERE],
    );
    // Reports of old accounts, closed, so the reports table is not a handful of rows.
    await client.query(
      `INSERT INTO reports (id, target_id, context, reason, priority, status, resolved_at, evidence)
       SELECT id_floor(now() - interval '59 days') + row_number() OVER (), u.id, 1, 1, 10, 4, now(), '{}'
         FROM (SELECT id FROM users WHERE id < id_floor(now() - interval '50 days') ORDER BY id DESC LIMIT $1) u`,
      [OLD_REPORTS],
    );
    await client.query('ANALYZE users');
    await client.query('ANALYZE devices');
    await client.query('ANALYZE reports');
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  let sequence = 0;
  /** An account made `agoMs` ago with one device row on `fp`. */
  async function account(fp: Buffer, agoMs: number, options: { flags?: number; status?: number } = {}): Promise<string> {
    sequence += 1;
    const { rows } = await client.query<{ id: string }>(
      `WITH u AS (INSERT INTO users (id, status, flags, deleted_at, deleted_via)
                  VALUES (id_floor(now() - make_interval(secs => $1::double precision / 1000)) + 100000 + $2, $3::smallint, $4,
                          CASE WHEN $3::smallint = 8 THEN now() END, CASE WHEN $3::smallint = 8 THEN 1 END)
                  RETURNING id)
       INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale)
       SELECT id, id, 120, 1, 1, $5, 'en' FROM u RETURNING user_id::text AS id`,
      [agoMs, sequence, options.status ?? 1, options.flags ?? 0, fp],
    );
    return rows[0]!.id;
  }

  /** An open shared-device report on the account, as the detector files it. */
  async function openReport(targetId: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO reports (id, target_id, context, reason, priority, details, evidence)
       VALUES (id_next(), $1, 1, 1, 30, 'shared_device', '{"detector": "shared_device"}') RETURNING id::text AS id`,
      [targetId],
    );
    return rows[0]!.id;
  }

  /** The read for a device key's two hashes (one per pepper): `fp` and the other pepper's hash of `name`. */
  const input = (fp: Buffer, name: string, more: Partial<SharedDeviceInput> = {}): SharedDeviceInput => ({
    userId: '1',
    fingerprints: [fp, key(`${name}, other pepper`)],
    days: 30,
    limit: 2,
    ...more,
  });

  /** The statement's plan as run (inside a transaction rolled back), as JSON. */
  async function analyzed(statement: SharedDeviceInput): Promise<{ text: string; nodes: PlanNode[] }> {
    await client.query('BEGIN');
    try {
      const query = sharedDeviceAccountsStatement(statement).toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF, FORMAT JSON) ${query.text}`, query.values);
      const plan = rows[0]!['QUERY PLAN'][0].Plan;
      const text = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF) ${query.text}`, query.values);
      return { text: text.rows.map((r) => r['QUERY PLAN']).join('\n'), nodes: nodesOf(plan) };
    } finally {
      await client.query('ROLLBACK');
    }
  }

  /** Every read of devices stays near `bound` rows, and devices_user_idx is only ever ranged over by an id bound. */
  function expectBounded(plan: { text: string; nodes: PlanNode[] }, bound: number): void {
    const reads = plan.nodes.filter(onDevices);
    expect(reads.length, plan.text).toBeGreaterThan(0);
    for (const node of reads) {
      expect(rowsRead(node), plan.text).toBeLessThanOrEqual(bound);
      expect(node['Node Type'], plan.text).not.toBe('Seq Scan');
      if (node['Index Name'] === 'devices_user_idx') expect(node['Index Cond'] ?? '', plan.text).toMatch(/user_id >=/);
    }
  }

  it('counts the other accounts of the window on any of the key’s hashes, up to the limit, and not test or purged ones', async (ctx) => {
    if (!ready) ctx.skip();
    const fp = key('counts');
    const me = await account(fp, 1_000);
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me }))).toEqual({ others: 0, reported: false });
    await account(fp, 31 * 86_400_000);
    await account(fp, 60_000, { flags: 1 });
    await account(fp, 60_000, { status: 8 });
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me }))).toEqual({ others: 0, reported: false });
    // The other pepper's hash of the same key is the same key.
    await account(key('counts, other pepper'), 60_000);
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me }))).toEqual({ others: 1, reported: false });
    await account(fp, 120_000);
    await account(fp, 180_000);
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me }))).toEqual({ others: 2, reported: false });
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me, limit: 5 }))).toEqual({ others: 3, reported: false });
    // The days are the caller's: over 31 of them the older account counts too.
    expect(await sharedDeviceAccounts(pool, input(fp, 'counts', { userId: me, days: 32, limit: 5 }))).toEqual({ others: 4, reported: false });
  });

  it('marks the group when any of its accounts in the window has an open shared-device report, even past the limit', async (ctx) => {
    if (!ready) ctx.skip();
    const fp = key('farm');
    const farm: string[] = [];
    for (let i = 0; i < 5; i += 1) farm.push(await account(fp, (10 - i) * 60_000));
    const me = farm[4]!;
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: false });
    // The report is on the newest of the others, past the two the limit reads.
    const report = await openReport(farm[3]!);
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: true });
    await client.query(`UPDATE reports SET status = 2 WHERE id = $1`, [report]);
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: true });
    // Closed: no longer.
    await client.query(`UPDATE reports SET status = 4, resolved_at = now() WHERE id = $1`, [report]);
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: false });
    // Another detector's open report, or a person's, is not this one.
    await client.query(
      `INSERT INTO reports (id, target_id, context, reason, priority, evidence) VALUES (id_next(), $1, 2, 4, 40, '{"detector": "early_links"}'),
                                                                                   (id_next(), $1, 1, 1, 0, '{}')`,
      [farm[0]],
    );
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: false });
    // An account of the key older than the window is not in the group.
    const old = await account(fp, 40 * 86_400_000);
    await openReport(old);
    expect(await sharedDeviceAccounts(pool, input(fp, 'farm', { userId: me }))).toEqual({ others: 2, reported: false });
  });

  it('reads about the window’s rows on a device key shared by thousands of old accounts, never all of devices_user_idx', async (ctx) => {
    if (!ready) ctx.skip();
    const hot = key('hot');
    const statement = input(hot, 'hot', { userId: '7', limit: 2 });
    expect(await sharedDeviceAccounts(pool, statement)).toEqual({ others: 0, reported: false });
    const plan = await analyzed(statement);
    // The window holds RECENT_ELSEWHERE device rows (and those the other cases added); the key's own rows are thousands.
    expectBounded(plan, RECENT_ELSEWHERE + 50);
  });

  it('reads the group of a hot key’s new accounts, and their open reports, within the window too', async (ctx) => {
    if (!ready) ctx.skip();
    const hot = key('hot');
    const newer = [await account(hot, 3_600_000), await account(hot, 1_800_000)];
    await openReport(newer[0]!);
    await client.query('ANALYZE devices');
    const statement = input(hot, 'hot', { userId: '7', limit: 2 });
    expect(await sharedDeviceAccounts(pool, statement)).toEqual({ others: 2, reported: true });
    const plan = await analyzed(statement);
    expect(plan.text).not.toMatch(/never executed/);
    expectBounded(plan, RECENT_ELSEWHERE + 50);
  });

  it('reads a quiet device key through devices_fingerprint_idx', async (ctx) => {
    if (!ready) ctx.skip();
    const quiet = key('quiet');
    await account(quiet, 60_000);
    const plan = await analyzed(input(quiet, 'quiet', { userId: '7' }));
    // A handful of rows: the key's index, never the window's range (the open-report check may start from the few
    // open reports instead).
    expect(plan.text, plan.text).toMatch(/devices_fingerprint_idx/);
    expectBounded(plan, 5);
  });

  it('gives up on the read after its timeout, and the pool goes on', async (ctx) => {
    if (!ready) ctx.skip();
    const started = Date.now();
    await expect(many(pool, sql`SELECT pg_sleep(2)`, { timeoutMs: 100 })).rejects.toThrow(/Query read timeout/);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(await many<{ v: number }>(pool, sql`SELECT 1 AS v`)).toEqual([{ v: 1 }]);
    await expect(many(pool, sql`SELECT 1`, { timeoutMs: 0 })).rejects.toThrow(RangeError);
  });
});
