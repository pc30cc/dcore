import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPool, instrumentPool, statementCounter, statsPut, statsRollupDepth, testAccountIds, type Pool } from '@app/db';
import { idFloor, statsAddDays, statsDay } from '@app/shared';
import {
  FakeRealtimePublisher,
  IdGenerator,
  STATS_TEST_IDS_NONE,
  TestAccounts,
  announceTestAccount,
  apiLatencyLastComplete,
  createKeys,
  createPublicIds,
  messageEntryFields,
  statsLiveSnapshotSchema,
  utcDay,
  type StoredMessage,
} from '@app/shared/server';
import { UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { heartbeatKey, loadConfig, messageBatchHandler, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { activityRows, rollupDayOf, statsRollupJob } from '../src/stats/rollup.js';
import { closeStatsQueues } from '../src/stats/queueCounts.js';
import { diskOf, keepTestIds, statsLiveJob } from '../src/stats/live.js';
import { testAccountsFrom, type WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The dashboard's worker jobs on the real migrations and Valkey: retention
 * and DAU from `la:<day>` with no statement (W7 AC4), WAU and MAU as unions,
 * the rollup's catch-up, lease and statement count (the subscription
 * snapshot and places for yesterday only; today and later refused), the live
 * snapshot (schema, test accounts in today's set and their ids for the API,
 * Centrifugo's online count), the message counter (waiting for the
 * test-account set after a start), a flip of the test flag reaching the
 * counter, the worker's set and `stats:testids` at once (an older list never
 * undoing it), and the heartbeat's name.
 */

function untouchable<T extends object>(what: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (property === 'then') return undefined;
      throw new Error(`reached ${what}.${String(property)}`);
    },
  });
}

/** An id minted at `day` (`YYYY-MM-DD`) noon plus `n`. */
function idOn(day: string, n: number): string {
  return (idFloor(Date.parse(`${day}T12:00:00Z`)) + BigInt(n)).toString();
}

const compact = (day: string) => day.replaceAll('-', '');

describe.skipIf(!hasDatabase || !hasRedis)('stats jobs (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginRole>>;
  let pool: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let services: WorkerServices;
  let centrifugo: Server;
  let centrifugoAnswer: () => { status: number; body: unknown } = () => ({ status: 200, body: { result: { channels: {} } } });
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const today = statsDay(Date.now());
  const testId = idOn(statsAddDays(today, -40), 7);

  beforeAll(async () => {
    await ensureGroupRoles();
    worker = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pool = instrumentPool(createPool({ connectionString: db.urlFor(worker.name, worker.password), applicationName: 'stats-test', max: 3 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    centrifugo = createServer((request, response) => {
      const answer = centrifugoAnswer();
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer.body));
      request.resume();
    });
    await new Promise<void>((resolve) => centrifugo.listen(0, '127.0.0.1', resolve));
    const port = (centrifugo.address() as AddressInfo).port;
    const env = baseEnv();
    services = {
      pg: pool,
      cache: redis,
      ids,
      keys,
      publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
      realtime: new FakeRealtimePublisher(),
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
      testAccounts: new TestAccounts({ load: async () => [testId] }),
    };
    await services.testAccounts!.ids();
    const config = loadConfig({
      ...env,
      DATABASE_URL: db.url,
      REDIS_URL: TEST_REDIS_URL ?? '',
      REDIS_KEY_PREFIX: prefix,
      WORKER_ID: 'stats-test',
      CENTRIFUGO_API_URL: `http://127.0.0.1:${port}`,
      CENTRIFUGO_API_KEY: 'test-key-0123456789abcdef',
    });
    context = { config, redis, log: pino({ level: 'silent' }), services };
  }, 90_000);

  afterAll(async () => {
    await closeStatsQueues(redis);
    await ids?.stop();
    await pool?.end();
    await new Promise<void>((resolve) => centrifugo?.close(() => resolve()));
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await worker?.drop();
  });

  async function stored(metrics: string[], day?: string): Promise<Record<string, number>> {
    const { rows } = await db.admin.query<{ k: string; v: string }>(
      `SELECT metric || '|' || day::text || '|' || dim AS k, value::text AS v FROM stats_daily
        WHERE metric = ANY ($1) AND ($2::date IS NULL OR day = $2) ORDER BY 1`,
      [metrics, day ?? null],
    );
    return Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
  }

  /**
   * Accounts (made on `cohort` at 08:00), purchases and store events for the
   * depth rollup (0064), each id minted at its time. An event names the
   * states it moves between, as store_purchase_apply writes them.
   */
  async function depthSeed(cohort: string) {
    let seq = 0;
    const at = (n: number, hm: string) => `${statsAddDays(cohort, n)}T${hm}:00Z`;
    const idAt = (time: string) => (idFloor(Date.parse(time)) + BigInt((seq += 1))).toString();
    const product = async (store: number, productId: string, basePlan: string | null) =>
      (await db.admin.query<{ id: number }>(`SELECT id FROM store_products WHERE store = $1 AND product_id = $2 AND base_plan_id IS NOT DISTINCT FROM $3`, [store, productId, basePlan])).rows[0]!.id;
    const plus = await product(1, 'sub.plus', 'm1');
    const premium = await product(2, 'sub.premium.3m', null);
    const account = async (source: number | null, flags = 0) => {
      const id = idAt(at(0, '08:00'));
      await db.admin.query(`INSERT INTO users (id, status, onboarding_step, flags, install_source) VALUES ($1, 1, 0, $2, $3)`, [id, flags, source]);
      return id;
    };
    const purchase = async (owner: string, store: number, options: { test?: boolean } = {}) => {
      const id = idAt(at(0, '09:00'));
      await db.admin.query(
        `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, product_ref, store, kind, state, is_test, region, token_hash, token)
         VALUES ($1, $2, now(), now() + interval '30 days', $3, $4, 1, 2, $5, 'TR', sha256($6::bytea), $6)`,
        [id, owner, store === 1 ? plus : premium, store, options.test ?? false, `token-depth-${id}`],
      );
      return { id, owner, store };
    };
    const event = async (
      p: { id: string; owner: string; store: number },
      code: number,
      time: string,
      amount?: [micros: string, currency: string] | null,
      states: [from: number | null, to: number] = [null, 2],
    ) => {
      await db.admin.query(
        `INSERT INTO store_events (id, purchase_id, user_id, occurred_at, amount_micros, store, event, source, state_from, state_to, amount_estimated, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, false, $10)`,
        [idAt(time), p.id, p.owner, time, amount?.[0] ?? null, p.store, code, states[0], states[1], amount?.[1] ?? null],
      );
    };
    return { at, account, purchase, event };
  }

  it('counts DAU and day 1, 7 and 30 retention from la: alone, without one statement (AC4)', async () => {
    const day = statsAddDays(today, -3);
    const members = [
      idOn(statsAddDays(day, -1), 1),
      idOn(statsAddDays(day, -1), 2),
      idOn(statsAddDays(day, -7), 3),
      idOn(statsAddDays(day, -30), 4),
      idOn(statsAddDays(day, -3), 5),
      testId,
      'not-an-id',
    ];
    await redis.sadd(keys.activeDay(compact(day)), ...members);
    // No users row exists for these ids, and the database is out of reach of this part.
    const offline: JobContext = { ...context, services: { ...services, pg: untouchable<Pool>('pg') } };
    const { tally, result } = await statementCounter.measure(() => activityRows(offline, day, (uid) => uid === testId));
    expect(tally.statements).toBe(0);
    expect(result.dau).toBe(5);
    await statsPut(pool, result.rows);
    expect(await stored(['dau', 'ret_d1', 'ret_d7', 'ret_d30'])).toEqual({
      [`dau|${day}|`]: 5,
      [`ret_d1|${statsAddDays(day, -1)}|`]: 2,
      [`ret_d7|${statsAddDays(day, -7)}|`]: 1,
      [`ret_d30|${statsAddDays(day, -30)}|`]: 1,
    });
  });

  it('counts weekly and monthly people once across days, copies the day counters, and writes no DAU without la:', async () => {
    const first = statsAddDays(today, -12);
    const second = statsAddDays(today, -11);
    const [x, y, z] = [idOn(first, 11), idOn(first, 12), idOn(first, 13)];
    await redis.sadd(keys.activeDay(compact(first)), x, y);
    await redis.sadd(keys.activeDay(compact(second)), y, z);
    await redis.set(keys.statsCounter('like', compact(second)), '4');
    await redis.set(keys.statsCounter('push_fail', compact(second)), '2');
    await activityRows(context, first, () => false);
    const { rows, dau } = await activityRows(context, second, () => false);
    expect(dau).toBe(2);
    const byMetric = Object.fromEntries(rows.filter((r) => r.day === second).map((r) => [r.metric, r.value]));
    expect(byMetric).toMatchObject({ dau: 2, wau: 3, mau: 3, likes: 4, push_fail: 2 });
    const empty = await activityRows(context, statsAddDays(today, -20), () => false);
    expect(empty.dau).toBeNull();
    expect(empty.rows.map((r) => r.metric)).not.toContain('dau');
  });

  it('rolls up yesterday and the missing days of the week before, oldest first, about seven statements a day; a second run is held', async () => {
    const yesterday = statsAddDays(today, -1);
    const marked = [6, 5, 4, 3, 1].map((back) => ({ metric: 'rollup', day: statsAddDays(yesterday, -back), value: 1 }));
    await statsPut(pool, marked);
    const { tally, result } = await statementCounter.measure(() => statsRollupJob(context, {}, Date.now()));
    expect(result.leased).toBe(true);
    expect(result.days.map((d) => d.day)).toEqual([statsAddDays(yesterday, -2), yesterday]);
    // The marker read, then 6 for a caught-up day and 7 for the newest (places).
    expect(tally.statements).toBe(1 + 6 + 7);
    const markers = await stored(['rollup']);
    expect(Object.keys(markers)).toContain(`rollup|${yesterday}|`);
    expect(Object.keys(markers)).toContain(`rollup|${statsAddDays(yesterday, -2)}|`);
    expect(await redis.get(keys.statsLastDay())).toBe(yesterday);
    expect((await statsRollupJob(context, {}, Date.now())).leased).toBe(false);
  });

  it('gives the lease back when a run fails, so the retry runs', async () => {
    const day = statsAddDays(today, -30);
    const broken: JobContext = {
      ...context,
      services: {
        ...services,
        pg: { query: async () => Promise.reject(new Error('database down')) } as unknown as Pool,
      },
    };
    await expect(statsRollupJob(broken, { day })).rejects.toThrow('database down');
    expect(await redis.exists(keys.jobLease(`stats-rollup-${compact(day)}`))).toBe(0);
    const again = await statsRollupJob(context, { day: compact(day) });
    expect(again.leased).toBe(true);
    expect(again.days.at(-1)?.day).toBe(day);
    expect(await redis.get(keys.statsLastDay())).toBe(statsAddDays(today, -1));
  });

  it('gives only yesterday the subscription snapshot and the places; refuses today and later', async () => {
    const older = statsAddDays(today, -9);
    const yesterday = statsAddDays(today, -1);
    // What the night of `older` stored: the snapshot and places of that day stay as they were.
    const night = [
      { metric: 'subs', day: older, dim: '1:1', value: 7 },
      { metric: 'subs_renewing', day: older, dim: '1:1', value: 6 },
      { metric: 'mrr', day: older, dim: '1:USD', value: 35_000_000 },
      { metric: 'active_city', day: older, dim: '101:1', value: 12 },
      { metric: 'active_country', day: older, dim: 'TR:1', value: 12 },
    ];
    await statsPut(pool, night);
    await statsPut(pool, Array.from({ length: 6 }, (_, i) => ({ metric: 'rollup', day: statsAddDays(older, -1 - i), value: 1 })));
    const { tally, result } = await statementCounter.measure(() => statsRollupJob(context, { day: older }));
    expect(result.days).toEqual([{ day: older, dau: null, statements: 6 }]);
    expect(tally.statements).toBe(1 + 6);
    expect(await stored(['subs', 'subs_renewing', 'mrr', 'active_city', 'active_country'], older)).toEqual({
      [`active_city|${older}|101:1`]: 12,
      [`active_country|${older}|TR:1`]: 12,
      [`mrr|${older}|1:USD`]: 35_000_000,
      [`subs_renewing|${older}|1:1`]: 6,
      [`subs|${older}|1:1`]: 7,
    });
    expect(Object.keys(await stored(['rollup'], older))).toEqual([`rollup|${older}|`]);

    for (const day of [today, statsAddDays(today, 1)]) {
      await expect(statsRollupJob(context, { day })).rejects.toBeInstanceOf(UnrecoverableError);
      expect(await redis.exists(keys.jobLease(`stats-rollup-${compact(day)}`))).toBe(0);
      expect(await stored(['rollup'], day)).toEqual({});
    }
    // Asked for by name, yesterday is the newest day and gets them.
    await redis.del(keys.jobLease(`stats-rollup-${compact(yesterday)}`));
    const again = await statsRollupJob(context, { day: yesterday });
    expect(again.days.at(-1)).toMatchObject({ day: yesterday, statements: 7 });
  });

  it('rolls up install sources, cohort LTV, the month’s payers and renewals in one statement a day, test accounts and purchases out (0064)', async () => {
    // A cohort early in a month 5 months back: every window it has is closed, and its first 22 days are in that month.
    const m0 = `${statsAddDays(today, -150).slice(0, 7)}-01`;
    const m1 = `${statsAddDays(m0, 40).slice(0, 7)}-01`;
    const C = statsAddDays(m0, 2);
    const R = statsAddDays(C, 8);
    const { at, account, purchase, event } = await depthSeed(C);
    const usd = (micros: string): [string, string] => [micros, 'USD'];

    const [uPlay, uBazaar, uDirect, uOther, uUnknown] = [await account(1), await account(2), await account(3), await account(4), await account(null)];
    const uTest = await account(1, 1);
    const pA = await purchase(uPlay, 1);
    await event(pA, 1, at(1, '10:00'), usd('5000000'));
    await event(pA, 10, at(8, '09:30'), usd('2000000'));
    await event(pA, 2, at(10, '10:00'), usd('5000000'));
    await event(pA, 2, at(40, '10:00'), usd('5000000'));
    const pB = await purchase(uBazaar, 2);
    await event(pB, 1, at(2, '10:00'), ['300000000000', 'IRR']);
    const pC = await purchase(uUnknown, 1);
    await event(pC, 1, at(20, '10:00'), usd('1000000'));
    const pD = await purchase(uOther, 1);
    await event(pD, 1, at(3, '10:00'), usd('1000000'));
    await event(pD, 10, at(4, '10:00'), usd('1000000'));
    // A test account's payment, and a test purchase of an account that paid nothing else.
    const pT = await purchase(uTest, 1);
    await event(pT, 1, at(1, '11:00'), usd('5000000'));
    const pX = await purchase(uDirect, 1, { test: true });
    await event(pX, 1, at(1, '12:00'), usd('5000000'));
    // Renewals on R: grace then on hold (one purchase, once), two recoveries of it (once), Bazaar's grace; the test ones out.
    await event(pA, 5, `${R}T09:00:00Z`, null, [2, 4]);
    await event(pA, 6, `${R}T10:00:00Z`, null, [4, 5]);
    await event(pA, 7, `${R}T12:00:00Z`, null, [5, 2]);
    await event(pA, 7, `${R}T13:00:00Z`, null, [5, 2]);
    await event(pB, 5, `${R}T11:00:00Z`, null, [2, 4]);
    await event(pT, 5, `${R}T11:30:00Z`, null, [2, 4]);
    await event(pX, 6, `${R}T11:40:00Z`, null, [2, 5]);

    const { tally } = await statementCounter.measure(() => statsRollupDepth(pool, C));
    expect(tally.statements).toBe(1);
    expect(await stored(['signups_src'], C)).toEqual({
      [`signups_src|${C}|bazaar`]: 1,
      [`signups_src|${C}|direct`]: 1,
      [`signups_src|${C}|other`]: 1,
      [`signups_src|${C}|play`]: 1,
      [`signups_src|${C}|unknown`]: 1,
    });

    // Six days on, the cohort is not old enough for its 7-day figure.
    await statsRollupDepth(pool, statsAddDays(C, 6));
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], C)).toEqual({});
    await statsRollupDepth(pool, statsAddDays(C, 7));
    // Each computed window has its marker (dim '', 0); a source without a payment has no row of its own.
    const d7 = { [`ltv_d7|${C}|`]: 0, [`ltv_d7|${C}|IRR:bazaar`]: 300_000_000_000, [`ltv_d7|${C}|USD:other`]: 0, [`ltv_d7|${C}|USD:play`]: 5_000_000 };
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], C)).toEqual(d7);
    await statsRollupDepth(pool, statsAddDays(C, 30));
    const d30 = {
      [`ltv_d30|${C}|`]: 0,
      [`ltv_d30|${C}|IRR:bazaar`]: 300_000_000_000,
      [`ltv_d30|${C}|USD:other`]: 0,
      [`ltv_d30|${C}|USD:play`]: 8_000_000,
      [`ltv_d30|${C}|USD:unknown`]: 1_000_000,
    };
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], C)).toEqual({ ...d7, ...d30 });
    await statsRollupDepth(pool, statsAddDays(C, 90));
    const d90 = {
      [`ltv_d90|${C}|`]: 0,
      [`ltv_d90|${C}|IRR:bazaar`]: 300_000_000_000,
      [`ltv_d90|${C}|USD:other`]: 0,
      [`ltv_d90|${C}|USD:play`]: 13_000_000,
      [`ltv_d90|${C}|USD:unknown`]: 1_000_000,
    };
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], C)).toEqual({ ...d7, ...d30, ...d90 });
    // Written once: a refund later, or the day run again, changes nothing.
    await event(pA, 10, at(90, '10:00'), usd('5000000'));
    await statsRollupDepth(pool, statsAddDays(C, 90));
    await statsRollupDepth(pool, statsAddDays(C, 7));
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], C)).toEqual({ ...d7, ...d30, ...d90 });

    // The month's paying people per currency (test account and test purchase out; a refund is no payment), and the next month's.
    await statsRollupDepth(pool, statsAddDays(m0, 25));
    expect(await stored(['payers_m'], m0)).toEqual({ [`payers_m|${m0}|IRR`]: 1, [`payers_m|${m0}|USD`]: 3 });
    await statsRollupDepth(pool, statsAddDays(C, 40));
    expect(await stored(['payers_m'], m1)).toEqual({ [`payers_m|${m1}|USD`]: 1 });

    await statsRollupDepth(pool, R);
    expect(await stored(['renew_failed', 'renew_recovered'], R)).toEqual({
      [`renew_failed|${R}|1`]: 1,
      [`renew_failed|${R}|2`]: 1,
      [`renew_recovered|${R}|1`]: 1,
    });

    // The current month to date: yesterday's payment counts, today's not yet.
    const yesterday = statsAddDays(today, -1);
    const month = `${yesterday.slice(0, 7)}-01`;
    const pY = await purchase(uBazaar, 1);
    await event(pY, 1, `${yesterday}T12:00:00Z`, usd('5000000'));
    const pZ = await purchase(uOther, 1);
    await event(pZ, 1, `${today}T00:00:01Z`, usd('5000000'));
    await statsRollupDepth(pool, yesterday);
    expect(await stored(['payers_m'], month)).toEqual({ [`payers_m|${month}|USD`]: 1 });
    // The later tests read the test-account list whole.
    await db.admin.query(`UPDATE users SET flags = 0 WHERE id = $1`, [uTest]);
  });

  it('counts a failed renewal once from the grace period to on hold, and as recovered only a move back from either, not a resume after a pause (0064)', async () => {
    const D = statsAddDays(today, -220);
    const { at, account, purchase, event } = await depthSeed(D);
    const owner = await account(1);
    // Play: grace on D, on hold on D + 1 (the same failure), active again on D + 2.
    const grace = await purchase(owner, 1);
    await event(grace, 5, at(0, '09:00'), null, [2, 4]);
    await event(grace, 6, at(1, '09:00'), null, [4, 5]);
    await event(grace, 7, at(2, '09:00'), null, [5, 2]);
    // Play: on hold straight from active on D + 1 (one failure).
    const hold = await purchase(owner, 1);
    await event(hold, 6, at(1, '10:00'), null, [2, 5]);
    // Bazaar: paused on D, resumed on D + 2 (no failure, no recovery).
    const paused = await purchase(owner, 2);
    await event(paused, 8, at(0, '10:00'), null, [2, 6]);
    await event(paused, 7, at(2, '10:00'), null, [6, 2]);
    // Bazaar: grace on D + 1, active again on D + 2.
    const back = await purchase(owner, 2);
    await event(back, 5, at(1, '11:00'), null, [2, 4]);
    await event(back, 7, at(2, '11:00'), null, [4, 2]);

    for (const n of [0, 1, 2]) {
      const { tally } = await statementCounter.measure(() => statsRollupDepth(pool, statsAddDays(D, n)));
      expect(tally.statements).toBe(1);
    }
    const renewals = async (n: number) => stored(['renew_failed', 'renew_recovered'], statsAddDays(D, n));
    expect(await renewals(0)).toEqual({ [`renew_failed|${D}|1`]: 1 });
    expect(await renewals(1)).toEqual({ [`renew_failed|${statsAddDays(D, 1)}|1`]: 1, [`renew_failed|${statsAddDays(D, 1)}|2`]: 1 });
    expect(await renewals(2)).toEqual({ [`renew_recovered|${statsAddDays(D, 2)}|1`]: 1, [`renew_recovered|${statsAddDays(D, 2)}|2`]: 1 });
  });

  it('nets an LTV window of the payments and refunds before its last day only, and marks a window computed without a payment (0064)', async () => {
    // Older than any cohort the rollups above reach (up to 178 + 90 days back): a window is written once.
    const K = statsAddDays(today, -280);
    const { at, account, purchase, event } = await depthSeed(K);
    const payer = await account(1);
    await account(3);
    const bought = await purchase(payer, 1);
    await event(bought, 1, at(2, '10:00'), ['5000000', 'USD']);
    // A renewal on day 7 refunded the same day: neither is within the 7 days, so neither is counted.
    await event(bought, 2, at(7, '10:00'), ['5000000', 'USD']);
    await event(bought, 10, at(7, '11:00'), ['5000000', 'USD'], [2, 8]);
    await statsRollupDepth(pool, statsAddDays(K, 7));
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], K)).toEqual({ [`ltv_d7|${K}|`]: 0, [`ltv_d7|${K}|USD:play`]: 5_000_000 });
    // Within 30 days both are: the renewal and its refund cancel out.
    await statsRollupDepth(pool, statsAddDays(K, 30));
    expect(await stored(['ltv_d30'], K)).toEqual({ [`ltv_d30|${K}|`]: 0, [`ltv_d30|${K}|USD:play`]: 5_000_000 });
    // A sign-up day without any payment: the marker alone.
    const quiet = statsAddDays(K, 1);
    await statsRollupDepth(pool, statsAddDays(quiet, 7));
    expect(await stored(['ltv_d7', 'ltv_d30', 'ltv_d90'], quiet)).toEqual({ [`ltv_d7|${quiet}|`]: 0 });
  });

  it('recounts the sign-ups by install source of the 30 days to the rolled-up day, so an account marked as a test account later leaves them (0064)', async () => {
    const S = statsAddDays(today, -300);
    const { account } = await depthSeed(S);
    const [play, bazaar] = [await account(1), await account(2)];
    await statsRollupDepth(pool, S);
    expect(await stored(['signups_src'], S)).toEqual({ [`signups_src|${S}|bazaar`]: 1, [`signups_src|${S}|play`]: 1 });
    await db.admin.query(`UPDATE users SET flags = 1 WHERE id = $1`, [bazaar]);
    const { tally } = await statementCounter.measure(() => statsRollupDepth(pool, statsAddDays(S, 29)));
    expect(tally.statements).toBe(1);
    expect(await stored(['signups_src'], S)).toEqual({ [`signups_src|${S}|play`]: 1 });
    // A day 30 days on no longer reaches it.
    await db.admin.query(`UPDATE users SET flags = 1 WHERE id = $1`, [play]);
    await statsRollupDepth(pool, statsAddDays(S, 30));
    expect(await stored(['signups_src'], S)).toEqual({ [`signups_src|${S}|play`]: 1 });
    // The later tests read the test-account list whole.
    await db.admin.query(`UPDATE users SET flags = 0 WHERE id = ANY ($1::bigint[])`, [[play, bazaar]]);
  });

  it('refuses to roll up the depth figures of today or a later day, writing nothing (0064)', async () => {
    for (const day of [today, statsAddDays(today, 1)]) {
      await expect(statsRollupDepth(pool, day)).rejects.toThrow(/stats_rollup_depth: .* is not a closed day/);
      expect(await stored(['signups_src', 'ltv_d7', 'ltv_d30', 'ltv_d90', 'renew_failed', 'renew_recovered'], day)).toEqual({});
    }
  });

  it('reads the day of a run as YYYY-MM-DD or YYYYMMDD only', () => {
    expect(rollupDayOf('2026-11-20')).toBe('2026-11-20');
    expect(rollupDayOf('20261120')).toBe('2026-11-20');
    expect(rollupDayOf('2026-02-30')).toBeNull();
    expect(rollupDayOf('yesterday')).toBeNull();
    expect(rollupDayOf(20261120)).toBeNull();
  });

  it('writes a live snapshot of the schema the API reads, with test accounts in today’s set and the online count', async () => {
    await redis.sadd(keys.activeDay(utcDay(Date.now())), testId, idOn(today, 21));
    // likes: one being saved and one not delivered yet, both waiting (the dashboard's Waiting); matches: no reader group.
    const like = keys.stream('like');
    await redis.xgroup('CREATE', like, 'pg', '0', 'MKSTREAM');
    await redis.xadd(like, '*', 'k', '1');
    await redis.xadd(like, '*', 'k', '1');
    await redis.xreadgroup('GROUP', 'pg', 'c1', 'COUNT', 1, 'STREAMS', like, '>');
    centrifugoAnswer = () => ({ status: 200, body: { result: { channels: Object.fromEntries(['1', '2', '3', '4', '5'].map((id) => [`user:#${id}`, { num_clients: 1 }])) } } });
    // The API's response time: one complete minute of the app's (another API process's counts added to the same hash).
    const minute = apiLatencyLastComplete(Date.now());
    const latency = keys.apiLatency('app', minute);
    await redis.hincrby(latency, 'n', 7);
    await redis.hincrby(latency, 'e', 1);
    await redis.hincrby(latency, 'b3', 6);
    await redis.hincrby(latency, 'b10', 1);
    await redis.expire(latency, 7_200);
    // The oldest photo waiting for a human, with the minutes the photo rules allow it (the API's process never reads them).
    const [longAgo, lately, owner] = [idOn(statsAddDays(today, -9), 23), idOn(statsAddDays(today, -1), 24), idOn(statsAddDays(today, -40), 22)];
    await db.admin.query(`INSERT INTO users (id, status, onboarding_step, flags) VALUES ($1, 1, 0, 0)`, [owner]);
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status) VALUES ($1, $3, 0, 2), ($2, $3, 1, 2)`, [lately, longAgo, owner]);
    await db.admin.query(`UPDATE app_config SET value = '{"dress": false, "alert_minutes": 45}' WHERE key = 'photos.rules'`);
    const first = await statsLiveJob(context);
    expect(first).toEqual({ leased: true, online: 5, testActive: 1 });
    // The test-account ids for the API's exact subtraction (and the member that keeps the set when it has none).
    expect((await redis.smembers(keys.statsTestIds())).sort()).toEqual([STATS_TEST_IDS_NONE, testId].sort());
    expect(await redis.ttl(keys.statsTestIds())).toBeGreaterThan(600);
    const snapshot = statsLiveSnapshotSchema.parse(JSON.parse((await redis.get(keys.statsLive()))!));
    expect(snapshot.day).toBe(today);
    expect(snapshot.db.photoWait).toEqual({ sinceMs: Date.parse(`${statsAddDays(today, -9)}T12:00:00Z`), alertMinutes: 45 });
    expect(snapshot.streams.map((s) => s.name)).toEqual(['like', 'match', 'msg']);
    expect(await diskOf('/no/such/folder')).toBeNull();
    const disk = (await diskOf('/'))!;
    expect(disk.usedBytes).toBeGreaterThan(0);
    expect(disk.totalBytes).toBeGreaterThan(disk.usedBytes);
    expect(snapshot.streams[0]).toMatchObject({ name: 'like', length: 2, pending: 1, waiting: 2 });
    expect(snapshot.streams[1]).toMatchObject({ name: 'match', waiting: null });
    await redis.del(like);
    expect(snapshot.jobs.map((j) => j.queue)).toContain('stats');
    // The minute is among the 60 (and the last 5) whether or not a minute turned meanwhile; the panel's minutes have none.
    const [app, admin] = snapshot.api!.surfaces;
    expect(app!.surface).toBe('app');
    expect(app!.minutes).toHaveLength(60);
    expect(app!.minutes.filter((m) => m.requests > 0)).toEqual([{ at: new Date(minute * 60_000).toISOString(), requests: 7, p95: 860, capped: false, serverErrors: 1 }]);
    expect(app!.last5).toMatchObject({ requests: 7, serverErrors: 1, throttled: 0, capped: false });
    expect(admin).toMatchObject({ surface: 'admin', last5: null });
    expect(admin!.minutes.every((m) => m.requests === 0 && m.p95 === null)).toBe(true);
    await redis.del(latency);
    expect(await redis.ttl(keys.statsLive())).toBeGreaterThan(500);
    expect((await statsLiveJob(context)).leased).toBe(false);

    await redis.del(keys.jobLease('stats-live'));
    centrifugoAnswer = () => ({ status: 500, body: {} });
    expect((await statsLiveJob(context)).online).toBeNull();
  });

  it('counts a fresh batch’s people’s messages once per day, test senders and other kinds out; a replay adds nothing', async () => {
    const handler = messageBatchHandler(context);
    const sender = idOn(today, 31);
    const matchId = idOn(today, 32);
    const message = (kind: number, from: string, refId: string | null = null): StoredMessage => ({
      id: ids.nextId(),
      matchId,
      senderId: from,
      refId,
      kind,
      flags: 0,
      body: kind === 2 ? null : 'x',
    });
    const target = ids.nextId();
    const batch = [message(1, sender), message(2, sender, ids.nextId()), message(7, sender, target), message(8, sender, target), message(1, testId)];
    const entries = (source: 'new' | 'pending') =>
      batch.map((m, i) => {
        const pairs = messageEntryFields(m);
        const fields: Record<string, string> = {};
        for (let j = 0; j + 1 < pairs.length; j += 2) fields[pairs[j]!] = pairs[j + 1]!;
        return { id: `${Date.now()}-${i}`, fields, source };
      });
    const counter = keys.statsCounter('msg', utcDay(Date.now()));
    const before = Number((await redis.get(counter)) ?? 0);
    await handler(entries('new'));
    for (let i = 0; i < 50 && Number((await redis.get(counter)) ?? 0) === before; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(Number(await redis.get(counter))).toBe(before + 2);
    await handler(entries('pending'));
    await new Promise((r) => setTimeout(r, 50));
    expect(Number(await redis.get(counter))).toBe(before + 2);
    expect(await redis.ttl(counter)).toBeGreaterThan(40 * 86_400);
  });

  it('counts no message of a test sender right after a start, before the test-account set has loaded', async () => {
    const sender = idOn(today, 41);
    const tester = idOn(today, 42);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fresh = new TestAccounts({ load: async () => (await gate, [tester]) });
    const started: JobContext = { ...context, services: { ...services, testAccounts: fresh } };
    const handler = messageBatchHandler(started);
    const matchId = idOn(today, 43);
    const batch = [sender, tester].map((from) => ({ id: ids.nextId(), matchId, senderId: from, refId: null, kind: 1, flags: 0, body: 'x' }) satisfies StoredMessage);
    const counter = keys.statsCounter('msg', utcDay(Date.now()));
    const before = Number((await redis.get(counter)) ?? 0);
    await handler(
      batch.map((m, i) => {
        const pairs = messageEntryFields(m);
        const fields: Record<string, string> = {};
        for (let j = 0; j + 1 < pairs.length; j += 2) fields[pairs[j]!] = pairs[j + 1]!;
        return { id: `${Date.now()}-${i}`, fields, source: 'new' as const };
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(Number((await redis.get(counter)) ?? 0)).toBe(before);
    release();
    for (let i = 0; i < 50 && Number((await redis.get(counter)) ?? 0) === before; i += 1) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    expect(Number(await redis.get(counter))).toBe(before + 1);
  });

  /** One message each from `senders` in a fresh batch; resolves with how much `ev:msg:<today>` moved. */
  async function counted(handlerContext: JobContext, senders: string[]): Promise<number> {
    const handler = messageBatchHandler(handlerContext);
    const matchId = idOn(today, 50);
    const counter = keys.statsCounter('msg', utcDay(Date.now()));
    const before = Number((await redis.get(counter)) ?? 0);
    await handler(
      senders.map((from, i) => {
        const pairs = messageEntryFields({ id: ids.nextId(), matchId, senderId: from, refId: null, kind: 1, flags: 0, body: 'x' });
        const fields: Record<string, string> = {};
        for (let j = 0; j + 1 < pairs.length; j += 2) fields[pairs[j]!] = pairs[j + 1]!;
        return { id: `${Date.now()}-${i}`, fields, source: 'new' as const };
      }),
    );
    // One INCRBY per batch and day: the counter moves once, by everything counted.
    for (let i = 0; i < 200 && Number((await redis.get(counter)) ?? 0) === before; i += 1) await new Promise((r) => setTimeout(r, 10));
    return Number((await redis.get(counter)) ?? 0) - before;
  }

  async function flip(uid: string, test: boolean): Promise<void> {
    await db.admin.query(`UPDATE users SET flags = (CASE WHEN $2 THEN flags | 1 ELSE flags & ~1 END)::smallint WHERE id = $1`, [uid, test]);
    await announceTestAccount(redis, keys, uid, test);
  }

  it('follows a flip of the test flag at once: the message counter, the worker’s set and stats:testids', async () => {
    const person = idOn(today, 51);
    const other = idOn(today, 52);
    await db.admin.query(`INSERT INTO users (id, status, onboarding_step, flags) VALUES ($1, 1, 0, 0), ($2, 1, 0, 0)`, [person, other]);
    // The set as the worker makes it, looking at stats:testv on every use (5 s in a running worker).
    const tests = testAccountsFrom(pool, context.log, { redis, keys, checkMs: 0 });
    const running: JobContext = { ...context, services: { ...services, testAccounts: tests } };
    await tests.ids();
    expect(await counted(running, [person, other])).toBe(2);

    await flip(person, true);
    expect(await counted(running, [person, other])).toBe(1);
    expect(tests.has(person)).toBe(true);
    // stats:testids already holds the person (the flip wrote it); stats/live writes the same from the reloaded set.
    expect(await redis.sismember(keys.statsTestIds(), person)).toBe(1);
    await redis.del(keys.jobLease('stats-live'));
    await statsLiveJob(running);
    expect((await redis.smembers(keys.statsTestIds())).sort()).toEqual([STATS_TEST_IDS_NONE, person].sort());

    await flip(person, false);
    expect(await redis.smembers(keys.statsTestIds())).toEqual([STATS_TEST_IDS_NONE]);
    expect(await counted(running, [person, other])).toBe(2);
    expect(tests.has(person)).toBe(false);
  });

  it('never lets a list loaded before a flip undo it in stats:testids; the next look writes the new list', async () => {
    const person = idOn(today, 53);
    await db.admin.query(`INSERT INTO users (id, status, onboarding_step, flags) VALUES ($1, 1, 0, 0)`, [person]);
    let clock = 0;
    const tests = new TestAccounts({ load: () => testAccountIds(pool, 10_001), version: () => redis.get(keys.statsTestVersion()), checkMs: 5_000, now: () => clock });
    const running: JobContext = { ...context, services: { ...services, testAccounts: tests } };
    expect(await tests.ids()).not.toContain(person);

    // The flip lands after the worker's load: its list (without the person) is older than stats:testv.
    await flip(person, true);
    await redis.del(keys.jobLease('stats-live'));
    await statsLiveJob(running);
    expect(await redis.sismember(keys.statsTestIds(), person)).toBe(1);
    expect(await redis.exists(`${keys.statsTestIds()}:next`)).toBe(0);

    clock = 5_000;
    await redis.del(keys.jobLease('stats-live'));
    await statsLiveJob(running);
    expect(tests.has(person)).toBe(true);
    expect((await redis.smembers(keys.statsTestIds())).sort()).toEqual([STATS_TEST_IDS_NONE, person].sort());
    await flip(person, false);
  });

  it('writes stats:testids in one step: overlapping writes never mix lists, a stale one writes nothing, an unknown version none', async () => {
    const key = keys.statsTestIds();
    const versionKey = keys.statsTestVersion();
    await redis.set(versionKey, 'v-current');
    await redis.del(key);
    const current = Array.from({ length: 2_500 }, (_, i) => idOn(today, 1_000 + i));
    const stale = [idOn(today, 900)];
    // Two runs at once (a run past its lease, a stalled job run again): the one loaded before the last flip leaves the set alone.
    const [wrote, held] = await Promise.all([keepTestIds(redis, keys, current, 'v-current'), keepTestIds(redis, keys, stale, 'v-before')]);
    expect([wrote, held]).toEqual([true, false]);
    expect(await redis.scard(key)).toBe(current.length + 1);
    expect(await redis.sismember(key, stale[0]!)).toBe(0);
    expect(await redis.ttl(key)).toBeGreaterThan(800);
    expect((await redis.keys(`${key}:*`)).length).toBe(0);
    // The version unknown (unreadable when the list was loaded): as if moved, nothing written.
    expect(await keepTestIds(redis, keys, stale, undefined)).toBe(false);
    expect(await redis.scard(key)).toBe(current.length + 1);
    // No key: only a list loaded with no key written.
    await redis.del(versionKey);
    expect(await keepTestIds(redis, keys, stale, 'v-current')).toBe(false);
    expect(await keepTestIds(redis, keys, stale, null)).toBe(true);
    expect((await redis.smembers(key)).sort()).toEqual([STATS_TEST_IDS_NONE, stale[0]!].sort());
    await redis.del(key);
  });

  it('writes no stats:testids from a set whose version was never read', async () => {
    const person = idOn(today, 54);
    await db.admin.query(`INSERT INTO users (id, status, onboarding_step, flags) VALUES ($1, 1, 0, 1)`, [person]);
    await redis.del(keys.statsTestIds());
    const tests = new TestAccounts({
      load: () => testAccountIds(pool, 10_001),
      version: async () => {
        throw new Error('valkey down');
      },
    });
    const running: JobContext = { ...context, services: { ...services, testAccounts: tests } };
    await redis.del(keys.jobLease('stats-live'));
    await statsLiveJob(running);
    expect(tests.has(person)).toBe(true);
    expect(await redis.exists(keys.statsTestIds())).toBe(0);
    await db.admin.query(`UPDATE users SET flags = 0 WHERE id = $1`, [person]);
  });

  it('reads the worker heartbeat under the name the worker writes', () => {
    expect(keys.workerHeartbeat()).toBe(heartbeatKey(prefix));
  });
});
