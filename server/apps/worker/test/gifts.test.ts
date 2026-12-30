import { randomBytes, randomUUID } from 'node:crypto';
import { createPool, groupGiftList, instrumentPool, startGroupGift, statementCounter, stopGroupGift, withTransaction, type GroupGiftStart, type Pool } from '@app/db';
import { userChannel, type Entitlements } from '@app/shared';
import { FakeRealtimePublisher, IdGenerator, accountJobIds, createKeys, createPublicIds, iapJobIds, queuePrefix } from '@app/shared/server';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { giftGroupJob, giftSweepJob } from '../src/queues/gifts.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * A gift to a group as the worker gives it (as the application's role): a
 * step at a time, each person once however it breaks off and however many
 * runs there are at the same moment; nobody after a stop; the app of each
 * told; the times of a plan's days queued; and a gift whose job was lost
 * picked up by the sweep.
 */

const DAY = 86_400_000;

describe.skipIf(!hasDatabase || !hasRedis)('gifts to a group in the worker (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  let account: Queue;
  let iap: Queue;
  let plus: number;
  const realtime = new FakeRealtimePublisher();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'gifts-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const services: WorkerServices = { pg, cache: redis, ids, keys, publicIds, realtime, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'gifts-a' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    account = new Queue('account', { connection: redis, prefix: queuePrefix(prefix) });
    iap = new Queue('iap', { connection: redis, prefix: queuePrefix(prefix) });
    plus = (await db.admin.query<{ id: number }>(`SELECT id FROM plans WHERE key = 'plus'`)).rows[0]!.id;
  }, 90_000);

  afterAll(async () => {
    await account?.close();
    await iap?.close();
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  beforeEach(async () => {
    realtime.published.length = 0;
    realtime.failWith = null;
    vi.restoreAllMocks();
    // Whoever a test before left, and its gift, are out of the way.
    await db.admin.query(`UPDATE gift_groups SET state = 3, ended_at = now() WHERE state = 1`);
    await db.admin.query(`UPDATE users SET gender = 2 WHERE gender = 1`);
  });

  async function people(count: number): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = ids.nextId();
      await db.admin.query(`INSERT INTO users (id, status, birth_date, gender) VALUES ($1, 3, '1993-05-06', 1)`, [id]);
      out.push(id);
    }
    return out;
  }

  /** A gift to every woman there is: two super likes each unless `options` say otherwise. */
  async function start(options: Partial<GroupGiftStart> = {}): Promise<string> {
    const id = ids.nextId();
    const out = await withTransaction(pg, (tx) =>
      startGroupGift(tx, { id, requestId: randomUUID(), adminId: null, what: 1, amount: 2, planId: null, note: null, filter: { gender: 1 }, filterJson: {}, expected: 5_000, max: 5_000, everyDays: 30, ...options }),
    );
    expect(out.started).toBe(true);
    return id;
  }

  /** One run of the job: its result, or `later` when it put itself back. */
  async function run(giftId: string, step: number, from: JobContext = context) {
    const moved = vi.fn(async (_at: number, _token?: string) => undefined);
    try {
      return await giftGroupJob({ data: { giftId }, moveToDelayed: moved }, from, { step });
    } catch (error) {
      if (moved.mock.calls.length === 1) return 'later' as const;
      throw error;
    }
  }

  async function balances(of: readonly string[]): Promise<number[]> {
    const { rows } = await db.admin.query<{ n: number }>(
      `SELECT coalesce(b.balance, 0)::integer AS n FROM unnest($1::bigint[]) WITH ORDINALITY x (id, k)
         LEFT JOIN wallet_balances b ON b.user_id = x.id AND b.item = 1 AND b.store = 0 ORDER BY x.k`,
      [of],
    );
    return rows.map((r) => r.n);
  }
  const gift = async (id: string) => (await groupGiftList(pg, { id, limit: 1 }))[0]!;

  it('gives a step at a time and ends when nobody waits; the build a person has open hears it', async () => {
    const all = await people(5);
    const giftId = await start();
    // The first person has the app open: a cached view of what they have.
    await redis.set(keys.entitlements(all[0]!, 1), '{}');
    expect(await run(giftId, 2)).toBe('later');
    expect(await gift(giftId)).toMatchObject({ state: 1, given: 2, total: 5 });
    expect(await run(giftId, 2)).toBe('later');
    expect(await run(giftId, 2)).toEqual({ outcome: 'done', given: 1, leftOut: 0 });
    expect(await balances(all)).toEqual([2, 2, 2, 2, 2]);
    expect(await gift(giftId)).toMatchObject({ state: 2, given: 5, leftOut: 0 });
    expect(realtime.published.map((p) => p.channels)).toEqual([[userChannel(publicIds.user.encode(all[0]!))]]);
    const told = realtime.on(userChannel(publicIds.user.encode(all[0]!)));
    expect(told.map((e) => e.t)).toEqual(['entitlement']);
    expect((told[0]!.d as Entitlements).wallet.superlike).toBe(2);
    // Another run finds it over and gives nobody anything.
    expect(await run(giftId, 2)).toEqual({ outcome: 'over', given: 0, leftOut: 0 });
    expect(await balances(all)).toEqual([2, 2, 2, 2, 2]);
  });

  it('goes on where it broke off, and two runs at once give each person once', async () => {
    const all = await people(7);
    const giftId = await start();
    // The third person's turn breaks after the claim: the id of their ledger row cannot be minted.
    const nextId = vi.spyOn(ids, 'nextId');
    const real = nextId.getMockImplementation() ?? IdGenerator.prototype.nextId.bind(ids);
    let calls = 0;
    nextId.mockImplementation(() => {
      calls += 1;
      if (calls === 3) throw new Error('no lease');
      return real();
    });
    expect(await run(giftId, 4)).toBe('later');
    nextId.mockRestore();
    expect(await balances(all)).toEqual([2, 2, 0, 2, 0, 0, 0]);
    expect(await gift(giftId)).toMatchObject({ given: 3, state: 1 });
    // Two workers take the same step at the same moment.
    const other = { ...context, config: { ...context.config, workerId: 'gifts-b' } };
    await Promise.all([run(giftId, 200), run(giftId, 200, other)]);
    expect(await balances(all)).toEqual([2, 2, 2, 2, 2, 2, 2]);
    expect(await gift(giftId)).toMatchObject({ state: 2, given: 7 });
    const { rows } = await db.admin.query(`SELECT count(*)::integer AS n FROM wallet_ledger WHERE ref_id = $1`, [giftId]);
    expect(rows[0]).toEqual({ n: 7 });
  });

  it('gives nobody anything once it is stopped', async () => {
    const all = await people(4);
    const giftId = await start();
    expect(await run(giftId, 1)).toBe('later');
    expect(await stopGroupGift(pg, giftId, null)).toEqual({ outcome: 'stopped', given: 1, total: 4 });
    expect(await run(giftId, 200)).toEqual({ outcome: 'over', given: 0, leftOut: 0 });
    expect(await balances(all)).toEqual([2, 0, 0, 0]);
  });

  it('leaves out who left since it began', async () => {
    const [a, b] = await people(2);
    const giftId = await start();
    await db.admin.query(`UPDATE users SET status = 6 WHERE id = $1`, [a]);
    expect(await run(giftId, 200)).toEqual({ outcome: 'done', given: 1, leftOut: 1 });
    expect(await balances([a!, b!])).toEqual([0, 2]);
  });

  it('gives days of a plan after what a person has, and queues when they begin and end', async () => {
    const [a, b] = await people(2);
    const until = new Date(Date.now() + 10 * DAY);
    await db.admin.query(`INSERT INTO entitlement_grants (id, user_id, starts_at, ends_at, plan_id, reason) VALUES ($1, $2, now(), $3, $4, 'a test')`, [ids.nextId(), b, until, plus]);
    await db.admin.query(`SELECT subscription_recompute($1::bigint, 0::smallint)`, [b]);
    const giftId = await start({ what: 3, amount: 7, planId: plus });
    expect(await run(giftId, 200)).toEqual({ outcome: 'done', given: 2, leftOut: 0 });
    const { rows } = await db.admin.query<{ user_id: string; starts_at: Date; ends_at: Date; gift_id: string }>(
      `SELECT user_id::text, starts_at, ends_at, gift_id::text FROM entitlement_grants WHERE gift_id = $1 ORDER BY user_id`,
      [giftId],
    );
    expect(rows.map((r) => r.user_id)).toEqual([a, b]);
    expect(rows[1]!.starts_at.getTime()).toBe(until.getTime());
    for (const row of rows) {
      expect(row.ends_at.getTime() - row.starts_at.getTime()).toBe(7 * DAY);
      expect(await iap.getJob(iapJobIds.subEnd(row.user_id, 0, row.ends_at.getTime() + 1_000)), 'the end').toBeTruthy();
    }
    expect(await iap.getJob(iapJobIds.subEnd(b!, 0, until.getTime())), 'the later start').toBeTruthy();
    expect(await iap.getJob(iapJobIds.subEnd(a!, 0, rows[0]!.starts_at.getTime())), 'a start that has come').toBeFalsy();
  });

  it('gives up after a row of failures and lets the queue try again', async () => {
    const all = await people(8);
    const giftId = await start();
    const broken: JobContext = { ...context, services: { ...context.services, ids: { nextId: () => { throw new Error('no lease'); } } as unknown as IdGenerator } };
    await expect(run(giftId, 200, broken)).rejects.toThrow('no lease');
    expect(await balances(all)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await run(giftId, 200)).toEqual({ outcome: 'done', given: 8, leftOut: 0 });
  });

  it('is picked up by the sweep when its job was lost, never while one waits; and forgets who had one long ago', async () => {
    const [a] = await people(1);
    const giftId = await start();
    const id = accountJobIds.giftGroup(giftId);
    expect(await giftSweepJob(context)).toEqual({ queued: true, forgotten: 0 });
    expect((await account.getJob(id))?.data).toEqual({ giftId });
    expect(await giftSweepJob(context)).toEqual({ queued: false, forgotten: 0 });
    expect(await run(giftId, 200)).toEqual({ outcome: 'done', given: 1, leftOut: 0 });
    await db.admin.query(`UPDATE gift_groups SET ended_at = now() - interval '31 days' WHERE id = $1`, [giftId]);
    expect(await giftSweepJob(context)).toEqual({ queued: false, forgotten: 1 });
    expect(await balances([a!])).toEqual([2]);
  });
});
