import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminUserStats, adminUserStatsStatement, createPool, instrumentPool, runMigrations, statementCounter, type AdminUserStatsWindows, type Pool, type SqlFragment } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * A person's figures on the user page (`adminUserStats`) on the real
 * migrations: likes received within the window, matches by state, source
 * and who ended them (the person on either side), message requests by
 * status in both directions, and the conversations of the newest matches of
 * the window (who wrote first, both wrote, the reply rate), with the message
 * kinds that count; one statement whose plan reads the indexes and prunes
 * the messages partitions older than each match.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const WINDOWS: AdminUserStatsWindows = { likesDays: 30, conversationDays: 90, conversationMatches: 50 };

describe.skipIf(!hasDatabase)("admin: a person's figures", () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let seq = 0;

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
    // The months and weeks the suite writes in, before the partitions made at migration time.
    for (let months = 1; months <= 6; months += 1) await client.query(`SELECT partition_create('messages', now() - make_interval(months => $1))`, [months]);
    for (let weeks = 1; weeks <= 6; weeks += 1) await client.query(`SELECT partition_create('likes', now() - make_interval(days => $1))`, [weeks * 7]);
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 }));
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function scalar<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query<{ v: T }>(text, values);
    return rows[0]?.v as T;
  }

  /** An id minted `daysAgo` days ago (plus `minutes`), unique in the suite. */
  async function idAgo(daysAgo: number, minutes = 0): Promise<string> {
    seq += 1;
    return scalar<string>(`SELECT (id_floor(now() - make_interval(days => $1::integer)) + ($2::bigint * 60000 << 22) + $3::bigint)::text AS v`, [daysAgo, minutes, seq]);
  }

  async function person(status = 3): Promise<string> {
    return scalar<string>(
      `INSERT INTO users (id, status, birth_date, gender, deleted_at)
       VALUES (id_next(), $1::smallint, CASE WHEN $1::smallint < 7 THEN '1990-01-01'::date END, CASE WHEN $1::smallint < 7 THEN 1 END,
               CASE WHEN $1::smallint IN (7, 8) THEN now() END) RETURNING id::text AS v`,
      [status],
    );
  }

  /**
   * A match of `me` and `other`, made `daysAgo` days ago; ended (state 2-5) by `by`: the person, the other side or
   * the system (as `ended_by` 1 user_lo, 2 user_hi, 3 system).
   */
  async function match(me: string, other: string, options: { daysAgo?: number; state?: number; source?: number; by?: 'me' | 'other' | 'system' } = {}): Promise<string> {
    const [lo, hi] = BigInt(me) < BigInt(other) ? [me, other] : [other, me];
    const state = options.state ?? 1;
    const by = options.by ?? 'system';
    const endedBy = state === 1 ? null : by === 'system' ? 3 : (by === 'me') === (lo === me) ? 1 : 2;
    const id = await idAgo(options.daysAgo ?? 1);
    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by)
       VALUES ($1, $2, $3, $4, $5::smallint, CASE WHEN $5::smallint > 1 THEN now() END, $6)`,
      [id, lo, hi, options.source ?? 1, state, endedBy],
    );
    return id;
  }

  /** A stored message `minutes` after the match (kind 1 text unless given; the kinds that need one get a reference). */
  async function message(matchId: string, sender: string, minutes: number, kind = 1): Promise<void> {
    seq += 1;
    const ref = [2, 3, 5, 7, 8].includes(kind) ? matchId : null;
    const body = kind === 8 || kind === 2 || kind === 3 ? null : 'x';
    await client.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, body) VALUES ($1, $1::bigint + ($2::bigint * 60000 << 22) + $3::bigint, $4, $5, $6, $7)`, [
      matchId,
      minutes,
      seq,
      sender,
      ref,
      kind,
      body,
    ]);
  }

  async function like(target: string, actor: string, daysAgo: number, kind = 1): Promise<void> {
    await client.query(`INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($1, $2, $3, $4)`, [target, actor, await idAgo(daysAgo), kind]);
  }

  async function request(from: string, to: string, status: number): Promise<void> {
    await client.query(`INSERT INTO message_requests (id, from_id, to_id, status, decided_at, body) VALUES ($1, $2, $3, $4::smallint, CASE WHEN $4::smallint <> 1 THEN now() END, 'hi')`, [
      await idAgo(2),
      from,
      to,
      status,
    ]);
  }

  async function stats(userId: string, windows: AdminUserStatsWindows = WINDOWS) {
    const { result, tally } = await statementCounter.measure(() => adminUserStats(pool, userId, windows));
    expect(tally.statements).toBe(1);
    return result;
  }

  it('counts the likes received within the window, super likes apart, and nothing given', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    const [a, b, c, d] = [await person(), await person(), await person(), await person()];
    await like(me, a, 1);
    await like(me, b, 12, 2);
    await like(me, c, 29);
    await like(me, d, 29, 2);
    // Older than the window: kept in its partition until the drop, never counted.
    await like(me, a, 33);
    // Given by the person: not kept by actor, not here.
    await like(a, me, 1);
    const result = await stats(me);
    expect(result.found).toBe(true);
    expect(result.value.likes).toEqual({ received: 4, superReceived: 2 });
    // A shorter window counts less.
    expect((await stats(me, { ...WINDOWS, likesDays: 10 })).value.likes).toEqual({ received: 1, superReceived: 0 });
  });

  it('counts every match by state, source and who ended it, with the person on either side', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    // Made after the person: the person is user_lo of these matches.
    const above: string[] = [];
    for (let i = 0; i < 9; i += 1) above.push(await person());
    // Ids below the person's: the person is user_hi.
    const below = async () => scalar<string>(`INSERT INTO users (id, status) VALUES (1000 + $1::bigint, 1) RETURNING id::text AS v`, [(seq += 1)]);
    await match(me, await below(), { source: 2 });
    await match(me, above[0]!, { source: 1 });
    await match(me, above[1]!, { source: 4, state: 2, by: 'me' });
    await match(me, above[2]!, { source: 3, state: 2, by: 'other' });
    await match(me, above[3]!, { source: 1, state: 3, by: 'me' });
    await match(me, above[4]!, { source: 5, state: 4, by: 'system' });
    await match(me, above[5]!, { source: 1, state: 5, by: 'system' });
    await match(me, await below(), { state: 2, by: 'me' });
    await match(me, await below(), { state: 2, by: 'other' });
    // Older than any window: still a match.
    await match(me, above[6]!, { daysAgo: 160 });
    // Not the person's.
    await match(above[7]!, above[8]!);
    const { value } = await stats(me);
    expect(value.matches).toEqual({
      total: 10,
      active: 3,
      sources: [
        { code: 1, n: 6 },
        { code: 2, n: 1 },
        { code: 3, n: 1 },
        { code: 4, n: 1 },
        { code: 5, n: 1 },
      ],
      endedByThem: 2,
      endedByOther: 2,
      endedByBlock: 1,
      endedByAccount: 1,
      endedByAdmin: 1,
    });
  });

  it('counts the stored requests sent and received by status', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    const others = [await person(), await person(), await person(), await person(), await person(), await person()];
    for (const [i, status] of [1, 2, 2, 3, 5].entries()) await request(me, others[i]!, status);
    for (const [i, status] of [1, 1, 4].entries()) await request(others[i]!, me, status);
    await request(others[4]!, others[5]!, 1);
    const { value } = await stats(me);
    expect(value.requests).toEqual({
      sent: [
        { code: 1, n: 1 },
        { code: 2, n: 2 },
        { code: 3, n: 1 },
        { code: 5, n: 1 },
      ],
      received: [
        { code: 1, n: 2 },
        { code: 4, n: 1 },
      ],
    });
  });

  it('reads the conversations of the newest matches of the window: who wrote first, both wrote, the reply rate and the kinds that count', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    const peer = async () => person();
    // Started by the person, answered.
    const o1 = await peer();
    const m1 = await match(me, o1, { daysAgo: 5 });
    await message(m1, me, 1);
    await message(m1, o1, 2);
    // The other side wrote first (a like note), the person answered with a GIF.
    const o2 = await peer();
    const m2 = await match(me, o2, { daysAgo: 20 });
    await message(m2, o2, 0, 6);
    await message(m2, me, 3, 4);
    // The other side wrote first (an image), the person never answered: only a reaction and a call line.
    const o3 = await peer();
    const m3 = await match(me, o3, { daysAgo: 40 });
    await message(m3, o3, 1, 2);
    await message(m3, me, 2, 7);
    await message(m3, me, 3, 5);
    // The other side wrote first (a voice message), the person answered in a later month's partition.
    const o4 = await peer();
    const m4 = await match(me, o4, { daysAgo: 70 });
    await message(m4, o4, 1, 3);
    await message(m4, me, 45 * 24 * 60, 1);
    // A call line and a reaction only: no message that counts.
    const m5 = await match(me, await peer(), { daysAgo: 10 });
    await message(m5, me, 1, 5);
    await message(m5, me, 2, 7);
    // No message at all.
    await match(me, await peer(), { daysAgo: 2 });
    // Made before the window: not looked at, whatever it holds.
    const o7 = await peer();
    const m7 = await match(me, o7, { daysAgo: 100 });
    await message(m7, o7, 1);
    const { value } = await stats(me);
    expect(value.conversations).toEqual({ matches: 6, withMessages: 4, bothWrote: 3, startedByThem: 1, replyRate: 2 / 3 });
  });

  it('gives no reply rate when the other side never wrote first', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    const o = await person();
    const m = await match(me, o, { daysAgo: 3 });
    await message(m, me, 1);
    await message(m, me, 2);
    const { value } = await stats(me);
    expect(value.conversations).toEqual({ matches: 1, withMessages: 1, bothWrote: 0, startedByThem: 1, replyRate: null });
    const none = await person();
    expect((await stats(none)).value).toEqual({
      likes: { received: 0, superReceived: 0 },
      matches: { total: 0, active: 0, sources: [], endedByThem: 0, endedByOther: 0, endedByBlock: 0, endedByAccount: 0, endedByAdmin: 0 },
      requests: { sent: [], received: [] },
      conversations: { matches: 0, withMessages: 0, bothWrote: 0, startedByThem: 0, replyRate: null },
    });
  });

  it('looks at the newest 50 matches of the window only', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    // 5 older matches where the other side wrote first and the person never answered, then 50 newer ones it started.
    for (let i = 0; i < 5; i += 1) {
      const o = await person();
      const m = await match(me, o, { daysAgo: 60 + i });
      await message(m, o, 1);
    }
    for (let i = 0; i < 50; i += 1) {
      const o = await person();
      const m = await match(me, o, { daysAgo: 1 + i % 30 });
      await message(m, me, 1);
    }
    const { value } = await stats(me);
    expect(value.matches.total).toBe(55);
    expect(value.conversations).toEqual({ matches: 50, withMessages: 50, bothWrote: 0, startedByThem: 50, replyRate: null });
    // A larger cap takes the two newest of the older ones too: answered by nobody, a rate of 0.
    expect((await stats(me, { ...WINDOWS, conversationMatches: 52 })).value.conversations).toEqual({ matches: 52, withMessages: 52, bothWrote: 0, startedByThem: 50, replyRate: 0 });
  });

  it('answers not found for a purged account and an unknown id', async (ctx) => {
    if (!ready) ctx.skip();
    const purged = await person(8);
    expect((await stats(purged)).found).toBe(false);
    expect((await stats('999999999999999')).found).toBe(false);
  });

  it('reads the indexes of likes, matches, requests and messages, and prunes the messages partitions older than each match', async (ctx) => {
    if (!ready) ctx.skip();
    const me = await person();
    const o = await person();
    const m = await match(me, o, { daysAgo: 3 });
    await message(m, o, 1);
    await message(m, me, 2);
    // An older match in an older month's partition (outside the window), and one in the window's.
    const old = await match(me, await person(), { daysAgo: 150 });
    await message(old, me, 1);
    await request(me, o, 2);
    await request(o, me, 1);
    await like(me, o, 2);
    const text = await analyze(adminUserStatsStatement(me, WINDOWS));
    expect(text).toContain('matches_pair_key');
    expect(text).toContain('matches_hi_idx');
    expect(text).toContain('message_requests_from_idx');
    expect(text).toContain('message_requests_to_idx');
    expect(text).toMatch(/likes_p\d{8}_pkey/);
    expect(text).toMatch(/Index Scan using messages_p\d{8}_pkey/);
    // The likes partitions before the window are removed when the statement starts.
    expect(text).toMatch(/Subplans Removed: \d+/);
    // Each match's messages are read from its own month on: the older months' partitions never run.
    const older = await scalar<string>(`SELECT to_char(date_trunc('month', (now() - interval '150 days') AT TIME ZONE 'UTC'), 'YYYYMMDD') AS v`);
    const lines = text.split('\n').filter((line) => line.includes(`messages_p${older}`) && line.includes('Scan'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain('never executed');
    expect(text).not.toMatch(/Seq Scan on (matches|message_requests|users)\b/);
  });

  /** The plan as run with the sequential scans off (a few rows would read whole tables otherwise), inside a rolled-back transaction. */
  async function analyze(fragment: SqlFragment): Promise<string> {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const query = fragment.toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF) ${query.text}`, query.values);
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      await client.query('ROLLBACK');
    }
  }
});
