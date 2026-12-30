import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminPeopleCities,
  adminTakeVerifiedMark,
  adminUserList,
  adminUserListStatement,
  adminUserView,
  countGroupGift,
  createPool,
  runMigrations,
  type AdminUserListOptions,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * The people list of the panel on 100,000 made-up accounts: every filter,
 * alone and with others, finds exactly the people it names, pages by key,
 * and reads a few pages of its own index instead of the table. Then what a
 * row says of a person at a glance, and the verified mark taken back.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const PEOPLE = 100_000;
const TEHRAN = 112931;
const TABRIZ = 113646;
const YAZD = 111822;
const ELSEWHERE = 418863;
/** An H3 cell of resolution 7: the list never reads it. */
const CELL = '608692970769612799';

describe.skipIf(!hasDatabase)('the people list on 100,000 accounts', () => {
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
    pool = createPool({ connectionString: db.url, applicationName: 'db-test-people', max: 2 });
    await seed();
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  /**
   * One account every five minutes over the last 347 days (the id carries
   * the time), oldest first. Its number `n` decides everything else, the
   * way the functions below say it again. The triggers are off while the
   * rows go in: nothing here reads what they keep.
   */
  async function seed(): Promise<void> {
    await client.query('BEGIN');
    await client.query(`SET LOCAL session_replication_role = replica`);
    await client.query(`CREATE TEMP TABLE made AS SELECT n, id_floor(now() - make_interval(mins => ($1::integer - n) * 5)) + 1 AS id FROM generate_series(1, $1::integer) n`, [PEOPLE]);
    await client.query(`INSERT INTO users (id, status, birth_date, gender, last_active_on)
      SELECT id, CASE WHEN n % 997 = 0 THEN 6 ELSE 3 END, DATE '1996-01-01', CASE WHEN n % 409 = 0 THEN 3 WHEN n % 5 = 0 THEN 1 ELSE 2 END, current_date FROM made`);
    // Homes all over the country: PostGIS takes far longer to read the statistics of 100,000 equal points.
    await client.query(
      `INSERT INTO user_locations (user_id, country, source, home_h3, home_geo, home_city_id)
       SELECT id, 'IR', 2, ${CELL}, ST_SetSRID(ST_MakePoint(44.5 + (n * 0.6180339887) % 18, 25.5 + (n * 0.7548776662) % 14), 4326)::geography,
              CASE WHEN n % 4999 = 0 THEN $3::integer WHEN n % 53 = 0 THEN $2::integer WHEN n % 7 < 2 THEN $1::integer ELSE $4::integer END FROM made`,
      [TEHRAN, TABRIZ, YAZD, ELSEWHERE],
    );
    // One in 23 has had a plan; for one in 46 it ran out and nobody swept the row yet.
    await client.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status, auto_renew)
      SELECT m.id, now() - interval '20 days', now() + CASE WHEN n % 46 = 0 THEN interval '-1 day' ELSE interval '10 days' END, p.id, 0, 4, false
        FROM made m CROSS JOIN (SELECT id FROM plans WHERE key = 'plus') p WHERE n % 23 = 0`);
    // Every tenth of them bought one too: still one person in the list.
    await client.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status, auto_renew, purchase_id)
      SELECT m.id, now() - interval '20 days', now() + interval '20 days', p.id, 2, 1, true, m.id
        FROM made m CROSS JOIN (SELECT id FROM plans WHERE key = 'plus') p WHERE n % 230 = 115`);
    // One in 19 has been complained about; for one in 499 of all it is still open.
    await client.query(`INSERT INTO reports (id, reporter_id, target_id, context, reason, status, resolved_at)
      SELECT id_next(), NULL, id, 1, 7, CASE WHEN n % 499 = 0 THEN 1 ELSE 3 END, CASE WHEN n % 499 = 0 THEN NULL ELSE now() END FROM made WHERE n % 499 = 0 OR n % 19 = 0`);
    // Two in three of the last five weeks have been liked, by twenty people each.
    await client.query(`INSERT INTO likes (target_id, actor_id, id, kind)
      SELECT m.id, a.id, id_next(), 1 FROM made m JOIN made a ON a.n <= 20 WHERE m.n > $1::integer - 10200 AND m.n % 3 <> 0`, [PEOPLE]);
    await client.query('COMMIT');
    await client.query('ANALYZE users, user_locations, subscriptions, reports, likes');
  }

  /** The numbers of the people a page lists, in its order. */
  async function numbers(options: AdminUserListOptions): Promise<number[]> {
    const rows = await adminUserList(pool, options);
    const { rows: named } = await client.query<{ n: number }>(`SELECT m.n FROM unnest($1::bigint[]) WITH ORDINALITY x (id, k) JOIN made m ON m.id = x.id ORDER BY x.k`, [rows.map((r) => r.id)]);
    return named.map((r) => r.n);
  }

  /** The plan the statement ran with, and the buffers it read. */
  async function run(options: AdminUserListOptions): Promise<{ plan: string; buffers: number }> {
    const query = adminUserListStatement(options).toQuery();
    const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, FORMAT TEXT) ${query.text}`, query.values);
    const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
    // The root's own line counts everything below it.
    const root = /Buffers: shared(?: hit=(\d+))?(?: read=(\d+))?/.exec(plan);
    return { plan, buffers: Number(root?.[1] ?? 0) + Number(root?.[2] ?? 0) };
  }

  const newest = (fits: (n: number) => boolean, count: number, below = PEOPLE + 1): number[] => {
    const out: number[] = [];
    for (let n = below - 1; n >= 1 && out.length < count; n -= 1) if (fits(n)) out.push(n);
    return out;
  };
  const city = (n: number) => (n % 4999 === 0 ? YAZD : n % 53 === 0 ? TABRIZ : n % 7 < 2 ? TEHRAN : ELSEWHERE);
  const gender = (n: number) => (n % 409 === 0 ? 3 : n % 5 === 0 ? 1 : 2);
  const withPlan = (n: number) => n % 23 === 0 && n % 46 !== 0;
  const complained = (n: number) => n % 499 === 0;
  const banned = (n: number) => n % 997 === 0;
  const within = (days: number) => (n: number) => (PEOPLE - n) * 5 < days * 1440;
  const unliked = (n: number) => within(35)(n) && !banned(n) && n % 3 === 0;

  // The most pages a filter alone reads (users alone has over a thousand), and one that finds hardly anybody: its narrowest part, looked up person by person.
  const ALONE = 1_500;
  const NARROWEST = 20_000;
  const cases: [string, Omit<AdminUserListOptions, 'limit'>, (n: number) => boolean, RegExp, number][] = [
    ['nothing chosen', {}, () => true, /users_pkey/, ALONE],
    // Where one in three lives the newest accounts are read as they come; where one in 5,000 does, the city's own index is.
    ['a big city', { cityId: TEHRAN }, (n) => city(n) === TEHRAN, /user_locations_(home_city_idx|pkey)/, ALONE],
    ['a small city', { cityId: YAZD }, (n) => city(n) === YAZD, /user_locations_home_city_idx/, ALONE],
    ['women', { gender: 1 }, (n) => gender(n) === 1, /users_(gender_idx|pkey)/, ALONE],
    ['a gender few have', { gender: 3 }, (n) => gender(n) === 3, /users_gender_idx/, ALONE],
    ['new this week', { newcomers: true }, within(7), /users_pkey/, ALONE],
    ['with a plan', { withPlan: true }, withPlan, /subscriptions_pkey/, ALONE],
    ['complained about', { complaint: true }, complained, /reports_open_target_idx/, ALONE],
    ['nobody liked yet', { unliked: true }, unliked, /likes_p\d+_pkey/, ALONE],
    ['banned', { filter: 'banned' }, banned, /users_attention_idx/, ALONE],
    ['women of a city, new', { cityId: TABRIZ, gender: 1, newcomers: true }, (n) => city(n) === TABRIZ && gender(n) === 1 && within(7)(n), /user_locations_(home_city_idx|pkey)/, NARROWEST],
    // Every person with a plan is asked for their city: subscriptions holds nobody else, so it is read whole.
    ['women with a plan in a city', { cityId: TABRIZ, gender: 1, withPlan: true }, (n) => city(n) === TABRIZ && gender(n) === 1 && withPlan(n), /subscriptions/, NARROWEST],
    ['banned, complained about', { filter: 'banned', complaint: true }, (n) => banned(n) && complained(n), /reports_open_target_idx/, NARROWEST],
    ['complained about, with a plan', { complaint: true, withPlan: true }, (n) => complained(n) && withPlan(n), /reports_open_target_idx/, NARROWEST],
  ];

  it.each(cases)('%s: the right people, page after page, from an index', async (_name, options, fits, index, most) => {
    if (!ready) return;
    const first = await numbers({ ...options, limit: 21 });
    expect(first).toEqual(newest(fits, 21));
    if (first.length === 21) {
      const last = (await client.query<{ id: string }>(`SELECT id::text FROM made WHERE n = $1`, [first[20]])).rows[0]!.id;
      expect(await numbers({ ...options, beforeId: last, limit: 21 })).toEqual(newest(fits, 21, first[20]));
    }
    const { plan, buffers } = await run({ ...options, limit: 21 });
    expect(plan).toMatch(index);
    expect(plan).not.toMatch(/Seq Scan on (users|user_locations|reports)\b/);
    expect(buffers, plan).toBeLessThan(most);
  });

  it('says who each of them is in one statement: city, plan and until when', async () => {
    if (!ready) return;
    const [row] = await adminUserList(pool, { withPlan: true, limit: 1 });
    expect(row).toMatchObject({ birthDate: '1996-01-01', plan: { key: 'plus', renews: false } });
    expect(row!.plan!.endsAtMs).toBeGreaterThan(Date.now() + 9 * 86_400_000);
    const view = await adminUserView(pool, row!.id);
    expect(view).toMatchObject({ id: row!.id, cityId: row!.cityId, plan: row!.plan });
    const [free] = await adminUserList(pool, { cityId: YAZD, limit: 1 });
    expect(free).toMatchObject({ cityId: YAZD, plan: null });
  });

  it('names the cities people live in, the fullest first', async () => {
    if (!ready) return;
    const cities = await adminPeopleCities(pool, 3);
    expect(cities.map((c) => c.cityId)).toEqual([ELSEWHERE, TEHRAN, TABRIZ]);
    expect(cities[2]!.people).toBe(Array.from({ length: PEOPLE }, (_, i) => i + 1).filter((n) => city(n) === TABRIZ).length);
  });

  it('counts a group for a gift with the same words, active people only', async () => {
    if (!ready) return;
    const rules = { max: 5_000, everyDays: 30 };
    const count = (fits: (n: number) => boolean) => Array.from({ length: PEOPLE }, (_, i) => i + 1).filter((n) => fits(n) && !banned(n)).length;
    expect(await countGroupGift(pool, { cityId: TABRIZ }, rules)).toEqual({ people: count((n) => city(n) === TABRIZ), lately: 0 });
    expect(await countGroupGift(pool, { newcomers: true, gender: 1 }, rules)).toEqual({ people: count((n) => within(7)(n) && gender(n) === 1), lately: 0 });
    // More than a gift may reach: counted no further than one too many.
    expect(await countGroupGift(pool, {}, rules)).toEqual({ people: 5_001, lately: 0 });
  });

  it('takes the verified mark back once, with the reason in the record', async () => {
    if (!ready) return;
    const [row] = await adminUserList(pool, { limit: 1 });
    const userId = row!.id;
    const newId = async () => (await client.query<{ id: string }>('SELECT id_next()::text AS id')).rows[0]!.id;
    const take = async () => adminTakeVerifiedMark(pool, { userId, actionId: await newId(), adminId: null, reasonText: 'The photos show somebody else' });
    expect(await take()).toEqual({ outcome: 'not_verified' });
    await client.query('UPDATE users SET is_verified = true WHERE id = $1', [userId]);
    expect(await take()).toMatchObject({ outcome: 'taken', view: { id: userId, verified: false } });
    expect(await take()).toEqual({ outcome: 'not_verified' });
    const { rows } = await client.query(`SELECT u.is_verified, m.kind, m.reason_code, m.reason_text FROM users u JOIN moderation_actions m ON m.user_id = u.id WHERE u.id = $1`, [userId]);
    expect(rows).toEqual([{ is_verified: false, kind: 8, reason_code: 99, reason_text: 'The photos show somebody else' }]);
    expect(await adminTakeVerifiedMark(pool, { userId: '4242424242', actionId: await newId(), adminId: null, reasonText: 'x' })).toEqual({ outcome: 'missing' });
  });
});
