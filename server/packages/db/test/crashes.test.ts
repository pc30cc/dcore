import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  crashGet,
  crashList,
  crashListStatement,
  crashNote,
  crashPrune,
  crashSolve,
  createPool,
  instrumentPool,
  runMigrations,
  statementCounter,
  type CrashFaultRow,
  type CrashListOptions,
  type CrashNoteInput,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Migration 0086: a report is one statement that counts its fault, build,
 * day and facets and keeps the newest few stacks; a flood of made-up faults
 * stops at the hour's limit while known ones still count; "solved" ends by
 * itself when a build that should carry the fix reports the fault; the list
 * pages by one index; the sweep deletes what is older than its cutoff; no
 * column could name a person, and the application's roles hold only what
 * they need.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const GROUP_ROLES = ['app_rw', 'app_ro', 'app_maint'] as const;
const DAY_MS = 86_400_000;
const LIMITS = { builds: 50, days: 30, values: 10 };

describe.skipIf(!hasDatabase)('crash reports (migration 0086)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let adminId: number;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of GROUP_ROLES) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      await client.query(`CREATE ROLE ${role} NOLOGIN`).catch(() => undefined);
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 4 }));
    const { rows } = await client.query(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('crash@example.com', 'Sara', '$argon2id$x') RETURNING id`);
    adminId = Number((rows[0] as { id: number }).id);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('TRUNCATE app_faults CASCADE');
  });

  const report = (name: string, over: Partial<CrashNoteInput> = {}): CrashNoteInput => ({
    fingerprint: createHash('sha256').update(name).digest().subarray(0, 16),
    kind: 1,
    error: 'java.lang.IllegalStateException',
    place: `${name}.a`,
    build: 40,
    buildName: '1.4.0',
    store: 2,
    atMs: Date.now(),
    phone: 'samsung SM-A546E',
    android: '14',
    screen: 'Chat',
    freeMb: 512,
    lowMemory: false,
    openSeconds: 30,
    stack: `java.lang.IllegalStateException\n\tat ${name}.a(SourceFile:12)`,
    ...over,
  });
  const note = async (name: string, over: Partial<CrashNoteInput> = {}) => (await crashNote(pool, report(name, over)))!;
  const get = async (id: string) => (await crashGet(pool, id, LIMITS))!;
  const listOptions = (over: Partial<CrashListOptions> = {}): CrashListOptions => ({ state: 'open', kind: null, build: null, cursor: null, limit: 20, overview: null, ...over });
  const rows = async (text: string, values: unknown[] = []) => (await client.query(text, values)).rows as Record<string, unknown>[];

  describe('a report', () => {
    it('is one statement, and gathers under its fault by build, day and where it happened', async () => {
      const { result, tally } = await statementCounter.measure(() => crashNote(pool, report('a.b')));
      expect(tally.statements).toBe(1);
      expect(result).toEqual({ faultId: expect.stringMatching(/^[0-9]+$/) as string, isNew: true, isAdded: true });
      const today = Date.now();
      await note('a.b', { atMs: today - DAY_MS, phone: 'Xiaomi 2201117TG', android: '13', screen: 'Deck', lowMemory: true });
      await note('a.b', { build: 41, buildName: '1.4.1', phone: 'Xiaomi 2201117TG', store: 1 });
      const other = await note('c.d');
      expect(other.faultId).not.toBe(result!.faultId);

      const fault = await get(result!.faultId);
      expect(fault).toMatchObject({
        kind: 1,
        error: 'java.lang.IllegalStateException',
        place: 'a.b.a',
        reports: 3,
        days: 2,
        phones: 2,
        lowMemory: 1,
        firstBuild: 40,
        lastBuild: 41,
        lastBuildReports: 1,
        solvedBuild: null,
        returned: false,
      });
      expect(fault.firstSeenAtMs).toBeLessThan(fault.lastSeenAtMs);
      expect(fault.builds.map((b) => [b.build, b.name, b.reports])).toEqual([[41, '1.4.1', 1], [40, '1.4.0', 2]]);
      expect(fault.dayReports.map((d) => d.reports)).toEqual([1, 2]);
      expect(fault.byPhone).toEqual([{ value: 'Xiaomi 2201117TG', reports: 2 }, { value: 'samsung SM-A546E', reports: 1 }]);
      expect(fault.byAndroid).toEqual([{ value: '14', reports: 2 }, { value: '13', reports: 1 }]);
      expect(fault.byScreen).toEqual([{ value: 'Chat', reports: 2 }, { value: 'Deck', reports: 1 }]);
      expect(fault.byStore).toEqual([{ value: '2', reports: 2 }, { value: '1', reports: 1 }]);
      expect(fault.samples).toHaveLength(3);
      expect(fault.samples[0]).toMatchObject({ build: 41, buildName: '1.4.1', store: 1, phone: 'Xiaomi 2201117TG', freeMb: 512, openSeconds: 30, stack: 'java.lang.IllegalStateException\n\tat a.b.a(SourceFile:12)' });
    });

    it('leaves out what the app did not say, and a time in the future counts as now', async () => {
      const { faultId } = await note('a.b', { phone: null, android: null, screen: null, freeMb: null, openSeconds: null, error: null, place: null, stack: '', atMs: Date.now() + 5 * DAY_MS });
      const fault = await get(faultId);
      expect(fault).toMatchObject({ error: null, place: null, phones: 0, byPhone: [], byAndroid: [], byScreen: [], byStore: [{ value: '2', reports: 1 }] });
      expect(fault.lastSeenAtMs).toBeLessThanOrEqual(Date.now() + 1_000);
      expect(fault.samples[0]).toMatchObject({ phone: null, android: null, screen: null, freeMb: null, openSeconds: null, stack: '' });
    });

    it('keeps the newest five stacks, a new one only every ten minutes unless the build is newer', async () => {
      const { faultId } = await note('a.b');
      for (let i = 0; i < 9; i += 1) await note('a.b', { stack: `\tat a.b.a(SourceFile:${i})` });
      let fault = await get(faultId);
      expect(fault.reports).toBe(10);
      expect(fault.samples).toHaveLength(5);
      expect(fault.samples[0]!.stack).toBe('\tat a.b.a(SourceFile:3)');
      await note('a.b', { build: 41, stack: '\tat a.b.a(SourceFile:77)' });
      await note('a.b', { build: 41, stack: '\tat a.b.a(SourceFile:78)' });
      fault = await get(faultId);
      expect(fault.samples.map((s) => s.build)).toEqual([41, 40, 40, 40, 40]);
      expect(fault.samples[0]!.stack).toBe('\tat a.b.a(SourceFile:77)');
      await client.query(`UPDATE app_fault_samples SET added_at = added_at - interval '11 minutes'`);
      await note('a.b', { build: 40, stack: '\tat a.b.a(SourceFile:79)' });
      fault = await get(faultId);
      expect(fault.samples).toHaveLength(5);
      expect(fault.samples[0]!.stack).toBe('\tat a.b.a(SourceFile:79)');
    });

    it('tells a hundred phones apart and counts the rest together', async () => {
      const { faultId } = await note('a.b', { phone: 'phone 0' });
      for (let i = 1; i <= 104; i += 1) await note('a.b', { phone: `phone ${i}` });
      await note('a.b', { phone: 'phone 7' });
      const kept = await rows('SELECT value, reports::integer AS reports FROM app_fault_facets WHERE fault_id = $1 AND facet = 1', [faultId]);
      expect(kept).toHaveLength(101);
      expect(kept.find((r) => r['value'] === '')!['reports']).toBe(5);
      expect(kept.find((r) => r['value'] === 'phone 7')!['reports']).toBe(2);
      // The page lists the most reported; the unnamed rest comes last, whatever its count.
      expect((await get(faultId)).byPhone[0]).toEqual({ value: 'phone 7', reports: 2 });
    });

    it('stops at a hundred new faults an hour, and still counts the ones it knows', async () => {
      const { faultId } = await note('known');
      for (let i = 1; i < 100; i += 1) await note(`flood${i}`);
      expect(await crashNote(pool, report('one.too.many'))).toBeNull();
      expect(await note('known')).toEqual({ faultId, isNew: true, isAdded: false });
      expect((await get(faultId)).reports).toBe(2);
      expect((await rows('SELECT count(id)::integer AS n FROM app_faults'))[0]!['n']).toBe(100);
      await client.query(`UPDATE app_faults SET added_at = added_at - interval '61 minutes'`);
      expect(await crashNote(pool, report('one.too.many'))).not.toBeNull();
    });

    it('adds no fault where the caller has no place for one, still counts the known ones, and says which report added it', async () => {
      expect(await crashNote(pool, report('a.b'), false)).toBeNull();
      expect(await rows('SELECT id FROM app_faults')).toEqual([]);
      const first = await crashNote(pool, report('a.b'), true);
      expect(first).toEqual({ faultId: first!.faultId, isNew: true, isAdded: true });
      expect(await crashNote(pool, report('a.b'), false)).toEqual({ faultId: first!.faultId, isNew: true, isAdded: false });
      expect((await get(first!.faultId)).reports).toBe(2);
    });

    it('counts reports of one fault that arrive at once, each once', async () => {
      await Promise.all(Array.from({ length: 24 }, (_, i) => note('a.b', { build: 40 + (i % 3) })));
      const [{ id }] = (await rows('SELECT id::text AS id FROM app_faults')) as [{ id: string }];
      const fault = await get(id);
      expect(fault).toMatchObject({ reports: 24, days: 1, lastBuild: 42, lastBuildReports: 8 });
      expect(fault.builds.map((b) => b.reports)).toEqual([8, 8, 8]);
    });

    it('is new for a week', async () => {
      const { faultId } = await note('a.b');
      await client.query(`UPDATE app_faults SET added_at = now() - interval '8 days' WHERE id = $1`, [faultId]);
      expect(await note('a.b')).toEqual({ faultId, isNew: false, isAdded: false });
    });
  });

  describe('solved', () => {
    it('stays solved while only older builds report it, and comes back by itself with the build that should carry the fix', async () => {
      const { faultId } = await note('a.b');
      const { result, tally } = await statementCounter.measure(() => crashSolve(pool, faultId, 42, adminId));
      expect(tally.statements).toBe(1);
      expect(result.before).toMatchObject({ solvedBuild: null });
      expect(result.after).toMatchObject({ solvedBuild: 42, returned: false });
      expect((await get(faultId)).solvedBy).toEqual({ id: String(adminId), displayName: 'Sara' });

      await client.query(`UPDATE app_faults SET added_at = now() - interval '30 days'`);
      expect(await note('a.b', { build: 41 })).toEqual({ faultId, isNew: false, isAdded: false });
      expect(await get(faultId)).toMatchObject({ solvedBuild: 42, returned: false, returnedAtMs: null });
      expect(await note('a.b', { build: 42 })).toEqual({ faultId, isNew: true, isAdded: false });
      const back = await get(faultId);
      expect(back).toMatchObject({ solvedBuild: 42, returned: true });
      await note('a.b', { build: 43 });
      expect((await get(faultId)).returnedAtMs).toBe(back.returnedAtMs);
    });

    it('is refused in a build that already reported it, and changes nothing twice', async () => {
      const { faultId } = await note('a.b', { build: 41 });
      expect(await crashSolve(pool, faultId, 41, adminId)).toMatchObject({ before: { lastBuild: 41 }, after: null });
      expect((await crashSolve(pool, faultId, 42, adminId)).after).not.toBeNull();
      expect((await crashSolve(pool, faultId, 42, adminId)).after).toBeNull();
      expect((await crashSolve(pool, faultId, null, adminId)).after).toMatchObject({ solvedBuild: null });
      expect((await crashSolve(pool, faultId, null, adminId)).after).toBeNull();
      expect(await get(faultId)).toMatchObject({ solvedBuild: null, solvedBy: null, solvedAtMs: null });
      expect(await crashSolve(pool, '999999999', 42, adminId)).toEqual({ before: null, after: null });
    });

    it('keeps its answer when the admin is deleted', async () => {
      const { faultId } = await note('a.b');
      const { rows: made } = await client.query(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('gone@example.com', 'Gone', '$argon2id$x') RETURNING id`);
      const gone = Number((made[0] as { id: number }).id);
      await crashSolve(pool, faultId, 42, gone);
      await client.query('DELETE FROM admin_users WHERE id = $1', [gone]);
      expect(await get(faultId)).toMatchObject({ solvedBuild: 42, solvedBy: null });
    });
  });

  describe('the list', () => {
    it('shows the newest build first, the most reported of it first, and pages without a gap', async () => {
      const a = await note('a.a', { build: 40 });
      await note('a.a', { build: 40 });
      const b = await note('b.b', { build: 42 });
      const c = await note('c.c', { build: 42 });
      await note('c.c', { build: 42 });
      const d = await note('d.d', { build: 41, kind: 2 });
      const { result, tally } = await statementCounter.measure(() => crashList(pool, listOptions({ overview: { builds: 20, days: 14 } })));
      expect(tally.statements).toBe(1);
      expect(result.faults.map((f) => f.id)).toEqual([c.faultId, b.faultId, d.faultId, a.faultId]);
      expect(result.overview!.builds).toEqual([
        { build: 42, name: '1.4.0', faults: 2, reports: 3 },
        { build: 41, name: '1.4.0', faults: 1, reports: 1 },
        { build: 40, name: '1.4.0', faults: 1, reports: 2 },
      ]);
      expect(result.overview!.days.map((x) => x.reports)).toEqual([6]);

      const seen: string[] = [];
      let cursor: CrashListOptions['cursor'] = null;
      for (;;) {
        const page: CrashFaultRow[] = (await crashList(pool, listOptions({ limit: 1, cursor }))).faults;
        if (page.length === 0) break;
        const last = page.at(-1)!;
        seen.push(last.id);
        cursor = { build: last.lastBuild, reports: last.lastBuildReports, id: last.id };
      }
      expect(seen).toEqual([c.faultId, b.faultId, d.faultId, a.faultId]);
      expect((await crashList(pool, listOptions({ kind: 2 }))).faults.map((f) => f.id)).toEqual([d.faultId]);
    });

    it('answers one build by its own reports', async () => {
      const a = await note('a.a', { build: 40 });
      await note('a.a', { build: 40 });
      await note('a.a', { build: 41 });
      const b = await note('b.b', { build: 41 });
      await note('b.b', { build: 41 });
      await note('c.c', { build: 42 });
      const page = await crashList(pool, listOptions({ build: 41 }));
      expect(page.faults.map((f) => [f.id, f.reports])).toEqual([[b.faultId, 2], [a.faultId, 1]]);
      expect((await crashList(pool, listOptions({ build: 41, cursor: { build: 0, reports: 2, id: b.faultId } }))).faults.map((f) => f.id)).toEqual([a.faultId]);
      expect((await crashList(pool, listOptions({ build: 39 }))).faults).toEqual([]);
    });

    it('keeps solved ones apart until they are back', async () => {
      const a = await note('a.a');
      const b = await note('b.b');
      await crashSolve(pool, a.faultId, 41, adminId);
      expect((await crashList(pool, listOptions())).faults.map((f) => f.id)).toEqual([b.faultId]);
      expect((await crashList(pool, listOptions({ state: 'solved' }))).faults.map((f) => f.id)).toEqual([a.faultId]);
      expect((await crashList(pool, listOptions({ state: 'all' }))).faults).toHaveLength(2);
      await note('a.a', { build: 41 });
      expect((await crashList(pool, listOptions())).faults.map((f) => f.id)).toEqual([a.faultId, b.faultId]);
      expect((await crashList(pool, listOptions({ state: 'solved' }))).faults).toEqual([]);
    });

    it('reads its page from the index', async () => {
      await client.query(
        `INSERT INTO app_faults (fingerprint, kind, first_seen_at, last_seen_at, added_at, first_build, last_build, last_build_reports)
         SELECT decode(md5(i::text), 'hex'), 1, now(), now(), now() - interval '2 days', 1, 1 + i % 50, 1 + i % 90 FROM generate_series(1, 5000) i`,
      );
      await client.query('ANALYZE app_faults');
      const { text, values } = crashListStatement(listOptions({ cursor: { build: 30, reports: 10, id: '5' } })).toQuery();
      const plan = (await client.query(`EXPLAIN ${text}`, values)).rows.map((r) => Object.values(r as Record<string, string>)[0]).join('\n');
      expect(plan).toContain('app_faults_list_idx');
      expect(plan).not.toContain('Seq Scan on app_faults f');
    });
  });

  describe('the sweep', () => {
    it('deletes the faults nobody reported since the cutoff, and the old days and stacks of the others', async () => {
      const old = await note('old.a', { atMs: Date.now() - 100 * DAY_MS });
      const alive = await note('alive.a', { atMs: Date.now() - 100 * DAY_MS, phone: 'old phone', build: 30 });
      await note('alive.a');
      const { result, tally } = await statementCounter.measure(() => crashPrune(pool, Date.now() - 90 * DAY_MS));
      expect(tally.statements).toBe(1);
      expect(result).toEqual({ faults: 1, days: 1, stacks: 1 });
      expect(await crashGet(pool, old.faultId, LIMITS)).toBeNull();
      const fault = await get(alive.faultId);
      expect(fault).toMatchObject({ reports: 2, days: 1, firstBuild: 30 });
      expect(fault.byPhone.map((p) => p.value)).toEqual(['samsung SM-A546E']);
      expect(fault.builds.map((b) => b.build)).toEqual([40]);
      expect(fault.samples).toHaveLength(1);
      expect(await crashPrune(pool, Date.now() - 90 * DAY_MS)).toEqual({ faults: 0, days: 0, stacks: 0 });
      for (const table of ['app_fault_days', 'app_fault_builds', 'app_fault_facets', 'app_fault_samples']) {
        expect((await rows(`SELECT count(fault_id)::integer AS n FROM ${table} WHERE fault_id = $1`, [old.faultId]))[0]!['n'], table).toBe(0);
      }
    });
  });

  it('has no column that could name a person, a session or an installed app', async () => {
    const columns = await rows(`SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_name LIKE 'app\\_fault%'`);
    expect(columns.length).toBeGreaterThan(30);
    const named = columns.map((c) => c['name'] as string).filter((name) => /user|account|session|device|install|token|address|_ip|email|phone_|message|text/.test(name.split('.')[1]!));
    expect(named).toEqual([]);
    const references = await rows(
      `SELECT DISTINCT confrelid::regclass::text AS target FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text LIKE 'app\\_fault%' ORDER BY 1`,
    );
    expect(references.map((r) => r['target'])).toEqual(['admin_users', 'app_faults']);
  });

  it('lets the application write it, the analyst read it and the public do neither', async () => {
    const [roles] = await rows(`SELECT count(rolname)::integer AS n FROM pg_roles WHERE rolname IN ('app_rw', 'app_ro')`);
    if (roles!['n'] !== 2) return;
    const [grants] = await rows(
      `SELECT has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('app_ro', p.oid, 'EXECUTE') AS ro,
              has_table_privilege('app_rw', 'app_faults', 'INSERT') AS rw_insert,
              has_table_privilege('app_ro', 'app_faults', 'SELECT') AS ro_select, has_table_privilege('app_ro', 'app_fault_samples', 'INSERT') AS ro_insert
         FROM pg_proc p WHERE p.proname = 'app_crash_note'`,
    );
    expect(grants).toEqual({ rw: true, ro: false, rw_insert: true, ro_select: true, ro_insert: false });
  });
});
