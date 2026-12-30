import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminApprovedPhotos,
  adminApprovedPhotosStatement,
  type AdminApprovedPhotoRow,
  adminBannedTermList,
  adminBannedTermStarterLoad,
  adminCreateBannedTerm,
  adminDeleteBannedTerm,
  adminKeepPhoto,
  adminTextQueue,
  adminUpdateBannedTerm,
  configSnapshot,
  createPool,
  runMigrations,
  statsLive,
  withTransaction,
  type BannedTermInput,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0085 on a database at 0084 with banned terms in it: the dry run
 * changes nothing; the real run gives a word room for a row per severity,
 * each with its places, and keeps the rows there; the file run again changes
 * nothing, and a photo rule the panel saved stays. Then what must never
 * happen: a word with two severities in one place, and an approved photo
 * that leaves its card because somebody looked at it again. And the queries
 * that write a word with all its rows at once, the list of photos approved
 * before a day, what waits for a human, and the team's figures of photos
 * looked at again.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0085_content_rules.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

const DAY_MS = 86_400_000;

/** The bits of banned_terms.scope. */
const NAME = 1;
const ABOUT = 2;
const PROMPTS = 4;
const MESSAGES = 8;
const JOB = 16;

describe.skipIf(!hasDatabase)('migration 0085: the content rules', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0085-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function refused(text: string, values: unknown[] = []): Promise<string | undefined> {
    try {
      await client.query(text, values);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? (error as Error).message;
    }
  }

  const termRows = async () =>
    (await client.query<{ id: number; term: string; severity: number; scope: number; locale: string | null; is_active: boolean }>(`SELECT id, term, severity, scope, locale, is_active FROM banned_terms ORDER BY id`)).rows;
  /** The key's columns, and the unique indexes that hold a word to one severity a place. */
  const keys = () =>
    value<string[]>(
      `SELECT array_agg(indexname || ': ' || regexp_replace(indexdef, '^.* USING btree ', '') ORDER BY indexname) FROM pg_indexes WHERE tablename = 'banned_terms' AND indexname <> 'banned_terms_pkey'`,
    );
  const oids = () => value<string[]>(`SELECT array_agg(indexrelid::text ORDER BY indexrelid) FROM pg_index WHERE indrelid IN ('banned_terms'::regclass, 'photos'::regclass)`);

  async function person(status = 3, name = 'Person'): Promise<string> {
    const id = await value<string>(
      `INSERT INTO users (id, status, birth_date, gender, onboarding_step, country, deleted_at)
       VALUES (id_next(), $1::smallint, '1990-01-01', 1, 50, 'TR', CASE WHEN $1::smallint IN (7, 8) THEN now() END) RETURNING id::text`,
      [status],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, $2, 2)`, [id, name]);
    return id;
  }

  /** A photo of `status`; an approved one was approved at `decidedAt`. `uploadedAt`: its id's time (now without one). */
  async function photo(userId: string, status: number, options: { position?: number; decidedAt?: string; uploadedAt?: string } = {}): Promise<string> {
    return value<string>(
      `INSERT INTO photos (id, user_id, position, status, reject_reason, decided_at, width, height)
       VALUES (coalesce(id_floor($5::timestamptz) + (SELECT count(*) FROM photos), id_next()), $1, $2, $3::smallint, CASE WHEN $3::smallint = 4 THEN 1 END, $4::timestamptz, 1080, 1350) RETURNING id::text`,
      [userId, options.position ?? 0, status, options.decidedAt ?? null, options.uploadedAt ?? null],
    );
  }

  const write = <T>(run: (tx: Parameters<Parameters<typeof withTransaction>[1]>[0]) => Promise<T>) => withTransaction(pool, run);
  const word = (term: string, rules: BannedTermInput['rules'], more: Partial<BannedTermInput> = {}): BannedTermInput & { adminId: null } => ({
    term,
    matchKind: 2,
    locale: 'fa',
    active: true,
    rules,
    adminId: null,
    ...more,
  });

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
    await client.query(
      `INSERT INTO banned_terms (term, match_kind, severity, scope, locale, is_active)
       VALUES ('scam', 1, 2, 14, 'en', true), ('scam', 1, 3, 31, NULL, true), ('rude', 2, 1, 8, NULL, false)`,
    );
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, gives a word a row per severity, keeps the rows there, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    const before = await termRows();
    expect(await keys()).toEqual(['banned_terms_key: (term, match_kind, locale) NULLS NOT DISTINCT']);
    const added = () =>
      value<Record<string, unknown>>(
        `SELECT jsonb_build_object('index', to_regclass('public.photos_approved_idx') IS NOT NULL, 'waiting', to_regprocedure('stats_waiting(integer)') IS NOT NULL,
                                   'rules', (SELECT value FROM app_config WHERE key = 'photos.rules'))`,
      );
    expect(await added()).toEqual({ index: false, waiting: false, rules: null });
    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await keys()).toHaveLength(1);
    expect(await added()).toEqual({ index: false, waiting: false, rules: null });

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await keys()).toEqual([
      'banned_terms_about_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 2) <> 0)',
      'banned_terms_job_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 16) <> 0)',
      'banned_terms_key: (term, match_kind, locale, scope) NULLS NOT DISTINCT',
      'banned_terms_messages_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 8) <> 0)',
      'banned_terms_name_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 1) <> 0)',
      'banned_terms_prompts_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 4) <> 0)',
    ]);
    expect(await termRows()).toEqual(before);
    // Dress is not offered and the alert waits two hours until the panel says otherwise.
    expect(await added()).toEqual({ index: true, waiting: true, rules: { dress: false, alert_minutes: 120 } });

    // The file by itself again: the same indexes, the same rows, and what the panel saved meanwhile.
    const indexes = await oids();
    await client.query(`UPDATE app_config SET value = '{"dress": true, "alert_minutes": 30}' WHERE key = 'photos.rules'`);
    await client.query(readFileSync(join(MIGRATIONS, FILE), 'utf8'));
    expect(await oids()).toEqual(indexes);
    expect(await termRows()).toEqual(before);
    expect(await added()).toEqual({ index: true, waiting: true, rules: { dress: true, alert_minutes: 30 } });
  });

  it('keeps the new figure to the worker, as the other live figures', async (ctx) => {
    if (!ready) ctx.skip();
    const roles = await value<string[] | null>(`SELECT array_agg(rolname::text ORDER BY rolname) FROM pg_roles WHERE rolname IN ('app_maint', 'app_ro', 'app_rw')`);
    if ((roles ?? []).length < 3) ctx.skip();
    const holders: string[] = [];
    for (const role of ['app_maint', 'app_ro', 'app_rw']) {
      if (await value<boolean>(`SELECT has_function_privilege($1, 'stats_waiting(integer)', 'EXECUTE')`, [role])) holders.push(role);
    }
    expect(holders).toEqual(['app_maint']);
  });

  it('counts the people with a text waiting, an opening question alone included, each once and never a deleted account', async (ctx) => {
    if (!ready) ctx.skip();
    const waiting = async (cap = 10_000) => (await value<{ texts: number }>(`SELECT stats_waiting($1)`, [cap])).texts;
    expect(await waiting()).toBe(0);
    const opener = await person();
    await client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'بهترین چای زندگیت کجا بود؟', 1)`, [opener]);
    const both = await person();
    await client.query(`UPDATE profiles SET about = 'about', text_state = 1 WHERE user_id = $1`, [both]);
    await client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'اهل صبح زودی یا آخر شب؟', 1)`, [both]);
    const decided = await person();
    await client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'کدوم غذا؟', 2)`, [decided]);
    const deleted = await person(7);
    await client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'کدوم آهنگ؟', 1)`, [deleted]);
    expect(await waiting()).toBe(2);
    // As the text queue lists them.
    expect((await adminTextQueue(pool, { limit: 50 })).map((t) => t.userId)).toEqual([opener, both]);
    // A long queue is counted up to the cap and one more.
    expect(await waiting(1)).toBe(2);
    expect(await statsLive(pool, 10_000)).toMatchObject({ texts: 2 });
    await client.query(`DELETE FROM profile_openers`);
    await client.query(`UPDATE profiles SET text_state = 2`);
  });

  it('says since when the oldest photo waits, with the minutes of the alert, and nothing of a deleted account', async (ctx) => {
    if (!ready) ctx.skip();
    const wait = async () => (await statsLive(pool, 10_000)).photoWait;
    await client.query(`UPDATE app_config SET value = '{"dress": false, "alert_minutes": 45}' WHERE key = 'photos.rules'`);
    expect(await wait()).toEqual({ sinceMs: null, alertMinutes: 45 });
    const gone = await person(7);
    const u = await person();
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    await photo(gone, 2, { uploadedAt: at(50) });
    await photo(u, 3, { uploadedAt: at(40), decidedAt: at(39) });
    await photo(u, 1, { position: 1, uploadedAt: at(30) });
    expect((await wait()).sinceMs).toBeNull();
    const oldest = at(5);
    await photo(u, 2, { position: 2, uploadedAt: at(2) });
    await photo(u, 2, { position: 3, uploadedAt: oldest });
    expect(await wait()).toEqual({ sinceMs: Date.parse(oldest), alertMinutes: 45 });
    // A value the panel wrote before the minutes existed, and no row at all: 120.
    await client.query(`UPDATE app_config SET value = '{"dress": true}' WHERE key = 'photos.rules'`);
    expect((await wait()).alertMinutes).toBe(120);
    await client.query(`DELETE FROM app_config WHERE key = 'photos.rules'`);
    expect((await wait()).alertMinutes).toBe(120);
    await client.query(`INSERT INTO app_config (key, value) VALUES ('photos.rules', '{"dress": false, "alert_minutes": 0}')`);
    expect((await wait()).alertMinutes).toBe(0);
    await client.query(`DELETE FROM photos`);
  });

  it('lists the photos approved before a day, the longest approved first, page by page, and reads them from their index', async (ctx) => {
    if (!ready) ctx.skip();
    const day = Date.parse('2026-11-01T00:00:00Z');
    const u = await person(3, 'Mina');
    const v = await person();
    const gone = await person(7);
    // Two of one instant, so a page can end between them.
    const second = await photo(u, 3, { position: 0, decidedAt: '2026-10-10T08:00:00.123456Z' });
    const third = await photo(v, 3, { position: 0, decidedAt: '2026-10-10T08:00:00.123456Z' });
    const first = await photo(u, 3, { position: 1, decidedAt: '2026-09-01T00:00:00Z' });
    const last = await photo(v, 3, { position: 1, decidedAt: '2026-10-31T23:59:59.999999Z' });
    await photo(v, 3, { position: 2, decidedAt: '2026-11-01T00:00:00Z' });
    await photo(v, 4, { position: 3, decidedAt: '2026-09-01T00:00:00Z' });
    await photo(v, 2, { position: 4 });
    await photo(gone, 3, { decidedAt: '2026-09-01T00:00:00Z' });

    const all = await adminApprovedPhotos(pool, { beforeMs: day, limit: 50 });
    expect(all.map((p) => p.id)).toEqual([first, second, third, last]);
    expect(all[0]).toMatchObject({ approvedAtMs: Date.parse('2026-09-01T00:00:00Z'), approvedAt: '2026-09-01T00:00:00.000000Z', user: { id: u, name: 'Mina' }, others: [{ id: second, status: 3 }] });
    const seen: string[] = [];
    let after: { at: string; id: string } | null = null;
    for (let page = 0; page < 10; page += 1) {
      const [row]: AdminApprovedPhotoRow[] = await adminApprovedPhotos(pool, { beforeMs: day, after, limit: 1 });
      if (!row) break;
      seen.push(row.id);
      after = { at: row.approvedAt, id: row.id };
    }
    expect(seen).toEqual([first, second, third, last]);

    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const query = adminApprovedPhotosStatement({ beforeMs: day, after: { at: '2026-09-01T00:00:00.000000Z', id: first }, limit: 25 }).toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).toContain('photos_approved_idx');
      expect(plan).not.toMatch(/Sort Key: .*decided_at/);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('keeps an approved photo: it leaves the list and nothing else about it changes; never one that is not approved', async (ctx) => {
    if (!ready) ctx.skip();
    const adminId = await value<number>(`INSERT INTO admin_users (email, display_name) VALUES ('keeper@example.com', 'Keeper') RETURNING id`);
    const list = async () => (await adminApprovedPhotos(pool, { beforeMs: Date.parse('2026-11-01T00:00:00Z'), limit: 50 })).map((p) => p.id);
    const before = await list();
    const id = before[0]!;
    const state = (photoId: string) => value<Record<string, unknown>>(`SELECT to_jsonb(p) - 'decided_at' - 'decided_by' FROM photos p WHERE id = $1`, [photoId]);
    const was = await state(id);
    const owner = await value<string>(`SELECT user_id::text FROM photos WHERE id = $1`, [id]);
    expect(await adminKeepPhoto(pool, id, adminId)).toEqual({ outcome: 'kept', userId: owner });
    expect(await state(id)).toEqual(was);
    expect(await value<boolean>(`SELECT status = 3 AND decided_by = $2 AND decided_at > now() - interval '1 minute' FROM photos WHERE id = $1`, [id, adminId])).toBe(true);
    // Still a photo of the card, and out of the list.
    expect(await value<string[]>(`SELECT array_agg(p ->> 'id') FROM jsonb_array_elements(profile_card($1) -> 'photos') p`, [owner])).toContain(id);
    expect(await list()).toEqual(before.slice(1));

    const u = await person();
    const [processing, review, rejected] = [await photo(u, 1), await photo(u, 2, { position: 1 }), await photo(u, 4, { position: 2, decidedAt: '2026-10-01T00:00:00Z' })];
    expect(await adminKeepPhoto(pool, processing, adminId)).toEqual({ outcome: 'processing' });
    for (const other of [review, rejected]) {
      const as = await value<Record<string, unknown>>(`SELECT to_jsonb(p) FROM photos p WHERE id = $1`, [other]);
      expect(await adminKeepPhoto(pool, other, adminId)).toEqual({ outcome: 'decided_elsewhere' });
      expect(await value<Record<string, unknown>>(`SELECT to_jsonb(p) FROM photos p WHERE id = $1`, [other])).toEqual(as);
    }
    expect(await adminKeepPhoto(pool, '99999999999', adminId)).toEqual({ outcome: 'missing' });
  });

  it('keeps a rejection that came first: whoever looks at the photo at the same moment cannot bring it back', async (ctx) => {
    if (!ready) ctx.skip();
    const u = await person();
    const id = await photo(u, 3, { decidedAt: '2026-10-01T00:00:00Z' });
    await client.query('BEGIN');
    try {
      await client.query(`UPDATE photos SET status = 4, reject_reason = 10, decided_at = now() WHERE id = $1`, [id]);
      const keep = adminKeepPhoto(pool, id, null);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.query('COMMIT');
      expect(await keep).toEqual({ outcome: 'decided_elsewhere' });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    expect(await value<number>(`SELECT status FROM photos WHERE id = $1`, [id])).toBe(4);
  });

  it('counts a photo looked at again as a decision, and never times it from its upload', async (ctx) => {
    if (!ready) ctx.skip();
    const moderator = await value<number>(`INSERT INTO admin_users (email, display_name) VALUES ('again@example.com', 'Again') RETURNING id`);
    const u = await person();
    const day = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
    let seq = 0;
    const idAt = (time: string) => value<string>(`SELECT (id_floor($1::timestamptz) + $2::bigint)::text`, [time, (seq += 1)]);
    const decided = async (action: string, uploadedAt: string, time: string, before?: string) => {
      const photoId = await idAt(uploadedAt);
      await client.query(`INSERT INTO audit_log (id, admin_id, action, target_type, target_id, detail) VALUES ($1, $2, $3, 1, $4, $5)`, [
        await idAt(time),
        moderator,
        action,
        u,
        JSON.stringify({ photoId, ...(before ? { before: { status: before } } : {}) }),
      ]);
    };
    // From the queue: an hour, and two (a row written before its state was in the detail).
    await decided('photo.approve', `${day}T08:00:00Z`, `${day}T09:00:00Z`, 'review');
    await decided('photo.reject', `${day}T08:00:00Z`, `${day}T10:00:00Z`);
    // Uploaded a year ago: looked at again and kept, refused, and a rejection taken back.
    const year = new Date(Date.now() - 365 * DAY_MS).toISOString();
    await decided('photo.keep', year, `${day}T10:10:00Z`);
    await decided('photo.reject', year, `${day}T10:20:00Z`, 'approved');
    await decided('photo.approve', year, `${day}T10:30:00Z`, 'rejected');
    await client.query(`SELECT stats_rollup_moderation($1::date)`, [day]);
    const { rows } = await client.query(`SELECT decisions, photos, timed, response_p50_s FROM stats_moderation_daily WHERE day = $1 AND admin_id = $2`, [day, moderator]);
    expect(rows).toEqual([{ decisions: 5, photos: 5, timed: 2, response_p50_s: 5_400 }]);
  });

  it('never lets a word have two severities in one place, in any pair of overlapping scopes', async (ctx) => {
    if (!ready) ctx.skip();
    const add = (scope: number, severity = 1, more: { term?: string; match?: number; locale?: string | null } = {}) =>
      refused(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale) VALUES ($1, $2, $3, $4, $5)`, [more.term ?? 'overlap', more.match ?? 1, severity, scope, more.locale ?? null]);
    expect(await add(NAME | ABOUT | PROMPTS | JOB, 3)).toBeUndefined();
    // Another severity in the place that is left: the second row of the word.
    expect(await add(MESSAGES, 1)).toBeUndefined();
    for (let scope = 1; scope <= 31; scope += 1) expect(await add(scope, 2), `scope ${scope}`).toMatch(/^banned_terms_/);
    // Another match, another language, or none against one: other words.
    expect(await add(31, 2, { match: 2 })).toBeUndefined();
    expect(await add(31, 2, { locale: 'fa' })).toBeUndefined();
    // Every bit has its index: each place alone, twice.
    for (const place of [NAME, ABOUT, PROMPTS, MESSAGES, JOB]) {
      const term = `place${place}`;
      expect(await add(place, 1, { term })).toBeUndefined();
      expect(await add(31, 3, { term }), `place ${place}`).toMatch(/^banned_terms_\w+_key$/);
    }
    // A row moved into a place its word already has is refused too.
    expect(await refused(`UPDATE banned_terms SET scope = 9 WHERE term = 'overlap' AND match_kind = 1 AND locale IS NULL AND severity = 1`)).toBe('banned_terms_name_key');
    await client.query(`DELETE FROM banned_terms WHERE term LIKE 'overlap' OR term LIKE 'place%'`);
  });

  it('still takes the words of an API that predates it: one row a word, a repeat skipped, an overlap refused', async (ctx) => {
    if (!ready) ctx.skip();
    const old = (scope: number) =>
      client.query(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale) VALUES ('oldpath', 1, 2, $1, 'en') ON CONFLICT ON CONSTRAINT banned_terms_key DO NOTHING`, [scope]);
    expect((await old(14)).rowCount).toBe(1);
    expect((await old(14)).rowCount).toBe(0);
    await expect(old(8)).rejects.toMatchObject({ code: '23505' });
    await client.query(`DELETE FROM banned_terms WHERE term = 'oldpath'`);
  });

  it('adds a word with its rows at once, one word a line, and no second word of the same text, match and language', async (ctx) => {
    if (!ready) ctx.skip();
    const rules = [
      { severity: 1, scope: MESSAGES },
      { severity: 3, scope: NAME | ABOUT | PROMPTS | JOB },
    ];
    const created = await write((tx) => adminCreateBannedTerm(tx, word('صیغه', rules)));
    expect(created).toMatchObject({ term: 'صیغه', matchKind: 2, locale: 'fa', active: true, rules, createdBy: null });
    // Whatever its places: the word is there.
    expect(await write((tx) => adminCreateBannedTerm(tx, word('صیغه', [{ severity: 2, scope: ABOUT }])))).toBeNull();
    expect(await write((tx) => adminCreateBannedTerm(tx, word('صیغه', [{ severity: 2, scope: ABOUT }], { locale: null })))).not.toBeNull();
    const listed = await adminBannedTermList(pool, { q: 'صیغه', limit: 10 });
    expect(listed.map((t) => [t.locale, t.rules])).toEqual([
      [null, [{ severity: 2, scope: ABOUT }]],
      ['fa', rules],
    ]);
    expect(listed[1]).toEqual(created);
    // Overlapping rules are refused by the table, whatever the caller asked.
    await expect(
      write((tx) =>
        adminCreateBannedTerm(
          tx,
          word('twice', [
            { severity: 1, scope: MESSAGES | NAME },
            { severity: 3, scope: NAME },
          ]),
        ),
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await adminBannedTermList(pool, { q: 'twice', limit: 10 }))).toEqual([]);
    // The API processes read every row: the word is refused in an about and asked about in a message.
    const read = await configSnapshot(pool);
    expect(read.bannedTerms.filter((t) => t.term === 'صیغه' && t.locale === 'fa').map((t) => [t.severity, t.scope])).toEqual([
      [1, MESSAGES],
      [3, NAME | ABOUT | PROMPTS | JOB],
    ]);
  });

  it('pages the words by their first row, whole', async (ctx) => {
    if (!ready) ctx.skip();
    for (const n of [1, 2, 3]) {
      await write((tx) =>
        adminCreateBannedTerm(
          tx,
          word(`page${n}`, [
            { severity: 1, scope: MESSAGES },
            { severity: 2, scope: ABOUT },
            { severity: 3, scope: NAME },
          ]),
        ),
      );
    }
    const first = await adminBannedTermList(pool, { q: 'page', limit: 2 });
    expect(first.map((t) => [t.term, t.rules.length])).toEqual([
      ['page3', 3],
      ['page2', 3],
    ]);
    const next = await adminBannedTermList(pool, { q: 'page', beforeId: first.at(-1)!.id, limit: 2 });
    expect(next.map((t) => [t.term, t.rules.length])).toEqual([['page1', 3]]);
  });

  it('changes every row of a word together, keeps its id, and leaves it as it was where another word is in the way', async (ctx) => {
    if (!ready) ctx.skip();
    const created = (await write((tx) =>
      adminCreateBannedTerm(
        tx,
        word('moving', [
          { severity: 1, scope: MESSAGES },
          { severity: 3, scope: NAME | ABOUT },
        ]),
      ),
    ))!;
    const updated = async (patch: Partial<BannedTermInput>) => {
      const result = await write((tx) => adminUpdateBannedTerm(tx, created.id, patch));
      if (result.outcome !== 'updated') throw new Error(result.outcome);
      expect(await adminBannedTermList(pool, { q: result.after.term, limit: 5 })).toEqual([result.after]);
      return result.after;
    };
    // The places swapped between the severities, then three severities, then one.
    const swapped = [
      { severity: 1, scope: NAME | ABOUT },
      { severity: 3, scope: MESSAGES },
    ];
    expect(await updated({ rules: [...swapped].reverse() })).toEqual({ ...created, rules: swapped });
    const three = [
      { severity: 1, scope: JOB },
      { severity: 2, scope: ABOUT | MESSAGES },
      { severity: 3, scope: NAME },
    ];
    expect(await updated({ rules: three })).toEqual({ ...created, rules: three });
    expect(await updated({ term: 'moved', active: false })).toEqual({ ...created, term: 'moved', active: false, rules: three });
    expect(await updated({ rules: [{ severity: 2, scope: 31 }], active: true })).toEqual({ ...created, term: 'moved', rules: [{ severity: 2, scope: 31 }] });
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term IN ('moving', 'moved')`)).toBe(1);
    // Onto the word of another line, whatever its places.
    await write((tx) => adminCreateBannedTerm(tx, word('taken', [{ severity: 1, scope: JOB }])));
    expect((await write((tx) => adminUpdateBannedTerm(tx, created.id, { term: 'taken' }))).outcome).toBe('conflict');
    expect((await write((tx) => adminUpdateBannedTerm(tx, created.id, { rules: [{ severity: 2, scope: 31 }] }))).outcome).toBe('unchanged');
  });

  it('removes a word with all its rows, by the id of any of them', async (ctx) => {
    if (!ready) ctx.skip();
    const created = (await write((tx) =>
      adminCreateBannedTerm(
        tx,
        word('leaving', [
          { severity: 1, scope: MESSAGES },
          { severity: 3, scope: NAME },
        ]),
      ),
    ))!;
    const last = await value<string>(`SELECT max(id)::text FROM banned_terms WHERE term = 'leaving'`);
    expect(last).not.toBe(created.id);
    expect(await write((tx) => adminDeleteBannedTerm(tx, last))).toEqual(created);
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term = 'leaving'`)).toBe(0);
    expect(await write((tx) => adminDeleteBannedTerm(tx, created.id))).toBeNull();
  });

  it('loads the starter words that are missing, with their rows, and leaves the ones there as the panel left them', async (ctx) => {
    if (!ready) ctx.skip();
    await client.query(`DELETE FROM banned_terms`);
    await client.query(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale, is_active) VALUES ('kept', 2, 1, 8, 'fa', false)`);
    const both = [
      { severity: 1, scope: MESSAGES },
      { severity: 3, scope: NAME },
    ];
    const terms = [word('zulu', both), word('kept', both), word('alpha', both, { locale: null })];
    const added = await write((tx) => adminBannedTermStarterLoad(tx, { terms, adminId: null }));
    expect(added.map((t) => [t.term, t.locale, t.rules])).toEqual([
      ['zulu', 'fa', both],
      ['alpha', null, both],
    ]);
    expect(await write((tx) => adminBannedTermStarterLoad(tx, { terms, adminId: null }))).toEqual([]);
    expect((await termRows()).filter((r) => r.term === 'kept').map((r) => [r.severity, r.scope, r.is_active])).toEqual([[1, 8, false]]);
  });

  it('keeps two admins who save the same word at the same moment to one of them', async (ctx) => {
    if (!ready) ctx.skip();
    const save = (severity: number) => write((tx) => adminCreateBannedTerm(tx, word('race', [{ severity, scope: severity === 1 ? MESSAGES : NAME }])));
    const results = await Promise.all([save(1), save(3)]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term = 'race'`)).toBe(1);
  });
});
