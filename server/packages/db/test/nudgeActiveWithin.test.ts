import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountView, createPool, deckViewer, exportAccount, fileReport, nudgeFacts, runMigrations, writePreferences, type Pool } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0059 on the real migrations: preferences.active_within holds
 * only 1, 3 or 7 (NULL for anyone), the preferences write sets, keeps and
 * clears it, the account's view, the deck worker's viewer and the export
 * carry it; chat.nudge is seeded; the reminder sweep's one statement reads
 * each candidate's facts through can_see(); a social report that names its
 * conversation waits for its chat evidence as a chat report does.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

describe.skipIf(!hasDatabase)('reminders and active recently (migration 0059)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    } catch {
      requireSetup(false, 'PostGIS cannot be created in a new database');
      return;
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = createPool({ connectionString: db.url, applicationName: 'db-nudge-test', max: 2 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;

  async function person(name = 'Sam Lee', status = 3): Promise<string> {
    const id = await scalar<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country, locale) VALUES (id_next(), '1994-02-03', $1, 1, 50, 'TR', 'tr') RETURNING id::text AS v`,
      [status],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, $2, 2)`, [id, name]);
    return id;
  }

  async function match(a: string, b: string): Promise<string> {
    return scalar<string>(
      `INSERT INTO matches (id, user_lo, user_hi, source) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1) RETURNING id::text AS v`,
      [a, b],
    );
  }

  async function refusedBy(value: number): Promise<string | undefined> {
    const id = await person();
    await client.query(`INSERT INTO preferences (user_id, interested_in) VALUES ($1, 4)`, [id]);
    try {
      await client.query(`UPDATE preferences SET active_within = $2 WHERE user_id = $1`, [id, value]);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  }

  it('holds only 1, 3 or 7 days, and NULL for the rows that were there', async () => {
    const id = await person();
    await client.query(`INSERT INTO preferences (user_id, interested_in) VALUES ($1, 4)`, [id]);
    expect(await scalar(`SELECT active_within AS v FROM preferences WHERE user_id = $1`, [id])).toBeNull();
    for (const days of [1, 3, 7]) expect(await refusedBy(days), String(days)).toBeUndefined();
    for (const days of [0, 2, 5, 14, -1]) expect(await refusedBy(days), String(days)).toBe('preferences_active_within');
  });

  it('is set, kept and cleared by the preferences write, and read by the views', async () => {
    const id = await person();
    const first = await writePreferences(pool, id, { interestedIn: 4, flagsClear: 0, flagsSet: 0, activeWithin: 3 });
    expect(first).toMatchObject({ interested_in: 4, active_within: 3 });
    // Another field changes; the cut stays.
    expect(await writePreferences(pool, id, { ageMin: 25, flagsClear: 0, flagsSet: 0 })).toMatchObject({ age_min: 25, active_within: 3 });
    const view = await accountView(pool, id);
    expect(view.kind === 'account' && view.view.preferences?.activeWithin).toBe(3);
    const viewer = await deckViewer(pool, id, { store: 1, crossStore: false, windowDays: 30, withLikers: false });
    expect(viewer?.preferences?.activeWithin).toBe(3);
    expect(((await exportAccount(pool, id))?.data['preferences'] as Record<string, unknown>)['activeWithin']).toBe(3);

    expect(await writePreferences(pool, id, { activeWithin: 7, flagsClear: 0, flagsSet: 0 })).toMatchObject({ active_within: 7 });
    expect(await writePreferences(pool, id, { activeWithin: null, flagsClear: 0, flagsSet: 0 })).toMatchObject({ active_within: null });
    const cleared = await accountView(pool, id);
    expect(cleared.kind === 'account' && cleared.view.preferences).toBeTruthy();
    expect(cleared.kind === 'account' && cleared.view.preferences).not.toHaveProperty('activeWithin');
    expect((await deckViewer(pool, id, { store: 1, crossStore: false, windowDays: 30, withLikers: false }))?.preferences).not.toHaveProperty('activeWithin');
  });

  it('seeds chat.nudge on, after 24 hours', async () => {
    expect(await scalar(`SELECT value AS v FROM app_config WHERE key = 'chat.nudge'`)).toEqual({ enabled: true, afterHours: 24 });
  });

  it('reads the sweep’s facts in one statement, visibility through can_see both ways', async () => {
    const [a, b] = [await person('Ayla Kaya'), await person('Deniz Ay')];
    const m = await match(a, b);
    await client.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo)
       VALUES ($1, '608692970769612799', 745044, 1, 'TR', ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography)`,
      [a],
    );
    const text = await scalar<string>(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, id_next(), $2, 1, 'hi') RETURNING id::text AS v`, [m, b]);

    const [row, ...rest] = await nudgeFacts(pool, [
      { matchId: m, userId: a, withLast: true },
      { matchId: m, userId: await person(), withLast: true },
    ]);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ matchId: m, userId: a, peerId: b, state: 1, visible: true, cityId: 745044, country: 'TR', peerName: 'Deniz Ay' });
    expect(row!.last).toMatchObject({ id: text, senderId: b, kind: 1 });
    expect((await nudgeFacts(pool, [{ matchId: m, userId: b, withLast: false }]))[0]).toMatchObject({ userId: b, peerId: a, last: null, cityId: null, country: 'TR' });

    // A block, a snooze or a shadowban on either side hides them from each other.
    await client.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`, [a, b]);
    expect((await nudgeFacts(pool, [{ matchId: m, userId: a, withLast: false }]))[0]!.visible).toBe(false);
    await client.query(`DELETE FROM blocks WHERE user_lo = least($1::bigint, $2::bigint) AND user_hi = greatest($1::bigint, $2::bigint)`, [a, b]);
    await client.query(`UPDATE users SET status = 4 WHERE id = $1`, [b]);
    expect((await nudgeFacts(pool, [{ matchId: m, userId: a, withLast: false }]))[0]!.visible).toBe(false);
    await client.query(`UPDATE users SET status = 3, is_shadowbanned = true WHERE id = $1`, [a]);
    expect((await nudgeFacts(pool, [{ matchId: m, userId: a, withLast: false }]))[0]!.visible).toBe(false);

    // A match without a message: last is null when asked.
    const [c, d] = [await person(), await person()];
    const quiet = await match(c, d);
    expect((await nudgeFacts(pool, [{ matchId: quiet, userId: c, withLast: true }]))[0]).toMatchObject({ visible: true, last: null });
    expect(await nudgeFacts(pool, [])).toEqual([]);
  });

  it('keeps a social report that names its conversation collecting until its chat evidence', async () => {
    const [reporter, target] = [await person(), await person()];
    const m = await match(reporter, target);
    const evidenceAt = (reportId: string) => scalar<string | null>(`SELECT evidence_at::text AS v FROM reports WHERE id = $1`, [reportId]);
    const nextId = () => scalar<string>(`SELECT id_next()::text AS v`);

    const social = await fileReport(pool, { reportId: await nextId(), reporterId: reporter, targetId: target, context: 5, reason: 2, conversationId: m });
    expect(social.outcome).toBe('filed');
    const reportId = social.outcome === 'filed' ? social.reportId : '';
    expect(await evidenceAt(reportId)).toBeNull();
    // A profile item merged into it keeps the wait.
    await fileReport(pool, { reportId: await nextId(), reporterId: reporter, targetId: target, context: 1, reason: 1 });
    expect(await evidenceAt(reportId)).toBeNull();

    // Without a conversation, a social report is complete at once.
    const [other, someone] = [await person(), await person()];
    const plain = await fileReport(pool, { reportId: await nextId(), reporterId: other, targetId: someone, context: 5, reason: 99 });
    expect(await evidenceAt(plain.outcome === 'filed' ? plain.reportId : '')).not.toBeNull();
    // A chat report still waits.
    const chat = await fileReport(pool, { reportId: await nextId(), reporterId: someone, targetId: other, context: 2, reason: 2 });
    expect(await evidenceAt(chat.outcome === 'filed' ? chat.reportId : '')).toBeNull();
  });
});
