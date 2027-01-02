import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminDecideFaceCheck,
  adminFaceClipOwner,
  adminFaceQueue,
  adminFaceQueueStatement,
  createPool,
  deleteOldFaceChecks,
  expireFaceChecks,
  exportAccount,
  faceCheckFileState,
  faceCheckFilesDue,
  faceCheckFilesGone,
  faceCheckSendUntil,
  faceCheckSent,
  faceCheckToPrepare,
  faceCheckView,
  faceChecksToPrepare,
  finishFaceCheck,
  runMigrations,
  sendFaceCheck,
  startFaceCheck,
  statsLive,
  withTransaction,
  type FaceDecisionInput,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0082 on a database at 0081: the dry run changes nothing; the
 * real run adds the columns, CHECKs and indexes of `verifications`, the
 * super like's ledger reason, the switch (off), the moderator's grant and the
 * functions; the file run again changes nothing. Then the check itself: who
 * may start one and how often, what sending does, that a waiting check lapses
 * with the main photo, that it is decided once and never gives the badge to
 * another photo, the one super like, the times of the files, the sweep's
 * questions, the panel's queue, the export, and that "verified only" narrows
 * nothing while the switch is off.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0082_face_check.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };
const REPLACED = [
  'verification_reference_check()',
  'deck_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, date, bigint, integer, bigint[])',
  'explore_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, integer, integer, integer, integer, smallint, smallint[])',
];
const ADDED = [
  'face_check_purge_at(timestamp with time zone)',
  'face_check_start(bigint, bigint, smallint[], integer, integer, integer)',
  'face_check_send(bigint, bigint, integer)',
  'face_check_decide(bigint, integer, smallint, boolean, bigint)',
];
const LIMITS = { starts: 3, windowHours: 24 };
const DAY_MS = 86_400_000;

// A resolution-7 H3 cell and a point near its centre.
const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';

describe.skipIf(!hasDatabase)('migration 0082: the face check', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let adminId = 0;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0082-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  /** An active person with a location and `photos` approved photos. */
  async function person(options: { gender?: 1 | 2; interestedIn?: number; photos?: number } = {}): Promise<string> {
    const { gender = 2, interestedIn = 2, photos = 2 } = options;
    const uid = await value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, $1, 50, 'IR') RETURNING id::text`,
      [gender],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, completeness) VALUES ($1, 'Sara', 80)`, [uid]);
    await client.query(`INSERT INTO preferences (user_id, interested_in) VALUES ($1, $2)`, [uid, interestedIn]);
    await client.query(`INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ${POINT})`, [uid, CELL]);
    for (let position = 0; position < photos; position += 1) await photo(uid, position);
    return uid;
  }

  const photo = (uid: string, position: number, status = 3) =>
    value<string>(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES (id_next(), $1, $2, $3, 1080, 1440, 2) RETURNING id::text`, [
      uid,
      position,
      status,
    ]);
  /** Through the pool: checks and decisions made at the same time each take one. */
  const nextId = async () => (await pool.query<{ id: string }>(`SELECT id_next()::text AS id`)).rows[0]!.id;
  const row = (id: string) =>
    value<{ status: number; reject_reason: number | null; photo_id: string | null; reviewed_by: number | null; sent: boolean; decided: boolean; purge: string | null }>(
      `SELECT jsonb_build_object('status', status, 'reject_reason', reject_reason, 'photo_id', photo_id::text, 'reviewed_by', reviewed_by,
                                 'sent', submitted_at IS NOT NULL, 'decided', decided_at IS NOT NULL, 'purge', media_purge_at)
         FROM verifications WHERE id = $1`,
      [id],
    );
  const verified = (uid: string) => value<boolean>(`SELECT is_verified FROM users WHERE id = $1`, [uid]);
  const gifts = (uid: string) => value<number>(`SELECT count(*)::int FROM wallet_ledger WHERE user_id = $1 AND reason = 10`, [uid]);
  const balance = (uid: string) => value<number>(`SELECT coalesce(sum(balance), 0)::int FROM wallet_balances WHERE user_id = $1 AND item = 1`, [uid]);
  const mainPhoto = (uid: string) => value<string>(`SELECT id::text FROM photos WHERE user_id = $1 AND position = 0`, [uid]);

  async function start(uid: string, over: { checkId?: string; prompts?: number[]; sendSeconds?: number } = {}) {
    const checkId = over.checkId ?? (await nextId());
    const out = await startFaceCheck(pool, { userId: uid, checkId, prompts: over.prompts ?? [1, 4], ...LIMITS, sendSeconds: over.sendSeconds ?? 3_600 });
    return { checkId, ...out };
  }
  const send = (uid: string, checkId: string, keepDays = 7) => sendFaceCheck(pool, { userId: uid, checkId, keepDays });

  /** A check that waits for the team: started, sent and prepared. */
  async function waiting(uid: string): Promise<string> {
    const { checkId, outcome } = await start(uid);
    expect(outcome).toBe('started');
    expect(await send(uid, checkId)).toBe('sent');
    expect(await finishFaceCheck(pool, checkId, uid, 9_000)).toBe(true);
    return checkId;
  }

  async function decide(checkId: string, over: Partial<FaceDecisionInput> = {}) {
    const input = { checkId, adminId, reason: null, gift: true, ledgerId: await nextId(), ...over };
    return withTransaction(pool, (tx) => adminDecideFaceCheck(tx, input));
  }

  /** Moves a check's start into the past: its id (whose time it is), and with it what was counted from it. */
  async function age(checkId: string, hours: number): Promise<string> {
    return value<string>(`UPDATE verifications SET id = id_floor(id_time(id) - make_interval(hours => $2)) + (id & 1023) WHERE id = $1 RETURNING id::text`, [checkId, hours]);
  }

  async function refused(text: string, values: unknown[]): Promise<string | undefined> {
    try {
      await client.query(text, values);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? (error as Error).message;
    }
  }

  async function oids(functions: readonly string[]): Promise<(number | null)[]> {
    const out: (number | null)[] = [];
    for (const f of functions) out.push(await value<number | null>(`SELECT to_regprocedure($1)::oid::int`, [f]));
    return out;
  }

  /** The table as stored: columns, constraints with their oids, indexes. */
  async function shape(): Promise<unknown> {
    const columns = await value<string[]>(
      `SELECT array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) ORDER BY a.attnum) FROM pg_attribute a
        WHERE a.attrelid = 'public.verifications'::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
    );
    const constraints = await value<string[]>(
      `SELECT array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) ORDER BY c.conname) FROM pg_constraint c WHERE c.conrelid IN ('public.verifications'::regclass, 'public.wallet_ledger'::regclass)`,
    );
    const indexes = await value<string[]>(
      `SELECT array_agg(indexdef ORDER BY indexname) FROM pg_indexes WHERE tablename IN ('verifications', 'wallet_ledger')`,
    );
    return { columns, constraints, indexes };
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
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 4 });
    adminId = await value<number>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('v@example.com', 'Vida', '$argon2id$x') RETURNING id`);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('the file', () => {
    it('dry-runs without a change, adds what it says, and runs again without effect', async (ctx) => {
      if (!ready) ctx.skip();
      // A row as an older service could have written it stays.
      const old = await person();
      await client.query(`INSERT INTO verifications (id, user_id, photo_id, status, decided_at) VALUES (id_next(), $1, $2, 3, now())`, [old, await mainPhoto(old)]);
      const [before, replaced] = [await shape(), await oids(REPLACED)];
      expect(replaced).not.toContain(null);
      copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
      const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
      expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
      expect(await shape()).toEqual(before);
      expect(await oids(ADDED)).toEqual(ADDED.map(() => null));
      expect(await value<number>(`SELECT count(*)::int FROM app_config WHERE key = 'profile.face_check'`)).toBe(0);

      const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
      expect(up.applied.map((f) => f.name)).toEqual([FILE]);
      const after = (await shape()) as { columns: string[]; indexes: string[] };
      expect(after.columns).toEqual(expect.arrayContaining(['submitted_at timestamp with time zone', 'duration_ms integer', 'prompts smallint[]']));
      for (const name of ['verifications_open_key', 'verifications_preparing_idx', 'verifications_closed_idx', 'verifications_unsent_idx', 'verifications_photo_idx', 'wallet_ledger_face_check_once_idx']) {
        expect(after.indexes.some((def) => def.includes(` ${name} `)), name).toBe(true);
      }
      expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.face_check'`)).toEqual({ enabled: false, keep_days: 7, super_like: true });
      // CREATE OR REPLACE keeps the functions' oids (and their grants).
      expect(await oids(REPLACED)).toEqual(replaced);
      const added = await oids(ADDED);
      expect(added).not.toContain(null);
      // Nothing is left of a clip kept for 30 days.
      expect(await value<string>(`SELECT obj_description('public.verifications'::regclass)`)).not.toMatch(/30 days/);
      expect(await value<string[]>(`SELECT array_agg(permission ORDER BY permission) FROM admin_role_permissions WHERE role_id = 3 AND permission LIKE 'users.%'`)).toContain('users.verify');

      // The same file again: nothing changes; a stored switch is kept.
      await client.query(`UPDATE app_config SET value = '{"enabled": true, "keep_days": 3, "super_like": false}' WHERE key = 'profile.face_check'`);
      await client.query('BEGIN');
      await client.query(readFileSync(join(MIGRATIONS, FILE), 'utf8'));
      await client.query('COMMIT');
      expect(await shape()).toEqual(after);
      expect(await oids([...REPLACED, ...ADDED])).toEqual([...replaced, ...added]);
      expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.face_check'`)).toEqual({ enabled: true, keep_days: 3, super_like: false });
      await client.query(`UPDATE app_config SET value = '{"enabled": false, "keep_days": 7, "super_like": true}' WHERE key = 'profile.face_check'`);
      await client.query(`DELETE FROM verifications`);
    });

    it('gives the badge to the moderator role only where it holds the queues', async (ctx) => {
      if (!ready) ctx.skip();
      const file = readFileSync(join(MIGRATIONS, FILE), 'utf8');
      const grant = file.slice(file.indexOf('INSERT INTO admin_role_permissions'), file.indexOf('-- ─── Grants'));
      const held = () => value<number>(`SELECT count(*)::int FROM admin_role_permissions WHERE role_id = 3 AND permission = 'users.verify'`);
      await client.query('BEGIN');
      try {
        await client.query(`DELETE FROM admin_role_permissions WHERE role_id = 3 AND permission IN ('users.verify', 'moderation.*')`);
        await client.query(grant);
        expect(await held()).toBe(0);
        await client.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (3, 'moderation.decide')`);
        await client.query(grant);
        expect(await held()).toBe(1);
      } finally {
        await client.query('ROLLBACK');
      }
      expect(await held()).toBe(1);
    });

    it('lets only the application role move a check, and the analyst read no reference to a file or a provider', async (ctx) => {
      if (!ready) ctx.skip();
      if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw')`))) ctx.skip();
      for (const f of ADDED.slice(1)) {
        expect(await value<boolean>(`SELECT has_function_privilege('app_rw', $1, 'EXECUTE')`, [f]), f).toBe(true);
        expect(await value<boolean>(`SELECT has_function_privilege('app_ro', $1, 'EXECUTE')`, [f]), f).toBe(false);
      }
      const reads = (column: string) => value<boolean>(`SELECT has_column_privilege('app_ro', 'public.verifications', $1, 'SELECT')`, [column]);
      expect([await reads('submitted_at'), await reads('prompts'), await reads('duration_ms'), await reads('provider_ref')]).toEqual([true, true, true, false]);
    });

    it('refuses a row that does not hold together, and a second open check', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const insert = `INSERT INTO verifications (id, user_id, method, status, prompts, submitted_at, decided_at, reject_reason) VALUES (id_next(), $1, 2, $2, $3, $4, $5, $6)`;
      const now = new Date();
      expect(await refused(insert, [uid, 1, [1], null, null, null])).toBe('verifications_prompts_check');
      expect(await refused(insert, [uid, 1, [2, 2], null, null, null])).toBe('verifications_prompts_check');
      expect(await refused(insert, [uid, 1, [1, 5], null, null, null])).toBe('verifications_prompts_check');
      expect(await refused(insert, [uid, 1, [1, 2, 3], null, null, null])).toBe('verifications_prompts_check');
      expect(await refused(insert, [uid, 2, [1, 2], null, null, null])).toBe('verifications_sent');
      expect(await refused(insert, [uid, 1, [1, 2], null, now, null])).toBe('verifications_decided');
      expect(await refused(insert, [uid, 3, [1, 2], now, null, null])).toBe('verifications_decided');
      expect(await refused(insert, [uid, 4, [1, 2], now, now, null])).toBe('verifications_refused');
      expect(await refused(insert, [uid, 3, [1, 2], now, now, 1])).toBe('verifications_refused');
      expect(await refused(insert, [uid, 5, [1, 2], now, now, null])).toBeUndefined();
      expect(await refused(insert, [uid, 5, [1, 2], null, null, null])).toBeUndefined();
      expect(await refused(insert, [uid, 1, [1, 2], null, null, null])).toBeUndefined();
      expect(await refused(insert, [uid, 2, [1, 2], now, null, null])).toBe('verifications_open_key');
    });
  });

  describe('a start', () => {
    it('asks for an approved photo in the first place, no badge and no check with the team', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person({ photos: 0 });
      expect((await start(uid)).outcome).toBe('no_photo');
      await photo(uid, 0, 2);
      await photo(uid, 1);
      expect((await start(uid)).outcome).toBe('no_photo');
      await client.query(`UPDATE photos SET status = 3 WHERE user_id = $1`, [uid]);
      const first = await start(uid, { prompts: [3, 2] });
      expect(first.outcome).toBe('started');
      expect(first).toMatchObject({ untilMs: Date.parse((await row(first.checkId)).purge!) });
      expect(await row(first.checkId)).toMatchObject({ status: 1, photo_id: await mainPhoto(uid), sent: false });
      expect(await value<number[]>(`SELECT prompts FROM verifications WHERE id = $1`, [first.checkId])).toEqual([3, 2]);
      expect(await send(uid, first.checkId)).toBe('sent');
      expect((await start(uid)).outcome).toBe('open');
      await finishFaceCheck(pool, first.checkId, uid, 9_000);
      expect((await start(uid)).outcome).toBe('open');
      expect(await decide(first.checkId)).toMatchObject({ outcome: 'done', userId: uid });
      expect((await start(uid)).outcome).toBe('verified');
      expect((await start('4242')).outcome).toBe('missing');
    });

    it('takes the place of one that was not sent, whose id is then nobody\'s', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const [first, second] = [await start(uid), await start(uid)];
      expect([first.outcome, second.outcome]).toEqual(['started', 'started']);
      expect(await row(first.checkId)).toMatchObject({ status: 5, sent: false, decided: false });
      expect(await faceCheckSent(pool, uid, first.checkId)).toBeNull();
      expect(await faceCheckSendUntil(pool, uid, first.checkId)).toBeNull();
      expect(await send(uid, first.checkId)).toBe('missing');
      expect(await faceCheckSent(pool, uid, second.checkId)).toBe(false);
      expect(await faceCheckSendUntil(pool, uid, second.checkId)).toBe(Date.parse((await row(second.checkId)).purge!));
      // At once: one of them stays open.
      const other = await person();
      const both = await Promise.all([start(other), start(other)]);
      expect(both.map((s) => s.outcome)).toEqual(['started', 'started']);
      expect(await value<number>(`SELECT count(*)::int FROM verifications WHERE user_id = $1 AND status IN (1, 2)`, [other])).toBe(1);
    });

    it('never takes the place of one sent at the same moment, which is with the team then', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const { checkId } = await start(uid);
      // The send is under way: its row is written, and not committed yet.
      await client.query('BEGIN');
      expect(await value<{ outcome: string }>('SELECT face_check_send($1, $2, 7)', [uid, checkId])).toEqual({ outcome: 'sent' });
      const second = start(uid);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await client.query('COMMIT');
      expect((await second).outcome).toBe('open');
      expect(await row(checkId)).toMatchObject({ status: 1, sent: true });
      expect(await faceCheckSent(pool, uid, checkId)).toBe(true);
      expect(await value<number>(`SELECT count(*)::int FROM verifications WHERE user_id = $1`, [uid])).toBe(1);
    });

    it('comes three times in 24 hours, a clip nobody could read or looked at left out', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const s = await start(uid);
        expect(s.outcome).toBe('started');
        ids.push(s.checkId);
        expect((await faceCheckView(pool, uid, LIMITS))!.nextStartAtMs === null, `after ${i + 1}`).toBe(i < 2);
      }
      const fourth = await start(uid);
      const nextAt = await value<number>(`SELECT (extract(epoch FROM id_time($1::bigint) + interval '24 hours') * 1000)::bigint::float8`, [ids[0]]);
      expect(fourth).toMatchObject({ outcome: 'limit', nextAtMs: nextAt });
      expect((await faceCheckView(pool, uid, LIMITS))!.nextStartAtMs).toBe(nextAt);

      // The third was sent and could not be read: it does not count.
      await send(uid, ids[2]!);
      expect(await finishFaceCheck(pool, ids[2]!, uid, null)).toBe(true);
      expect(await row(ids[2]!)).toMatchObject({ status: 4, reject_reason: 5, reviewed_by: null, decided: true });
      const again = await start(uid);
      expect(again.outcome).toBe('started');
      // So does one nobody looked at.
      await send(uid, again.checkId);
      expect((await start(uid)).outcome).toBe('open');
      await client.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [again.checkId]);
      expect(await expireFaceChecks(pool, 100)).toEqual([{ id: again.checkId, userId: uid, sent: true }]);
      const fifth = await start(uid);
      expect(fifth.outcome).toBe('started');
      expect((await start(uid)).outcome).toBe('limit');
      // The oldest leaves the window: one more is allowed.
      await age(ids[0]!, 25);
      expect((await start(uid)).outcome).toBe('started');
      expect((await start(uid)).outcome).toBe('limit');
    });
  });

  describe('a check on its way', () => {
    it('is compared with the main photo of the moment it is sent, and is sent once', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const { checkId } = await start(uid);
      // The first photo leaves before the clip is sent: the check goes on with the new one.
      await client.query(`DELETE FROM photos WHERE user_id = $1 AND position = 0`, [uid]);
      expect(await row(checkId)).toMatchObject({ status: 1, photo_id: null });
      expect(await send(uid, checkId)).toBe('no_photo');
      const main = await photo(uid, 0);
      expect(await send(await person(), checkId)).toBe('missing');
      expect(await send(uid, checkId, 5)).toBe('sent');
      const sent = await row(checkId);
      expect(sent).toMatchObject({ status: 1, photo_id: main, sent: true });
      expect(Date.parse(sent.purge!) - Date.now()).toBeGreaterThan(5 * DAY_MS - 60_000);
      expect(Date.parse(sent.purge!) - Date.now()).toBeLessThan(5 * DAY_MS + 60_000);
      expect(await send(uid, checkId, 30)).toBe('sent_already');
      expect((await row(checkId)).purge).toBe(sent.purge);
      expect(await faceCheckSent(pool, uid, checkId)).toBe(true);
      expect(await faceCheckToPrepare(pool, checkId)).toEqual({ userId: uid, status: 1 });
      expect(await finishFaceCheck(pool, checkId, await person(), 9_000)).toBe(false);
      expect(await finishFaceCheck(pool, checkId, uid, 9_000)).toBe(true);
      // Prepared once: a second run writes nothing.
      expect(await finishFaceCheck(pool, checkId, uid, null)).toBe(false);
      expect(await row(checkId)).toMatchObject({ status: 2 });
    });

    it('cannot be sent after its time', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const { checkId } = await start(uid);
      expect(await faceCheckToPrepare(pool, checkId)).toBeNull();
      await client.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [checkId]);
      expect(await faceCheckSent(pool, uid, checkId)).toBeNull();
      expect(await send(uid, checkId)).toBe('missing');
      expect((await faceCheckView(pool, uid, LIMITS))!.check).toBeNull();
    });

    it('lapses when the main photo moves, is rejected or is deleted; one not sent yet does not', async (ctx) => {
      if (!ready) ctx.skip();
      const changes: Record<string, (uid: string) => Promise<unknown>> = {
        moved: async (uid) => {
          await client.query('BEGIN');
          await client.query('SET CONSTRAINTS photos_user_position_key DEFERRED');
          await client.query('UPDATE photos SET position = CASE position WHEN 0 THEN 1 ELSE 0 END WHERE user_id = $1', [uid]);
          await client.query('COMMIT');
        },
        rejected: (uid) => client.query('UPDATE photos SET status = 4, reject_reason = 1 WHERE user_id = $1 AND position = 0', [uid]),
        deleted: (uid) => client.query('DELETE FROM photos WHERE user_id = $1 AND position = 0', [uid]),
      };
      for (const [how, change] of Object.entries(changes)) {
        const [prepared, sent, unsent] = [await person(), await person(), await person()];
        const a = await waiting(prepared);
        const b = await start(sent);
        await send(sent, b.checkId);
        const c = await start(unsent);
        for (const uid of [prepared, sent, unsent]) await change(uid);
        for (const id of [a, b.checkId]) {
          expect(await row(id), how).toMatchObject({ status: 6, sent: true, decided: true });
          // Its files are due as soon as the upload link takes nothing more.
          expect(Date.parse((await row(id)).purge!) - Date.now(), how).toBeLessThan(17 * 60_000);
        }
        expect(await row(c.checkId), how).toMatchObject({ status: 1 });
        // The worker's outcome and the team's decision come too late, and never give the badge.
        expect(await finishFaceCheck(pool, b.checkId, sent, 9_000), how).toBe(false);
        expect(await decide(a), how).toEqual({ outcome: 'lapsed' });
        expect(await verified(prepared), how).toBe(false);
      }
      // A change of another photo touches nothing.
      const uid = await person();
      const kept = await waiting(uid);
      await client.query('DELETE FROM photos WHERE user_id = $1 AND position = 1', [uid]);
      expect(await row(kept)).toMatchObject({ status: 2 });
    });

    it('lapses with the badge as before, once per change', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const checkId = await waiting(uid);
      await decide(checkId);
      expect(await verified(uid)).toBe(true);
      const other = await person();
      const kept = await waiting(other);
      await decide(kept);
      await client.query('UPDATE photos SET status = 4, reject_reason = 1 WHERE user_id = $1 AND position = 0', [uid]);
      expect([await verified(uid), await verified(other)]).toEqual([false, true]);
      expect([(await row(checkId)).status, (await row(kept)).status]).toEqual([6, 3]);
    });
  });

  describe('a decision', () => {
    it('gives the badge and one super like in the account\'s life', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const first = await waiting(uid);
      expect(await decide(first)).toEqual({ outcome: 'done', userId: uid, gift: true, held: false });
      expect(await row(first)).toMatchObject({ status: 3, reviewed_by: adminId, reject_reason: null });
      expect([await verified(uid), await gifts(uid), await balance(uid)]).toEqual([true, 1, 1]);
      expect(await value<unknown>(`SELECT jsonb_build_object('ref', ref_id::text, 'delta', delta, 'item', item, 'store', store) FROM wallet_ledger WHERE user_id = $1`, [uid])).toEqual({
        ref: first,
        delta: 1,
        item: 1,
        store: 0,
      });
      expect((await faceCheckView(pool, uid, LIMITS))!).toMatchObject({ verified: true, gifted: true, check: { id: first, status: 3 } });

      // Another main photo, another check, another yes: the badge comes back, the gift does not.
      await client.query('DELETE FROM photos WHERE user_id = $1 AND position = 0', [uid]);
      expect(await verified(uid)).toBe(false);
      await photo(uid, 0);
      const second = await waiting(uid);
      expect(await decide(second)).toEqual({ outcome: 'done', userId: uid, gift: false, held: false });
      expect([await verified(uid), await gifts(uid), await balance(uid)]).toEqual([true, 1, 1]);
      // Nor by hand: the ledger itself takes it once.
      expect(await refused(`INSERT INTO wallet_ledger (id, user_id, delta, balance_after, item, reason) VALUES (id_next(), $1, 1, 2, 1, 10)`, [uid])).toBe('wallet_ledger_face_check_once_idx');

      // Without the gift.
      const plain = await person();
      expect(await decide(await waiting(plain), { gift: false })).toMatchObject({ outcome: 'done', gift: false });
      expect([await verified(plain), await gifts(plain)]).toEqual([true, 0]);
    });

    it('refuses with its reason, brings nothing, and lets the person start again', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const checkId = await waiting(uid);
      expect(await decide(checkId, { reason: 3 })).toEqual({ outcome: 'done', userId: uid, gift: false, held: false });
      expect(await row(checkId)).toMatchObject({ status: 4, reject_reason: 3, reviewed_by: adminId });
      expect([await verified(uid), await gifts(uid)]).toEqual([false, 0]);
      expect((await faceCheckView(pool, uid, LIMITS))!).toMatchObject({ verified: false, check: { status: 4, rejectReason: 3 } });
      expect((await start(uid)).outcome).toBe('started');
    });

    it('is made once, whoever comes at the same time', async (ctx) => {
      if (!ready) ctx.skip();
      for (let i = 0; i < 5; i += 1) {
        const uid = await person();
        const checkId = await waiting(uid);
        const outcomes = await Promise.all([decide(checkId), decide(checkId, { reason: 1 }), decide(checkId)]);
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['decided', 'decided', 'done']);
        const yes = (await row(checkId)).status === 3;
        expect([await verified(uid), await gifts(uid)]).toEqual([yes, yes ? 1 : 0]);
      }
    });

    it('says why it cannot be made, and never gives the badge to another photo', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      expect(await decide(await nextId())).toEqual({ outcome: 'missing' });
      const { checkId } = await start(uid);
      expect(await decide(checkId)).toEqual({ outcome: 'missing' });
      await send(uid, checkId);
      expect(await decide(checkId)).toEqual({ outcome: 'preparing' });
      await finishFaceCheck(pool, checkId, uid, 9_000);

      // The photo changed where no trigger saw it: the decision looks itself.
      await client.query('BEGIN');
      await client.query('ALTER TABLE photos DISABLE TRIGGER photos_verification_upd');
      await client.query('UPDATE photos SET status = 4, reject_reason = 1 WHERE user_id = $1 AND position = 0', [uid]);
      await client.query('ALTER TABLE photos ENABLE TRIGGER photos_verification_upd');
      await client.query('COMMIT');
      expect(await row(checkId)).toMatchObject({ status: 2 });
      expect(await decide(checkId)).toEqual({ outcome: 'lapsed' });
      expect(await row(checkId)).toMatchObject({ status: 6, decided: true, reviewed_by: null });
      expect([await verified(uid), await gifts(uid)]).toEqual([false, 0]);

      const late = await person();
      const expired = await waiting(late);
      await client.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [expired]);
      await expireFaceChecks(pool, 100);
      expect(await decide(expired)).toEqual({ outcome: 'expired' });

      const gone = await person();
      const left = await waiting(gone);
      await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone]);
      expect(await decide(left)).toEqual({ outcome: 'missing' });
      expect(await adminFaceClipOwner(pool, left)).toBeNull();
    });

    it('waits for a photo change under way, and then finds the check lapsed', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const checkId = await waiting(uid);
      await client.query('BEGIN');
      await client.query('UPDATE photos SET status = 4, reject_reason = 1 WHERE user_id = $1 AND position = 0', [uid]);
      const pending = decide(checkId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await client.query('COMMIT');
      expect(await pending).toEqual({ outcome: 'lapsed' });
      expect(await verified(uid)).toBe(false);
    });
  });

  describe('the files', () => {
    it('are due after a decision and after their days, never under a hold', async (ctx) => {
      if (!ready) ctx.skip();
      await client.query(`DELETE FROM verifications`);
      const [yes, no, held, unseen, unsent] = [await person(), await person(), await person(), await person(), await person()];
      const ids = { yes: await waiting(yes), no: await waiting(no), held: await waiting(held), unseen: await waiting(unseen), unsent: (await start(unsent)).checkId };
      await client.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 1)`, [held]);
      await decide(ids.yes);
      await decide(ids.no, { reason: 1 });
      expect(await decide(ids.held)).toMatchObject({ outcome: 'done', held: true });
      // Not before the upload link stops taking a file.
      expect(await faceCheckFilesDue(pool, 100)).toEqual([]);
      expect(Date.parse((await row(ids.yes)).purge!) - Date.now()).toBeLessThan(17 * 60_000);

      // A quarter of an hour later.
      await client.query(`UPDATE verifications SET media_purge_at = media_purge_at - interval '17 minutes'`);
      expect((await faceCheckFilesDue(pool, 100)).map((d) => d.id).sort()).toEqual([ids.yes, ids.no].sort());
      expect(await expireFaceChecks(pool, 100)).toEqual([]);
      expect(await faceCheckFilesGone(pool, [ids.yes, ids.no])).toBe(2);
      expect(await faceCheckFilesDue(pool, 100)).toEqual([]);
      // Once more a day after the start, for an upload that was on its way; then never again.
      expect(await value<boolean>(`SELECT bool_and(media_purge_at = id_time(id) + interval '1 day') FROM verifications WHERE id = ANY ($1)`, [[ids.yes, ids.no]])).toBe(true);
      for (const key of ['yes', 'no'] as const) {
        ids[key] = await value<string>(`UPDATE verifications SET id = id_floor(id_time(id) - interval '1 day') + (id & 1023), media_purge_at = now() WHERE id = $1 RETURNING id::text`, [ids[key]]);
      }
      expect((await faceCheckFilesDue(pool, 100)).map((d) => d.id).sort()).toEqual([ids.yes, ids.no].sort());
      expect(await faceCheckFilesGone(pool, [ids.yes, ids.no])).toBe(2);
      expect((await row(ids.yes)).purge).toBeNull();
      expect((await row(ids.no)).purge).toBeNull();

      // An hour later the one never sent, a week later the one nobody looked at.
      await client.query(`UPDATE verifications SET media_purge_at = media_purge_at - interval '1 hour'`);
      expect(await expireFaceChecks(pool, 100)).toEqual([{ id: ids.unsent, userId: unsent, sent: false }]);
      await client.query(`UPDATE verifications SET media_purge_at = media_purge_at - interval '7 days'`);
      expect(await expireFaceChecks(pool, 100)).toEqual([{ id: ids.unseen, userId: unseen, sent: true }]);
      expect((await faceCheckFilesDue(pool, 100)).map((d) => d.id).sort()).toEqual([ids.unsent, ids.unseen].sort());
      expect(await row(ids.unseen)).toMatchObject({ status: 5, decided: true });
      expect((await faceCheckView(pool, unseen, LIMITS))!.check).toMatchObject({ id: ids.unseen, status: 5 });
      expect((await faceCheckView(pool, unsent, LIMITS))!.check).toBeNull();

      // The hold ends: its files are due as well.
      expect(await faceCheckFileState(pool, held, ids.held)).toEqual({ status: 3, held: true });
      await client.query(`UPDATE legal_holds SET released_at = now(), released_by = $2 WHERE user_id = $1`, [held, adminId]);
      expect((await faceCheckFilesDue(pool, 100)).map((d) => d.id)).toContain(ids.held);
      expect(await faceCheckFileState(pool, held, ids.held)).toEqual({ status: 3, held: false });
      expect(await faceCheckFileState(pool, held, await nextId())).toEqual({ status: null, held: false });
      // A check still open is never marked as cleared.
      const open = await waiting(await person());
      await client.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [open]);
      expect(await faceCheckFilesGone(pool, [open])).toBe(0);
      expect(await faceCheckFilesGone(pool, [])).toBe(0);
    });

    it('wait for the last upload link, which may be as young as the moment the clip was sent', async (ctx) => {
      if (!ready) ctx.skip();
      const minutesLeft = async (id: string) => (Date.parse((await row(id)).purge!) - Date.now()) / 60_000;
      // Started 50 minutes ago; the link was made just before the clip was sent.
      const lately = async () => {
        const uid = await person();
        const { checkId } = await start(uid);
        const moved = await value<string>(`UPDATE verifications SET id = id_floor(id_time(id) - interval '50 minutes') + (id & 1023) WHERE id = $1 RETURNING id::text`, [checkId]);
        expect(await send(uid, moved)).toBe('sent');
        return { uid, checkId: moved };
      };
      const [refusedOne, lapsedOne, unreadableOne] = [await lately(), await lately(), await lately()];
      await finishFaceCheck(pool, refusedOne.checkId, refusedOne.uid, 9_000);
      expect(await decide(refusedOne.checkId, { reason: 3 })).toMatchObject({ outcome: 'done' });
      await client.query('DELETE FROM photos WHERE user_id = $1 AND position = 0', [lapsedOne.uid]);
      expect(await row(lapsedOne.checkId)).toMatchObject({ status: 6 });
      await finishFaceCheck(pool, unreadableOne.checkId, unreadableOne.uid, null);
      for (const { checkId } of [refusedOne, lapsedOne, unreadableOne]) {
        expect(await minutesLeft(checkId)).toBeGreaterThan(15);
        expect(await minutesLeft(checkId)).toBeLessThan(17);
      }
      // Sent longer ago than a link lives: at once.
      const early = await person();
      const checkId = await waiting(early);
      await client.query(`UPDATE verifications SET submitted_at = now() - interval '2 hours' WHERE id = $1`, [checkId]);
      await decide(checkId);
      expect(await minutesLeft(checkId)).toBeLessThanOrEqual(0);
    });

    it('finds a sent clip whose job was lost, and rows old enough to go', async (ctx) => {
      if (!ready) ctx.skip();
      await client.query(`DELETE FROM verifications`);
      const uid = await person();
      const { checkId } = await start(uid);
      await send(uid, checkId);
      expect(await faceChecksToPrepare(pool, 600_000, 10)).toEqual([]);
      await client.query(`UPDATE verifications SET submitted_at = now() - interval '11 minutes' WHERE id = $1`, [checkId]);
      expect(await faceChecksToPrepare(pool, 600_000, 10)).toEqual([{ id: checkId, userId: uid }]);

      const [old, recent, standing, held, abandoned, today] = [await person(), await person(), await person(), await person(), await person(), await person()];
      const refusedLongAgo = await waiting(old);
      await decide(refusedLongAgo, { reason: 1 });
      const refusedLately = await waiting(recent);
      await decide(refusedLately, { reason: 1 });
      const approved = await waiting(standing);
      await decide(approved);
      const underHold = await waiting(held);
      await decide(underHold, { reason: 1 });
      await client.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 1)`, [held]);
      await client.query(`UPDATE verifications SET decided_at = decided_at - interval '181 days', media_purge_at = NULL WHERE id = ANY ($1)`, [[refusedLongAgo, approved, underHold]]);
      const [never, justNow] = [await start(abandoned), await start(today)];
      await client.query(`UPDATE verifications SET status = 5, media_purge_at = NULL WHERE id = ANY ($1)`, [[never.checkId, justNow.checkId]]);
      const neverId = await age(never.checkId, 49);
      const options = { days: 180, unsentDays: 2, limit: 100 };
      expect(await deleteOldFaceChecks(pool, options)).toBe(2);
      const left = await value<string[]>(`SELECT array_agg(id::text) FROM verifications`);
      expect(left).not.toContain(refusedLongAgo);
      expect(left).not.toContain(neverId);
      expect(left).toEqual(expect.arrayContaining([checkId, refusedLately, approved, underHold, justNow.checkId]));
      expect(await deleteOldFaceChecks(pool, options)).toBe(0);
    });

    it('go with the account, row and all', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      await waiting(uid);
      await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days' WHERE id = $1`, [uid]);
      expect(await value<{ outcome: string }>('SELECT account_purge($1) AS v', [uid])).toMatchObject({ outcome: 'purged' });
      expect(await value<number>(`SELECT count(*)::int FROM verifications WHERE user_id = $1`, [uid])).toBe(0);
    });
  });

  describe('the panel and the export, on the newest schema (which those queries need)', () => {
    beforeAll(async () => {
      if (!ready) return;
      for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n > FILE)) copyFileSync(join(MIGRATIONS, name), join(dir, name));
      await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    });

    it('lists what waits oldest first, with the approved photos and the earlier checks', async (ctx) => {
      if (!ready) ctx.skip();
      await client.query(`DELETE FROM verifications`);
      expect(await adminFaceQueue(pool, { limit: 10, earlier: 5, cap: 100 })).toEqual({ rows: [], waiting: 0, oldestAtMs: null });
      const [a, b, gone] = [await person({ photos: 3 }), await person(), await person()];
      const refusedId = await waiting(a);
      await decide(refusedId, { reason: 2 });
      await start(a); // never sent: not an earlier check anybody saw
      await client.query(`UPDATE photos SET status = 2 WHERE user_id = $1 AND position = 1`, [a]);
      const ids = [await waiting(a), await waiting(b), await waiting(gone)];
      await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone]);
      await client.query(`UPDATE verifications SET submitted_at = submitted_at - interval '2 hours' WHERE id = $1`, [ids[0]]);

      const queue = await adminFaceQueue(pool, { limit: 10, earlier: 5, cap: 100 });
      expect(queue.rows.map((q) => q.id)).toEqual([ids[0], ids[1]]);
      expect(queue.waiting).toBe(2);
      expect(Date.now() - queue.oldestAtMs!).toBeGreaterThan(2 * 3_600_000 - 1_000);
      expect(queue.oldestAtMs).toBe(queue.rows[0]!.sentAtMs);
      expect(queue.rows[0]).toMatchObject({
        prompts: [1, 4],
        durationMs: 9_000,
        user: { id: a, name: 'Sara', verified: false, country: 'IR', gender: 2 },
        earlier: [{ id: refusedId, status: 4, rejectReason: 2 }],
      });
      // Only what everybody sees is compared with.
      expect(queue.rows[0]!.photos.map((p) => p.position)).toEqual([0, 2]);
      expect(queue.rows[0]!.photos[0]).toMatchObject({ id: await mainPhoto(a), width: 1080, height: 1440, blobVer: 2 });
      expect(queue.rows[1]!.earlier).toEqual([]);
      expect((await adminFaceQueue(pool, { afterId: ids[0], limit: 10, earlier: 5, cap: 100 })).rows.map((q) => q.id)).toEqual([ids[1]]);
      expect((await adminFaceQueue(pool, { limit: 1, earlier: 5, cap: 1 }))).toMatchObject({ waiting: 1, rows: [{ id: ids[0] }] });
      expect(await statsLive(pool, 100)).toMatchObject({ faces: 2 });
      expect(await adminFaceClipOwner(pool, ids[0]!)).toEqual({ userId: a, status: 2 });
      expect(await adminFaceClipOwner(pool, await nextId())).toBeNull();
      // The queue reads its own small index.
      await client.query('BEGIN');
      // In its order: a handful of rows is otherwise gathered by any index and sorted, whichever the statistics of the moment favour.
      for (const other of ['seqscan', 'bitmapscan', 'sort']) await client.query(`SET LOCAL enable_${other} = off`);
      const statement = adminFaceQueueStatement({ limit: 10, earlier: 5 }).toQuery();
      const plan = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${statement.text}`, statement.values);
      await client.query('ROLLBACK');
      expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('verifications_review_queue_idx');
    });

    it('exports the person\'s checks without a file, a reviewer or a reference', async (ctx) => {
      if (!ready) ctx.skip();
      const uid = await person();
      const checkId = await waiting(uid);
      await decide(checkId, { reason: 6 });
      const out = (await exportAccount(pool, uid))!.data['faceChecks'] as Record<string, unknown>[];
      expect(out).toHaveLength(1);
      expect(Object.keys(out[0]!).sort()).toEqual(['decidedAt', 'durationMs', 'prompts', 'rejectReason', 'sentAt', 'startedAt', 'status']);
      expect(out[0]).toMatchObject({ prompts: [1, 4], durationMs: 9_000, status: 4, rejectReason: 6 });
      expect(JSON.stringify(out)).not.toContain(checkId);
      expect((await exportAccount(pool, await person()))!.data['faceChecks']).toEqual([]);
    });
  });

  it('narrows the deck and the shelves to verified people only while the switch is on', async (ctx) => {
    if (!ready) ctx.skip();
    const viewer = await person({ gender: 1, interestedIn: 4 });
    const [plain, badge] = [await person({ gender: 2 }), await person({ gender: 2 })];
    await decide(await waiting(badge));
    await client.query(`UPDATE preferences SET flags = flags | 2 WHERE user_id = $1`, [viewer]);
    const cells = `ARRAY[h3_parent($2::bigint, 5)]`;
    const deck = async () =>
      (await client.query<{ id: string }>(`SELECT user_id::text AS id FROM deck_candidates($1, 5, ${cells}, 'IR', ${POINT}, 10000, '{}', 45, 42, NULL, NULL, 600)`, [viewer, CELL])).rows.map((r) => r.id);
    const shelf = async () =>
      (
        await client.query<{ id: string }>(
          `SELECT user_id::text AS id FROM explore_candidates($1, 5, ${cells}, 'IR', ${POINT}, 10000, '{}', 45, 42, 1, 0, 30, 600, NULL, NULL)`,
          [viewer, CELL],
        )
      ).rows.map((r) => r.id);
    const turn = (enabled: boolean) => client.query(`UPDATE app_config SET value = jsonb_set(value, '{enabled}', to_jsonb($1::boolean)) WHERE key = 'profile.face_check'`, [enabled]);

    await turn(false);
    for (const list of [await deck(), await shelf()]) expect(list).toEqual(expect.arrayContaining([plain, badge]));
    await turn(true);
    for (const list of [await deck(), await shelf()]) {
      expect(list).toContain(badge);
      expect(list).not.toContain(plain);
    }
    // A database without the setting reads as off.
    await client.query('BEGIN');
    await client.query(`DELETE FROM app_config WHERE key = 'profile.face_check'`);
    expect(await deck()).toContain(plain);
    await client.query('ROLLBACK');
    await turn(false);
    // Someone who asked for everybody sees everybody either way.
    await client.query(`UPDATE preferences SET flags = flags & ~2 WHERE user_id = $1`, [viewer]);
    await turn(true);
    expect(await deck()).toEqual(expect.arrayContaining([plain, badge]));
    await turn(false);
  });
});
