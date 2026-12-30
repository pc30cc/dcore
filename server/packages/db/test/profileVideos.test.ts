import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accountView,
  adminDecideVideo,
  adminUserVideo,
  adminVideoQueue,
  adminVideosWaiting,
  createPool,
  deleteProfileVideo,
  finishProfileVideo,
  profileCards,
  profileVideoFileState,
  profileVideoOf,
  profileVideoToProcess,
  replaceProfileVideo,
  runMigrations,
  withTransaction,
  type MigrationLog,
  type Pool,
  type ProfileVideoOutcome,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0075 on a database at 0074: the dry run changes nothing; the
 * real run adds profile_videos (one row per account, its CHECKs, the
 * review index, the version triggers), the seed of `profile.video` (off,
 * 15 s), the video in the card (approved only), the own view (any state),
 * the live counts and the purge; the file run again changes nothing. Then
 * the queries on it: the completion's replace, the worker's finish, the
 * sweep's question, the panel's queue and decisions.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0075_profile_videos.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };
const FUNCTIONS = ['profile_card(bigint)', 'account_view(bigint)', 'stats_live(integer)', 'account_purge(bigint, timestamp with time zone)'];

const reviewed = (over: Partial<ProfileVideoOutcome> = {}): ProfileVideoOutcome => ({
  status: 2,
  rejectReason: null,
  modFlags: 0,
  durationMs: 9_960,
  w: 720,
  h: 1280,
  bytes: 1_234_567,
  blurhash: 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH',
  ...over,
});

describe.skipIf(!hasDatabase)('migration 0075: profile_videos', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let adminId = 0;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0075-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function person(): Promise<string> {
    const id = await value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, 'TR') RETURNING id::text`,
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, 'Sam', 2)`, [id]);
    return id;
  }

  const nextId = () => value<string>(`SELECT id_next()::text`);
  const version = (uid: string) => value<number>(`SELECT version FROM profiles WHERE user_id = $1`, [uid]);
  const tableExists = () => value<boolean>(`SELECT to_regclass('public.profile_videos') IS NOT NULL`);
  async function functionOids(): Promise<number[]> {
    const oids: number[] = [];
    for (const f of FUNCTIONS) oids.push(await value<number>(`SELECT to_regprocedure($1)::oid::int`, [f]));
    return oids;
  }

  async function refused(text: string, values: unknown[]): Promise<string | undefined> {
    try {
      await client.query(text, values);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? (error as Error).message;
    }
  }

  /** Who may do what on profile_videos; null without the group roles (a database without them). */
  async function grants(): Promise<Record<string, boolean> | null> {
    if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw')`))) return null;
    const { rows } = await client.query<Record<string, boolean>>(
      `SELECT has_table_privilege('app_rw', 'public.profile_videos', 'SELECT') AS rw_select,
              has_table_privilege('app_rw', 'public.profile_videos', 'INSERT') AS rw_insert,
              has_table_privilege('app_rw', 'public.profile_videos', 'UPDATE') AS rw_update,
              has_table_privilege('app_rw', 'public.profile_videos', 'DELETE') AS rw_delete,
              has_column_privilege('app_ro', 'public.profile_videos', 'status', 'SELECT') AS ro_status,
              has_column_privilege('app_ro', 'public.profile_videos', 'duration_ms', 'SELECT') AS ro_duration,
              has_column_privilege('app_ro', 'public.profile_videos', 'blurhash', 'SELECT') AS ro_blurhash,
              has_table_privilege('app_ro', 'public.profile_videos', 'INSERT') AS ro_insert`,
    );
    return rows[0]!;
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
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
    adminId = await value<number>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('v@example.com', 'Vida', '$argon2id$x') RETURNING id`);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, adds the table, the seed and the functions, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    const before = await functionOids();
    expect(await tableExists()).toBe(false);
    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await tableExists()).toBe(false);
    expect(await value<number>(`SELECT count(*)::int FROM app_config WHERE key = 'profile.video'`)).toBe(0);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await tableExists()).toBe(true);
    expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.video'`)).toEqual({ enabled: false, maxSeconds: 15 });
    // CREATE OR REPLACE keeps the functions' oids (and their grants).
    const after = await functionOids();
    expect(after).toEqual(before);
    const triggers = await value<string[]>(`SELECT array_agg(tgname::text ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.profile_videos'::regclass AND NOT tgisinternal`);
    expect(triggers).toEqual(['profile_videos_version_del', 'profile_videos_version_ins', 'profile_videos_version_upd']);
    expect(await value<string>(`SELECT pg_get_indexdef('public.profile_videos_review_idx'::regclass)`)).toMatch(/\(id\) WHERE \(status = 2\)$/);
    const granted = await grants();
    if (granted !== null) {
      expect(granted).toEqual({
        rw_select: true,
        rw_insert: true,
        rw_update: true,
        rw_delete: true,
        ro_status: true,
        ro_duration: true,
        ro_blurhash: false,
        ro_insert: false,
      });
    }

    // The same file again: nothing changes; a stored switch is kept.
    await client.query(`UPDATE app_config SET value = '{"enabled": true, "maxSeconds": 20}' WHERE key = 'profile.video'`);
    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await functionOids()).toEqual(after);
    expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.video'`)).toEqual({ enabled: true, maxSeconds: 20 });
    expect(await value<number>(`SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'public.profile_videos'::regclass AND NOT tgisinternal`)).toBe(3);
    if (granted !== null) expect(await grants()).toEqual(granted);
  });

  it('holds one video per account and refuses a state that does not hold together', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    const insert = `INSERT INTO profile_videos (id, user_id, status, reject_reason, duration_ms, w, h) VALUES (id_next(), $1, $2, $3, $4, $5, $6)`;
    expect(await refused(insert, [uid, 5, null, null, null, null])).toBe('profile_videos_status_check');
    expect(await refused(insert, [uid, 4, null, null, null, null])).toBe('profile_videos_rejected');
    expect(await refused(insert, [uid, 2, 9, 1000, 720, 1280])).toBe('profile_videos_rejected');
    // No face is never a video's reason.
    expect(await refused(insert, [uid, 4, 1, null, null, null])).toBe('profile_videos_reject_reason_check');
    expect(await refused(insert, [uid, 2, null, null, 720, 1280])).toBe('profile_videos_processed');
    expect(await refused(insert, [uid, 3, null, 1000, null, 1280])).toBe('profile_videos_processed');
    expect(await refused(insert, [uid, 1, null, null, null, null])).toBeUndefined();
    expect(await refused(insert, [uid, 1, null, null, null, null])).toBe('profile_videos_user_key');
    expect(await refused(`UPDATE profile_videos SET blurhash = repeat('x', 65) WHERE user_id = $1`, [uid])).toBe('profile_videos_blurhash_check');
    await client.query(`DELETE FROM profile_videos WHERE user_id = $1`, [uid]);
  });

  it('moves the profile version on every write, shows an approved video on the card and any in the own view', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    const vid = await nextId();
    let v = await version(uid);
    const created = await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, vid));
    expect(created).toMatchObject({ created: true, replaced: [], video: { id: vid, status: 1 } });
    expect(await version(uid)).toBeGreaterThan(v);
    expect(((await profileCards(pool, [uid])).get(uid) as Record<string, unknown>)['vd']).toBeUndefined();
    let view = await accountView(pool, uid);
    expect(view.kind === 'account' && view.view.video).toEqual({ id: vid, status: 1 });

    v = await version(uid);
    expect(await finishProfileVideo(pool, vid, uid, reviewed())).toEqual({ status: 2 });
    expect(await version(uid)).toBeGreaterThan(v);
    expect(((await profileCards(pool, [uid])).get(uid) as Record<string, unknown>)['vd']).toBeUndefined();
    view = await accountView(pool, uid);
    expect(view.kind === 'account' && view.view.video).toEqual({ id: vid, status: 2, durationMs: 9_960, w: 720, h: 1280, blurhash: 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH' });
    // Finished once: a second run writes nothing.
    expect(await finishProfileVideo(pool, vid, uid, reviewed({ status: 3 }))).toBeNull();

    await client.query(`UPDATE profile_videos SET status = 3 WHERE id = $1`, [vid]);
    expect(((await profileCards(pool, [uid])).get(uid) as Record<string, unknown>)['vd']).toEqual({ id: vid, w: 720, h: 1280, ms: 9_960, bh: 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH' });

    v = await version(uid);
    expect(await deleteProfileVideo(pool, uid)).toMatchObject({ id: vid, status: 3 });
    expect(await version(uid)).toBeGreaterThan(v);
    expect(await deleteProfileVideo(pool, uid)).toBeNull();
    view = await accountView(pool, uid);
    expect(view.kind === 'account' && view.view.video).toBeUndefined();
  });

  it('replaces the account\'s video on a new completion, answers a repeat as it is, and lets a concurrent one lose', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    const [first, second] = [await nextId(), await nextId()];
    await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, first));
    await finishProfileVideo(pool, first, uid, reviewed());
    const again = await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, first));
    expect(again).toMatchObject({ created: false, replaced: [], video: { id: first, status: 2 } });
    const replaced = await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, second));
    expect(replaced).toMatchObject({ created: true, replaced: [first], video: { id: second, status: 1 } });
    expect(await profileVideoOf(pool, uid, first)).toBeNull();
    expect(await profileVideoToProcess(pool, second)).toEqual({ userId: uid, status: 1 });
    expect(await profileVideoToProcess(pool, first)).toBeNull();
    // The worker's outcome for a replaced video writes nothing.
    expect(await finishProfileVideo(pool, first, uid, reviewed())).toBeNull();
    // Another account's id is not this account's video.
    const other = await person();
    expect(await withTransaction(pool, (tx) => replaceProfileVideo(tx, other, second))).toBeNull();
    expect(await profileVideoOf(pool, uid, second)).toMatchObject({ status: 1 });
  });

  it('answers the sweep: the row\'s status naming the id, and whether a hold names the account', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    const vid = await nextId();
    expect(await profileVideoFileState(pool, uid, vid)).toEqual({ status: null, held: false });
    await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, vid));
    expect(await profileVideoFileState(pool, uid, vid)).toEqual({ status: 1, held: false });
    await client.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 1)`, [uid]);
    expect(await profileVideoFileState(pool, uid, vid)).toEqual({ status: 1, held: true });
    expect(await profileVideoFileState(pool, uid, await nextId())).toEqual({ status: null, held: true });
  });

  it('lists the waiting videos oldest first without deleted accounts, decides them once, and never approves a rejected one', async (ctx) => {
    if (!ready) ctx.skip();
    await client.query(`DELETE FROM profile_videos`);
    const [a, b, gone] = [await person(), await person(), await person()];
    const ids: string[] = [];
    for (const uid of [a, b, gone]) {
      const vid = await nextId();
      ids.push(vid);
      await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, vid));
      await finishProfileVideo(pool, vid, uid, reviewed({ modFlags: 4 }));
    }
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone]);
    const queue = await adminVideoQueue(pool, { limit: 10 });
    expect(queue.map((q) => q.id)).toEqual([ids[0], ids[1]]);
    expect(queue[0]).toMatchObject({ modFlags: 4, durationMs: 9_960, width: 720, height: 1280, user: { id: a, verified: false, country: 'TR' } });
    expect((await adminVideoQueue(pool, { afterId: ids[0], limit: 10 })).map((q) => q.id)).toEqual([ids[1]]);
    // All of them, up to the cap.
    expect([await adminVideosWaiting(pool, 10), await adminVideosWaiting(pool, 1)]).toEqual([2, 1]);
    expect(await value<Record<string, unknown>>(`SELECT stats_live(100)`)).toMatchObject({ videos: 2 });

    const decide = (videoId: string, approve: boolean, expect: number | null = 2) =>
      withTransaction(pool, (tx) => adminDecideVideo(tx, { videoId, adminId, approve, reasonCode: approve ? null : 2, expect }));
    const approved = await decide(ids[0]!, true);
    expect(approved).toMatchObject({ outcome: 'decided', userId: a, before: { status: 2 }, after: { status: 3 } });
    expect(await decide(ids[0]!, true)).toMatchObject({ outcome: 'unchanged', status: 3 });
    // Seen waiting, approved meanwhile: the other admin's decision stands.
    expect(await decide(ids[0]!, false)).toMatchObject({ outcome: 'decided_elsewhere', status: 3 });
    // A report on an approved video: rejected.
    expect(await decide(ids[0]!, false, 3)).toMatchObject({ outcome: 'decided', before: { status: 3 }, after: { status: 4, rejectReason: 2 } });
    expect(await decide(ids[0]!, true, 4)).toMatchObject({ outcome: 'rejected', status: 4, rejectReason: 2 });
    expect(await decide(ids[0]!, true, null)).toMatchObject({ outcome: 'rejected' });
    expect(await decide(await nextId(), true)).toEqual({ outcome: 'missing' });
    const processing = await nextId();
    const c = await person();
    await withTransaction(pool, (tx) => replaceProfileVideo(tx, c, processing));
    expect(await decide(processing, true)).toEqual({ outcome: 'processing' });

    const mine = await adminUserVideo(pool, a);
    expect(mine).toMatchObject({ found: true, value: { id: ids[0], status: 4, rejectReason: 2, decidedBy: { id: String(adminId), displayName: 'Vida' } } });
    expect(await adminUserVideo(pool, c)).toMatchObject({ found: true, value: { status: 1, durationMs: null, decidedBy: null } });
    expect(await adminUserVideo(pool, await person())).toEqual({ found: true, value: null });
    expect((await adminVideoQueue(pool, { limit: 10 })).map((q) => q.id)).toEqual([ids[1]]);
  });

  it('goes with the account\'s purge', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    await withTransaction(pool, (tx) => replaceProfileVideo(tx, uid, '9000000000000075'));
    await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days' WHERE id = $1`, [uid]);
    expect(await value<{ outcome: string }>('SELECT account_purge($1) AS v', [uid])).toMatchObject({ outcome: 'purged' });
    expect(await value<number>(`SELECT count(*)::int FROM profile_videos WHERE user_id = $1`, [uid])).toBe(0);
  });
});
