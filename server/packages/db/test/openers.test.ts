import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminDecideTexts,
  adminTextQueue,
  adminTextQueueStatement,
  createPool,
  deleteOpener,
  exportAccount,
  openerFor,
  ownOpener,
  runMigrations,
  saveOpener,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0084 on a database at 0083 or before: the dry run changes
 * nothing; the real run adds profile_openers (one row per profile, its
 * CHECKs, the review index, the version triggers), the seed of
 * `profile.opener` (on) and the opener in the text decision, the panel's
 * views and the reported profile; the file run again changes nothing. Then
 * the queries on it: who reads whose question, the owner's writes, the
 * queue, the decisions, the export and the purge.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0084_opener.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };
const KEPT = ['admin_text_view(bigint)', 'admin_user_view(bigint)', 'report_profile_snapshot(bigint)'];
const OLD_DECIDE = 'profile_text_decide(bigint, integer, integer, boolean, smallint[], smallint, bigint, text)';
const DECIDE = 'profile_text_decide(bigint, integer, integer, boolean, smallint[], smallint, bigint, text, boolean)';
const QUESTION = 'بهترین چای زندگیت کجا بود؟';

describe.skipIf(!hasDatabase)('migration 0084: profile_openers', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0084-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function person(options: { opener?: string; status?: number; reason?: number; incognito?: boolean } = {}): Promise<string> {
    const id = await value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, 'IR') RETURNING id::text`,
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state, incognito) VALUES ($1, 'Sam', 2, $2)`, [id, options.incognito ?? false]);
    if (options.opener !== undefined) {
      await client.query(`INSERT INTO profile_openers (user_id, text, status, reject_reason) VALUES ($1, $2, $3, $4)`, [id, options.opener, options.status ?? 2, options.reason ?? null]);
    }
    return id;
  }

  const nextId = () => value<string>(`SELECT id_next()::text`);
  const version = (uid: string) => value<number>(`SELECT version FROM profiles WHERE user_id = $1`, [uid]);
  const tableExists = () => value<boolean>(`SELECT to_regclass('public.profile_openers') IS NOT NULL`);
  const oidOf = (name: string) => value<number | null>(`SELECT to_regprocedure($1)::oid::int`, [name]);
  async function oidsOf(names: readonly string[]): Promise<(number | null)[]> {
    const oids: (number | null)[] = [];
    for (const name of names) oids.push(await oidOf(name));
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

  /** Runs `write` while `held` keeps its locks, lets `held` go on once the write waits for one of them, and answers the write. */
  async function meanwhile<T>(held: () => Promise<unknown>, write: () => Promise<T>, then: () => Promise<unknown> = () => Promise.resolve()): Promise<T> {
    await client.query('BEGIN');
    try {
      await held();
      const writing = write();
      // Looked at below; a write that fails early must not be an unhandled rejection meanwhile.
      writing.catch(() => undefined);
      const deadline = Date.now() + 10_000;
      while (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND pg_backend_pid() = ANY (pg_blocking_pids(l.pid)))`))) {
        if (Date.now() > deadline) throw new Error('the write never waited');
        await sleep(10);
      }
      await then();
      await client.query('COMMIT');
      return await writing;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  /** Who may do what on profile_openers and the decision; null without the group roles (a database without them). */
  async function grants(): Promise<Record<string, boolean> | null> {
    if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw')`))) return null;
    const { rows } = await client.query<Record<string, boolean>>(
      `SELECT has_table_privilege('app_rw', 'public.profile_openers', 'SELECT') AS rw_select,
              has_table_privilege('app_rw', 'public.profile_openers', 'INSERT') AS rw_insert,
              has_table_privilege('app_rw', 'public.profile_openers', 'UPDATE') AS rw_update,
              has_table_privilege('app_rw', 'public.profile_openers', 'DELETE') AS rw_delete,
              has_function_privilege('app_rw', $1::regprocedure, 'EXECUTE') AS rw_decide,
              has_function_privilege('app_ro', $1::regprocedure, 'EXECUTE') AS ro_decide,
              has_column_privilege('app_ro', 'public.profile_openers', 'status', 'SELECT') AS ro_status,
              has_column_privilege('app_ro', 'public.profile_openers', 'text', 'SELECT') AS ro_text,
              has_table_privilege('app_ro', 'public.profile_openers', 'INSERT') AS ro_insert`,
      [DECIDE],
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
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, adds the table, the seed and the functions, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    const kept = await oidsOf(KEPT);
    expect(await tableExists()).toBe(false);
    expect(await oidOf(OLD_DECIDE)).not.toBeNull();
    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await tableExists()).toBe(false);
    expect(await value<number>(`SELECT count(*)::int FROM app_config WHERE key = 'profile.opener'`)).toBe(0);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await tableExists()).toBe(true);
    expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.opener'`)).toEqual({ enabled: true });
    // CREATE OR REPLACE keeps the views' oids (and their grants); the decision has one more argument, and only that form is left.
    expect(await oidsOf(KEPT)).toEqual(kept);
    expect(await oidOf(OLD_DECIDE)).toBeNull();
    const decide = await oidOf(DECIDE);
    expect(decide).not.toBeNull();
    const triggers = await value<string[]>(`SELECT array_agg(tgname::text ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.profile_openers'::regclass AND NOT tgisinternal`);
    expect(triggers).toEqual(['profile_openers_version_del', 'profile_openers_version_ins', 'profile_openers_version_upd']);
    expect(await value<string>(`SELECT pg_get_indexdef('public.profile_openers_review_idx'::regclass)`)).toMatch(/\(user_id\) WHERE \(status = 1\)$/);
    const granted = await grants();
    if (granted !== null) {
      expect(granted).toEqual({
        rw_select: true,
        rw_insert: true,
        rw_update: true,
        rw_delete: true,
        rw_decide: true,
        ro_decide: false,
        ro_status: true,
        // What a person wrote is not for the read-only role.
        ro_text: false,
        ro_insert: false,
      });
    }

    // The same file again: nothing changes; a stored switch is kept.
    await client.query(`UPDATE app_config SET value = '{"enabled": false}' WHERE key = 'profile.opener'`);
    await client.query('BEGIN');
    await client.query(readFileSync(join(MIGRATIONS, FILE), 'utf8'));
    await client.query('COMMIT');
    expect(await oidsOf([...KEPT, DECIDE])).toEqual([...kept, decide]);
    expect(await value<unknown>(`SELECT value FROM app_config WHERE key = 'profile.opener'`)).toEqual({ enabled: false });
    expect(await value<number>(`SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'public.profile_openers'::regclass AND NOT tgisinternal`)).toBe(3);
    if (granted !== null) expect(await grants()).toEqual(granted);
    await client.query(`UPDATE app_config SET value = '{"enabled": true}' WHERE key = 'profile.opener'`);
  });

  it('holds one question of 1 to 120 characters per profile and refuses a state that does not hold together', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person();
    const insert = `INSERT INTO profile_openers (user_id, text, status, reject_reason) VALUES ($1, $2, $3, $4)`;
    expect(await refused(insert, [uid, '', 1, null])).toBe('profile_openers_text_check');
    expect(await refused(insert, [uid, 'چ'.repeat(121), 1, null])).toBe('profile_openers_text_check');
    expect(await refused(insert, [uid, QUESTION, 4, null])).toBe('profile_openers_status_check');
    expect(await refused(insert, [uid, QUESTION, 3, null])).toBe('profile_openers_rejected');
    expect(await refused(insert, [uid, QUESTION, 2, 1])).toBe('profile_openers_rejected');
    expect(await refused(insert, [uid, 'چ'.repeat(120), 1, null])).toBeUndefined();
    expect(await refused(insert, [uid, QUESTION, 1, null])).toBe('profile_openers_pkey');
    expect(await refused(insert, ['4242424242', QUESTION, 1, null])).toBe('profile_openers_user_id_fkey');
  });

  it("writes the owner's question, leaves the same one in its state, and moves the profile version only on a change", async (ctx) => {
    if (!ready) ctx.skip();
    // No name yet: no profile to put it in.
    const nameless = await value<string>(`INSERT INTO users (id, status) VALUES (id_next(), 1) RETURNING id::text`);
    expect(await saveOpener(pool, nameless, QUESTION, 2)).toBeNull();
    expect(await ownOpener(pool, nameless)).toBeNull();

    const uid = await person();
    expect(await ownOpener(pool, uid)).toBeNull();
    let v = await version(uid);
    expect(await saveOpener(pool, uid, QUESTION, 2)).toEqual({ text: QUESTION, status: 2, rejectReason: null });
    expect(await version(uid)).toBeGreaterThan(v);

    // Rejected, then sent again word for word: still rejected, and nothing written.
    await client.query(`UPDATE profile_openers SET status = 3, reject_reason = 1 WHERE user_id = $1`, [uid]);
    v = await version(uid);
    expect(await saveOpener(pool, uid, QUESTION, 2)).toEqual({ text: QUESTION, status: 3, rejectReason: 1 });
    expect(await version(uid)).toBe(v);

    // Another question starts over in the state its checks gave it.
    expect(await saveOpener(pool, uid, 'آخرین فیلمی که دوست داشتی؟', 1)).toEqual({ text: 'آخرین فیلمی که دوست داشتی؟', status: 1, rejectReason: null });
    expect(await version(uid)).toBeGreaterThan(v);
    expect(await ownOpener(pool, uid)).toEqual({ text: 'آخرین فیلمی که دوست داشتی؟', status: 1, rejectReason: null });

    v = await version(uid);
    expect(await deleteOpener(pool, uid)).toBe(true);
    expect(await version(uid)).toBeGreaterThan(v);
    expect(await deleteOpener(pool, uid)).toBe(false);
    expect(await ownOpener(pool, uid)).toBeNull();
  });

  it('waits for a decision on the same profile, and never blocks it from behind', async (ctx) => {
    if (!ready) ctx.skip();
    // As profile_text_decide() goes: the profile first, then the question.
    const deciding = (uid: string) => [
      () => client.query(`SELECT 1 FROM profiles WHERE user_id = $1 FOR UPDATE`, [uid]),
      () => client.query(`UPDATE profile_openers SET status = 2 WHERE user_id = $1`, [uid]),
    ] as const;
    const changed = await person({ opener: QUESTION, status: 1 });
    const [lock, decide] = deciding(changed);
    expect(await meanwhile(lock, () => saveOpener(pool, changed, 'سؤال دوم؟', 1), decide)).toEqual({ text: 'سؤال دوم؟', status: 1, rejectReason: null });
    expect(await ownOpener(pool, changed)).toMatchObject({ text: 'سؤال دوم؟', status: 1 });

    const removed = await person({ opener: QUESTION, status: 1 });
    const [hold, approve] = deciding(removed);
    expect(await meanwhile(hold, () => deleteOpener(pool, removed), approve)).toBe(true);
    expect(await ownOpener(pool, removed)).toBeNull();
  });

  it('answers what was saved when the same question arrives twice at once', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person({ opener: QUESTION, status: 2 });
    const first = () => client.query(`UPDATE profile_openers SET text = 'سؤال دوم؟', status = 1 WHERE user_id = $1`, [uid]);
    expect(await meanwhile(first, () => saveOpener(pool, uid, 'سؤال دوم؟', 1))).toEqual({ text: 'سؤال دوم؟', status: 1, rejectReason: null });
    const fresh = await person();
    const insert = () => client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, $2, 1)`, [fresh, QUESTION]);
    expect(await meanwhile(insert, () => saveOpener(pool, fresh, QUESTION, 1))).toEqual({ text: QUESTION, status: 1, rejectReason: null });
  });

  it('shows an approved question to whoever may open the profile, and to nobody else', async (ctx) => {
    if (!ready) ctx.skip();
    const viewer = await person();
    const ask = (target: string, matchesOnly = false) => openerFor(pool, viewer, target, 30, matchesOnly);
    const match = (a: string, b: string) =>
      client.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`, [a, b]);

    const approved = await person({ opener: QUESTION });
    expect(await ask(approved)).toEqual({ visible: true, text: QUESTION });
    // Waiting, rejected, or none: the profile opens, the question is not told.
    expect(await ask(await person({ opener: 'در انتظار', status: 1 }))).toEqual({ visible: true, text: null });
    expect(await ask(await person({ opener: 'رد شده', status: 3, reason: 1 }))).toEqual({ visible: true, text: null });
    expect(await ask(await person())).toEqual({ visible: true, text: null });

    // A match reads it, somebody in incognito included; an ended one does not.
    const hidden = await person({ opener: QUESTION, incognito: true });
    expect(await ask(hidden)).toEqual({ visible: false, text: null });
    await match(viewer, hidden);
    expect(await ask(hidden)).toEqual({ visible: true, text: QUESTION });
    // A viewer who paused keeps their matches and loses everybody else.
    expect(await ask(hidden, true)).toEqual({ visible: true, text: QUESTION });
    expect(await ask(approved, true)).toEqual({ visible: false, text: null });
    await client.query(`UPDATE matches SET state = 2, ended_at = now(), ended_by = 1 WHERE user_lo = least($1::bigint, $2::bigint) AND user_hi = greatest($1::bigint, $2::bigint)`, [viewer, hidden]);
    expect(await ask(hidden)).toEqual({ visible: false, text: null });

    // Somebody hidden who wrote a request first is read by the person they wrote to, while it waits.
    const writer = await person({ opener: QUESTION, incognito: true });
    await client.query(`INSERT INTO message_requests (id, from_id, to_id, body) VALUES (id_next(), $1, $2, 'hello')`, [writer, viewer]);
    expect(await ask(writer)).toEqual({ visible: true, text: QUESTION });
    await client.query(`UPDATE message_requests SET status = 3, decided_at = now() WHERE from_id = $1`, [writer]);
    expect(await ask(writer)).toEqual({ visible: false, text: null });

    // Blocked either way, banned, deleted, or unknown: not visible.
    const blocked = await person({ opener: QUESTION });
    await client.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`, [viewer, blocked]);
    expect(await ask(blocked)).toEqual({ visible: false, text: null });
    for (const status of [6, 7]) {
      const gone = await person({ opener: QUESTION });
      await client.query(`UPDATE users SET status = $2::smallint, deleted_at = CASE WHEN $2::smallint = 7 THEN now() END WHERE id = $1`, [gone, status]);
      expect(await ask(gone), String(status)).toEqual({ visible: false, text: null });
    }
    expect(await ask('4242424242')).toEqual({ visible: false, text: null });
  });

  it('puts a waiting question in the text queue by itself, from its own index', async (ctx) => {
    if (!ready) ctx.skip();
    await client.query(`DELETE FROM profile_openers`);
    const uid = await person({ opener: QUESTION, status: 1 });
    await person({ opener: QUESTION, status: 2 });
    const gone = await person({ opener: QUESTION, status: 1 });
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone]);
    const queue = await adminTextQueue(pool, { limit: 10 });
    expect(queue.map((q) => q.userId)).toEqual([uid]);
    expect(queue[0]!.texts).toMatchObject({ about: null, prompts: [], opener: { text: QUESTION, status: 1, rejectReason: null } });
    expect(await adminTextQueue(pool, { afterUserId: uid, limit: 10 })).toEqual([]);

    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const query = adminTextQueueStatement({ afterUserId: uid, limit: 11 }).toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
      expect(rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('profile_openers_review_idx');
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('decides the question with the other texts: named or not, waiting or approved, once', async (ctx) => {
    if (!ready) ctx.skip();
    const decide = async (userId: string, input: { profile?: boolean | null; prompts?: number[] | null; opener?: boolean | null; reason?: number; version?: number }) =>
      adminDecideTexts(pool, {
        userId,
        version: input.version ?? (await version(userId)),
        adminId: null,
        rejectProfile: input.profile === undefined ? false : input.profile,
        rejectPrompts: input.prompts === undefined ? [] : input.prompts,
        rejectOpener: input.opener === undefined ? false : input.opener,
        reasonCode: input.reason ?? null,
        actionId: await nextId(),
        reasonText: input.reason ? 'Rejected.' : null,
      });
    const note = (userId: string) => value<string>(`SELECT note FROM moderation_actions WHERE user_id = $1 AND kind = 7 ORDER BY id DESC LIMIT 1`, [userId]);

    // Nothing named, nothing rejected: what waits is approved, and nothing is recorded.
    const a = await person({ opener: QUESTION, status: 1 });
    const approved = await decide(a, {});
    expect(approved.outcome).toMatchObject({ outcome: 'decided', before: { opener: { status: 1 } }, after: { opener: { status: 2 } }, rejected: { opener: false }, actionId: null });
    expect(approved.texts?.opener).toEqual({ text: QUESTION, status: 2, rejectReason: null });
    expect((await decide(a, {})).outcome).toMatchObject({ outcome: 'unchanged' });
    // Approved, then rejected from a report; the same rejection again writes nothing.
    const rejected = await decide(a, { opener: true, reason: 2 });
    expect(rejected.outcome).toMatchObject({ outcome: 'decided', after: { opener: { status: 3, rejectReason: 2 } }, rejected: { profile: false, prompts: [], opener: true } });
    expect(await note(a)).toBe('opening question');
    const after = await version(a);
    expect((await decide(a, { opener: true, reason: 2 })).outcome).toMatchObject({ outcome: 'unchanged', version: after });
    // An approval never brings a rejected question back.
    expect((await decide(a, {})).outcome).toMatchObject({ outcome: 'unchanged' });
    expect(await ownOpener(pool, a)).toMatchObject({ status: 3, rejectReason: 2 });

    // Everything that waits.
    const b = await person({ opener: QUESTION, status: 1 });
    await client.query(`UPDATE profiles SET about = 'About', text_state = 1 WHERE user_id = $1`, [b]);
    expect((await decide(b, { profile: null, prompts: null, opener: null, reason: 1 })).outcome).toMatchObject({
      outcome: 'decided',
      after: { textState: 3, textRejectReason: 1, opener: { status: 3, rejectReason: 1 } },
      rejected: { profile: true, prompts: [], opener: true },
    });
    expect(await note(b)).toBe('about/job, opening question');

    // Another part named: the waiting question is approved with the rest.
    const c = await person({ opener: QUESTION, status: 1 });
    await client.query(`UPDATE profiles SET about = 'About', text_state = 1 WHERE user_id = $1`, [c]);
    expect((await decide(c, { profile: true, reason: 1 })).outcome).toMatchObject({ outcome: 'decided', after: { textState: 3, opener: { status: 2 } } });

    // No question to reject; and one written after the admin read the page.
    const d = await person();
    expect((await decide(d, { opener: true, reason: 1 })).outcome).toEqual({ outcome: 'invalid_part', part: 'opener' });
    const seen = await version(d);
    await saveOpener(pool, d, QUESTION, 1);
    expect((await decide(d, { opener: true, reason: 1, version: seen })).outcome).toMatchObject({ outcome: 'stale' });
    await expect(decide(d, { opener: true })).rejects.toThrow(/needs a reason/);
    expect(await ownOpener(pool, d)).toMatchObject({ status: 1 });
  });

  it('leaves the question alone for a caller that does not know of it', async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person({ opener: QUESTION, status: 1 });
    await client.query(`UPDATE profiles SET about = 'About', text_state = 1 WHERE user_id = $1`, [uid]);
    const out = await value<Record<string, unknown>>(`SELECT profile_text_decide($1::bigint, $2::integer, NULL::integer, false, '{}'::smallint[], NULL::smallint, id_next(), NULL::text)`, [uid, await version(uid)]);
    expect(out).toMatchObject({ outcome: 'decided', after: { textState: 2, opener: { status: 1 } } });
    expect(await ownOpener(pool, uid)).toMatchObject({ status: 1 });
  });

  it("is in the panel's page of the person, the reported profile and the export, and goes with the purge", async (ctx) => {
    if (!ready) ctx.skip();
    const uid = await person({ opener: QUESTION, status: 3, reason: 4 });
    expect(await value<unknown>(`SELECT admin_user_view($1)->'profile'->'opener'`, [uid])).toEqual({ text: QUESTION, status: 3, rejectReason: 4 });
    expect(await value<unknown>(`SELECT report_profile_snapshot($1)->'opener'`, [uid])).toEqual({ text: QUESTION, status: 3 });
    const exported = await exportAccount(pool, uid);
    expect(exported?.data['opener']).toEqual({ text: QUESTION, status: 3, rejectReason: 4, updatedAt: expect.any(String) as unknown });
    const none = await person();
    expect((await exportAccount(pool, none))?.data['opener']).toBeNull();
    expect(await value<boolean>(`SELECT report_profile_snapshot($1) ? 'opener'`, [none])).toBe(false);

    await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days' WHERE id = $1`, [uid]);
    expect(await value<{ outcome: string }>('SELECT account_purge($1) AS v', [uid])).toMatchObject({ outcome: 'purged' });
    expect(await value<number>(`SELECT count(*)::int FROM profile_openers WHERE user_id = $1`, [uid])).toBe(0);
  });
});
