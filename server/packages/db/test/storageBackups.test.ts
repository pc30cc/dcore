import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminStorageMember,
  adminStoragePoolView,
  adminStorageSetBackups,
  backupRunsRecent,
  createPool,
  runMigrations,
  storageBackupCopied,
  storageBackupTakes,
  storageBackupCopies,
  storageBackupForget,
  storageConfig,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0068 (database backups copied to storage pool members) and its
 * queries on the real migrations: the switch and its CHECK (never member 0
 * or an old deployment store), the copies table and its file-name CHECK,
 * the grants (app_rw both, app_ro neither), a second run that changes
 * nothing, the worker's reads and writes, the admin page's and the System
 * page's reads.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0068_storage_backups.sql';
const GROUP_ROLES = ['app_rw', 'app_ro', 'app_maint'] as const;
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };
const HOUR = 3_600_000;

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe.skipIf(!hasDatabase)('storage backup copies (migration 0068)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let roles = true;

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
    for (const role of GROUP_ROLES) {
      const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (rowCount) continue;
      try {
        await client.query(`CREATE ROLE ${role} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    requireSetup(roles, 'the group roles cannot be created');
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: quiet });
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
  }, 90_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  /** An S3 member of the panel (sealed secrets stand in as one byte). */
  async function member(id: number, status = 2, location: Record<string, unknown> = { endpoint: 'x' }): Promise<void> {
    await client.query(
      `INSERT INTO storage_members (id, kind, preset, status, ever_on, name, location, secrets) VALUES ($1, 1, 1, $2, true, $3, $4, '\\x00'::bytea)`,
      [id, status, `store ${id}`, JSON.stringify(location)],
    );
  }

  beforeEach(async () => {
    if (!ready) return;
    await client.query('DELETE FROM storage_backup_copies');
    await client.query('DELETE FROM storage_member_state WHERE member_id <> 0');
    await client.query('DELETE FROM storage_members WHERE id <> 0');
    await client.query('DELETE FROM backup_runs');
  });

  it('adds the switch off on every member and refuses it on member 0 and an old deployment store', async (ctx) => {
    if (!ready) ctx.skip();
    expect(await value<boolean>(`SELECT backups FROM storage_members WHERE id = 0`)).toBe(false);
    expect(await sqlState(client.query(`UPDATE storage_members SET backups = true WHERE id = 0`))).toBe('23514');
    await member(3, 5, { source: 'env-old' });
    expect(await sqlState(client.query(`UPDATE storage_members SET backups = true WHERE id = 3`))).toBe('23514');
    await member(2);
    await client.query(`UPDATE storage_members SET backups = true WHERE id = 2`);
    expect(await value<boolean>(`SELECT backups FROM storage_members WHERE id = 2`)).toBe(true);
  });

  it('keeps only file names of the form pg-backup writes: never a path, a temporary name or another shape', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    const insert = (file: string) => client.query(`INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES (2, $1, 10)`, [file]);
    for (const file of ['app-20261214T031700Z.dump.gpg', 'app_prod_2-20260101T000000Z.dump.gpg', `${'a'.repeat(63)}-20261214T031700Z.dump.gpg`]) {
      expect(await sqlState(insert(file)), file).toBeUndefined();
    }
    for (const file of [
      'db/app-20261214T031700Z.dump.gpg',
      '/backups/app-20261214T031700Z.dump.gpg',
      '../app-20261214T031700Z.dump.gpg',
      'app-20261214T031700Z.dump.gpg.partial',
      'app-20261214T031700Z.dump.gpg.part',
      '.part-app-20261214T031700Z.dump.gpg',
      'App-20261214T031700Z.dump.gpg',
      'app-20261214T0317Z.dump.gpg',
      'app-20261214T031700Z.dump',
      `${'a'.repeat(64)}-20261214T031700Z.dump.gpg`,
      'app-20261214T031700Z.dump.gpg\n',
      '',
    ]) {
      expect(await sqlState(insert(file)), JSON.stringify(file)).toBe('23514');
    }
    expect(await sqlState(client.query(`INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES (2, 'app-20261214T031700Z.dump.gpg', -1)`))).toBe('23514');
    // A member that does not exist.
    expect(await sqlState(client.query(`INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES (9, 'app-20261214T031700Z.dump.gpg', 1)`))).toBe('23503');
  });

  it('lets the API group read and write both, and the analytics role read neither', async (ctx) => {
    if (!ready) ctx.skip();
    for (const what of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      expect(await value<boolean>(`SELECT has_table_privilege('app_rw', 'storage_backup_copies', $1)`, [what]), what).toBe(true);
      expect(await value<boolean>(`SELECT has_column_privilege('app_rw', 'storage_members', 'backups', $1)`, [what === 'DELETE' ? 'SELECT' : what]), what).toBe(true);
      expect(await value<boolean>(`SELECT has_table_privilege('app_ro', 'storage_backup_copies', $1)`, [what]), what).toBe(false);
    }
    expect(await value<boolean>(`SELECT has_column_privilege('app_ro', 'storage_members', 'backups', 'SELECT')`)).toBe(false);
    // 0042's columns stay readable.
    expect(await value<boolean>(`SELECT has_column_privilege('app_ro', 'storage_members', 'status', 'SELECT')`)).toBe(true);
  });

  it('changes nothing when run a second time', async (ctx) => {
    if (!ready) ctx.skip();
    const shape = () =>
      value<string>(`SELECT concat_ws('|',
        (SELECT string_agg(conname || ':' || pg_get_constraintdef(oid), ',' ORDER BY conname) FROM pg_constraint WHERE conrelid IN ('storage_members'::regclass, 'storage_backup_copies'::regclass)),
        (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'storage_backup_copies'::regclass AND attnum > 0),
        (SELECT relacl::text FROM pg_class WHERE oid = 'storage_backup_copies'::regclass),
        (SELECT attacl::text FROM pg_attribute WHERE attrelid = 'storage_members'::regclass AND attname = 'backups'))`);
    const before = await shape();
    await client.query('BEGIN');
    await client.query(readFileSync(`${MIGRATIONS}/${FILE}`, 'utf8'));
    await client.query('COMMIT');
    expect(await shape()).toBe(before);
  });

  it('gives the worker the switch, and records, lists and forgets copies', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    await member(3);
    await client.query(`UPDATE storage_members SET backups = true WHERE id = 2`);
    const config = await storageConfig(pool);
    expect(config.members.map((m) => [m.id, m.backups])).toEqual([
      [0, false],
      [2, true],
      [3, false],
    ]);
    expect(await storageBackupCopied(pool, { memberId: 2, file: 'app-20261212T031700Z.dump.gpg', sizeBytes: 100 })).toBe(true);
    expect(await storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 })).toBe(true);
    await client.query(`UPDATE storage_members SET backups = true WHERE id = 3`);
    expect(await storageBackupCopied(pool, { memberId: 3, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 })).toBe(true);
    // Copied again: its size written again, one row.
    expect(await storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 201 })).toBe(true);
    expect(await storageBackupCopies(pool, [2])).toEqual([
      { memberId: 2, file: 'app-20261212T031700Z.dump.gpg', sizeBytes: 100 },
      { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 201 },
    ]);
    expect(await storageBackupCopies(pool, [])).toEqual([]);
    expect(await storageBackupForget(pool, 2, ['app-20261212T031700Z.dump.gpg', 'app-20261201T031700Z.dump.gpg'])).toBe(1);
    expect(await storageBackupForget(pool, 2, [])).toBe(0);
    expect((await storageBackupCopies(pool, [2, 3])).map((c) => `${c.memberId}/${c.file}`)).toEqual(['2/app-20261213T031700Z.dump.gpg', '3/app-20261213T031700Z.dump.gpg']);
  });

  it('records a copy while the member is on or off, marked or not, and says it takes new ones only while on and marked (one statement each)', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    await member(3, 1);
    await member(4, 3);
    await member(5, 4);
    await member(6, 5);
    const file = 'app-20261213T031700Z.dump.gpg';
    // Unmarked (on): no new file is started, but a copy proven whole gets its row (the prune ages it out).
    expect(await storageBackupTakes(pool, 2)).toBe(false);
    expect(await storageBackupCopied(pool, { memberId: 2, file, sizeBytes: 1 })).toBe(true);
    await client.query(`UPDATE storage_members SET backups = true WHERE id IN (2, 3, 4)`);
    // Marked but off: no new file, a row all the same.
    expect(await storageBackupTakes(pool, 3)).toBe(false);
    expect(await storageBackupCopied(pool, { memberId: 3, file, sizeBytes: 1 })).toBe(true);
    // Emptying, removed or abandoned: neither.
    for (const id of [4, 5, 6]) {
      expect(await storageBackupTakes(pool, id)).toBe(false);
      expect(await storageBackupCopied(pool, { memberId: id, file, sizeBytes: 1 })).toBe(false);
    }
    // A member that is gone: none.
    expect(await storageBackupTakes(pool, 9)).toBe(false);
    expect(await storageBackupCopied(pool, { memberId: 9, file, sizeBytes: 1 })).toBe(false);
    expect(await storageBackupTakes(pool, 2)).toBe(true);
    expect(await storageBackupCopied(pool, { memberId: 2, file, sizeBytes: 2 })).toBe(true);
    expect((await storageBackupCopies(pool, [2, 3, 4, 5, 6, 9])).map((c) => `${c.memberId}/${c.file}/${c.sizeBytes}`)).toEqual([`2/${file}/2`, `3/${file}/1`]);
    // Turned off once the copy was sent: the row is written; emptying once it was sent: refused.
    await client.query(`UPDATE storage_members SET status = 1 WHERE id = 2`);
    expect(await storageBackupCopied(pool, { memberId: 2, file: 'app-20261214T031700Z.dump.gpg', sizeBytes: 1 })).toBe(true);
    await client.query(`UPDATE storage_members SET status = 3 WHERE id = 2`);
    expect(await storageBackupCopied(pool, { memberId: 2, file: 'app-20261215T031700Z.dump.gpg', sizeBytes: 1 })).toBe(false);
    expect(await storageBackupCopies(pool, [2])).toHaveLength(2);
  });

  it('waits for a change of the member in progress and reads its outcome (the member read FOR SHARE)', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    const writer = new pg.Client({ connectionString: db.url });
    const watcher = new pg.Client({ connectionString: db.url });
    await writer.connect();
    await watcher.connect();
    try {
      /** Whether a backend waits on a lock in the copies' insert. */
      const waiting = async (): Promise<boolean> => {
        const { rows } = await watcher.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO storage_backup_copies%'`,
        );
        return (rows[0]?.n ?? 0) > 0;
      };
      const until = async (check: () => Promise<boolean>): Promise<void> => {
        for (let i = 0; i < 200 && !(await check()); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      };
      // An empty in progress (not committed): the insert waits, then reads it and refuses the row.
      await writer.query('BEGIN');
      await writer.query(`UPDATE storage_members SET status = 3 WHERE id = 2`);
      let settled = false;
      const refused = storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 1 }).finally(() => {
        settled = true;
      });
      await until(waiting);
      expect(await waiting()).toBe(true);
      expect(settled).toBe(false);
      await writer.query('COMMIT');
      expect(await refused).toBe(false);
      expect(await storageBackupCopies(pool, [2])).toEqual([]);
      // A turn-off in progress: the insert waits, then writes the row (an off member keeps its copies' rows).
      await client.query(`UPDATE storage_members SET status = 2 WHERE id = 2`);
      await writer.query('BEGIN');
      await writer.query(`UPDATE storage_members SET status = 1 WHERE id = 2`);
      const written = storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 1 });
      await until(waiting);
      expect(await waiting()).toBe(true);
      await writer.query('COMMIT');
      expect(await written).toBe(true);
      // And the other way: while the insert's transaction holds the member, an empty waits for it.
      await client.query(`UPDATE storage_members SET status = 2 WHERE id = 2`);
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        expect(await storageBackupCopied(holder, { memberId: 2, file: 'app-20261214T031700Z.dump.gpg', sizeBytes: 1 })).toBe(true);
        let emptied = false;
        const empty = writer.query(`UPDATE storage_members SET status = 3 WHERE id = 2`).then(() => {
          emptied = true;
        });
        await until(async () => {
          const { rows } = await watcher.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE storage_members%'`,
          );
          return (rows[0]?.n ?? 0) > 0;
        });
        expect(emptied).toBe(false);
        await holder.query('COMMIT');
        await empty;
        expect(emptied).toBe(true);
      } finally {
        holder.release();
      }
    } finally {
      await writer.end();
      await watcher.end();
    }
  });

  it('switches a member in one statement that moves the pool rev, and the admin reads carry its copies and the done runs of 26 hours', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    const rev = Number(await value<string>(`SELECT rev::text FROM storage_pool WHERE id = 1`));
    const write = await adminStorageSetBackups(pool, { id: 2, on: true, adminId: null });
    expect(write.rev).toBe(rev + 1);
    await storageBackupCopied(pool, { memberId: 2, file: 'app-20261212T031700Z.dump.gpg', sizeBytes: 100 });
    await storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 });
    const now = Date.now();
    await client.query(
      `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days)
       VALUES (to_timestamp($1 / 1000.0), to_timestamp($2 / 1000.0), 0, 5, 0, 14), (to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0), 1, NULL, 2, 14),
              (to_timestamp($5 / 1000.0), to_timestamp($6 / 1000.0), 0, 5, 0, 14)`,
      [now - 3 * HOUR, now - 3 * HOUR + 60_000, now - 2 * HOUR, now - 2 * HOUR + 1_000, now - 30 * HOUR, now - 30 * HOUR + 1_000],
    );
    const view = await adminStoragePoolView(pool);
    const row = view.members.find((m) => m.id === 2)!;
    expect(row.backup.on).toBe(true);
    expect(row.backup.copies).toBe(2);
    expect(row.backup.newest).toEqual({ file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 });
    expect(row.backup.doneRuns).toHaveLength(1);
    expect(row.backup.doneRuns[0]!.finishedMs - row.backup.doneRuns[0]!.startedMs).toBeGreaterThanOrEqual(59_000);
    expect(view.members.find((m) => m.id === 0)!.backup).toMatchObject({ on: false, copies: 0, newest: null });
    const facts = await adminStorageMember(pool, 2, { lock: false });
    expect(facts!.member.backup.newest?.file).toBe('app-20261213T031700Z.dump.gpg');
    await adminStorageSetBackups(pool, { id: 2, on: false, adminId: null });
    expect(await value<boolean>(`SELECT backups FROM storage_members WHERE id = 2`)).toBe(false);
  });

  it('lists the marked members that are on or off beside the runs, also while there is no run', async (ctx) => {
    if (!ready) ctx.skip();
    await member(2);
    await member(3, 1);
    await member(4, 3);
    await member(5);
    await client.query(`UPDATE storage_members SET backups = true WHERE id IN (2, 3, 4)`);
    await storageBackupCopied(pool, { memberId: 2, file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 });
    const empty = await backupRunsRecent(pool, 30);
    expect(empty.runs).toEqual([]);
    expect(empty.lastDoneMs).toBeNull();
    expect(empty.stores).toEqual([
      { id: 2, name: 'store 2', status: 2, copies: 1, newest: { file: 'app-20261213T031700Z.dump.gpg', sizeBytes: 200 } },
      { id: 3, name: 'store 3', status: 1, copies: 0, newest: null },
    ]);
    await client.query(`INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days) VALUES (now() - interval '1 hour', now(), 0, 5, 0, 14), (now() - interval '2 hours', now() - interval '1 hour', 1, NULL, 2, 14)`);
    const two = await backupRunsRecent(pool, 30);
    expect(two.runs.map((r) => r.outcome)).toEqual([0, 1]);
    expect(two.stores.map((s) => s.id)).toEqual([2, 3]);
    expect((await backupRunsRecent(pool, 1)).runs).toHaveLength(1);
  });
});
