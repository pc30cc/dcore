import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPool,
  helpAdminDelete,
  helpAdminGet,
  helpAdminInsert,
  helpAdminList,
  helpAdminOrder,
  helpAdminSetStatus,
  helpAdminUpdate,
  helpPublished,
  instrumentPool,
  runMigrations,
  statementCounter,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * The help articles (0060): the table's rules, the cap of 300 published
 * under concurrent publishes, the panel's statements (one each, the row
 * before and after), the served list with its English fallback, and the
 * spam detectors' seeded setting.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const EN = { en: { question: 'How?', answer: 'Like this.' } };

describe.skipIf(!hasDatabase)('help articles SQL', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let adminId: number;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      await client.query(`CREATE ROLE ${role} NOLOGIN`).catch(() => undefined);
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-help-test', max: 3 }));
    adminId = (await client.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('h@example.com', 'Hana', '$argon2id$x') RETURNING id`)).rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM help_articles');
  });

  const insert = (columns: string, values: string) => client.query(`INSERT INTO help_articles (topic${columns}) VALUES (1${values})`);

  it('keeps the table’s rules', async () => {
    // Texts: languages of two letters, each a question of 1-160 and an answer of 1-4000 characters, nothing else.
    await expect(insert(', texts', `, '[]'`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, '{"eng": {"question": "q", "answer": "a"}}'`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, '{"en": {"question": "", "answer": "a"}}'`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, '{"en": {"question": "q"}}'`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, '{"en": {"question": "q", "answer": "a", "link": "x"}}'`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, jsonb_build_object('en', jsonb_build_object('question', repeat('q', 161), 'answer', 'a'))`)).rejects.toThrow(/help_articles_texts/);
    await expect(insert(', texts', `, jsonb_build_object('en', jsonb_build_object('question', 'q', 'answer', repeat('a', 4001)))`)).rejects.toThrow(/help_articles_texts/);
    await insert(', texts', `, jsonb_build_object('en', jsonb_build_object('question', repeat('q', 160), 'answer', repeat('a', 4000)))`);
    // A draft may be empty; a published one has a language.
    await insert('', '');
    await expect(insert(', status', ', 2')).rejects.toThrow(/help_articles_published_text/);
    await expect(insert(', status, texts', `, 3, '${JSON.stringify(EN)}'`)).rejects.toThrow(/status_check/);
    await expect(insert(', store', ', 3')).rejects.toThrow(/store_check/);
    await expect(client.query(`INSERT INTO help_articles (topic) VALUES (9)`)).rejects.toThrow(/topic_check/);
    await expect(insert(', position', ', -1')).rejects.toThrow(/position_check/);
  });

  it('keeps at most 300 published, a draft and an edit of a published one aside', async () => {
    await client.query(`INSERT INTO help_articles (topic, status, texts) SELECT 1 + g % 8, 2, '${JSON.stringify(EN)}' FROM generate_series(1, 300) g`);
    const draft = await helpAdminInsert(pool, { topic: 2, store: null, texts: EN }, adminId);
    await expect(insert(', status, texts', `, 2, '${JSON.stringify(EN)}'`)).rejects.toMatchObject({ code: 'P0001', hint: 'too_many_help_articles' });
    await expect(helpAdminSetStatus(pool, draft.id, 1, 1, 2, adminId)).rejects.toMatchObject({ code: 'P0001', hint: 'too_many_help_articles' });
    // A published one changes in place; one back to draft makes room.
    await client.query(`UPDATE help_articles SET texts = '{"fa": {"question": "چطور؟", "answer": "این‌طور."}}' WHERE id = (SELECT min(id) FROM help_articles WHERE status = 2)`);
    await client.query(`UPDATE help_articles SET status = 1 WHERE id = (SELECT min(id) FROM help_articles WHERE status = 2)`);
    expect((await helpAdminSetStatus(pool, draft.id, 1, 1, 2, adminId)).after?.status).toBe(2);
  });

  it('lets one of two concurrent publishes take the last place', async () => {
    await client.query(`INSERT INTO help_articles (topic, status, texts) SELECT 1, 2, '${JSON.stringify(EN)}' FROM generate_series(1, 299) g`);
    const a = await helpAdminInsert(pool, { topic: 1, store: null, texts: EN }, adminId);
    const b = await helpAdminInsert(pool, { topic: 1, store: null, texts: EN }, adminId);
    const first = new pg.Client({ connectionString: db.url });
    const second = new pg.Client({ connectionString: db.url });
    await first.connect();
    await second.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      await first.query(`UPDATE help_articles SET status = 2 WHERE id = $1`, [a.id]);
      const waiting = second.query(`UPDATE help_articles SET status = 2 WHERE id = $1`, [b.id]).then(
        () => 'published',
        (error: { hint?: string }) => error.hint,
      );
      await first.query('COMMIT');
      expect(await waiting).toBe('too_many_help_articles');
      await second.query('ROLLBACK');
    } finally {
      await first.end();
      await second.end();
    }
    expect((await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM help_articles WHERE status = 2`)).rows[0]!.n).toBe(300);
  });

  it('writes, reads and lists with one statement each, the row before and after', async () => {
    const { result: created, tally } = await statementCounter.measure(() => helpAdminInsert(pool, { topic: 5, store: 2, texts: EN }, adminId));
    expect(tally.statements).toBe(1);
    expect(created).toMatchObject({ rev: 1, topic: 5, position: 1, store: 2, status: 1, texts: EN, createdBy: { id: String(adminId), displayName: 'Hana' } });
    const second = await helpAdminInsert(pool, { topic: 5, store: null, texts: {} }, null);
    expect(second).toMatchObject({ position: 2, createdBy: null });

    const read = await statementCounter.measure(() => helpAdminGet(pool, created.id));
    expect(read.tally.statements).toBe(1);
    expect(read.result).toEqual(created);
    expect(await helpAdminGet(pool, '999999')).toBeNull();

    // Only what changes is written; a stale rev or a missing row writes nothing.
    const same = await statementCounter.measure(() => helpAdminUpdate(pool, created.id, 1, { store: 2, texts: EN }, adminId));
    expect(same.tally.statements).toBe(1);
    expect(same.result.before?.rev).toBe(1);
    expect(same.result.after).toBeNull();
    const changed = await helpAdminUpdate(pool, created.id, 1, { store: null, texts: { ...EN, fa: { question: 'چطور؟', answer: 'این‌طور.' } } }, adminId);
    expect(changed.after).toMatchObject({ rev: 2, store: null, position: 1, texts: { fa: { question: 'چطور؟' } } });
    expect((await helpAdminUpdate(pool, created.id, 1, { store: 1 }, adminId)).after).toBeNull();
    expect(await helpAdminUpdate(pool, '999999', 1, { store: 1 }, adminId)).toEqual({ before: null, after: null });
    // A new topic puts it at that topic's end.
    const moved = await helpAdminUpdate(pool, second.id, 1, { topic: 1 }, adminId);
    expect(moved.after).toMatchObject({ topic: 1, position: 1, rev: 2 });

    // Publish and unpublish: from the state named, at the rev read.
    const published = await statementCounter.measure(() => helpAdminSetStatus(pool, created.id, 2, 1, 2, adminId));
    expect(published.tally.statements).toBe(1);
    expect(published.result.after).toMatchObject({ status: 2, rev: 3 });
    expect((await helpAdminSetStatus(pool, created.id, 3, 1, 2, adminId)).after).toBeNull();
    // A draft with no language is not published.
    await expect(helpAdminSetStatus(pool, second.id, 2, 1, 2, adminId)).rejects.toThrow(/help_articles_published_text/);
    // Unpublish names the state it leaves.
    expect((await helpAdminSetStatus(pool, created.id, 3, 1, 2, adminId)).before?.status).toBe(2);

    // Delete: drafts only.
    const refused = await statementCounter.measure(() => helpAdminDelete(pool, created.id));
    expect(refused.tally.statements).toBe(1);
    expect(refused.result).toMatchObject({ deleted: false, before: { status: 2 } });
    expect((await helpAdminDelete(pool, second.id)).deleted).toBe(true);
    expect(await helpAdminDelete(pool, second.id)).toEqual({ before: null, deleted: false });

    // The list: by topic then position, with the published count.
    const other = await helpAdminInsert(pool, { topic: 2, store: 1, texts: { tr: { question: 'Nasıl?', answer: 'Böyle.' } } }, adminId);
    const listed = await statementCounter.measure(() => helpAdminList(pool, { topic: null, status: null, limit: 1000 }));
    expect(listed.tally.statements).toBe(1);
    expect(listed.result.items.map((row) => row.id)).toEqual([other.id, created.id]);
    expect(listed.result.items[0]).toMatchObject({ topic: 2, store: 1, status: 1, questions: { tr: 'Nasıl?' } });
    expect(listed.result.items[1]!.questions).toEqual({ en: 'How?', fa: 'چطور؟' });
    expect(listed.result.published).toBe(1);
    expect((await helpAdminList(pool, { topic: 2, status: null, limit: 1000 })).items.map((row) => row.id)).toEqual([other.id]);
    expect((await helpAdminList(pool, { topic: null, status: 2, limit: 1000 })).items.map((row) => row.id)).toEqual([created.id]);
    expect((await helpAdminList(pool, { topic: null, status: null, limit: 1 })).items).toHaveLength(1);
  });

  it('orders a topic whole, in one statement, without moving revisions', async () => {
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => helpAdminInsert(pool, { topic: 3, store: null, texts: EN }, adminId)));
    const ids = [a!.id, b!.id, c!.id].sort((x, y) => Number(x) - Number(y));
    const order = [ids[2]!, ids[0]!, ids[1]!];
    const done = await statementCounter.measure(() => helpAdminOrder(pool, 3, order));
    expect(done.tally.statements).toBe(1);
    expect(done.result).toMatchObject({ outcome: 'ordered', after: order });
    if (done.result.outcome !== 'ordered') throw new Error('not ordered');
    expect(done.result.items.map((row) => [row.id, row.position])).toEqual([
      [order[0], 1],
      [order[1], 2],
      [order[2], 3],
    ]);
    expect(done.result.moved.length).toBeGreaterThan(0);
    expect((await helpAdminGet(pool, order[0]!))?.rev).toBe(1);
    // Not the topic's whole set: nothing written.
    expect(await helpAdminOrder(pool, 3, order.slice(0, 2))).toEqual({ outcome: 'mismatch' });
    expect(await helpAdminOrder(pool, 4, order)).toEqual({ outcome: 'mismatch' });
    expect((await helpAdminList(pool, { topic: 3, status: null, limit: 1000 })).items.map((row) => row.id)).toEqual(order);
  });

  it('serves the published ones of a store in a language, else in English, by topic and position', async () => {
    const both = await helpAdminInsert(pool, { topic: 2, store: null, texts: { en: { question: 'Both?', answer: 'Yes.' }, fa: { question: 'هر دو؟', answer: 'بله.' } } }, adminId);
    const play = await helpAdminInsert(pool, { topic: 1, store: 1, texts: { en: { question: 'Play?', answer: 'Play.' } } }, adminId);
    const bazaar = await helpAdminInsert(pool, { topic: 1, store: 2, texts: { en: { question: 'Bazaar?', answer: 'Bazaar.' } } }, adminId);
    const turkish = await helpAdminInsert(pool, { topic: 2, store: null, texts: { tr: { question: 'Yalnız?', answer: 'Evet.' } } }, adminId);
    await helpAdminInsert(pool, { topic: 1, store: null, texts: EN }, adminId);
    for (const row of [both, play, bazaar, turkish]) await helpAdminSetStatus(pool, row.id, 1, 1, 2, adminId);

    const served = await statementCounter.measure(() => helpPublished(pool, 2, 'fa', 'en'));
    expect(served.tally.statements).toBe(1);
    expect(served.result).toEqual([
      { id: Number(bazaar.id), topic: 1, question: 'Bazaar?', answer: 'Bazaar.' },
      { id: Number(both.id), topic: 2, question: 'هر دو؟', answer: 'بله.' },
    ]);
    // Turkish where written; a Turkish-only one is not served in English.
    expect((await helpPublished(pool, 1, 'tr', 'en')).map((row) => row.question)).toEqual(['Play?', 'Both?', 'Yalnız?']);
    expect((await helpPublished(pool, 1, 'en', 'en')).map((row) => row.question)).toEqual(['Play?', 'Both?']);
  });

  it('seeds the spam detectors’ setting and names target 25 in the audit log', async () => {
    const { rows } = await client.query<{ value: unknown }>(`SELECT value FROM app_config WHERE key = 'spam'`);
    expect(rows[0]?.value).toEqual({ likeBurst: { minSwipes: 200, ratio: 0.95 }, copied: { conversations: 8 }, autoShadowban: false });
    const comment = await client.query<{ c: string }>(`SELECT col_description('audit_log'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'audit_log'::regclass AND attname = 'target_type')) AS c`);
    expect(comment.rows[0]!.c).toContain('25 help article');
    const grants = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.column_privileges WHERE table_name = 'help_articles' AND grantee = 'app_ro' AND privilege_type = 'SELECT'`);
    expect(grants.rows[0]!.n).toBe(11);
  });
});
