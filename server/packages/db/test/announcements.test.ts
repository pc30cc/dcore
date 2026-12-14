import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminAnnouncementCopy,
  adminAnnouncementDelete,
  adminAnnouncementEnd,
  adminAnnouncementGet,
  adminAnnouncementInsert,
  adminAnnouncementList,
  adminAnnouncementPublish,
  adminAnnouncementUpdate,
  configSnapshot,
  createPool,
  instrumentPool,
  runMigrations,
  statementCounter,
  type AnnouncementValues,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * The announcements table (0048): its rules, the cap of 10 live rows under
 * concurrent publishes, the panel's statements (one each, the row before
 * and after) and the configuration snapshot's live list.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe.skipIf(!hasDatabase)('announcements SQL', () => {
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
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-announcements-test', max: 3 }));
    adminId = (await client.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('n@example.com', 'Nika', '$argon2id$x') RETURNING id`)).rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM announcements');
  });

  const values = (extra: Partial<AnnouncementValues> = {}): AnnouncementValues => ({
    name: 'Notice',
    kind: 1,
    store: null,
    texts: { en: { title: 'Hello', body: 'Something new' } },
    link: null,
    audience: { plans: 'any', minVersion: null, maxVersion: null },
    startsAt: at(-HOUR),
    endsAt: at(DAY),
    dismissible: true,
    ...extra,
  });

  /** A row inserted as published, straight in SQL (the cap's trigger still applies). */
  async function live(options: { startsAt?: string; endsAt?: string; store?: number | null } = {}): Promise<number> {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO announcements (name, status, store, texts, starts_at, ends_at, published_at)
       VALUES ('Live', 2, $1, '{"en": {"title": "T", "body": "B"}}', $2, $3, now()) RETURNING id`,
      [options.store ?? null, options.startsAt ?? at(-HOUR), options.endsAt ?? at(DAY)],
    );
    return rows[0]!.id;
  }

  it('keeps the table’s rules', async () => {
    const insert = (columns: string, vals: string) => client.query(`INSERT INTO announcements (name, starts_at, ends_at${columns}) VALUES ('x', now(), now() + interval '1 day'${vals})`);
    await expect(client.query(`INSERT INTO announcements (name, starts_at, ends_at) VALUES ('x', now(), now())`)).rejects.toThrow(/announcements_window/);
    await expect(client.query(`INSERT INTO announcements (name, starts_at, ends_at) VALUES ('x', now(), now() + interval '91 days')`)).rejects.toThrow(/announcements_span/);
    await expect(insert(', kind', ', 3')).rejects.toThrow(/kind_check/);
    await expect(insert(', status, published_at', ', 4, now()')).rejects.toThrow(/status_check/);
    await expect(insert(', store', ', 3')).rejects.toThrow(/store_check/);
    await expect(insert(', status', ', 2')).rejects.toThrow(/announcements_published/);
    await expect(insert(', status, published_at', ', 3, now()')).rejects.toThrow(/announcements_ended/);
    await expect(insert(', audience', `, '{"plans": "plus"}'`)).rejects.toThrow(/audience_check/);
    await expect(insert(', link', `, '[]'`)).rejects.toThrow(/link_check/);
    await expect(client.query(`INSERT INTO announcements (name, starts_at, ends_at) VALUES ('', now(), now() + interval '1 day')`)).rejects.toThrow(/name_check/);
    await insert(', store, link', `, 2, '{"to": "likes"}'`);
    await client.query(`INSERT INTO announcements (name, starts_at, ends_at) VALUES ('x', now(), now() + interval '90 days')`);
  });

  it('keeps at most 10 live, counting only published rows not past their end', async () => {
    for (let i = 0; i < 10; i += 1) await live();
    // A published one already past its end, a draft and an ended one do not count.
    await live({ startsAt: at(-2 * DAY), endsAt: at(-HOUR) });
    await client.query(`INSERT INTO announcements (name, starts_at, ends_at) VALUES ('Draft', now(), now() + interval '1 day')`);
    await client.query(`INSERT INTO announcements (name, status, starts_at, ends_at, published_at, ended_at) VALUES ('Ended', 3, now(), now() + interval '1 day', now(), now())`);
    await expect(live()).rejects.toMatchObject({ code: 'P0001', hint: 'too_many_announcements' });
    const draft = await adminAnnouncementInsert(pool, values(), adminId);
    await expect(adminAnnouncementPublish(pool, draft.id, 1, adminId)).rejects.toMatchObject({ code: 'P0001', hint: 'too_many_announcements' });
    // A live row's own change is not a new one.
    await client.query(`UPDATE announcements SET name = 'Renamed' WHERE status = 2 AND ends_at > now() AND id = (SELECT min(id) FROM announcements WHERE status = 2)`);
    // Ending one makes room.
    await client.query(`UPDATE announcements SET status = 3, ended_at = now() WHERE id = (SELECT min(id) FROM announcements WHERE status = 2 AND ends_at > now())`);
    expect((await adminAnnouncementPublish(pool, draft.id, 1, adminId)).after?.status).toBe(2);
  });

  it('lets one of two concurrent publishes take the last place', async () => {
    for (let i = 0; i < 9; i += 1) await live();
    const a = await adminAnnouncementInsert(pool, values(), adminId);
    const b = await adminAnnouncementInsert(pool, values(), adminId);
    const first = new pg.Client({ connectionString: db.url });
    const second = new pg.Client({ connectionString: db.url });
    await first.connect();
    await second.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      await first.query(`UPDATE announcements SET status = 2, published_at = now() WHERE id = $1`, [a.id]);
      // The second waits for the first's lock, then counts what the first committed.
      const waiting = second.query(`UPDATE announcements SET status = 2, published_at = now() WHERE id = $1`, [b.id]).then(
        () => 'published',
        (error: { hint?: string }) => error.hint,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      await first.query('COMMIT');
      expect(await waiting).toBe('too_many_announcements');
      await second.query('ROLLBACK');
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('writes, reads and lists with one statement each, the row before and after', async () => {
    const { result: created, tally } = await statementCounter.measure(() => adminAnnouncementInsert(pool, values({ store: 2, link: { to: 'plans', plan: 'plus' } }), adminId));
    expect(tally.statements).toBe(1);
    expect(created).toMatchObject({ rev: 1, status: 1, kind: 1, store: 2, link: { to: 'plans', plan: 'plus' }, createdBy: { id: String(adminId), displayName: 'Nika' }, publishedAtMs: null });

    // Only what changes is written; an unchanged patch writes nothing.
    const same = await statementCounter.measure(() => adminAnnouncementUpdate(pool, created.id, 1, { name: 'Notice', store: 2 }, adminId));
    expect(same.tally.statements).toBe(1);
    expect(same.result.before?.rev).toBe(1);
    expect(same.result.after).toBeNull();
    const changed = await adminAnnouncementUpdate(pool, created.id, 1, { store: null, link: null, kind: 2, texts: { fa: { title: 'سلام', body: 'متن' } } }, adminId);
    expect(changed.before).toMatchObject({ rev: 1, store: 2, kind: 1 });
    expect(changed.after).toMatchObject({ rev: 2, store: null, link: null, kind: 2, texts: { fa: { title: 'سلام', body: 'متن' } }, name: 'Notice' });
    // A stale rev, a missing row: nothing written.
    expect((await adminAnnouncementUpdate(pool, created.id, 1, { name: 'Late' }, adminId)).after).toBeNull();
    expect(await adminAnnouncementUpdate(pool, '999999', 1, { name: 'Nobody' }, adminId)).toEqual({ before: null, after: null });

    // Publish: a past start becomes now; a future one stays.
    const published = await statementCounter.measure(() => adminAnnouncementPublish(pool, created.id, 2, adminId));
    expect(published.tally.statements).toBe(1);
    const after = published.result.after!;
    expect(after).toMatchObject({ status: 2, rev: 3, publishedBy: { id: String(adminId) } });
    expect(Math.abs(after.startsAtMs - Date.now())).toBeLessThan(60_000);
    const future = await adminAnnouncementInsert(pool, values({ startsAt: at(DAY), endsAt: at(2 * DAY) }), adminId);
    expect((await adminAnnouncementPublish(pool, future.id, 1, adminId)).after?.startsAtMs).toBe(future.startsAtMs);
    // Published once: publish again writes nothing.
    expect((await adminAnnouncementPublish(pool, created.id, 3, adminId)).after).toBeNull();
    // A published one changes; an ended one does not.
    expect((await adminAnnouncementUpdate(pool, created.id, 3, { name: 'Live now' }, adminId)).after?.rev).toBe(4);
    const ended = await statementCounter.measure(() => adminAnnouncementEnd(pool, created.id, 4, adminId));
    expect(ended.tally.statements).toBe(1);
    expect(ended.result.after).toMatchObject({ status: 3, endedBy: { id: String(adminId) } });
    expect(ended.result.after?.endedAtMs).not.toBeNull();
    const locked = await adminAnnouncementUpdate(pool, created.id, 5, { name: 'Too late' }, adminId);
    expect(locked.before?.status).toBe(3);
    expect(locked.after).toBeNull();
    expect((await adminAnnouncementEnd(pool, created.id, 5, adminId)).after).toBeNull();

    // A copy is a new draft with the source's fields.
    const copy = (await adminAnnouncementCopy(pool, created.id, 'Copy', adminId))!;
    expect(copy).toMatchObject({ name: 'Copy', status: 1, rev: 1, kind: 2, texts: { fa: { title: 'سلام', body: 'متن' } }, endedAtMs: null, publishedAtMs: null });
    expect(await adminAnnouncementCopy(pool, '999999', 'Nothing', adminId)).toBeNull();

    // Delete: drafts only.
    const refused = await statementCounter.measure(() => adminAnnouncementDelete(pool, created.id));
    expect(refused.tally.statements).toBe(1);
    expect(refused.result).toMatchObject({ deleted: false, before: { status: 3 } });
    expect((await adminAnnouncementDelete(pool, copy.id)).deleted).toBe(true);
    expect(await adminAnnouncementGet(pool, copy.id)).toBeNull();
    expect(await adminAnnouncementDelete(pool, copy.id)).toEqual({ before: null, deleted: false });

    // The list: newest first, by status, keyset on the id.
    const drafts = await Promise.all([1, 2, 3].map(() => adminAnnouncementInsert(pool, values({ texts: { tr: { title: 'a', body: 'b' }, en: { title: 'c', body: 'd' } } }), adminId)));
    const listed = await statementCounter.measure(() => adminAnnouncementList(pool, { status: 1, beforeId: null, limit: 2 }));
    expect(listed.tally.statements).toBe(1);
    const ids = drafts.map((d) => d.id).sort((x, y) => Number(y) - Number(x));
    expect(listed.result.map((r) => r.id)).toEqual(ids);
    expect(listed.result[0]!.languages).toEqual(['en', 'tr']);
    expect((await adminAnnouncementList(pool, { status: 1, beforeId: ids[1]!, limit: 2 })).map((r) => r.id)).toEqual([ids[2]]);
    expect((await adminAnnouncementList(pool, { status: 3, beforeId: null, limit: 5 })).map((r) => r.id)).toEqual([created.id]);
  });

  it('puts the live ones in the configuration snapshot, newest start first, at most 10', async () => {
    const older = await live({ startsAt: at(-2 * HOUR), store: 1 });
    const newer = await live({ startsAt: at(HOUR) });
    await live({ startsAt: at(-2 * DAY), endsAt: at(-HOUR) });
    await adminAnnouncementInsert(pool, values(), adminId);
    const { result, tally } = await statementCounter.measure(() => configSnapshot(pool));
    expect(tally.statements).toBe(1);
    expect(result.announcements.map((a) => a.id)).toEqual([newer, older]);
    expect(result.announcements[1]).toMatchObject({ id: older, kind: 1, store: 1, texts: { en: { title: 'T', body: 'B' } }, link: null, dismissible: true });
    expect(result.announcements[1]!.audience).toEqual({ plans: 'any', minVersion: null, maxVersion: null });
  });
});
