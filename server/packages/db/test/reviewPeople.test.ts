import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminTextsWaiting, createPool, reviewPeople, reviewPeopleCards, reviewPeopleStatement, runMigrations, type Pool } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Judging a person once on the real migrations: a person is one row whatever
 * waits of theirs, since the first of it, the longest waiting first, across
 * pages; a deleted account and what is still being prepared are left out;
 * everything of a person that waits is in one answer; and who waits is read
 * from the queues' own indexes, never by reading the photos, the profiles or
 * the answers through.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const CAP = 5_000;

describe.skipIf(!hasDatabase)('judging a person once', () => {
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
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async (ctx) => {
    if (!ready) return ctx.skip();
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE status <> 7`);
  });

  async function scalar<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query<{ v: T }>(text, values);
    return rows[0]?.v as T;
  }

  async function person(status = 3): Promise<string> {
    const id = await scalar<string>(`INSERT INTO users (id, status, birth_date, gender) VALUES (id_next(), $1, '1990-01-01', 1) RETURNING id::text AS v`, [status]);
    await client.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Person')`, [id]);
    return id;
  }

  const photo = (userId: string, status: number, position = 0) =>
    scalar<string>(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES (id_next(), $1, $2, $3, 1080, 1350, 1) RETURNING id::text AS v`, [userId, position, status]);

  const clip = (userId: string, hoursAgo: number, status = 2) =>
    scalar<string>(
      `INSERT INTO profile_videos (id, user_id, status, duration_ms, w, h, created_at) VALUES (id_next(), $1, $2, 9000, 720, 1280, now() - make_interval(hours => $3)) RETURNING id::text AS v`,
      [userId, status, hoursAgo],
    );

  const waiting = (options: { after?: { at: string; id: string; unseen?: boolean } | null; limit?: number } = {}) => reviewPeople(pool, { after: options.after ?? null, limit: options.limit ?? 10, cap: CAP });

  it('counts a person once, since the first of what waits: who is shown to nobody yet first, then the longest waiting, across pages', async () => {
    const [a, b, c] = [await person(), await person(), await person()];
    await photo(a, 2, 0);
    await photo(a, 2, 1);
    await clip(a, 3);
    await clip(b, 7);
    await photo(c, 2);
    // Nothing of these waits: a photo being prepared, a clip being prepared, one decided.
    const [d, e, f] = [await person(), await person(), await person()];
    await photo(d, 1);
    await clip(e, 90, 1);
    await photo(f, 3);
    // Everything of a person who left goes with them.
    const gone = await person();
    await clip(gone, 200);
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone]);

    const all = await waiting();
    expect(all.people.map((p) => p.userId)).toEqual([a, c, b]);
    expect(all.waiting).toBe(3);
    expect(all.oldestAtMs).toBe(all.people[2]!.sinceMs);
    expect(Math.round((Date.now() - all.people[0]!.sinceMs) / 3_600_000)).toBe(3);

    const first = await waiting({ limit: 2 });
    expect(first.people.map((p) => p.userId)).toEqual([a, c]);
    expect(first.waiting).toBe(3);
    const last = first.people[1]!;
    const second = await waiting({ limit: 2, after: { at: last.at, id: last.userId, unseen: last.unseen } });
    expect(second.people.map((p) => p.userId)).toEqual([b]);
    expect((await waiting({ after: { at: second.people[0]!.at, id: b } })).people).toEqual([]);
    expect(await reviewPeople(pool, { after: null, limit: 10, cap: CAP })).toEqual(all);
  });

  it('gives everything of a person that waits, with the approved photos beside it, and nobody who left', async () => {
    const id = await person();
    const [main, second, refused] = [await photo(id, 3, 0), await photo(id, 2, 1), await photo(id, 1, 2)];
    const video = await clip(id, 1);
    await client.query(`UPDATE profiles SET about = 'Hello', text_state = 1 WHERE user_id = $1`, [id]);
    const other = await person();
    await photo(other, 2);
    const cards = await reviewPeopleCards(pool, [id, other]);
    const card = cards.get(id)!;
    expect(card.photos.map((p) => [p.id, p.status])).toEqual([
      [main, 3],
      [second, 2],
    ]);
    expect(card.photos.map((p) => p.id)).not.toContain(refused);
    expect(card.video?.id).toBe(video);
    expect(card.face).toBeNull();
    expect(card.review).toBeNull();
    expect(card.texts).toMatchObject({ about: 'Hello', textState: 1 });
    expect(card.birthDate).toBe('1990-01-01');
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [id]);
    expect([...(await reviewPeopleCards(pool, [id, other])).keys()]).toEqual([other]);
    expect((await reviewPeopleCards(pool, [])).size).toBe(0);
  });

  it('counts the people whose words wait, and since when at least', async () => {
    expect(await adminTextsWaiting(pool, CAP)).toEqual({ waiting: 0, oldestAtMs: null });
    const [one, two] = [await person(), await person()];
    await client.query(`UPDATE profiles SET about = 'Hello', job_title = 'Baker', text_state = 1 WHERE user_id = $1`, [one]);
    await client.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'Tea or coffee?', 1), ($2, 'Sea or mountain?', 1)`, [one, two]);
    const now = await adminTextsWaiting(pool, CAP);
    expect(now.waiting).toBe(2);
    expect(Math.abs(Date.now() - now.oldestAtMs!)).toBeLessThan(60_000);
    // Each once in the people waiting too.
    expect((await waiting()).people.map((p) => p.userId).sort()).toEqual([one, two].sort());
  });

  it("reads who waits from the queues' own indexes", async () => {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const query = reviewPeopleStatement({ after: { at: '2026-01-01T00:00:00Z', id: '5' }, limit: 11, cap: CAP }).toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      for (const index of [
        'photos_review_queue_idx',
        'profile_videos_review_idx',
        'verifications_review_queue_idx',
        'profiles_text_review_idx',
        'profile_prompts_review_idx',
        'profile_openers_review_idx',
        'profile_reviews_state_idx',
      ])
        expect(plan, index).toContain(index);
      expect(plan).not.toMatch(/Seq Scan on (photos|profile_videos|verifications|profiles|profile_prompts|profile_openers|profile_reviews|users)\b/);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
