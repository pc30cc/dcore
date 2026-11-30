import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { accountJobNames, FakeRealtimePublisher, IdGenerator, createKeys, createPublicIds } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { accountQueue } from '../src/queues/account.js';
import { releaseLease } from '../src/lease.js';
import { supportSweepJob } from '../src/queues/supportSweep.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The daily `account/support-sweep` as the application's role runs it:
 * requests waiting for the person close after `auto_close_days` (and not
 * before), each person hears it in realtime (a failing publisher does not
 * fail the job), open requests of erased accounts close as such, closed
 * requests go with their messages after `retention.support_closed_days`,
 * never under a legal hold; the days are read from app_config; batches go
 * on until the backlog is done; a second runner without the lease does
 * nothing; a failing run gives its lease back for the queue's retry.
 */

describe.skipIf(!hasDatabase || !hasRedis)('support sweep (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let other: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const realtime = new FakeRealtimePublisher();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'support-sweep-test', max: 2 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const services: WorkerServices = { pg, cache: redis, ids, keys, publicIds, realtime, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'sweep-a' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    other = { ...context, config: { ...config, workerId: 'sweep-b' } };
  }, 90_000);

  afterAll(async () => {
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  const lease = () => redis.del(`${prefix}lease:${accountJobNames.supportSweep}`);

  async function person(status = 3): Promise<string> {
    const id = ids.nextId();
    if (status === 8) await db.admin.query(`INSERT INTO users (id, status, deleted_at) VALUES ($1, 8, now())`, [id]);
    else await db.admin.query(`INSERT INTO users (id, status, birth_date, gender) VALUES ($1, $2, '1992-03-04', 1)`, [id, status]);
    return id;
  }

  /** A request in `status` (1 open, 2 waiting, 3 closed) whose last message, or closing, was `daysAgo` days ago. */
  async function request(userId: string, status: 1 | 2 | 3, daysAgo: number): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO support_tickets (id, user_id, status, last_message_at, due_at, closed_at, closed_reason)
       VALUES ($1, $2, $3::smallint, now() - make_interval(days => $4::integer), CASE WHEN $3::smallint = 1 THEN now() END,
               CASE WHEN $3::smallint = 3 THEN now() - make_interval(days => $4::integer) END, CASE WHEN $3::smallint = 3 THEN 1 END)`,
      [id, userId, status, daysAgo],
    );
    await db.admin.query(`INSERT INTO support_messages (id, ticket_id, body) VALUES ($1, $2, 'Words of the person')`, [ids.nextId(), id]);
    return id;
  }

  const state = async (id: string) =>
    (await db.admin.query<{ status: number; reason: number | null }>(`SELECT status, closed_reason AS reason FROM support_tickets WHERE id = $1`, [id])).rows[0] ?? null;

  it('is scheduled daily at 02:47 UTC on the account queue', () => {
    const schedule = accountQueue().schedules?.find((s) => s.name === accountJobNames.supportSweep);
    expect(schedule?.repeat).toEqual({ pattern: '47 2 * * *', tz: 'UTC' });
    expect(schedule?.opts).toMatchObject({ attempts: 3 });
  });

  it('closes quiet waiting requests and tells each person, closes erased accounts’ requests, deletes old closed ones but under a legal hold', async () => {
    const a = await person();
    const quiet = await request(a, 2, 8);
    const recent = await request(a, 2, 6);
    const open = await request(a, 1, 30);
    const gone = await person(8);
    const goneOpen = await request(gone, 1, 1);
    const oldClosed = await request(a, 3, 731);
    const youngClosed = await request(a, 3, 700);
    const held = await person();
    const heldClosed = await request(held, 3, 900);
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 2)`, [ids.nextId(), held]);

    const published = realtime.published.length;
    const { result, tally } = await statementCounter.measure(() => supportSweepJob(context));
    expect(result).toEqual({ leased: true, closed: 1, purgedAccounts: 1, deleted: 1 });
    expect(tally.statements).toBe(3);
    expect(await state(quiet)).toEqual({ status: 3, reason: 3 });
    expect(await state(recent)).toEqual({ status: 2, reason: null });
    expect(await state(open)).toEqual({ status: 1, reason: null });
    expect(await state(goneOpen)).toEqual({ status: 3, reason: 4 });
    expect(await state(oldClosed)).toBeNull();
    expect((await db.admin.query(`SELECT 1 FROM support_messages WHERE ticket_id = $1`, [oldClosed])).rowCount).toBe(0);
    expect(await state(youngClosed)).toEqual({ status: 3, reason: 1 });
    expect(await state(heldClosed)).toEqual({ status: 3, reason: 1 });
    const events = realtime.published.slice(published);
    expect(events).toHaveLength(1);
    // A close, not an answer: the app reloads but lights no unread dot.
    expect(events[0]).toMatchObject({ channels: [`user:#${publicIds.user.encode(a)}`], envelope: { t: 'support', d: { ticketId: quiet, reply: false } } });

    // A second runner in the same period does nothing.
    expect(await supportSweepJob(other)).toEqual({ leased: false, closed: 0, purgedAccounts: 0, deleted: 0 });
  });

  it('reads the days from app_config, goes on in batches, and survives a failing publisher', async () => {
    await lease();
    await db.admin.query(`DELETE FROM support_tickets`);
    await db.admin.query(`UPDATE public.app_config SET value = '{"default_hours": 24, "category_hours": {}, "auto_close_days": 2, "max_open": 3}' WHERE key = 'support.settings'`);
    await db.admin.query(`UPDATE public.app_config SET value = '30' WHERE key = 'retention.support_closed_days'`);
    const b = await person();
    const waiting = [await request(b, 2, 3), await request(b, 2, 3), await request(b, 2, 3)];
    const young = await request(b, 2, 1);
    const closed = await request(b, 3, 31);
    realtime.failWith = new Error('down');
    try {
      expect(await supportSweepJob(context, { batch: 2 })).toEqual({ leased: true, closed: 3, purgedAccounts: 0, deleted: 1 });
    } finally {
      realtime.failWith = null;
    }
    for (const id of waiting) expect(await state(id)).toEqual({ status: 3, reason: 3 });
    expect(await state(young)).toEqual({ status: 2, reason: null });
    expect(await state(closed)).toBeNull();
  });

  it('gives its lease back when a run fails, so the queue’s retry runs the steps', async () => {
    await lease();
    const leaseKey = `${prefix}lease:${accountJobNames.supportSweep}`;
    const ended = createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'support-sweep-ended', max: 1 });
    await ended.end();
    const failing: JobContext = { ...context, services: { ...context.services, pg: ended } };
    await expect(supportSweepJob(failing)).rejects.toThrow();
    expect(await redis.exists(leaseKey)).toBe(0);
    // The retry (10 minutes later on the queue) takes the lease and does the day's work.
    const c = await person();
    const quiet = await request(c, 2, 8);
    expect(await supportSweepJob(context)).toMatchObject({ leased: true, closed: 1 });
    expect(await state(quiet)).toEqual({ status: 3, reason: 3 });
    // A lease another runner holds now is never given back by this one.
    await lease();
    await redis.set(leaseKey, 'sweep-b', 'PX', 60_000);
    expect(await releaseLease(redis, leaseKey, 'sweep-a')).toBe(false);
    expect(await redis.get(leaseKey)).toBe('sweep-b');
    expect(await releaseLease(redis, leaseKey, 'sweep-b')).toBe(true);
  });

  it('runs from the account queue by name', async () => {
    await lease();
    const run = (await accountQueue().process({ name: accountJobNames.supportSweep, data: {} } as never, context)) as { leased: boolean };
    expect(run.leased).toBe(true);
  });
});
