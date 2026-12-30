import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { campaignSegmentArgs } from '@app/shared';
import {
  FakePushSender,
  FakeRealtimePublisher,
  IdGenerator,
  campaignOpenKey,
  campaignOpenSig,
  countersOf,
  createKeys,
  createPublicIds,
  jobId,
  localMinute,
  openNews,
  pauseDueCampaigns,
  resumeCampaign,
  takeNews,
  utcDay,
} from '@app/shared/server';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeQueues } from '../src/deck/enqueue.js';
import { CityZones, campaignPrepare, campaignResults, campaignSend, campaignSweep, campaignTest, campaignTick, dueOf, loadConfig, statsOf, textFor, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { releaseLease } from '../src/lease.js';
import type { WorkerServices } from '../src/services.js';
import { closedRows, openRows, writeRows } from './brakeRows.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, eventually, hasRedis } from './support.js';

/**
 * Push campaigns in the worker as the application's role runs them (AC5):
 * the tick starts a scheduled campaign, the walk queues exactly the eligible
 * opted-in people (one statement per 5,000 index entries; test accounts,
 * withdrawn consents, offers off, other stores, inactive accounts and
 * countries or home cities out of the segment are not; who moved home city
 * after the walk is skipped at send time), sends go once per person per
 * device in their language with the destination and TTL (to a phone that
 * asks for its pushes itself by that way too), the per-person
 * daily cap holds across campaigns, a cancel stops the next batch, a closed
 * brake stops it too and only somebody's word lets it go on, results
 * count who came back from a sample, a lost set of counters ends the
 * campaign as failed without sending again, and no row per recipient is
 * ever written.
 */

describe('campaign timing (no infrastructure)', () => {
  it('reads zones from the home city, else the country, else UTC', () => {
    const zones = CityZones.load();
    expect(zones.cityCount).toBeGreaterThan(30_000);
    expect(zones.zoneOf(112931, 'IR')).toBe('Asia/Tehran');
    expect(zones.zoneOf(745044, null)).toBe('Europe/Istanbul');
    expect(zones.zoneOf(null, 'IR')).toBe('Asia/Tehran');
    expect(zones.zoneOf(null, 'ZZ')).toBe('UTC');
  });

  it('waits for the end of the quiet hours in the person\'s zone, and counts late local times', () => {
    const quiet = { start: 22 * 60, end: 9 * 60 };
    // 20:00 UTC is 23:30 in Tehran (quiet): due at 09:00 Tehran, 05:30 UTC the next day.
    const at = Date.parse('2026-06-10T20:00:00.000Z');
    expect(new Date(dueOf({ sendMode: 2, scheduledAtMs: at, localDate: null, localMinute: null, startedAtMs: at }, 'Asia/Tehran', at, quiet)!).toISOString()).toBe('2026-06-11T05:30:00.000Z');
    expect(dueOf({ sendMode: 2, scheduledAtMs: at, localDate: null, localMinute: null, startedAtMs: at }, 'UTC', at, quiet)).toBe(at);
    const now = Date.parse('2026-06-10T12:00:00.000Z');
    // 10:00 local on that day: already two hours past in UTC (late), still ahead in New York.
    expect(dueOf({ sendMode: 3, scheduledAtMs: null, localDate: '2026-06-10', localMinute: 600, startedAtMs: now }, 'UTC', now, quiet)).toBeNull();
    expect(new Date(dueOf({ sendMode: 3, scheduledAtMs: null, localDate: '2026-06-10', localMinute: 600, startedAtMs: now }, 'America/New_York', now, quiet)!).toISOString()).toBe('2026-06-10T14:00:00.000Z');
  });

  it('fails closed on a stored audience that does not parse, and leaves "came back" unmeasured without a check', () => {
    expect(campaignSegmentArgs({ store: 2, countries: ['IR'] })).toMatchObject({ store: 2, countries: ['IR'] });
    for (const bad of [{ store: 2, countries: ['ir'] }, { store: 2, genders: [9] }, { store: 1, inactive_min: -1 }, { countries: ['IR'] }, null]) {
      expect(campaignSegmentArgs(bad)).toBeNull();
    }
    expect(statsOf(countersOf({ tracked: '4', sampled: '2' }), 0, true).returned).toBeNull();
    expect(statsOf(countersOf({ tracked: '4', sampled: '2', found: '1', checks: '1' }), 0, true).returned).toBe(2);
  });

  it('keeps no more openers than the people counted as sent', () => {
    // A delivery counted as failed that still arrived; an open before the batch's counts were written; PFCOUNT's estimate.
    expect(statsOf(countersOf({ sent: '1', failed: '1' }), 2, true).opened).toBe(1);
    expect(statsOf(countersOf({}), 1, false).opened).toBe(0);
    expect(statsOf(countersOf({ sent: '3' }), 2, false).opened).toBe(2);
  });

  it('picks the device language, else the account language', () => {
    const message = { fa: { title: 'سلام', body: 'بیا' }, en: { title: 'Hi', body: 'Come' } };
    expect(textFor(message, 'fa', 'en')?.title).toBe('سلام');
    expect(textFor(message, 'tr', 'fa')?.title).toBe('سلام');
    expect(textFor({ tr: { title: 'Selam', body: 'Gel' } }, 'en', 'fa')).toBeNull();
  });
});

describe.skipIf(!hasDatabase || !hasRedis)('campaigns (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const sender = new FakePushSender();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  let seq = 0;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'campaigns-test', max: 2 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    await db.admin.query(`UPDATE public.app_config SET value = '{"quiet_start": null, "quiet_end": null, "rate_per_minute": 5000, "max_per_day": 5}' WHERE key = 'campaigns.settings'`);
    const services: WorkerServices = {
      pg,
      cache: redis,
      ids,
      keys,
      publicIds,
      realtime: new FakeRealtimePublisher(),
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
      push: sender,
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'campaigns-a' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
  }, 90_000);

  afterAll(async () => {
    await ids?.stop();
    await closeQueues(redis);
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  interface Person {
    id: string;
    token: string | null;
    deviceId: string;
  }

  async function person(options: { status?: number; test?: boolean; consent?: boolean; offers?: boolean; store?: number; country?: string; token?: boolean; news?: number; locale?: string; withdrawn?: boolean } = {}): Promise<Person> {
    const id = ids.nextId();
    const deviceId = ids.nextId();
    seq += 1;
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, flags, notify_flags, locale) VALUES ($1, $2, '1994-05-17', 2, $3, $4, $5, $6)`,
      [id, options.status ?? 3, options.country ?? 'IR', options.test ? 1 : 0, options.offers === false ? 15 : 31, options.locale ?? 'en'],
    );
    const fingerprint = Buffer.alloc(32, seq % 255);
    fingerprint.writeUInt32BE(seq, 0);
    const token = options.token === false ? null : `tok-${id}`;
    await db.admin.query(
      `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale, push_token, push_token_hash, news)
       VALUES ($1, $2, 100, 1, $3, $4, $5, $6, CASE WHEN $6::text IS NULL THEN NULL ELSE sha256(convert_to($6::text, 'UTF8')) END, $7)`,
      [deviceId, id, options.store ?? 2, fingerprint, options.locale ?? 'en', token, options.news ?? 0],
    );
    if (options.news) await openNews(redis, keys, deviceId);
    await db.admin.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash) VALUES ($1, $2, $3, now() + interval '30 days', $4, $5)`, [
      ids.nextId(),
      id,
      deviceId,
      options.store ?? 2,
      randomBytes(32),
    ]);
    if (options.consent !== false) {
      await db.admin.query(`INSERT INTO user_consents (user_id, kind, version, withdrawn_at) VALUES ($1, 6, 1, CASE WHEN $2 THEN now() END)`, [id, options.withdrawn === true]);
    }
    return { id, token, deviceId };
  }

  /** The person's home city (the cell and point are any valid ones). */
  async function home(id: string, city: number, country: string): Promise<void> {
    await db.admin.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo)
       VALUES ($1, '608692970769612799', $2, 2, $3, ST_SetSRID(ST_MakePoint(-9.15, 38.72), 4326)::geography)`,
      [id, city, country],
    );
  }

  async function campaign(segment: Record<string, unknown>, options: { dailyCap?: number; message?: Record<string, unknown> } = {}): Promise<string> {
    const r = await db.admin.query<{ id: string }>(
      `INSERT INTO push_campaigns (name, status, starts_at, segment, message, deeplink, send_mode, daily_cap, ttl_hours)
       VALUES ('c', 2, now(), $1::jsonb, $2::jsonb, '/likes', 1, $3, 24) RETURNING id::text`,
      [JSON.stringify(segment), JSON.stringify(options.message ?? { en: { title: 'Hi', body: 'Come back' }, fa: { title: 'سلام', body: 'برگرد' } }), options.dailyCap ?? 1],
    );
    const id = r.rows[0]!.id;
    await redis.zadd(keys.campaignDue(), 0, id);
    return id;
  }

  async function tick(): Promise<Awaited<ReturnType<typeof campaignTick>>> {
    await releaseLease(redis, keys.jobLease('campaign-tick'), context.config.workerId);
    return campaignTick(context);
  }

  async function status(id: string): Promise<{ status: number; stats: Record<string, unknown> }> {
    return (await db.admin.query<{ status: number; stats: Record<string, unknown> }>('SELECT status, stats FROM push_campaigns WHERE id = $1', [id])).rows[0]!;
  }

  /** A test of its own: no campaign of an earlier test due, running or held, no start counted today. */
  async function fresh(): Promise<void> {
    await redis.del(keys.campaignDue(), keys.campaignRunning(), keys.campaignHold(), keys.campaignStarts(utcDay(Date.now())));
  }

  /** The context with one method of a service replaced (a failure, a reading). */
  function withStub<T extends object>(target: T, name: string, stub: (...args: unknown[]) => unknown): T {
    return new Proxy(target, {
      get(inner, prop) {
        if (prop === name) return stub;
        const value = Reflect.get(inner, prop, inner) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(inner) : value;
      },
    });
  }

  function pushesOf(id: string) {
    return sender.sent.filter((p) => p.payload.data['campaignId'] === id);
  }

  it('walks the opted-in people, sends once per device in their language, caps per day, and keeps no recipient row', async () => {
    const fa = await person({ locale: 'fa' });
    const en = await person();
    const noDevice = await person({ token: false });
    await person({ test: true });
    await person({ consent: false });
    await person({ withdrawn: true });
    await person({ offers: false });
    await person({ status: 4 });
    await person({ store: 1 });
    const abroad = await person({ country: 'TR' });
    const rows = await db.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM users');

    const id = await campaign({ store: 2, countries: ['IR'] });
    expect((await tick()).started).toBe(1);
    expect((await status(id)).status).toBe(3);
    expect(await redis.sismember(keys.campaignRunning(), id)).toBe(1);

    const { result: prepared, tally } = await statementCounter.measure(() => campaignPrepare(context, { campaignId: id, n: 0 }));
    expect(prepared).toEqual({ outcome: 'prepared', chunks: 1 });
    // The campaign and one chunk of the opted-in index.
    expect(tally.statements).toBe(2);
    expect(await redis.zcard(keys.campaignQueue(id))).toBe(2);
    const counters = await redis.hgetall(keys.campaignCounters(id));
    expect(counters).toMatchObject({ targeted: '3', noDevice: '1' });
    expect(noDevice.token).toBeNull();

    await redis.sadd(keys.activeDay(utcDay(Date.now())), en.id);
    const sent = await campaignSend(context, { campaignId: id });
    expect(sent).toMatchObject({ outcome: 'sent', popped: 2, sent: 2, devices: 2, tracked: 1 });
    const pushes = sender.sent.filter((p) => p.payload.data['campaignId'] === id);
    expect(pushes.map((p) => p.token).sort()).toEqual([`tok-${en.id}`, `tok-${fa.id}`].sort());
    expect(pushes.find((p) => p.token === `tok-${fa.id}`)?.payload).toMatchObject({ type: 'offer', channel: 'offers', title: 'سلام', data: { deeplink: '/likes' } });
    expect(pushes[0]!.payload.ttlSeconds).toBeGreaterThan(23 * 3_600);
    // Each recipient's own open proof, under the key the API derives from the same public-id key.
    const openKey = campaignOpenKey(env['ID_PUBLIC_KEY']!);
    for (const p of [fa, en]) expect(pushes.find((x) => x.token === `tok-${p.id}`)?.payload.data['openSig']).toBe(campaignOpenSig(openKey, id, p.id));
    expect(new Set(pushes.map((p) => p.payload.data['openSig'])).size).toBe(2);
    expect(JSON.stringify(pushes.map((p) => p.payload.data))).not.toContain(fa.id);

    // Prepared and empty: the next tick ends it with its figures and queues the results runs.
    expect((await tick()).finished).toBe(1);
    const done = await status(id);
    expect(done.status).toBe(4);
    expect(done.stats).toMatchObject({ targeted: 3, noDevice: 1, sent: 2, tracked: 1, final: false });
    expect(await redis.sismember(keys.campaignRunning(), id)).toBe(0);

    // A second campaign the same day (every country): the two who got the first are at their daily cap of 1.
    const second = await campaign({ store: 2 });
    await tick();
    await campaignPrepare(context, { campaignId: second, n: 0 });
    expect(await campaignSend(context, { campaignId: second })).toMatchObject({ capped: 2, sent: 1 });
    expect(sender.sent.filter((p) => p.payload.data['campaignId'] === second).map((p) => p.token)).toEqual([`tok-${abroad.id}`]);

    // No row per recipient: only the campaigns table grew.
    expect((await db.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM users')).rows[0]!.n).toBe(rows.rows[0]!.n);

    // Results: the one tracked person came back (seen in today's activity).
    await redis.sadd(keys.activeDay(utcDay(Date.now())), fa.id);
    expect(await campaignResults(context, { campaignId: id, k: 4 })).toEqual({ outcome: 'final', found: 1 });
    expect((await status(id)).stats).toMatchObject({ returned: 1, final: true });
  });

  it('walks and sends to the named home cities only, and skips at send time who moved home city since the walk', async () => {
    await fresh();
    const LISBON = 2267057;
    const PORTO = 2735943;
    const stays = await person({ country: 'PT' });
    const moves = await person({ country: 'PT' });
    const elsewhere = await person({ country: 'PT' });
    await person({ country: 'PT' });
    await home(stays.id, LISBON, 'PT');
    await home(moves.id, LISBON, 'PT');
    await home(elsewhere.id, PORTO, 'PT');
    const id = await campaign({ store: 2, countries: ['PT'], cities: [LISBON] });
    expect((await tick()).started).toBe(1);

    const { result: prepared, tally: walked } = await statementCounter.measure(() => campaignPrepare(context, { campaignId: id, n: 0 }));
    expect(prepared).toEqual({ outcome: 'prepared', chunks: 1 });
    // The campaign and one chunk, as without cities.
    expect(walked.statements).toBe(2);
    expect(await redis.hget(keys.campaignCounters(id), 'targeted')).toBe('2');
    expect((await redis.zrange(keys.campaignQueue(id), '0', '-1')).sort()).toEqual([stays.id, moves.id].sort());

    // One of them moves home before the send: the batch's one check leaves them out.
    await db.admin.query('UPDATE user_locations SET home_city_id = $2 WHERE user_id = $1', [moves.id, PORTO]);
    const { result: sent, tally: checked } = await statementCounter.measure(() => campaignSend(context, { campaignId: id }));
    expect(sent).toMatchObject({ outcome: 'sent', popped: 2, skipped: 1, sent: 1 });
    // The campaign and one check of the batch, as without cities.
    expect(checked.statements).toBe(2);
    expect(pushesOf(id).map((p) => p.token)).toEqual([stays.token]);
  });

  it('reaches the phones that ask for their pushes themselves: one without a token too, and one with both by both, as one push', async () => {
    await fresh();
    const only = await person({ country: 'SE', token: false, news: 1 });
    const both = await person({ country: 'SE', news: 1 });
    await person({ country: 'SE', token: false });
    const id = await campaign({ store: 2, countries: ['SE'] });
    expect((await tick()).started).toBe(1);
    expect(await campaignPrepare(context, { campaignId: id, n: 0 })).toEqual({ outcome: 'prepared', chunks: 1 });
    expect(await redis.hgetall(keys.campaignCounters(id))).toMatchObject({ targeted: '3', noDevice: '1' });
    const { result, tally } = await statementCounter.measure(() => campaignSend(context, { campaignId: id }));
    expect(result).toMatchObject({ outcome: 'sent', popped: 2, sent: 2, devices: 2 });
    // The campaign and the one check of the batch, as for any campaign.
    expect(tally.statements).toBe(2);
    const [alone] = (await takeNews(redis, keys, only.deviceId, undefined, Date.now())).items;
    expect(alone!.data).toMatchObject({ type: 'offer', campaignId: id, title: 'Hi', body: 'Come back', channel: 'offers' });
    const [listed] = (await takeNews(redis, keys, both.deviceId, undefined, Date.now())).items;
    const [byToken, ...more] = pushesOf(id);
    expect(more).toEqual([]);
    expect(byToken).toMatchObject({ token: both.token, payload: { kind: 'data', data: listed!.data } });
  });

  it('stops at the next batch once cancelled, and never sends again when Valkey lost a campaign', async () => {
    await person();
    const id = await campaign({ store: 2 });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    await redis.set(keys.campaignCancelled(id), '1');
    const sentBefore = sender.sent.length;
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
    expect(sender.sent.length).toBe(sentBefore);
    await db.admin.query(`UPDATE push_campaigns SET status = 5, cancelled_at = now() WHERE id = $1`, [id]);
    await tick();
    expect(await redis.exists(keys.campaignQueue(id))).toBe(0);

    const lost = await campaign({ store: 2 });
    await tick();
    await redis.del(keys.campaignCounters(lost));
    await releaseLease(redis, keys.jobLease('campaign-sweep'), context.config.workerId);
    expect(await campaignSweep(context)).toMatchObject({ leased: true, failed: 1 });
    expect((await status(lost)).status).toBe(6);
  });

  it('waits while three campaigns send, and sends a test push to a test account only', async () => {
    await redis.sadd(keys.campaignRunning(), '900001', '900002', '900003');
    const id = await campaign({ store: 2 });
    expect(await tick()).toMatchObject({ started: 0, held: 1 });
    expect(await redis.hget(keys.campaignHold(), id)).toBe('busy');
    await redis.srem(keys.campaignRunning(), '900001', '900002', '900003');

    const tester = await person({ test: true, consent: false, offers: false });
    const ordinary = await person();
    expect(await campaignTest(context, { campaignId: id, userId: ordinary.id })).toMatchObject({ outcome: 'no_devices' });
    expect(await campaignTest(context, { campaignId: id, userId: tester.id })).toEqual({ outcome: 'sent', devices: 1 });
  });

  it('waits for the next UTC day once the day\'s starts reach max_per_day, and while kv-core is above its memory share', async () => {
    await fresh();
    const id = await campaign({ store: 2, countries: ['BE'] });
    const now = Date.now();
    await redis.set(keys.campaignStarts(utcDay(now)), '5');
    expect(await tick()).toMatchObject({ started: 0, held: 1 });
    expect(await redis.hget(keys.campaignHold(), id)).toBe('daily_limit');
    expect(Number(await redis.zscore(keys.campaignDue(), id))).toBe(Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000);
    expect((await status(id)).status).toBe(2);

    // Above 60 % of maxmemory: no start (no statement), looked at again later.
    await redis.del(keys.campaignStarts(utcDay(now)));
    await redis.zadd(keys.campaignDue(), 0, id);
    const tight = { ...context, redis: withStub(redis, 'info', async () => '# Memory\r\nused_memory:700\r\nmaxmemory:1000\r\n') };
    await releaseLease(redis, keys.jobLease('campaign-tick'), context.config.workerId);
    const { result, tally } = await statementCounter.measure(() => campaignTick(tight));
    expect(result).toMatchObject({ started: 0, held: 1 });
    expect(tally.texts.join('\n')).not.toMatch(/push_campaigns/);
    expect(await redis.hget(keys.campaignHold(), id)).toBe('memory');
    expect((await status(id)).status).toBe(2);
    // Under it the campaign starts; a walk that finds memory tight waits instead of filling it.
    await redis.zadd(keys.campaignDue(), 0, id);
    expect((await tick()).started).toBe(1);
    await person({ country: 'BE' });
    expect(await campaignPrepare(tight, { campaignId: id, n: 0 })).toEqual({ outcome: 'held', chunks: 0 });
    expect(await redis.exists(keys.campaignQueue(id), keys.campaignPrepared(id))).toBe(0);
    const queue = new Queue('campaigns', { connection: redis, prefix: context.config.queuePrefix });
    try {
      expect(await (await queue.getJob(jobId('prepare', id, 1)))?.isDelayed()).toBe(true);
    } finally {
      await queue.close();
    }
  });

  it('keeps at most the sample cap of quiet recipients, and scales who came back from it', async () => {
    await fresh();
    await redis.del(keys.activeDay(utcDay(Date.now())));
    for (let i = 0; i < 4; i += 1) await person({ country: 'NL' });
    const id = await campaign({ store: 2, countries: ['NL'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    expect(await campaignSend(context, { campaignId: id }, Date.now, { trackedSample: 2 })).toMatchObject({ sent: 4, tracked: 4 });
    expect(await redis.zcard(keys.campaignTracked(id))).toBe(2);
    expect((await tick()).finished).toBe(1);
    expect(await redis.hget(keys.campaignCounters(id), 'sampled')).toBe('2');
    // No daily active set of those days yet: nothing is measured ("came back" stays unknown).
    expect(await campaignResults(context, { campaignId: id, k: 1 })).toEqual({ outcome: 'measured', found: 0 });
    expect(await redis.hget(keys.campaignCounters(id), 'checks')).toBeNull();
    // One of the two sampled came back: 1 of 2 sampled, of 4 tracked, is 2.
    const [back] = await redis.zrange(keys.campaignTracked(id), '0', '0');
    await redis.sadd(keys.activeDay(utcDay(Date.now())), back!);
    expect(await campaignResults(context, { campaignId: id, k: 4 })).toEqual({ outcome: 'final', found: 1 });
    expect((await status(id)).stats).toMatchObject({ tracked: 4, returned: 2, final: true });
  });

  it('puts a batch whose checks failed back on the queue, caps given back, and sends it once on the retry', async () => {
    await fresh();
    const people = [await person({ country: 'GB' }), await person({ country: 'GB' })];
    const id = await campaign({ store: 2, countries: ['GB'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    // PostgreSQL fails the send-time check.
    let failed = false;
    const pgDown = withStub(pg, 'query', (...args: unknown[]) => {
      const first = args[0] as { text?: string } | string;
      const text = typeof first === 'string' ? first : (first.text ?? '');
      if (!failed && text.includes('campaign_targets')) {
        failed = true;
        return Promise.reject(new Error('connection lost'));
      }
      return (pg.query as (...a: unknown[]) => unknown).apply(pg, args);
    });
    await expect(campaignSend({ ...context, services: { ...context.services, pg: pgDown } }, { campaignId: id })).rejects.toThrow(/connection lost/);
    expect(await redis.zcard(keys.campaignQueue(id))).toBe(2);
    // Valkey fails after the caps were taken: they are given back.
    const flaky = withStub(redis, 'smismember', async () => {
      throw new Error('valkey blip');
    });
    await expect(campaignSend({ ...context, redis: flaky }, { campaignId: id })).rejects.toThrow(/valkey blip/);
    expect(await redis.zcard(keys.campaignQueue(id))).toBe(2);
    expect(pushesOf(id)).toHaveLength(0);
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 2, sent: 2 });
    expect(await redis.hget(keys.campaignCounters(id), 'capped')).toBeNull();
    expect(pushesOf(id).map((p) => p.token).sort()).toEqual(people.map((p) => p.token).sort());
  });

  it('clears a campaign cancelled in PostgreSQL whose cancel marker never reached Valkey', async () => {
    await fresh();
    await person({ country: 'FR' });
    await person({ country: 'FR' });
    const id = await campaign({ store: 2, countries: ['FR'] });
    await tick();
    expect(await campaignPrepare(context, { campaignId: id, n: 0 })).toMatchObject({ outcome: 'prepared' });
    // The API's commit lands, its Valkey step does not: no cancel marker.
    await db.admin.query(`UPDATE push_campaigns SET status = 5, cancelled_at = now(), finished_at = now() WHERE id = $1`, [id]);
    expect(await campaignSend(context, { campaignId: id })).toEqual({ outcome: 'not_sending' });
    expect(await redis.get(keys.campaignCancelled(id))).toBe('1');
    await tick();
    expect(await redis.exists(keys.campaignQueue(id))).toBe(0);
    expect(await redis.sismember(keys.campaignRunning(), id)).toBe(0);
    expect(await redis.zscore(keys.campaignDue(), id)).toBeNull();
    expect((await status(id)).stats).toMatchObject({ targeted: 2, final: false });
    const queue = new Queue('campaigns', { connection: redis, prefix: context.config.queuePrefix });
    try {
      expect((await queue.getJob(jobId('results', id, 1)))?.name).toBe('results');
    } finally {
      await queue.close();
    }

    // Nobody due for hours, so no send job reads the cancel: the hourly sweep marks it, the tick clears it.
    await person({ country: 'DE' });
    const later = await campaign({ store: 2, countries: ['DE'] });
    await tick();
    expect(await campaignPrepare(context, { campaignId: later, n: 0 })).toMatchObject({ outcome: 'prepared' });
    const far = String(Date.now() + 6 * 3_600_000);
    const [uid] = await redis.zrange(keys.campaignQueue(later), '0', '0');
    await redis.multi().zadd(keys.campaignQueue(later), far, uid!).zadd(keys.campaignDue(), far, later).exec();
    await db.admin.query(`UPDATE push_campaigns SET status = 5, cancelled_at = now(), finished_at = now() WHERE id = $1`, [later]);
    await releaseLease(redis, keys.jobLease('campaign-sweep'), context.config.workerId);
    expect(await campaignSweep(context)).toMatchObject({ leased: true });
    expect(await redis.get(keys.campaignCancelled(later))).toBe('1');
    expect(await redis.zscore(keys.campaignDue(), later)).toBe('0');
    await tick();
    expect(await redis.exists(keys.campaignQueue(later))).toBe(0);
    expect(await redis.sismember(keys.campaignRunning(), later)).toBe(0);
    expect(await redis.zscore(keys.campaignDue(), later)).toBeNull();
  });

  it('ends a campaign whose stored audience does not parse before any walk, and tests only on the campaign\'s store', async () => {
    await fresh();
    const broken = await campaign({ store: 2, countries: ['ir'] });
    await tick();
    expect(await campaignPrepare(context, { campaignId: broken, n: 0 })).toEqual({ outcome: 'bad_segment', chunks: 0 });
    expect((await status(broken)).status).toBe(6);
    expect(await redis.exists(keys.campaignQueue(broken))).toBe(0);

    await fresh();
    const play = await campaign({ store: 1 });
    const onBazaar = await person({ test: true, consent: false, offers: false, store: 2 });
    const onPlay = await person({ test: true, consent: false, offers: false, store: 1 });
    expect(await campaignTest(context, { campaignId: play, userId: onBazaar.id })).toMatchObject({ outcome: 'no_devices' });
    expect(sender.sent.some((p) => p.token === onBazaar.token)).toBe(false);
    expect(await campaignTest(context, { campaignId: play, userId: onPlay.id })).toEqual({ outcome: 'sent', devices: 1 });
    // A test push carries campaign 0: the app opens its destination and never reports it.
    expect(sender.sent.find((p) => p.token === onPlay.token)?.payload.data).toMatchObject({ campaignId: '0', deeplink: '/likes' });
    // No open proof: a test push's open is never counted.
    expect(sender.sent.find((p) => p.token === onPlay.token)?.payload.data).not.toHaveProperty('openSig');
  });

  // ─── The brakes ───

  /** The due campaigns are looked at now, whenever their next look was. */
  async function lookNow(id: string): Promise<Awaited<ReturnType<typeof campaignTick>>> {
    await redis.zadd(keys.campaignDue(), 0, id);
    return tick();
  }

  it('starts nothing while campaigns are closed, and what came due meanwhile waits for somebody to say so', async () => {
    await fresh();
    await person({ country: 'NO' });
    // Closed for a moment only: nobody opens it, its time is over.
    const until = Date.now() + 900;
    await writeRows(db, context, closedRows('open.campaigns', until));
    const id = await campaign({ store: 2, countries: ['NO'] });
    expect(await tick()).toMatchObject({ started: 0, held: 1 });
    expect(await redis.hget(keys.campaignHold(), id)).toBe('paused');
    expect((await status(id)).status).toBe(2);
    // One whose time comes later is not touched.
    const later = await campaign({ store: 2, countries: ['NO'] });
    await redis.zadd(keys.campaignDue(), Date.now() + 3_600_000, later);
    await tick();
    expect(await redis.hget(keys.campaignHold(), later)).toBeNull();

    await eventually(() => Date.now() > until);
    expect(await lookNow(id)).toMatchObject({ started: 0, held: 1 });
    expect((await status(id)).status).toBe(2);
    // One scheduled since then starts beside it.
    const other = await campaign({ store: 2, countries: ['NO'] });
    expect(await tick()).toMatchObject({ started: 1 });
    expect((await status(other)).status).toBe(3);

    await resumeCampaign(redis, keys, id, false, Date.now());
    expect(await tick()).toMatchObject({ started: 1 });
    expect((await status(id)).status).toBe(3);
  });

  it('stops one on its way before its next batch, keeps what is left, and goes on only when somebody says so', async () => {
    await fresh();
    const people = [await person({ country: 'DK' }), await person({ country: 'DK' }), await person({ country: 'DK' })];
    const id = await campaign({ store: 2, countries: ['DK'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    // Two of them are due later: a campaign by local time, half way round the world.
    const [, second, third] = await redis.zrange(keys.campaignQueue(id), '0', '-1');
    await redis.zadd(keys.campaignQueue(id), Date.now() + 60_000, second!, Date.now() + 60_000, third!);
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 1, sent: 1 });

    const until = Date.now() + 900;
    await writeRows(db, context, closedRows('open.campaigns', until));
    await redis.zadd(keys.campaignQueue(id), 1, second!, 1, third!);
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
    expect(await redis.hget(keys.campaignHold(), id)).toBe('paused');
    // It is none of the three that may be sent at once, and slows down none of them.
    expect(await redis.sismember(keys.campaignRunning(), id)).toBe(0);
    expect(await lookNow(id)).toMatchObject({ sends: 0, finished: 0, held: 1 });

    // The brake is open again, with nobody near: it stands still, whoever asks.
    await eventually(() => Date.now() > until);
    expect(await lookNow(id)).toMatchObject({ sends: 0, finished: 0, held: 1 });
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
    await releaseLease(redis, keys.jobLease('campaign-sweep'), context.config.workerId);
    await campaignSweep(context);
    expect(await redis.sismember(keys.campaignRunning(), id)).toBe(0);
    expect(await redis.hget(keys.campaignHold(), id)).toBe('paused');
    expect(pushesOf(id)).toHaveLength(1);
    expect(await redis.zcard(keys.campaignQueue(id))).toBe(2);

    await resumeCampaign(redis, keys, id, true, Date.now());
    expect(await tick()).toMatchObject({ sends: 1 });
    // Long due by now, and late for nobody: it counts from the moment it went on.
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 2, sent: 2 });
    expect(pushesOf(id).map((push) => push.token).sort()).toEqual(people.map((p) => p.token).sort());
    expect(await lookNow(id)).toMatchObject({ finished: 1 });
    expect(await redis.hexists(keys.campaignResumed(), id)).toBe(0);
  });

  it('is stopped by the brake on every push too, and by the panel alone when it opens again before the worker looks', async () => {
    await fresh();
    await person({ country: 'FI' });
    const id = await campaign({ store: 2, countries: ['FI'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    await writeRows(db, context, closedRows('open.pushes', null));
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
    await writeRows(db, context, openRows('open.pushes'));
    await resumeCampaign(redis, keys, id, true, Date.now());

    // Closed and opened within the same few seconds: what the API does as it closes one.
    expect(await pauseDueCampaigns(redis, keys, Date.now())).toContain(id);
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
    expect(await lookNow(id)).toMatchObject({ sends: 0, held: 1 });
    // Cancelled instead: the queue goes, and nothing is left behind.
    await db.admin.query(`UPDATE push_campaigns SET status = 5, cancelled_at = now(), finished_at = now() WHERE id = $1`, [id]);
    await releaseLease(redis, keys.jobLease('campaign-sweep'), context.config.workerId);
    await campaignSweep(context);
    await tick();
    expect(await redis.exists(keys.campaignQueue(id))).toBe(0);
    expect(await redis.hget(keys.campaignHold(), id)).toBeNull();
    expect(pushesOf(id)).toHaveLength(0);
  });

  it('is not stopped again by a process that has not heard yet that the brake is open', async () => {
    await fresh();
    await person({ country: 'EE' });
    const id = await campaign({ store: 2, countries: ['EE'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    /** Closed, then opened and let go on within a second: this process still holds what was before. */
    const inOneBreath = async (brake: 'open.campaigns' | 'open.pushes') => {
      await writeRows(db, context, closedRows(brake, null));
      expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 0 });
      await db.admin.query('DELETE FROM public.app_config WHERE key = ANY($1)', [Object.keys(openRows(brake))]);
      await redis.incr(keys.configVersion());
      await resumeCampaign(redis, keys, id, true, Date.now());
    };
    await inOneBreath('open.pushes');
    expect(await lookNow(id)).toMatchObject({ sends: 1, held: 0 });
    await inOneBreath('open.campaigns');
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ popped: 1, sent: 1 });
    expect(await redis.hget(keys.campaignHold(), id)).toBeNull();
  });

  it('stops a walk where it is, which goes on from there; and one with nobody left to reach ends', async () => {
    await fresh();
    await person({ country: 'PL' });
    const id = await campaign({ store: 2, countries: ['PL'] });
    await tick();
    await writeRows(db, context, closedRows('open.campaigns', null));
    expect(await campaignPrepare(context, { campaignId: id, n: 0 })).toEqual({ outcome: 'paused', chunks: 0 });
    expect(await redis.exists(keys.campaignQueue(id), keys.campaignPrepared(id))).toBe(0);
    const queue = new Queue('campaigns', { connection: redis, prefix: context.config.queuePrefix });
    try {
      expect(await (await queue.getJob(jobId('prepare', id, 1)))?.isDelayed()).toBe(true);
    } finally {
      await queue.close();
    }
    await writeRows(db, context, openRows('open.campaigns'));
    expect(await campaignPrepare(context, { campaignId: id, n: 1 })).toEqual({ outcome: 'paused', chunks: 0 });
    await resumeCampaign(redis, keys, id, true, Date.now());
    expect(await campaignPrepare(context, { campaignId: id, n: 2 })).toEqual({ outcome: 'prepared', chunks: 1 });
    expect(await campaignSend(context, { campaignId: id })).toMatchObject({ sent: 1 });
    // Everybody has it: a brake that closes now keeps nothing waiting.
    await writeRows(db, context, closedRows('open.campaigns', null));
    await pauseDueCampaigns(redis, keys, Date.now() + 60_000);
    expect(await lookNow(id)).toMatchObject({ finished: 1, held: 0 });
    expect((await status(id)).status).toBe(4);
    expect(await redis.hget(keys.campaignHold(), id)).toBeNull();
    await writeRows(db, context, openRows('open.campaigns'));
  });

  it('wakes nobody when it goes on at night', async () => {
    await fresh();
    await person({ country: 'IS' });
    const id = await campaign({ store: 2, countries: ['IS'] });
    await tick();
    await campaignPrepare(context, { campaignId: id, n: 0 });
    // By now it is within the quiet hours there, which end in two hours.
    const minute = localMinute(Date.now(), 'Atlantic/Reykjavik');
    const settings = { quiet_start: null as number | null, quiet_end: null as number | null, rate_per_minute: 5000, max_per_day: 20 };
    await writeRows(db, context, { 'campaigns.settings': { ...settings, quiet_start: (minute + 1_380) % 1_440, quiet_end: (minute + 120) % 1_440 } });
    await pauseDueCampaigns(redis, keys, Date.now());
    await resumeCampaign(redis, keys, id, true, Date.now());
    expect(await campaignSend(context, { campaignId: id })).toEqual({ outcome: 'sent', popped: 1 });
    expect(pushesOf(id)).toHaveLength(0);
    const [, due] = await redis.zrange(keys.campaignQueue(id), '0', '0', 'WITHSCORES');
    expect(Number(due) - Date.now()).toBeGreaterThan(118 * 60_000);
    expect(Number(due) - Date.now()).toBeLessThanOrEqual(120 * 60_000);
    await writeRows(db, context, { 'campaigns.settings': settings });
  });
});
