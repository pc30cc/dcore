import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { messageKind, newsChannel, pushDataSchema } from '@app/shared';
import {
  FakeRealtimePublisher,
  FcmEndpointFake,
  FcmSender,
  IdGenerator,
  acceptCall,
  callKeys,
  cancelCall,
  chatKeys,
  createKeys,
  createPublicIds,
  giveNews,
  noteUnsent,
  openNews,
  parseServiceAccount,
  placeCall,
  readCall,
  sendMessage,
  takeNews,
  type CallJobQueue,
  type WaitingNews,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MESSAGE_PUSH_SETTLE_MS, PushRetryError, callsQueue, loadConfig, sendPushJob, type JobContext, type PushJobRun } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * News without Google: every push the worker sends also waits in the list of
 * a phone that asks for its news itself, under the id FCM's copy carries,
 * and a quiet connection hears of it at once, whatever FCM does. What is
 * over is taken out again. A phone that says nothing gets what it always
 * got. PostgreSQL, Valkey and the real FCM client, with FCM faked at its
 * HTTP API.
 */

const NONE = 0;
const CHECKS = 1;
const LIVE = 2;

describe.skipIf(!hasDatabase || !hasRedis)('pushes for the phones that ask for theirs', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let fcm: FcmEndpointFake;
  let realtime: FakeRealtimePublisher;
  let services: WorkerServices;
  let context: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'news-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    fcm = new FcmEndpointFake();
    realtime = new FakeRealtimePublisher();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const account = parseServiceAccount(
      JSON.stringify({
        project_id: 'news-test-project',
        client_email: 'sender@news-test-project.iam.gserviceaccount.com',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      }),
    )!;
    services = {
      pg,
      cache: redis,
      ids,
      keys,
      publicIds,
      realtime,
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
      push: new FcmSender({ account, fetch: fcm.fetch, tokenUrl: 'https://oauth.test/token', apiBase: 'https://fcm.test' }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'news-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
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

  beforeEach(() => {
    fcm.requests.length = 0;
    realtime.published.length = 0;
    realtime.failWith = null;
  });

  async function person(options: { flags?: number } = {}): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step, notify_flags, locale) VALUES ($1, 3, DATE '1994-05-17', 2, 'IR', 30, $2, 'en')`,
      [id, options.flags ?? 15],
    );
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Ava')`, [id]);
    return id;
  }

  /** A phone as its registration left it: with or without a token, and with how it asks for its news. */
  async function phone(userId: string, news: number, token: string | null = null): Promise<string> {
    const deviceId = ids.nextId();
    await db.admin.query(
      `INSERT INTO devices (id, user_id, app_version, platform, store, push_token, push_token_hash, locale, news) VALUES ($1, $2, 100, 1, 2, $3::text, sha256(convert_to($3::text, 'UTF8')), 'en', $4)`,
      [deviceId, userId, token, news],
    );
    await db.admin.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash) VALUES ($1, $2, $3, now() + interval '30 days', 2, $4)`, [
      ids.nextId(),
      userId,
      deviceId,
      randomBytes(32),
    ]);
    if (news !== NONE) await openNews(redis, keys, deviceId);
    return deviceId;
  }

  async function conversation(a: string, b: string): Promise<string> {
    const [lo, hi] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    const id = ids.nextId();
    await redis.hset(keys.matchState(id), { lo, hi, st: 1, fl: 3, src: 1, at: Date.now() });
    return id;
  }

  /** A job as BullMQ hands it over: its id and time stay the same through its attempts. */
  function pushJob(data: Record<string, unknown>, options: { attempts?: number; attemptsMade?: number } = {}): PushJobRun {
    const job: PushJobRun = {
      id: `send.test.${ids.nextId()}`,
      timestamp: Date.now(),
      name: 'send',
      data,
      attemptsMade: options.attemptsMade ?? 0,
      opts: { attempts: options.attempts ?? 3 },
      async updateData(next: unknown) {
        job.data = next;
      },
    };
    return job;
  }

  const send = (job: PushJobRun, on: JobContext = context) => sendPushJob(job, on, { now: () => Date.now() + MESSAGE_PUSH_SETTLE_MS + 1 });
  const message = (userId: string, conversationId: string, extra: Record<string, unknown> = {}) => ({ type: 'message', userId, conversationId, messageId: ids.nextId(), ...extra });

  /** What waits for a phone, looked at without being handed out. */
  async function waiting(deviceId: string): Promise<WaitingNews[]> {
    return (await takeNews(redis, keys, deviceId, undefined, Date.now())).items;
  }

  /** The phone asks and gets everything that waits. */
  async function asked(deviceId: string): Promise<WaitingNews[]> {
    const items = await waiting(deviceId);
    await giveNews(redis, keys, deviceId, items, []);
    return items;
  }

  const toldQuiet = (userId: string) => realtime.on(newsChannel(publicIds.user.encode(userId)));

  /** The same worker with the panel's switch saved another way (its settings are read afresh). */
  async function withSettings<T>(value: Record<string, unknown>, run: (on: JobContext) => Promise<T>): Promise<T> {
    const before = (await db.admin.query<{ value: unknown }>(`SELECT value FROM app_config WHERE key = 'news.settings'`)).rows[0]!.value;
    await db.admin.query(`UPDATE app_config SET value = $1 WHERE key = 'news.settings'`, [JSON.stringify(value)]);
    try {
      return await run({ ...context, services: { ...services } });
    } finally {
      await db.admin.query(`UPDATE app_config SET value = $1 WHERE key = 'news.settings'`, [JSON.stringify(before)]);
    }
  }

  describe('one push, both ways', () => {
    it('has one id and one set of data on both, and costs the statement it always did', async () => {
      const ava = await person();
      const ben = await person({ flags: 15 | 32 });
      const both = await phone(ben, CHECKS, 'tok-news-both');
      const conv = await conversation(ava, ben);
      const data = message(ben, conv, { senderName: 'Ava', preview: 'Coffee tomorrow?' });
      await send(pushJob({ type: 'like', userId: ben })); // The settings are read once, outside the job's own statements.
      const { result, tally } = await statementCounter.measure(() => send(pushJob(data)));
      expect(result).toEqual({ outcome: 'sent', devices: 1, failed: 0, cleared: 0 });
      expect(tally.statements).toBe(1);
      const [listed, ...more] = await waiting(both);
      expect(more).toEqual([]);
      expect(fcm.requests).toHaveLength(1);
      const byFcm = fcm.requests[0]!.body.message;
      expect(byFcm.data).toEqual(listed!.data);
      expect(listed!.data).toEqual({
        type: 'message',
        conversationId: conv,
        messageId: data.messageId,
        id: listed!.id,
        title: 'Ava',
        body: 'Coffee tomorrow?',
        channel: 'messages',
        tag: `c:${conv}`,
        visibility: 'private',
      });
      expect(() => pushDataSchema.parse(listed!.data)).not.toThrow();
      // The app draws it, so the phone's own system never shows a second one.
      expect(byFcm.android).toEqual({ priority: 'HIGH', ttl: '86400s' });
      expect(byFcm).not.toHaveProperty('notification');
    });

    it('waits for a phone with no Google at all, which FCM is never asked about', async () => {
      const ava = await person();
      const ben = await person();
      const only = await phone(ben, CHECKS);
      const conv = await conversation(ava, ben);
      expect(await send(pushJob(message(ben, conv)))).toEqual({ outcome: 'sent', devices: 1, failed: 0, cleared: 0 });
      expect(await send(pushJob({ type: 'match', userId: ben, conversationId: conv, peerName: 'Ava' }))).toMatchObject({ outcome: 'sent', devices: 1 });
      expect((await waiting(only)).map((item) => item.data['type'])).toEqual(['message', 'match']);
      expect(fcm.requests).toHaveLength(0);
    });

    it('leaves a phone that says nothing with the message it always got, and keeps no list for it', async () => {
      const ava = await person();
      const ben = await person();
      const old = await phone(ben, NONE, 'tok-news-old');
      const conv = await conversation(ava, ben);
      const data = message(ben, conv);
      await send(pushJob(data));
      expect(fcm.requests[0]!.body.message.data).toEqual({ type: 'message', conversationId: conv, messageId: data.messageId });
      expect(fcm.requests[0]!.body.message.android).toMatchObject({ notification: { title: 'New message', tag: `c:${conv}` } });
      expect(await redis.exists(keys.news(old), keys.newsAsk(old))).toBe(0);
    });

    it('keeps its id through the attempts, waits once, and needs no Google in the end', async () => {
      const ava = await person();
      const ben = await person();
      const both = await phone(ben, CHECKS, 'tok-news-retry');
      const plain = await phone(ben, NONE, 'tok-news-retry-plain');
      const conv = await conversation(ava, ben);
      fcm.answerAlways('tok-news-retry', 'unavailable');
      const job = pushJob(message(ben, conv), { attempts: 3 });
      await expect(send(job)).rejects.toBeInstanceOf(PushRetryError);
      const [first] = await asked(both);
      expect(job.data).toMatchObject({ sent: [plain], put: [both] });
      job.attemptsMade = 1;
      await expect(send(job)).rejects.toBeInstanceOf(PushRetryError);
      // The phone has it already: nothing new waits, and FCM's second try names the same push.
      expect((await waiting(both)).map((item) => ({ id: item.id, given: item.given }))).toEqual([{ id: first!.id, given: true }]);
      const tries = fcm.requests.filter((r) => r.token === 'tok-news-retry');
      expect(tries.map((r) => r.body.message.data?.['id'])).toEqual([first!.id, first!.id]);
      expect(fcm.requests.filter((r) => r.token === 'tok-news-retry-plain')).toHaveLength(1);
      job.attemptsMade = 2;
      expect(await send(job)).toEqual({ outcome: 'sent', devices: 2, failed: 0, cleared: 0 });
    });

    it('goes on for the phones that ask while FCM is not set up', async () => {
      const ben = await person();
      const only = await phone(ben, CHECKS, 'tok-news-nofcm');
      const plain = await person();
      await phone(plain, NONE, 'tok-news-nofcm-plain');
      const without: JobContext = { ...context, services: { ...services, push: null } };
      expect(await send(pushJob({ type: 'support', userId: ben, ticketId: ids.nextId() }), without)).toMatchObject({ outcome: 'sent', devices: 1 });
      expect(await waiting(only)).toHaveLength(1);
      expect(await send(pushJob({ type: 'support', userId: plain, ticketId: ids.nextId() }), without)).toEqual({ outcome: 'skipped', reason: 'no_devices' });
      expect(fcm.requests).toHaveLength(0);
    });
  });

  describe('what waits', () => {
    it('is replaced by a newer push of the same thing, as in the notification drawer', async () => {
      const ava = await person();
      const ben = await person();
      const only = await phone(ben, CHECKS);
      const conv = await conversation(ava, ben);
      const other = await conversation(ava, ben);
      await send(pushJob(message(ben, conv)));
      await send(pushJob(message(ben, other)));
      const last = message(ben, conv);
      await send(pushJob(last));
      expect((await waiting(only)).map((item) => item.data['conversationId'])).toEqual([other, conv]);
      expect((await waiting(only))[1]!.data['messageId']).toBe(last.messageId);
    });

    it('follows the same switches as every push', async () => {
      const ava = await person();
      const ben = await person({ flags: 15 & ~1 });
      const only = await phone(ben, CHECKS);
      const conv = await conversation(ava, ben);
      expect(await send(pushJob(message(ben, conv)))).toEqual({ outcome: 'skipped', reason: 'switched_off' });
      expect(await waiting(only)).toEqual([]);
    });

    it('is not a message its sender took back before the push went', async () => {
      const ava = await person();
      const ben = await person();
      const only = await phone(ben, CHECKS, 'tok-news-unsent');
      const conv = await conversation(ava, ben);
      const data = message(ben, conv);
      await noteUnsent(redis, keys, data.messageId);
      expect(await send(pushJob(data))).toEqual({ outcome: 'skipped', reason: 'unsent' });
      expect(await waiting(only)).toEqual([]);
      expect(fcm.requests).toHaveLength(0);
    });

    it('is the message that came after one its sender took back, in no words of either', async () => {
      const ava = await person();
      const ben = await person({ flags: 15 | 32 });
      const only = await phone(ben, CHECKS, 'tok-news-after');
      const conv = await conversation(ava, ben);
      const [lo, hi] = BigInt(ava) < BigInt(ben) ? [ava, ben] : [ben, ava];
      const write = async (body: string) => {
        const id = ids.nextId();
        const written = { id, matchId: conv, senderId: ava, refId: null, kind: messageKind.code('text'), flags: 0, body };
        expect(await sendMessage(redis, keys, lo, hi, { message: written, clientId: `c${id}`, deliver: true })).toMatchObject({ outcome: 'sent' });
        return id;
      };
      const about = (messageId: string, preview: string) => pushJob({ ...message(ben, conv, { senderName: 'Ava', preview }), messageId });
      // One push speaks for every message of ten minutes: the second one had none of its own.
      const collapse = chatKeys(keys).messagePush(conv, ben);
      await redis.set(collapse, '1');
      const first = await write('something regretted');
      const later = await write('hello');
      await noteUnsent(redis, keys, first);
      expect(await send(about(first, 'something regretted'))).toEqual({ outcome: 'sent', devices: 1, failed: 0, cleared: 0 });
      const listed = await asked(only);
      expect(listed.map((item) => item.data)).toEqual([expect.objectContaining({ messageId: later, title: 'Ava', body: 'Sent you a message.' })]);
      expect(fcm.requests.map((r) => r.body.message.data)).toEqual(listed.map((item) => item.data));
      expect(await redis.exists(collapse)).toBe(1);

      // Taken back as well: nobody is told anything, and the next message has a push of its own.
      await noteUnsent(redis, keys, later);
      expect(await send(about(first, 'something regretted'))).toEqual({ outcome: 'skipped', reason: 'unsent' });
      expect(await redis.exists(collapse)).toBe(0);
      // Nor of one they have read by now.
      const read = await write('seen already');
      await redis.hset(chatKeys(keys).readPointers(conv), ben === lo ? 'lo' : 'hi', read);
      expect(await send(about(first, 'something regretted'))).toEqual({ outcome: 'skipped', reason: 'unsent' });
      expect(fcm.requests).toHaveLength(1);
    });

    it('is kept for no phone that has neither registered nor asked for weeks', async () => {
      const ben = await person();
      const gone = await phone(ben, CHECKS);
      await redis.del(keys.newsAsk(gone));
      await send(pushJob({ type: 'support', userId: ben, ticketId: ids.nextId() }));
      expect(await redis.exists(keys.news(gone), keys.newsAsk(gone))).toBe(0);
    });
  });

  describe('the switch', () => {
    it('off: nothing waits anywhere, and every token gets the message the system draws', async () => {
      const ava = await person();
      const ben = await person();
      const both = await phone(ben, LIVE, 'tok-news-off');
      const only = await phone(ben, CHECKS);
      const conv = await conversation(ava, ben);
      await withSettings({ enabled: false, check_minutes: 15, live: true }, async (on) => {
        expect(await send(pushJob(message(ben, conv)), on)).toEqual({ outcome: 'sent', devices: 1, failed: 0, cleared: 0 });
        const nobody: JobContext = { ...on, services: { ...on.services, push: null } };
        expect(await send(pushJob(message(ben, conv)), nobody)).toEqual({ outcome: 'skipped', reason: 'no_sender' });
      });
      expect(fcm.requests[0]!.body.message.android).toMatchObject({ notification: { title: 'New message' } });
      expect(fcm.requests[0]!.body.message.data).not.toHaveProperty('id');
      expect([...(await waiting(both)), ...(await waiting(only))]).toEqual([]);
      expect(toldQuiet(ben)).toEqual([]);
    });

    it('live off: the news waits, and no quiet connection is told', async () => {
      const ben = await person();
      const only = await phone(ben, LIVE);
      await withSettings({ enabled: true, check_minutes: 15, live: false }, (on) => send(pushJob({ type: 'support', userId: ben, ticketId: ids.nextId() }), on));
      expect(await waiting(only)).toHaveLength(1);
      expect(toldQuiet(ben)).toEqual([]);
    });
  });

  describe('a quiet connection', () => {
    it('is told that something waits, by the push’s id and with nothing of what it says', async () => {
      const ava = await person();
      const ben = await person({ flags: 15 | 32 });
      const live = await phone(ben, LIVE);
      const conv = await conversation(ava, ben);
      await send(pushJob(message(ben, conv, { senderName: 'Ava', preview: 'Coffee tomorrow?' })));
      const [item] = await waiting(live);
      const told = toldQuiet(ben);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ t: 'news', id: item!.id, d: {} });
      expect(JSON.stringify(told)).not.toMatch(/Ava|Coffee/);
      // Nowhere else: the channel of the open app hears of messages from the API.
      expect(realtime.published).toHaveLength(1);
    });

    it('is not told of what only a background job asks for, and a word that is lost costs nothing', async () => {
      const ben = await person();
      await phone(ben, CHECKS);
      await send(pushJob({ type: 'support', userId: ben, ticketId: ids.nextId() }));
      expect(toldQuiet(ben)).toEqual([]);
      const cleo = await person();
      const live = await phone(cleo, LIVE);
      realtime.failWith = new Error('the realtime server is away');
      expect(await send(pushJob({ type: 'support', userId: cleo, ticketId: ids.nextId() }))).toMatchObject({ outcome: 'sent', devices: 1 });
      expect(await waiting(live)).toHaveLength(1);
    });
  });

  describe('a call', () => {
    const jobs: CallJobQueue = { add: async () => undefined };
    const calls = callsQueue({ livekit: null, identitySecret: null, jobs });
    const lifecycle = () => ({ redis, keys, mintId: () => ids.nextId() });

    function callJob(name: string, data: Record<string, unknown>) {
      const job = {
        name,
        data,
        attemptsMade: 0,
        attemptsStarted: 1,
        delayedUntil: 0,
        async moveToDelayed(timestamp: number) {
          job.delayedUntil = timestamp;
        },
        async updateData(next: Record<string, unknown>) {
          job.data = next;
        },
      };
      return job as unknown as Job & { delayedUntil: number };
    }

    async function calling(callee: string): Promise<string> {
      const caller = await person();
      const callId = ids.nextId();
      const verdict = await placeCall(redis, keys, {
        id: callId,
        callerId: caller,
        calleeId: callee,
        matchId: ids.nextId(),
        kind: 'audio',
        now: Date.now(),
        maxLive: null,
        shadow: false,
        callerName: 'Ava',
      });
      expect(verdict).toBe('placed');
      return callId;
    }

    async function eventually<T>(read: () => Promise<T | undefined>, ms: number): Promise<T> {
      const deadline = Date.now() + ms;
      for (;;) {
        const value = await read();
        if (value !== undefined) return value;
        if (Date.now() > deadline) throw new Error(`nothing within ${ms} ms`);
        await new Promise((r) => setTimeout(r, 10));
      }
    }

    it('reaches a phone with a quiet connection within two seconds while FCM hangs, and stops there at once', async () => {
      const ben = await person();
      const live = await phone(ben, LIVE, 'tok-news-ring-hang');
      const callId = await calling(ben);
      const release = fcm.hold((r) => r.body.message.data?.['callId'] === callId);
      const began = Date.now();
      const ring = calls.process(callJob('ring-push', { callId, peerName: 'Ava' }), context);
      const told = await eventually(async () => toldQuiet(ben)[0], 2_000);
      const [item] = await asked(live);
      expect(Date.now() - began).toBeLessThan(2_000);
      expect(item!.data).toMatchObject({ type: 'call_incoming', callId, peerName: 'Ava', id: told.id });
      // It ends when the ring would, not a TTL after it was put by.
      expect(item!.expiresMs).toBe((await readCall(redis, keys, callId))!.placedMs + 45_000);

      // The caller hangs up while FCM still has the ring: that phone hears it now, FCM's stop waits its turn.
      expect(await cancelCall(lifecycle(), (await readCall(redis, keys, callId))!, Date.now())).not.toBeNull();
      await expect(calls.process(callJob('ring-stop', { callId, reason: 'cancelled' }), context)).rejects.toBeInstanceOf(DelayedError);
      expect(toldQuiet(ben)).toHaveLength(2);
      const [stop, ...more] = await waiting(live);
      expect(more).toEqual([]);
      expect(stop!.data).toEqual({ type: 'call_cancel', callId, reason: 'cancelled', id: stop!.id });
      release();
      expect(await ring).toEqual({ outcome: 'rung', devices: 1 });
      expect(await calls.process(callJob('ring-stop', { callId, reason: 'cancelled' }), context)).toEqual({ outcome: 'stopped', devices: 1 });
      // The same stop by both ways, and only once in the list.
      const byFcm = fcm.ofType('call_cancel').filter((r) => r.body.message.data?.['callId'] === callId);
      expect(byFcm.map((r) => r.body.message.data)).toEqual([stop!.data]);
      expect(await waiting(live)).toHaveLength(1);
    });

    it('that stopped before the phone asked leaves nothing to hear', async () => {
      const ben = await person();
      const only = await phone(ben, CHECKS);
      const callId = await calling(ben);
      expect(await calls.process(callJob('ring-push', { callId, peerName: 'Ava' }), context)).toEqual({ outcome: 'rung', devices: 1 });
      expect((await waiting(only)).map((item) => item.data['type'])).toEqual(['call_incoming']);
      expect(await cancelCall(lifecycle(), (await readCall(redis, keys, callId))!, Date.now())).not.toBeNull();
      await calls.process(callJob('ring-stop', { callId, reason: 'cancelled' }), context);
      expect(await waiting(only)).toEqual([]);
      expect(fcm.requests).toHaveLength(0);
    });

    it('answered on one phone stops on the other, and not on the one that answered', async () => {
      const ben = await person();
      const answering = await phone(ben, LIVE);
      const other = await phone(ben, LIVE);
      const callId = await calling(ben);
      await calls.process(callJob('ring-push', { callId, peerName: 'Ava' }), context);
      await asked(answering);
      await asked(other);
      expect(await acceptCall(lifecycle(), (await readCall(redis, keys, callId))!, answering, Date.now())).not.toBeNull();
      expect(await calls.process(callJob('ring-stop', { callId, reason: 'answered_elsewhere' }), context)).toEqual({ outcome: 'stopped', devices: 1 });
      expect((await waiting(other)).map((item) => item.data)).toEqual([{ type: 'call_cancel', callId, reason: 'answered_elsewhere', id: expect.any(String) as unknown }]);
      expect((await waiting(answering)).map((item) => item.data['type'])).toEqual([]);
    });

    it('that is over does not ring late: a ring that comes after its stop is not put by', async () => {
      const ben = await person();
      const live = await phone(ben, LIVE);
      const callId = await calling(ben);
      expect(await cancelCall(lifecycle(), (await readCall(redis, keys, callId))!, Date.now())).not.toBeNull();
      await calls.process(callJob('ring-stop', { callId, reason: 'cancelled' }), context);
      expect(await calls.process(callJob('ring-push', { callId, peerName: 'Ava' }), context)).toMatchObject({ outcome: 'skipped' });
      expect(await waiting(live)).toEqual([]);
      expect(toldQuiet(ben)).toEqual([]);
    });

    it('keeps in the call only which phones ask, and only while some do', async () => {
      const ben = await person();
      const only = await phone(ben, CHECKS, 'tok-news-ring-kept');
      const callId = await calling(ben);
      await calls.process(callJob('ring-push', { callId, peerName: 'Ava' }), context);
      expect(JSON.parse((await redis.hget(callKeys(keys).call(callId), 'nr'))!)).toEqual([{ d: only, n: CHECKS }]);
      const cleo = await person();
      await phone(cleo, NONE, 'tok-news-ring-plain');
      const plain = await calling(cleo);
      await calls.process(callJob('ring-push', { callId: plain, peerName: 'Ava' }), context);
      expect(await redis.hget(callKeys(keys).call(plain), 'nr')).toBeNull();
      // Its ring is what it always was: no id, nothing of the other way.
      const ring = fcm.ofType('call_incoming').find((r) => r.body.message.data?.['callId'] === plain)!;
      expect(ring.body.message.data).not.toHaveProperty('id');
    });
  });
});
