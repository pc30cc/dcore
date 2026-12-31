import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminRevokeRoleHolderSessions,
  adminRevokeSessions,
  adminRoleForUpdate,
  adminRoleHolders,
  adminRoleSetGrants,
  ALERT_PLAY_ACK_WINDOW_MS,
  alertReads,
  backupRunsRecent,
  createPool,
  instrumentPool,
  partitionsOverview,
  runMigrations,
  statementCounter,
  withTransaction,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Migration 0039: the partitions overview reads every partition of the
 * three parents from the catalog (bounds, drop times, estimates, xid age),
 * is executable by the API's group only; the role rules refuse every change
 * of the owner role, '*' elsewhere, users.chats off the admin role, a
 * non-dashboard grant on the analyst role and a move of the keys they name;
 * the role editor's queries take one statement each. Migration 0061: the
 * backup runs, read by the API group alone and written by no application
 * role, listed newest first with the newest done run in one statement.
 * The alert checker's read: the newest run, the newest done one, the
 * oldest one, the partitions made ahead per registered parent (0 for one
 * without any partition) with their oldest transaction age and how far its
 * oldest partition is past its drop time, the server's
 * autovacuum_freeze_max_age, and the granted Play purchases still
 * unacknowledged after 48 hours (started within 30 days), in one statement.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const GROUP_ROLES = ['app_rw', 'app_ro', 'app_maint'] as const;
const DAY_MS = 86_400_000;

describe.skipIf(!hasDatabase)('admin system (migration 0039)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let roles = false;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    roles = true;
    for (const role of GROUP_ROLES) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      try {
        await client.query(`CREATE ROLE ${role} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function scalar<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function refusal(text: string, values: unknown[] = []): Promise<{ code: string | undefined; hint: string | undefined } | null> {
    try {
      await client.query(text, values);
      return null;
    } catch (error) {
      const e = error as { code?: string; hint?: string };
      return { code: e.code, hint: e.hint };
    }
  }

  async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; statements: number }> {
    const { result, tally } = await statementCounter.measure(fn);
    return { value: result, statements: tally.statements };
  }

  describe('partitions_overview()', () => {
    it('lists every partition of the three parents with its bounds, drop time and estimates', async () => {
      const { value: rows, statements } = await counted(() => partitionsOverview(pool));
      expect(statements).toBe(1);
      const parents = [...new Set(rows.map((r) => r.parent))].sort();
      expect(parents).toEqual(['audit_log', 'likes', 'messages']);
      const now = Date.now();
      for (const row of rows) {
        expect(row.name.startsWith(`${row.parent}_p`), row.name).toBe(true);
        // The name carries the first day of the period (UTC), which is the lower bound.
        const day = row.name.slice(-8);
        expect(row.fromMs, row.name).toBe(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8))));
        expect(row.toMs!, row.name).toBeGreaterThan(row.fromMs!);
        expect(row.bytesEstimate).toBeGreaterThanOrEqual(0);
        expect(row.xidAge).toBeGreaterThanOrEqual(0);
      }
      const likes = rows.filter((r) => r.parent === 'likes');
      expect(likes[0]).toMatchObject({ period: 'week', premake: 4, retention: { months: 0, days: 37 } });
      for (const row of likes) {
        expect(row.toMs! - row.fromMs!).toBe(7 * DAY_MS);
        expect(row.dropAfterMs).toBe(row.toMs! + 37 * DAY_MS);
      }
      // The current period and premake ahead of it.
      expect(likes.filter((r) => r.fromMs! > now)).toHaveLength(4);
      expect(likes.filter((r) => r.fromMs! <= now && now < r.toMs!)).toHaveLength(1);
      const messages = rows.filter((r) => r.parent === 'messages');
      expect(messages[0]).toMatchObject({ period: 'month', premake: 3, retention: { months: 12, days: 0 } });
      for (const row of messages) {
        const to = new Date(row.toMs!);
        expect(row.dropAfterMs).toBe(Date.UTC(to.getUTCFullYear() + 1, to.getUTCMonth(), to.getUTCDate()));
      }
      expect(rows.find((r) => r.parent === 'audit_log')?.retention).toEqual({ months: 24, days: 0 });
    });

    it('reads the row estimate only after ANALYZE', async () => {
      const before = await partitionsOverview(pool);
      const current = before.find((r) => r.parent === 'audit_log' && r.fromMs! <= Date.now() && Date.now() < r.toMs!)!;
      expect(current.rowsEstimate).toBeNull();
      await client.query(`INSERT INTO audit_log (id, action, target_type) SELECT id_next(), 'admin.login', 0 FROM generate_series(1, 25)`);
      await client.query(`ANALYZE audit_log`);
      const after = (await partitionsOverview(pool)).find((r) => r.name === current.name)!;
      expect(after.rowsEstimate).toBe(25);
      expect(after.bytesEstimate).toBeGreaterThan(0);
    });

    it('is executable by the API group only, and so are the id helpers it calls', async (ctx) => {
      if (!roles) ctx.skip();
      const execute = (role: string, fn: string) => scalar<boolean>(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS v`, [role, fn]);
      expect(await execute('app_rw', 'partitions_overview()')).toBe(true);
      expect(await execute('app_ro', 'partitions_overview()')).toBe(false);
      expect(await scalar<boolean>(`SELECT has_function_privilege('public', 'partitions_overview()', 'EXECUTE') AS v`)).toBe(false);
      for (const fn of ['id_ms(bigint)', 'id_time(bigint)']) expect(await execute('app_rw', fn), fn).toBe(true);
    });

    it('never waits behind a lock on a partition or a parent (DDL or VACUUM FULL run by hand)', async () => {
      const [first] = await partitionsOverview(pool);
      const holder = new pg.Client({ connectionString: db.url });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE part.${first!.name} IN ACCESS EXCLUSIVE MODE`);
        await holder.query(`LOCK TABLE public.${first!.parent} IN ACCESS EXCLUSIVE MODE`);
        const rows = await withTransaction(pool, async (tx) => {
          await tx.query(`SET LOCAL lock_timeout = '1s'`);
          return partitionsOverview(tx);
        });
        expect(rows.find((r) => r.name === first!.name)).toMatchObject({ fromMs: first!.fromMs, toMs: first!.toMs });
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
    });
  });

  describe('backup_runs (0061)', () => {
    const insert = (values: string) =>
      client.query(`INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days) VALUES ${values}`);

    it('keeps its codes, sizes and keep figures in range; finished_at defaults to now', async () => {
      await client.query('DELETE FROM backup_runs');
      for (const [values, constraint] of [
        [`(now(), now(), 6, 1, 0, 14)`, 'backup_runs_outcome_check'],
        [`(now(), now(), -1, 1, 0, 14)`, 'backup_runs_outcome_check'],
        [`(now(), now(), 0, 1, 3, 14)`, 'backup_runs_offsite_check'],
        [`(now(), now(), 0, -1, 0, 14)`, 'backup_runs_size_bytes_check'],
        [`(now(), now(), 0, 1, 0, 0)`, 'backup_runs_keep_days_check'],
        [`(now(), now(), 0, 1, 0, 3651)`, 'backup_runs_keep_days_check'],
      ] as const) {
        await expect(insert(values), values).rejects.toThrow(constraint);
      }
      expect(await refusal(`INSERT INTO backup_runs (outcome, offsite) VALUES (0, 0)`)).toMatchObject({ code: '23502' });
      expect(
        await scalar<boolean>(
          `INSERT INTO backup_runs (started_at, outcome, size_bytes, offsite, keep_days) VALUES (now() - interval '1 minute', 1, NULL, 2, NULL) RETURNING finished_at = now() AS v`,
        ),
      ).toBe(true);
      await client.query('DELETE FROM backup_runs');
    });

    it('is read by the API group and written by no application role', async (ctx) => {
      if (!roles) ctx.skip();
      const privilege = (role: string, what: string) => scalar<boolean>(`SELECT has_table_privilege($1, 'backup_runs', $2) AS v`, [role, what]);
      expect(await privilege('app_rw', 'SELECT')).toBe(true);
      for (const what of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await privilege('app_rw', what), what).toBe(false);
      for (const role of ['app_ro', 'app_maint']) expect(await privilege(role, 'SELECT'), role).toBe(false);
      const sequence = await scalar<string>(`SELECT pg_get_serial_sequence('public.backup_runs', 'id') AS v`);
      expect(await scalar<boolean>(`SELECT has_sequence_privilege('app_rw', $1, 'USAGE') AS v`, [sequence])).toBe(false);
      const asApi = (statement: string) =>
        withTransaction(pool, async (tx) => {
          await tx.query('SET LOCAL ROLE app_rw');
          return tx.query(statement);
        });
      expect((await asApi('SELECT count(*) FROM backup_runs')).rowCount).toBe(1);
      for (const statement of [
        `INSERT INTO backup_runs (started_at, outcome, offsite) VALUES (now(), 0, 0)`,
        `UPDATE backup_runs SET outcome = 0`,
        `DELETE FROM backup_runs`,
      ]) {
        await expect(asApi(statement), statement).rejects.toMatchObject({ code: '42501' });
      }
    });

    it('lists the newest runs first in one statement, and the newest done run even when it is older than those listed', async () => {
      await client.query('DELETE FROM backup_runs');
      expect(await counted(() => backupRunsRecent(pool, 30))).toEqual({ value: { runs: [], lastDoneMs: null, stores: [], drill: null }, statements: 1 });
      // The one done run, 40 days back; 34 failed runs after it, a day apart; the newest two finished at the same moment.
      await insert(
        [
          `(now() - interval '40 days 1 hour', now() - interval '40 days', 0, 4096, 1, 14)`,
          ...Array.from({ length: 34 }, (_, i) => `(now() - interval '${i + 1} days 5 minutes', now() - interval '${i + 1} days', ${1 + (i % 5)}, ${i % 5 === 0 ? 'NULL' : 2048}, ${i % 3}, 14)`),
          `(now() - interval '1 day 5 minutes', now() - interval '1 day', 2, 1024, 2, 14)`,
        ].join(', '),
      );
      const { value, statements } = await counted(() => backupRunsRecent(pool, 30));
      expect(statements).toBe(1);
      expect(value.runs).toHaveLength(30);
      const finished = value.runs.map((r) => r.finishedMs);
      expect([...finished].sort((a, b) => b - a)).toEqual(finished);
      // Same finish: the later row first.
      expect(value.runs[0]).toMatchObject({ outcome: 2, sizeBytes: 1024, offsite: 2 });
      expect(value.runs[1]).toMatchObject({ outcome: 1, sizeBytes: null, offsite: 0 });
      expect(value.runs[0]!.finishedMs).toBe(value.runs[1]!.finishedMs);
      expect(value.runs[0]!.startedMs).toBe(value.runs[0]!.finishedMs - 5 * 60_000);
      expect(value.runs.every((r) => r.outcome !== 0)).toBe(true);
      const done = await scalar<string>(`SELECT floor(extract(epoch FROM finished_at) * 1000)::bigint::text AS v FROM backup_runs WHERE outcome = 0`);
      expect(value.lastDoneMs).toBe(Number(done));
      expect((await backupRunsRecent(pool, 5)).runs).toHaveLength(5);
      await client.query('DELETE FROM backup_runs');
    });
  });

  describe('restore_drills (0070)', () => {
    const insert = (values: string) =>
      client.query(
        `INSERT INTO restore_drills (started_at, finished_at, outcome, backup_at, size_bytes, restore_ms, restored_users, restored_matches, restored_purchases) VALUES ${values}`,
      );

    it('keeps its codes, sizes, durations and counts in range; finished_at defaults to now', async () => {
      await client.query('DELETE FROM restore_drills');
      for (const [values, constraint] of [
        [`(now(), now(), 7, now(), 1, 1, 1, 1, 1)`, 'restore_drills_outcome_check'],
        [`(now(), now(), -1, now(), 1, 1, 1, 1, 1)`, 'restore_drills_outcome_check'],
        [`(now(), now(), 0, now(), -1, 1, 1, 1, 1)`, 'restore_drills_size_bytes_check'],
        [`(now(), now(), 0, now(), 1, -1, 1, 1, 1)`, 'restore_drills_restore_ms_check'],
        [`(now(), now(), 0, now(), 1, 1, -1, 1, 1)`, 'restore_drills_restored_users_check'],
        [`(now(), now(), 0, now(), 1, 1, 1, -1, 1)`, 'restore_drills_restored_matches_check'],
        [`(now(), now(), 0, now(), 1, 1, 1, 1, -1)`, 'restore_drills_restored_purchases_check'],
      ] as const) {
        await expect(insert(values), values).rejects.toThrow(constraint);
      }
      expect(await refusal(`INSERT INTO restore_drills (outcome) VALUES (0)`)).toMatchObject({ code: '23502' });
      expect(await scalar<boolean>(`INSERT INTO restore_drills (started_at, outcome) VALUES (now() - interval '1 minute', 1) RETURNING finished_at = now() AS v`)).toBe(true);
      await client.query('DELETE FROM restore_drills');
    });

    it('is read by the API group and written by no application role; app_ro cannot read it', async (ctx) => {
      if (!roles) ctx.skip();
      const privilege = (role: string, what: string) => scalar<boolean>(`SELECT has_table_privilege($1, 'restore_drills', $2) AS v`, [role, what]);
      expect(await privilege('app_rw', 'SELECT')).toBe(true);
      for (const what of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await privilege('app_rw', what), what).toBe(false);
      for (const role of ['app_ro', 'app_maint']) expect(await privilege(role, 'SELECT'), role).toBe(false);
      const sequence = await scalar<string>(`SELECT pg_get_serial_sequence('public.restore_drills', 'id') AS v`);
      expect(await scalar<boolean>(`SELECT has_sequence_privilege('app_rw', $1, 'USAGE') AS v`, [sequence])).toBe(false);
      const as = (role: string, statement: string) =>
        withTransaction(pool, async (tx) => {
          await tx.query(`SET LOCAL ROLE ${role}`);
          return tx.query(statement);
        });
      expect((await as('app_rw', 'SELECT count(*) FROM restore_drills')).rowCount).toBe(1);
      await expect(as('app_ro', 'SELECT count(*) FROM restore_drills')).rejects.toMatchObject({ code: '42501' });
      for (const statement of [`INSERT INTO restore_drills (started_at, outcome) VALUES (now(), 0)`, `UPDATE restore_drills SET outcome = 0`, `DELETE FROM restore_drills`]) {
        await expect(as('app_rw', statement), statement).rejects.toMatchObject({ code: '42501' });
      }
    });

    it('rides on the backups card\'s one statement: the newest drill by its key, without its counts', async () => {
      await client.query('DELETE FROM backup_runs');
      await client.query('DELETE FROM restore_drills');
      // Two drills; the newer key first even with the older finish (the key is the order the script wrote them in).
      await insert(
        [
          `(now() - interval '2 days 1 hour', now() - interval '1 hour', 0, now() - interval '3 days', 4096, 61000, 10, 5, 2)`,
          `(now() - interval '1 day 1 hour', now() - interval '1 day', 1, NULL, NULL, NULL, NULL, NULL, NULL)`,
        ].join(', '),
      );
      const { value, statements } = await counted(() => backupRunsRecent(pool, 30));
      expect(statements).toBe(1);
      const ms = (column: string) => scalar<string>(`SELECT floor(extract(epoch FROM ${column}) * 1000)::bigint::text AS v FROM restore_drills WHERE outcome = 1`);
      expect(value.runs).toEqual([]);
      expect(value.drill).toEqual({ startedMs: Number(await ms('started_at')), finishedMs: Number(await ms('finished_at')), outcome: 1, backupMs: null, sizeBytes: null, restoreMs: null });
      await client.query('DELETE FROM restore_drills WHERE outcome = 1');
      const done = (await backupRunsRecent(pool, 30)).drill;
      expect(done).toMatchObject({ outcome: 0, sizeBytes: 4096, restoreMs: 61000 });
      expect(done!.finishedMs - done!.backupMs!).toBeGreaterThan(2 * DAY_MS);
      await client.query('DELETE FROM restore_drills');
    });
  });

  describe('alertReads', () => {
    it('reads the newest backup run, the newest done one and the partitions made ahead in one statement', async () => {
      await client.query('DELETE FROM backup_runs');
      const now = Date.now();
      const overview = await partitionsOverview(pool);
      /** How far `at` is past the oldest drop time of `own` (0: none past, or none kept). */
      const lateOf = (own: typeof overview, at: number) => {
        const drops = own.map((r) => r.dropAfterMs).filter((ms): ms is number => ms !== null);
        return drops.length === 0 ? 0 : Math.max(0, at - Math.min(...drops));
      };
      const parents = [...new Set(overview.map((r) => r.parent))].sort();
      const expected = parents.map((parent) => {
        const own = overview.filter((r) => r.parent === parent);
        return { parent, ahead: own.filter((r) => (r.fromMs ?? 0) > now).length, xidAge: Math.max(0, ...own.map((r) => r.xidAge)), lateMs: lateOf(own, now) };
      });
      expect(expected.find((p) => p.parent === 'likes')?.ahead).toBe(4);
      expect(expected.every((p) => p.xidAge > 0)).toBe(true);
      // Freshly made: nothing past its drop time.
      expect(expected.every((p) => p.lateMs === 0)).toBe(true);
      // The server's setting, read in the same statement as the ages.
      const freezeMaxAge = Number(await scalar<string>('SHOW autovacuum_freeze_max_age'));

      await client.query('DELETE FROM restore_drills');
      const empty = await counted(() => alertReads(pool, now));
      expect(empty.statements).toBe(1);
      // The ages move with every transaction: compared apart, as at least what the overview read.
      const ages = empty.value.ahead.map((p) => p.xidAge);
      expect(empty.value).toEqual({
        newestBackup: null,
        lastDoneMs: null,
        oldestBackupMs: null,
        ahead: expected.map((p, i) => ({ ...p, xidAge: ages[i] })),
        newestDrill: null,
        playUnacknowledged: 0,
        freezeMaxAge,
        danger: { reports: 0, letters: 0, newestMs: null },
      });
      expect(freezeMaxAge).toBeGreaterThan(0);
      expected.forEach((p, i) => expect(ages[i], p.parent).toBeGreaterThanOrEqual(p.xidAge));
      const parentsOf = (reads: { ahead: { parent: string; ahead: number }[] }) => reads.ahead.map(({ parent, ahead }) => ({ parent, ahead }));

      // A done run two days back, then a failed one yesterday.
      await client.query(
        `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days)
         VALUES (now() - interval '2 days 5 minutes', now() - interval '2 days', 0, 4096, 1, 14),
                (now() - interval '1 day 5 minutes', now() - interval '1 day', 3, NULL, 0, 14)`,
      );
      const ms = (outcome: number) => scalar<string>(`SELECT floor(extract(epoch FROM finished_at) * 1000)::bigint::text AS v FROM backup_runs WHERE outcome = $1`, [outcome]);
      const { value, statements } = await counted(() => alertReads(pool, now));
      expect(statements).toBe(1);
      expect({ ...value, ahead: parentsOf(value) }).toEqual({
        newestBackup: { outcome: 3, finishedMs: Number(await ms(3)) },
        lastDoneMs: Number(await ms(0)),
        oldestBackupMs: Number(await ms(0)),
        ahead: parentsOf({ ahead: expected }),
        newestDrill: null,
        playUnacknowledged: 0,
        freezeMaxAge,
        danger: { reports: 0, letters: 0, newestMs: null },
      });

      // The newest restore drill, by its key, in the same statement.
      await client.query(
        `INSERT INTO restore_drills (started_at, finished_at, outcome) VALUES (now() - interval '40 days', now() - interval '40 days', 0), (now() - interval '3 days', now() - interval '3 days', 3)`,
      );
      const drillMs = await scalar<string>(`SELECT floor(extract(epoch FROM finished_at) * 1000)::bigint::text AS v FROM restore_drills WHERE outcome = 3`);
      const withDrill = await counted(() => alertReads(pool, now));
      expect(withDrill.statements).toBe(1);
      expect(withDrill.value.newestDrill).toEqual({ outcome: 3, finishedMs: Number(drillMs) });
      await client.query('DELETE FROM restore_drills');

      // Seen from a year on, nothing is made ahead any more, and each parent with a retention is that far past its oldest drop time.
      const later = await alertReads(pool, now + 400 * DAY_MS);
      expect(later.ahead.every((p) => p.ahead === 0)).toBe(true);
      expect(later.ahead.map((p) => p.parent)).toEqual(expected.map((p) => p.parent));
      expect(later.ahead.map((p) => p.lateMs)).toEqual(parents.map((parent) => lateOf(overview.filter((r) => r.parent === parent), now + 400 * DAY_MS)));
      expect(later.ahead.some((p) => p.lateMs > 0)).toBe(true);
      await client.query('DELETE FROM backup_runs');
    });

    it('counts 0 ahead for a registered parent with no partition at all, read by the API group too', async () => {
      await client.query('CREATE TABLE alert_probe (id bigint NOT NULL) PARTITION BY RANGE (id)');
      await client.query(`INSERT INTO partitioned_tables (parent, period, premake) VALUES ('alert_probe', 'week', 2)`);
      try {
        const now = Date.now();
        expect((await partitionsOverview(pool)).some((r) => r.parent === 'alert_probe')).toBe(false);
        const { value, statements } = await counted(() => alertReads(pool, now));
        expect(statements).toBe(1);
        expect(value.ahead.find((p) => p.parent === 'alert_probe')).toEqual({ parent: 'alert_probe', ahead: 0, xidAge: 0, lateMs: 0 });
        expect(value.ahead.map((p) => p.parent)).toEqual(['alert_probe', 'audit_log', 'likes', 'messages']);
        if (roles) {
          const asApi = await withTransaction(pool, async (tx) => {
            await tx.query('SET LOCAL ROLE app_rw');
            return alertReads(tx, now);
          });
          expect(asApi.ahead.map(({ parent, ahead }) => ({ parent, ahead }))).toEqual(value.ahead.map(({ parent, ahead }) => ({ parent, ahead })));
        }
      } finally {
        await client.query(`DELETE FROM partitioned_tables WHERE parent = 'alert_probe'`);
        await client.query('DROP TABLE alert_probe');
      }
    });

    it('reads how far a parent\'s oldest partition is past its drop time: 3 days, then 1 day once it is dropped, then none', async () => {
      const now = Date.now();
      const HOUR_MS = 3_600_000;
      /** The id bound of a time (as id_floor()). */
      const idOf = (ms: number) => String((BigInt(ms) - 1_767_225_600_000n) << 22n);
      await client.query('CREATE TABLE alert_late (id bigint NOT NULL) PARTITION BY RANGE (id)');
      await client.query(`INSERT INTO partitioned_tables (parent, period, premake, retention) VALUES ('alert_late', 'week', 2, interval '7 days')`);
      try {
        // Drop time = the upper bound plus the 7 days' retention: 3 days 2 hours ago, 1 day 2 hours ago, and next week.
        const bounds = [now - 17 * DAY_MS, now - 10 * DAY_MS - 2 * HOUR_MS, now - 8 * DAY_MS - 2 * HOUR_MS, now + 7 * DAY_MS];
        for (const [i, name] of ['alert_late_a', 'alert_late_b', 'alert_late_c'].entries()) {
          await client.query(`CREATE TABLE ${name} PARTITION OF alert_late FOR VALUES FROM (${idOf(bounds[i]!)}) TO (${idOf(bounds[i + 1]!)})`);
        }
        const lateNow = async () => {
          const { value, statements } = await counted(() => alertReads(pool, now));
          expect(statements).toBe(1);
          const own = (await partitionsOverview(pool)).filter((r) => r.parent === 'alert_late');
          const late = value.ahead.find((p) => p.parent === 'alert_late')!.lateMs;
          expect(late).toBe(Math.max(0, now - Math.min(...own.map((r) => r.dropAfterMs!))));
          return late;
        };
        expect(Math.floor((await lateNow()) / DAY_MS)).toBe(3);
        await client.query('DROP TABLE alert_late_a');
        expect(Math.floor((await lateNow()) / DAY_MS)).toBe(1);
        await client.query('DROP TABLE alert_late_b');
        expect(await lateNow()).toBe(0);
        // Every application group reads it.
        if (roles) {
          const asApi = await withTransaction(pool, async (tx) => {
            await tx.query('SET LOCAL ROLE app_rw');
            return alertReads(tx, now + 30 * DAY_MS);
          });
          expect(asApi.ahead.find((p) => p.parent === 'alert_late')!.lateMs).toBeGreaterThan(2 * DAY_MS);
        }
      } finally {
        await client.query(`DELETE FROM partitioned_tables WHERE parent = 'alert_late'`);
        await client.query('DROP TABLE alert_late');
      }
    });
  });

  describe('alertReads, the Play purchases still unacknowledged', () => {
    it('counts granted Play purchases neither acknowledged nor consumed 48 hours after their start, on the owed index, read by the API group too', async () => {
      const user = await scalar<string>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-01-01', 3, 2, 30, 'IR') RETURNING id::text AS v`);
      const sub = (store: number) => scalar<number>(`SELECT id AS v FROM store_products WHERE store = $1 AND kind = 1 LIMIT 1`, [store]);
      const playSub = await sub(1);
      const bazaarSub = await sub(2);
      const pack = await scalar<number>(
        `INSERT INTO store_products (store, kind, grant_item, grant_qty, product_id) VALUES (1, 2, 1, 5, 'alert.probe.pack') RETURNING id AS v`,
      );
      const now = Date.now();
      const purchase = async (
        tag: string,
        p: { store?: number; kind?: number; state: number; product: number; hoursAgo: number; acknowledged?: boolean; consumed?: boolean; owner?: boolean },
      ) => {
        const kind = p.kind ?? 1;
        await client.query(
          `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, acknowledged_at, consumed_at, product_ref, store, kind, state, token_hash, token)
           VALUES (id_next(), $1, to_timestamp($2::double precision / 1000), CASE WHEN $3::smallint = 1 THEN now() + interval '20 days' END,
                   CASE WHEN $4 THEN now() END, CASE WHEN $5 THEN now() END, $6, $7, $3, $8, sha256(convert_to($9, 'UTF8')), $9)`,
          [p.owner === false ? null : user, now - p.hoursAgo * 3_600_000, kind, p.acknowledged ?? false, p.consumed ?? false, p.product, p.store ?? 1, p.state, `alert-probe-${tag}`],
        );
      };
      try {
        // Counted: an active Play subscription and a purchased Play pack, both past 48 hours.
        await purchase('sub-late', { state: 2, product: playSub, hoursAgo: 49 });
        await purchase('grace-late', { state: 4, product: playSub, hoursAgo: 72 });
        await purchase('pack-late', { kind: 2, state: 12, product: pack, hoursAgo: 49 });
        // Counted: within the 30 days read.
        await purchase('sub-month', { state: 2, product: playSub, hoursAgo: 29 * 24 });
        // Not counted: within 48 hours, acknowledged, consumed, Bazaar, not granting, or nobody's yet.
        await purchase('sub-recent', { state: 2, product: playSub, hoursAgo: 47 });
        await purchase('sub-acked', { state: 2, product: playSub, hoursAgo: 49, acknowledged: true });
        await purchase('pack-consumed', { kind: 2, state: 10, product: pack, hoursAgo: 49, consumed: true, acknowledged: true });
        await purchase('bazaar', { store: 2, state: 2, product: bazaarSub, hoursAgo: 49 });
        await purchase('expired', { state: 7, product: playSub, hoursAgo: 49 });
        await purchase('on-hold', { state: 5, product: playSub, hoursAgo: 49 });
        await purchase('pending', { state: 1, product: playSub, hoursAgo: 49 });
        await purchase('unclaimed', { state: 11, product: playSub, hoursAgo: 49, owner: false });
        // Not counted: started over 30 days ago (the read stays bounded).
        await purchase('sub-old', { state: 2, product: playSub, hoursAgo: 31 * 24 });
        expect(ALERT_PLAY_ACK_WINDOW_MS).toBe(30 * DAY_MS);

        const { value, statements } = await counted(() => alertReads(pool, now));
        expect(statements).toBe(1);
        expect(value.playUnacknowledged).toBe(4);
        // Seen 2 days earlier, only the month-old ones were past 48 hours, the 31-day one then within the 30 days.
        expect((await alertReads(pool, now - 2 * DAY_MS)).playUnacknowledged).toBe(2);
        if (roles) {
          const asApi = await withTransaction(pool, async (tx) => {
            await tx.query('SET LOCAL ROLE app_rw');
            return alertReads(tx, now);
          });
          expect(asApi.playUnacknowledged).toBe(4);
        }

        // The statement reads the purchases through the owed index (its predicate repeated), never the table.
        let statement: { text: string; values?: unknown[] } | null = null;
        await alertReads(
          {
            query: (config) => {
              statement = { text: config.text, values: config.values as unknown[] };
              return pool.query(config);
            },
          },
          now,
        );
        await client.query('BEGIN');
        try {
          await client.query('SET LOCAL enable_seqscan = off');
          const { rows } = await client.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${statement!.text}`, statement!.values);
          const plan = JSON.stringify(rows[0]!['QUERY PLAN']);
          expect(plan).toContain('store_purchases_owed_idx');
          expect(plan).not.toMatch(/"Seq Scan"[^}]*"Relation Name":"store_purchases"/);
        } finally {
          await client.query('ROLLBACK');
        }
      } finally {
        await client.query(`DELETE FROM store_purchases WHERE token LIKE 'alert-probe-%'`);
        await client.query(`DELETE FROM store_products WHERE product_id = 'alert.probe.pack'`);
        await client.query('DELETE FROM users WHERE id = $1', [user]);
      }
    });
  });

  describe('the role rules', () => {
    const refused = (hint: string) => ({ code: '23514', hint });

    it('keeps the owner role as it is: no grant added, changed or removed, never renamed or deleted', async () => {
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (1, 'users.read')`)).toEqual(refused('owner_role'));
      expect(await refusal(`DELETE FROM admin_role_permissions WHERE role_id = 1`)).toEqual(refused('owner_role'));
      expect(await refusal(`UPDATE admin_role_permissions SET permission = 'users.*' WHERE role_id = 1`)).toEqual(refused('owner_role'));
      expect(await refusal(`UPDATE admin_role_permissions SET role_id = 1 WHERE role_id = 7`)).toEqual(refused('owner_role'));
      expect(await refusal(`UPDATE admin_roles SET key = 'boss' WHERE id = 1`)).toEqual(refused('owner_role'));
      expect(await refusal(`DELETE FROM admin_roles WHERE id = 1`)).toEqual(refused('owner_role'));
      expect(await scalar<string[]>(`SELECT array_agg(permission) AS v FROM admin_role_permissions WHERE role_id = 1`)).toEqual(['*']);
    });

    it("gives '*' to no other role, users.chats to the admin role only, the analyst dashboards only", async () => {
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (4, '*')`)).toEqual(refused('owner_grant'));
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (2, '*')`)).toEqual(refused('owner_grant'));
      for (const role of [3, 4, 5, 6, 7]) {
        expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES ($1, 'users.chats')`, [role]), String(role)).toEqual(refused('chats_admin_only'));
      }
      expect(await refusal(`UPDATE admin_role_permissions SET permission = 'users.chats' WHERE role_id = 4 AND permission = 'users.read'`)).toEqual(refused('chats_admin_only'));
      for (const grant of ['users.read', 'config.read', 'audit.read', 'dashboardx.read']) {
        expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (7, $1)`, [grant]), grant).toEqual(refused('analyst_dashboards_only'));
      }
      // Allowed: dashboards on the analyst, users.chats on the admin role (already there: the insert is a no-op), any other grant elsewhere.
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (7, 'dashboard.*')`)).toBeNull();
      expect(await refusal(`DELETE FROM admin_role_permissions WHERE role_id = 7 AND permission = 'dashboard.*'`)).toBeNull();
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (2, 'users.chats') ON CONFLICT DO NOTHING`)).toBeNull();
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (4, 'campaigns.read')`)).toBeNull();
      expect(await refusal(`DELETE FROM admin_role_permissions WHERE role_id = 4 AND permission = 'campaigns.read'`)).toBeNull();
      // Taking users.chats from the admin role is allowed (and put back).
      expect(await refusal(`DELETE FROM admin_role_permissions WHERE role_id = 2 AND permission = 'users.chats'`)).toBeNull();
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (2, 'users.chats')`)).toBeNull();
    });

    it('applies the rules to a new role too, and keeps the keys they name in place', async () => {
      await client.query(`INSERT INTO admin_roles (id, key, names) VALUES (60, 'night_shift', '{}')`);
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (60, 'users.chats')`)).toEqual(refused('chats_admin_only'));
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (60, '*')`)).toEqual(refused('owner_grant'));
      expect(await refusal(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (60, 'reports.read')`)).toBeNull();
      for (const key of ['admin', 'analyst', 'superadmin']) {
        expect(await refusal(`UPDATE admin_roles SET key = $1 WHERE id = 60`, [key]), key).toEqual(refused('role_key'));
      }
      expect(await refusal(`UPDATE admin_roles SET key = 'chat_admin' WHERE id = 2`)).toEqual(refused('role_key'));
      expect(await refusal(`UPDATE admin_roles SET key = 'readers' WHERE id = 7`)).toEqual(refused('role_key'));
      expect(await refusal(`UPDATE admin_roles SET key = 'evening_shift', names = '{"en": "Evening"}' WHERE id = 60`)).toBeNull();
      expect(await refusal(`UPDATE admin_roles SET names = '{"en": "Owner"}' WHERE id = 1`)).toBeNull();
      expect(await refusal(`DELETE FROM admin_roles WHERE id = 60`)).toBeNull();
      await client.query(`UPDATE admin_roles SET names = '{"en": "Super admin", "fa": "مدیر ارشد", "tr": "Süper yönetici"}' WHERE id = 1`);
    });

    it('runs again as a no-op', async () => {
      const before = await scalar<string>(`SELECT string_agg(role_id || ':' || permission, ',' ORDER BY role_id, permission) AS v FROM admin_role_permissions`);
      await client.query(readFileSync(join(MIGRATIONS, '0039_admin_system.sql'), 'utf8'));
      expect(await scalar<string>(`SELECT string_agg(role_id || ':' || permission, ',' ORDER BY role_id, permission) AS v FROM admin_role_permissions`)).toBe(before);
      expect(await scalar<number>(`SELECT count(*)::int AS v FROM pg_trigger WHERE tgname IN ('admin_role_permissions_rules', 'admin_roles_rules')`)).toBe(2);
    });
  });

  describe('adminRevokeSessions', () => {
    it('signs out live sessions only: an expired one is not returned, not counted and keeps no revoke mark', async () => {
      const admin = Number(
        (await client.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('revoke@example.com', 'Revoke', NULL) RETURNING id`)).rows[0]!.id,
      );
      const session = async (expiresIn: string) =>
        (
          await client.query<{ id: string }>(
            `INSERT INTO admin_sessions (id, admin_id, expires_at, refresh_hash) VALUES (id_next(), $1, now() + $2::interval, decode(repeat('ef', 32), 'hex')) RETURNING id::text`,
            [admin, expiresIn],
          )
        ).rows[0]!.id;
      const current = await session('1 day');
      const live = await session('1 day');
      const expired = await session('-1 hour');
      const other = await session('1 day');
      const lapsed = await session('-1 minute');
      await withTransaction(pool, async (tx) => {
        // One session: an expired one is no live session.
        expect(await adminRevokeSessions(tx, { sessionId: expired, adminId: admin }, 1)).toEqual([]);
        expect(await adminRevokeSessions(tx, { sessionId: live, adminId: admin }, 1)).toEqual([live]);
        // Every other session: the expired ones are left out.
        const all = await counted(() => adminRevokeSessions(tx, { adminId: admin, exceptSessionId: current }, 4));
        expect(all.statements).toBe(1);
        expect(all.value).toEqual([other]);
        const { rows } = await tx.query<{ id: string; reason: number | null }>(`SELECT id::text, revoke_reason AS reason FROM admin_sessions WHERE admin_id = $1`, [admin]);
        expect(Object.fromEntries(rows.map((r) => [r.id, r.reason]))).toEqual({ [current]: null, [live]: 1, [expired]: null, [other]: 4, [lapsed]: null });
        throw new Error('rollback');
      }).catch((error: unknown) => {
        if ((error as Error).message !== 'rollback') throw error;
      });
      await client.query(`DELETE FROM admin_users WHERE id = $1`, [admin]);
    });
  });

  describe('the role editor queries', () => {
    it('locks a role (then reads its grants and holders), sets them exactly, signs its live holders out and counts them', async () => {
      const admins: number[] = [];
      for (const [i, disabled] of [[1, false], [2, false], [3, true]] as const) {
        const { rows } = await client.query<{ id: number }>(
          `INSERT INTO admin_users (email, display_name, password_hash, disabled_at) VALUES ($1, 'Support', NULL, CASE WHEN $2 THEN now() END) RETURNING id`,
          [`support-${i}@example.com`, disabled],
        );
        admins.push(Number(rows[0]!.id));
        await client.query(`INSERT INTO admin_user_roles (admin_id, role_id) VALUES ($1, 4)`, [rows[0]!.id]);
        await client.query(
          `INSERT INTO admin_sessions (id, admin_id, expires_at, refresh_hash) VALUES (id_next(), $1, now() + interval '1 day', decode(repeat('ab', 32), 'hex'))`,
          [rows[0]!.id],
        );
      }
      // A session that has expired (never refreshed again) is left as it is.
      await client.query(
        `INSERT INTO admin_sessions (id, admin_id, expires_at, refresh_hash) VALUES (id_next(), $1, now() - interval '1 day', decode(repeat('cd', 32), 'hex'))`,
        [admins[1]],
      );
      const other = (await client.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('support-4@example.com', 'Both', NULL) RETURNING id`)).rows[0]!.id;
      await client.query(`INSERT INTO admin_user_roles (admin_id, role_id) VALUES ($1, 4), ($1, 5)`, [other]);
      await withTransaction(pool, async (tx) => {
        const locked = await counted(() => adminRoleForUpdate(tx, 'support'));
        expect(locked.statements).toBe(2);
        expect(locked.value).toMatchObject({ id: 4, key: 'support', grants: ['dashboard.read', 'support.*', 'users.basics', 'users.read'] });
        // Every holder's roles, disabled ones too (here: three support-only holders and one with finance as well).
        expect(locked.value!.holders.map((roles) => roles.join('+')).sort()).toEqual(['finance+support', 'support', 'support', 'support']);
        expect(locked.value!.names['en']).toBe('Support');
        expect(await adminRoleForUpdate(tx, 'nobody')).toBeNull();

        const set = await counted(() => adminRoleSetGrants(tx, 4, ['campaigns.read', 'dashboard.read', 'support.*', 'users.basics']));
        expect(set.statements).toBe(1);
        expect(set.value).toEqual({ added: ['campaigns.read'], removed: ['users.read'] });
        expect((await adminRoleSetGrants(tx, 4, ['campaigns.read', 'dashboard.read', 'support.*', 'users.basics']))).toEqual({ added: [], removed: [] });

        const out = await counted(() => adminRevokeRoleHolderSessions(tx, 4, 4, admins[0]!));
        expect(out.statements).toBe(1);
        expect(out.value.admins).toBe(2);
        expect(out.value.sessionIds).toHaveLength(2);
        const { rows } = await tx.query<{ admin_id: number; reason: number | null; live: boolean }>(
          `SELECT admin_id, revoke_reason AS reason, expires_at > now() AS live FROM admin_sessions WHERE admin_id = ANY($1::int[]) ORDER BY admin_id, expires_at DESC`,
          [admins],
        );
        expect(rows.map((r) => [Number(r.admin_id), r.live, r.reason])).toEqual([
          [admins[0], true, null],
          [admins[1], true, 4],
          [admins[1], false, null],
          [admins[2], true, 4],
        ]);

        const holders = await counted(() => adminRoleHolders(tx));
        expect(holders.statements).toBe(1);
        expect(holders.value.find((h) => h.key === 'support')).toEqual({ key: 'support', admins: 3 });
        expect(holders.value.map((h) => h.key).slice(0, 7)).toEqual(['superadmin', 'admin', 'moderator', 'support', 'finance', 'marketing', 'analyst']);
        // Undone: the suite's database keeps its seeds.
        throw new Error('rollback');
      }).catch((error: unknown) => {
        if ((error as Error).message !== 'rollback') throw error;
      });
      expect(await scalar<string[]>(`SELECT array_agg(permission ORDER BY permission) AS v FROM admin_role_permissions WHERE role_id = 4`)).toEqual(['dashboard.read', 'support.*', 'users.basics', 'users.read']);
    });

    it('reads the grants after the lock: a save that waited sees what the one before it committed', async () => {
      const first = new pg.Client({ connectionString: db.url });
      await first.connect();
      try {
        await first.query('BEGIN');
        await first.query(`SELECT id FROM admin_roles WHERE key = 'marketing' FOR UPDATE`);
        await first.query(`DELETE FROM admin_role_permissions WHERE role_id = 6 AND permission = 'content.read'`);
        const second = withTransaction(pool, async (tx) => {
          const locked = await adminRoleForUpdate(tx, 'marketing');
          throw Object.assign(new Error('rollback'), { locked });
        }).catch((error: unknown) => (error as { locked?: { grants: string[] } }).locked);
        // The second one waits for the row lock, then the first one commits.
        for (let i = 0; i < 100; i += 1) {
          const waiting = await scalar<number>(`SELECT count(*)::int AS v FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
          if (waiting > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await first.query('COMMIT');
        expect((await second)?.grants).toEqual(['campaigns.*', 'dashboard.read']);
      } finally {
        await first.query('ROLLBACK').catch(() => undefined);
        await first.end();
        await client.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (6, 'content.read') ON CONFLICT DO NOTHING`);
      }
    });

    it('lets the trigger refuse what the editor writes when it breaks a rule', async () => {
      const error = await withTransaction(pool, (tx) => adminRoleSetGrants(tx, 7, ['dashboard.read', 'users.read'])).catch((e: unknown) => e as { code?: string; hint?: string });
      expect(error).toMatchObject({ code: '23514', hint: 'analyst_dashboards_only' });
    });
  });
});
