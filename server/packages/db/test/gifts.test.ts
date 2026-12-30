import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimGroupGiftPerson,
  countGroupGift,
  createPool,
  finishGroupGift,
  forgetGroupGiftPeople,
  giveGift,
  groupGiftList,
  groupGiftStep,
  instrumentPool,
  runMigrations,
  runningGroupGift,
  startGroupGift,
  statementCounter,
  stopGroupGift,
  withTransaction,
  type GiftInput,
  type GroupGiftStart,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0104: what one person is given (a wallet item, or days of a
 * plan that begin when what they have runs out), and a gift to a group:
 * who it reaches, each person once however often it breaks off, the caps
 * the tables hold whatever asks, one at a time, and a stop that nobody is
 * given anything after.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const DAY = 86_400_000;
const RULES = { max: 5_000, everyDays: 30 };

describe.skipIf(!hasDatabase)('gifts (migration 0104)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  let plus: number;
  let premium: number;
  let admin: number;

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
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test-gifts', max: 4 }), statementCounter);
    plus = await value<number>(`SELECT id FROM plans WHERE key = 'plus'`);
    premium = await value<number>(`SELECT id FROM plans WHERE key = 'premium'`);
    admin = await value<number>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('gifts@example.com', 'Gift Admin', '$argon2id$x') RETURNING id`);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query({ text, values, rowMode: 'array' });
    return rows[0]?.[0] as T;
  }
  const newId = async (): Promise<string> => (await pool.query<{ id: string }>('SELECT id_next()::text AS id')).rows[0]!.id;
  const code = async (promise: Promise<unknown>): Promise<string | undefined> =>
    promise.then(
      () => undefined,
      (error: { code?: string; constraint?: string }) => `${error.code} ${error.constraint}`,
    );

  /** An active person, or what `options` make of them. */
  async function person(options: { status?: number; gender?: number; shadow?: boolean; test?: boolean } = {}): Promise<string> {
    return value<string>(`INSERT INTO users (id, status, birth_date, gender, is_shadowbanned, flags, deleted_at) VALUES (id_next(), $1::smallint, '1995-01-01', $2, $3, $4, CASE WHEN $1::smallint = 7 THEN now() END) RETURNING id::text`, [
      options.status ?? 3,
      options.gender ?? 1,
      options.shadow ?? false,
      options.test ? 1 : 0,
    ]);
  }
  async function people(count: number, options?: Parameters<typeof person>[0]): Promise<string[]> {
    const ids: string[] = [];
    while (ids.length < count) ids.push(await person(options));
    return ids;
  }

  const give = async (input: Partial<GiftInput> & Pick<GiftInput, 'userId' | 'what' | 'amount'>) => {
    const id = input.id ?? (await newId());
    return withTransaction(pool, (tx) => giveGift(tx, { adminId: admin, note: null, giftId: null, ...input, id }));
  };
  const planOf = async (userId: string) =>
    (await client.query<{ plan_id: number; expires_at: Date }>('SELECT plan_id, expires_at FROM subscriptions WHERE user_id = $1 AND store = 0', [userId])).rows[0];

  async function start(options: Partial<GroupGiftStart> = {}): Promise<{ id: string; started: boolean; people: number }> {
    const id = options.id ?? (await newId());
    const filter = options.filter ?? { gender: 1 };
    const out = await withTransaction(pool, (tx) =>
      startGroupGift(tx, { ...RULES, id, requestId: randomUUID(), adminId: admin, what: 1, amount: 2, planId: null, note: null, filter, filterJson: {}, expected: 5_000, ...options }),
    );
    return { id, ...out };
  }
  /** One turn as the worker takes it: claimed and given in one transaction. */
  async function turn(giftId: string, userId: string) {
    const ledgerId = await newId();
    return withTransaction(pool, async (tx) => {
      const claim = await claimGroupGiftPerson(tx, giftId, userId);
      if (claim === 'give') await giveGift(tx, { id: ledgerId, userId, what: { item: 1 }, amount: 2, adminId: admin, note: null, giftId });
      return claim;
    });
  }
  /** The super likes each of them holds, in the order given (none: 0). */
  const superLikes = async (ids: readonly string[]) =>
    value<number[]>(
      `SELECT array_agg(coalesce(b.balance, 0) ORDER BY x.k) FROM unnest($1::bigint[]) WITH ORDINALITY x (id, k)
         LEFT JOIN wallet_balances b ON b.user_id = x.id AND b.item = 1 AND b.store = 0`,
      [ids],
    );
  /** Nobody is left from a test before: every gift is over, everybody else is out of the way. */
  async function clear(): Promise<void> {
    await client.query(`UPDATE gift_groups SET state = 3, ended_at = now() WHERE state = 1`);
    await client.query(`UPDATE users SET gender = 2 WHERE gender = 1`);
  }

  // ─── One person ─────────────────────────────────────────────────────────

  it('credits a wallet item with who gave it and why, and with the group it came from', async (ctx) => {
    if (!ready) ctx.skip();
    const a = await person();
    const id = await newId();
    const { result, tally } = await statementCounter.measure(() => give({ id, userId: a, what: { item: 1 }, amount: 5, note: 'Sorry for the wait' }));
    expect(result).toEqual({ balanceAfter: 5 });
    expect(tally.statements).toBe(1);
    const { rows } = await client.query('SELECT delta, balance_after, admin_id, item, store, reason, ref_id, note FROM wallet_ledger WHERE user_id = $1', [a]);
    expect(rows).toEqual([{ delta: 5, balance_after: 5, admin_id: admin, item: 1, store: 0, reason: 4, ref_id: null, note: 'Sorry for the wait' }]);
  });

  it('begins the days of a plan now for a person without one, and at the end of what they have for another', async (ctx) => {
    if (!ready) ctx.skip();
    const a = await person();
    const first = await give({ userId: a, what: { planId: plus }, amount: 7 });
    if (!('startsAtMs' in first)) throw new Error('no days');
    expect(Math.abs(first.startsAtMs - Date.now())).toBeLessThan(60_000);
    expect(first.endsAtMs - first.startsAtMs).toBe(7 * DAY);
    expect((await planOf(a))?.plan_id).toBe(plus);
    // A second gift of the same plan follows the first, day for day.
    const second = await give({ userId: a, what: { planId: plus }, amount: 3 });
    if (!('startsAtMs' in second)) throw new Error('no days');
    expect(second.startsAtMs).toBe(first.endsAtMs);
    expect(second.endsAtMs).toBe(first.endsAtMs + 3 * DAY);
    // A better one begins at once; a lesser one waits for it to end.
    const better = await give({ userId: a, what: { planId: premium }, amount: 30 });
    if (!('startsAtMs' in better)) throw new Error('no days');
    expect(Math.abs(better.startsAtMs - Date.now())).toBeLessThan(60_000);
    expect((await planOf(a))?.plan_id).toBe(premium);
    const lesser = await give({ userId: a, what: { planId: plus }, amount: 1 });
    if (!('startsAtMs' in lesser)) throw new Error('no days');
    expect(lesser.startsAtMs).toBe(better.endsAtMs);
    // Nobody wrote why: the dash a table shows for nothing.
    expect(await value('SELECT DISTINCT reason FROM entitlement_grants WHERE user_id = $1', [a])).toBe('\u2014');
  });

  it('begins them after a plan the person pays for, and lets a revoked gift count for nothing', async (ctx) => {
    if (!ready) ctx.skip();
    const a = await person();
    const product = await value<number>(`SELECT id FROM store_products WHERE store = 1 AND kind = 1 AND plan_id = $1 ORDER BY id LIMIT 1`, [plus]);
    const purchase = await newId();
    await client.query(
      `INSERT INTO store_purchases (id, user_id, product_ref, store, kind, state, token_hash, token, purchased_at, expires_at, auto_renew)
       VALUES ($1, $2, $3, 1, 1, 2, $4, 'token-of-a-test', now(), now() + interval '12 days', true)`,
      [purchase, a, product, randomBytes(32)],
    );
    await client.query(
      `INSERT INTO subscriptions (user_id, started_at, expires_at, purchase_id, plan_id, store, status, auto_renew)
       SELECT user_id, purchased_at, expires_at, id, $2, 1, 1, true FROM store_purchases WHERE id = $1`,
      [purchase, plus],
    );
    const paidUntil = (await value<Date>('SELECT expires_at FROM store_purchases WHERE id = $1', [purchase])).getTime();
    const gift = await give({ userId: a, what: { planId: plus }, amount: 7 });
    if (!('startsAtMs' in gift)) throw new Error('no days');
    expect(Math.abs(gift.startsAtMs - paidUntil)).toBeLessThan(2);
    // Taken back before it began: the next one begins where the paid one ends again.
    await client.query('UPDATE entitlement_grants SET revoked_at = now() WHERE user_id = $1', [a]);
    const again = await give({ userId: a, what: { planId: plus }, amount: 7 });
    if (!('startsAtMs' in again)) throw new Error('no days');
    expect(again.startsAtMs).toBe(gift.startsAtMs);
  });

  it('lets two gifts of days at the same moment follow each other', async (ctx) => {
    if (!ready) ctx.skip();
    const a = await person();
    const both = await Promise.all([give({ userId: a, what: { planId: plus }, amount: 7 }), give({ userId: a, what: { planId: plus }, amount: 7 })]);
    const [first, second] = both.map((g) => ('startsAtMs' in g ? g : null)).sort((x, y) => x!.startsAtMs - y!.startsAtMs);
    expect(second!.startsAtMs).toBe(first!.endsAtMs);
  });

  // ─── Who a group is ─────────────────────────────────────────────────────

  it('reaches active people only: nobody closed out, hidden, unfinished or made for a test', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const reached = await people(4);
    for (const options of [{ status: 1 }, { status: 5 }, { status: 6 }, { status: 7 }, { shadow: true }, { test: true }, { gender: 2 }]) await person(options);
    expect(await countGroupGift(pool, { gender: 1 }, RULES)).toEqual({ people: 4, lately: 0 });
    const gift = await start();
    expect(gift).toMatchObject({ started: true, people: 4 });
    expect((await groupGiftStep(pool, gift.id, 200))?.people).toEqual([...reached].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1)));
  });

  it('writes nothing for nobody, or for more people than were counted', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const before = await value<string>('SELECT count(*)::text FROM gift_groups');
    expect(await start()).toMatchObject({ started: false, people: 0 });
    await people(3);
    expect(await start({ expected: 2 })).toMatchObject({ started: false, people: 3 });
    expect(await start({ max: 2 })).toMatchObject({ started: false, people: 3 });
    expect(await value<string>('SELECT count(*)::text FROM gift_groups')).toBe(before);
    // Fewer than were counted is fine: somebody left meanwhile.
    expect(await start({ expected: 10 })).toMatchObject({ started: true, people: 3 });
  });

  // ─── Each person once ───────────────────────────────────────────────────

  it('goes on where it broke off and gives each person once', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const all = await people(6);
    const gift = await start();
    const step = await groupGiftStep(pool, gift.id, 4);
    expect(step).toMatchObject({ what: 1, amount: 2, planId: null, adminId: admin, note: null });
    expect(step!.people).toHaveLength(4);
    // Three are given theirs; the fourth's transaction breaks off after the claim.
    for (const userId of step!.people.slice(0, 3)) expect(await turn(gift.id, userId)).toBe('give');
    await expect(
      withTransaction(pool, async (tx) => {
        expect(await claimGroupGiftPerson(tx, gift.id, step!.people[3]!)).toBe('give');
        throw new Error('the worker died here');
      }),
    ).rejects.toThrow('the worker died here');
    expect(await finishGroupGift(pool, gift.id)).toBe(false);
    // The next run reads whoever waits: the fourth among them, none of the three.
    const next = await groupGiftStep(pool, gift.id, 200);
    expect(next!.people).toHaveLength(3);
    expect(next!.people[0]).toBe(step!.people[3]);
    // The same step run twice, both at once: each person still once.
    await Promise.all([...next!.people, ...next!.people].map((userId) => turn(gift.id, userId)));
    for (const userId of step!.people) expect(await turn(gift.id, userId)).toBe('gone');
    expect(await superLikes(all)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(await value<string>('SELECT count(*)::text FROM wallet_ledger WHERE ref_id = $1', [gift.id])).toBe('6');
    expect(await finishGroupGift(pool, gift.id)).toBe(true);
    expect(await turn(gift.id, all[0]!)).toBe('over');
    const [row] = await groupGiftList(pool, { id: gift.id, limit: 1 });
    expect(row).toMatchObject({ state: 2, total: 6, given: 6, leftOut: 0, what: 1, amount: 2, plan: null, admin: { displayName: 'Gift Admin' }, stoppedBy: null });
    expect(row!.endedAtMs).not.toBeNull();
  });

  it('leaves out whoever left or was closed out since it began', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const [a, b, c] = await people(3);
    const gift = await start();
    await client.query('UPDATE users SET status = 6 WHERE id = $1', [a]);
    await client.query('UPDATE users SET is_shadowbanned = true WHERE id = $1', [b]);
    expect([await turn(gift.id, a!), await turn(gift.id, b!), await turn(gift.id, c!)]).toEqual(['left_out', 'left_out', 'give']);
    expect(await superLikes([a!, b!, c!])).toEqual([0, 0, 2]);
    expect(await finishGroupGift(pool, gift.id)).toBe(true);
    expect((await groupGiftList(pool, { id: gift.id, limit: 1 }))[0]).toMatchObject({ total: 3, given: 1, leftOut: 2 });
  });

  it('stops: whoever has it keeps it, nobody is given anything after', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    await people(5);
    const gift = await start();
    const order = (await groupGiftStep(pool, gift.id, 10))!.people;
    expect(await turn(gift.id, order[0]!)).toBe('give');
    // A turn that is being given while somebody stops the gift is waited for, and counted.
    const slow = withTransaction(pool, async (tx) => {
      const claim = await claimGroupGiftPerson(tx, gift.id, order[1]!);
      await new Promise((resolve) => setTimeout(resolve, 150));
      return claim;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [stopped, claim] = await Promise.all([withTransaction(pool, (tx) => stopGroupGift(tx, gift.id, admin)), slow]);
    expect(claim).toBe('give');
    expect(stopped).toEqual({ outcome: 'stopped', given: 2, total: 5 });
    for (const userId of order.slice(2)) expect(await turn(gift.id, userId)).toBe('over');
    expect(await groupGiftStep(pool, gift.id, 10)).toBeNull();
    expect(await value<string>('SELECT count(*)::text FROM gift_group_people WHERE gift_id = $1', [gift.id])).toBe('2');
    // The slow turn only claimed: the one before it holds the gift.
    expect(await superLikes(order)).toEqual([2, 0, 0, 0, 0]);
    expect(await stopGroupGift(pool, gift.id, admin)).toEqual({ outcome: 'ended' });
    expect(await stopGroupGift(pool, await newId(), admin)).toEqual({ outcome: 'missing' });
    expect((await groupGiftList(pool, { id: gift.id, limit: 1 }))[0]).toMatchObject({ state: 3, stoppedBy: { displayName: 'Gift Admin' } });
  });

  // ─── The caps ───────────────────────────────────────────────────────────

  it('gives a person no second one within thirty days, and forgets who had one after that', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const [a, b] = await people(2);
    const gift = await start();
    await turn(gift.id, a!);
    await stopGroupGift(pool, gift.id, admin);
    // b waited and was given nothing: only a has had one.
    expect(await countGroupGift(pool, { gender: 1 }, RULES)).toEqual({ people: 1, lately: 1 });
    const second = await start();
    expect((await groupGiftStep(pool, second.id, 10))!.people).toEqual([b]);
    await stopGroupGift(pool, second.id, admin);
    await client.query(`UPDATE gift_group_people SET given_at = now() - interval '29 days' WHERE user_id = $1`, [a]);
    expect(await countGroupGift(pool, { gender: 1 }, RULES)).toEqual({ people: 1, lately: 1 });
    await client.query(`UPDATE gift_group_people SET given_at = now() - interval '31 days' WHERE user_id = $1`, [a]);
    expect(await countGroupGift(pool, { gender: 1 }, RULES)).toEqual({ people: 2, lately: 0 });
    // The rows go once their gift ended more than thirty days ago, no sooner.
    await client.query(`DELETE FROM gift_group_people WHERE user_id <> $1`, [a]);
    expect(await forgetGroupGiftPeople(pool, 30)).toBe(0);
    await client.query(`UPDATE gift_groups SET ended_at = now() - interval '31 days' WHERE id = $1`, [gift.id]);
    expect(await forgetGroupGiftPeople(pool, 30)).toBe(1);
    expect((await groupGiftList(pool, { id: gift.id, limit: 1 }))[0]).toMatchObject({ given: 1 });
  });

  it('runs one at a time, and a request once for good', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    await people(2);
    const requestId = randomUUID();
    const gift = await start({ requestId });
    expect(await runningGroupGift(pool)).toBe(gift.id);
    expect(await code(start())).toBe('23505 gift_groups_running_key');
    expect(await code(start({ requestId }))).toBe('23505 gift_groups_request_key');
    await stopGroupGift(pool, gift.id, admin);
    expect(await runningGroupGift(pool)).toBeNull();
    expect(await code(start({ requestId }))).toBe('23505 gift_groups_request_key');
  });

  it('holds every cap in the table itself, whatever asks', async (ctx) => {
    if (!ready) ctx.skip();
    await clear();
    const insert = (row: { total?: number; what?: number; amount?: number; plan?: number | null }) =>
      code(
        client.query(`INSERT INTO gift_groups (id, request_id, total, what, amount, plan_id, state, ended_at, filter) VALUES (id_next(), gen_random_uuid(), $1, $2, $3, $4, 2, now(), '{}')`, [
          row.total ?? 10,
          row.what ?? 1,
          row.amount ?? 1,
          row.plan ?? null,
        ]),
      );
    expect(await insert({ amount: 3 })).toBeUndefined();
    expect(await insert({ amount: 4 })).toBe('23514 gift_groups_amount_cap');
    expect(await insert({ what: 2, amount: 1 })).toBeUndefined();
    expect(await insert({ what: 2, amount: 2 })).toBe('23514 gift_groups_amount_cap');
    expect(await insert({ what: 3, amount: 7, plan: plus })).toBeUndefined();
    expect(await insert({ what: 3, amount: 8, plan: plus })).toBe('23514 gift_groups_amount_cap');
    expect(await insert({ what: 3, amount: 7 })).toBe('23514 gift_groups_plan');
    expect(await insert({ what: 4, amount: 1 })).toBe('23514 gift_groups_amount_cap');
    expect(await insert({ total: 5_000 })).toBeUndefined();
    expect(await insert({ total: 5_001 })).toBe('23514 gift_groups_people_cap');
    expect(await insert({ total: 0 })).toBe('23514 gift_groups_people_cap');
    // A person stands once in a gift.
    const a = await person();
    const gift = await start();
    expect(await code(client.query('INSERT INTO gift_group_people (gift_id, user_id) VALUES ($1, $2)', [gift.id, a]))).toBe('23505 gift_group_people_pkey');
  });
});
