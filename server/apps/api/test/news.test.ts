import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createPool, type Pool } from '@app/db';
import { callBodySchema, newsSchema, newsTokenSchema, pushPayload, sentMessageSchema, swipesResponseSchema, type News, type PushPayload } from '@app/shared';
import {
  FakePresence,
  FakeRealtimePublisher,
  FcmEndpointFake,
  FcmSender,
  callKeys,
  chatKeys,
  newsPush,
  parseServiceAccount,
  pushId,
  putNews,
  ringPushIds,
  ringSlot,
  utcDay,
} from '@app/shared/server';
import { callsQueue, loadConfig, pushQueue, startWorker, type WorkerRuntime } from '@app/worker';
import { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, json, migratedDatabase, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { FakeLiveKit, IDENTITY_SECRET, LIVEKIT_ENV } from './callsSupport.js';
import { matchOf, until } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * News without Google as production runs it: the API (registration, swipes,
 * messages, calls, its BullMQ producer), a real worker with its stream
 * consumers, the push and the call queue and FCM faked at its HTTP API, and
 * a phone that asks. It finds
 * a match, a message and a call that rings, each once and under the id FCM's
 * copy has, and never a call that stopped or a message taken back; asking
 * writes nothing about the person, and an empty answer costs no statement.
 */

const SETTINGS = { enabled: true, check_minutes: 15, live: true };

describe.skipIf(!hasInfrastructure)('news without Google (PostgreSQL, Valkey, BullMQ)', () => {
  let db: TestDatabase;
  let h: Harness;
  let fcm: FcmEndpointFake;
  let runtime: WorkerRuntime;
  let pool: Pool;
  let cache: Redis;
  const presence = new FakePresence();
  const realtime = new FakeRealtimePublisher();
  const livekit = new FakeLiveKit();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, { ...LIVEKIT_ENV }, { realtime, chat: { presence }, calls: { livekit: livekit.client() } });
    await h.redis.set(h.app.keys.likesReady(), '1');
    fcm = new FcmEndpointFake();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const account = parseServiceAccount(
      JSON.stringify({
        project_id: 'e2e-news-project',
        client_email: 'sender@e2e-news-project.iam.gserviceaccount.com',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      }),
    )!;
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: db.url,
      REDIS_URL: h.app.config.redis.url,
      REDIS_KEY_PREFIX: h.prefix,
      ID_PUBLIC_KEY: h.app.config.ids.publicKey,
      ID_BILLING_KEY: h.app.config.ids.billingKey,
      WORKER_ID: 'news-e2e',
    });
    pool = createPool({ connectionString: db.url, applicationName: 'news-e2e-worker', max: 3 });
    cache = new Redis(h.app.config.redis.url, { maxRetriesPerRequest: null });
    runtime = await startWorker(config, {
      logger: pino({ level: 'silent' }),
      queues: [pushQueue, callsQueue({ livekit: livekit.client(), identitySecret: IDENTITY_SECRET })],
      services: {
        pg: pool,
        cache,
        ids: h.app.ids,
        keys: h.app.keys,
        publicIds: h.app.publicIds,
        realtime,
        media: null,
        photoModerator: { moderate: async () => ({ decision: 'review' }) } as never,
        push: new FcmSender({ account, fetch: fcm.fetch, tokenUrl: 'https://oauth.test/token', apiBase: 'https://fcm.test' }),
      },
    });
  }, 90_000);

  afterAll(async () => {
    await runtime?.stop();
    await pool?.end();
    await cache?.quit();
    await h?.close();
    await db?.drop();
  });

  type Way = 'none' | 'checks' | 'live';

  /** The registration a phone sends; without `news`, an app that does not know it. */
  function register(user: SeededUser, news?: Way, pushToken: string | null = null, more: Record<string, unknown> = {}) {
    return call(h, '/v1/devices/current', {
      method: 'PUT',
      token: user.token,
      body: { pushToken, notificationsEnabled: true, appVersion: '1.0.0', locale: 'en', ...(news ? { news } : {}), ...more },
    });
  }

  async function person(name: string, news?: Way, pushToken: string | null = null): Promise<SeededUser> {
    const user = await seedUser(h, { name });
    if (news || pushToken) expect((await register(user, news, pushToken)).statusCode).toBe(204);
    return user;
  }

  const newsUrl = (after?: string) => `/v1/devices/current/news${after ? `?after=${after}` : ''}`;

  async function ask(user: SeededUser, after?: string): Promise<News> {
    const response = await call(h, newsUrl(after), { token: user.token });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    return newsSchema.parse(response.json());
  }

  /** How many pushes wait for a phone, without asking for them. */
  const listed = (user: SeededUser) => h.redis.hlen(h.app.keys.news(user.deviceId));
  const typesOf = (news: News) => news.items.map((item) => item.data['type']);

  async function post<T>(user: SeededUser, url: string, body: unknown, status: number, parse: (value: unknown) => T): Promise<T> {
    const response = await call(h, url, { method: 'POST', token: user.token, body });
    expect(response.statusCode, response.body).toBe(status);
    return parse(response.json());
  }

  const send = (user: SeededUser, conversationId: string, body: Record<string, unknown>) =>
    post(user, `/v1/conversations/${conversationId}/messages`, { clientId: randomUUID(), kind: 'text', ...body }, 201, (value) => sentMessageSchema.parse(value).message.id);
  const like = (user: SeededUser, target: SeededUser) =>
    post(user, '/v1/swipes', { swipes: [{ target: target.publicUid, action: 'like' }] }, 200, (value) => swipesResponseSchema.parse(value).results[0]!);
  const ring = (user: SeededUser, conversationId: string) =>
    post(user, '/v1/calls', { conversationId, kind: 'audio' }, 201, (value) => callBodySchema.parse(value).call.id);
  const hangUp = (user: SeededUser, callId: string) => post(user, `/v1/calls/${callId}/cancel`, undefined, 200, (value) => value);

  /** A push put by as the worker does it, for what only happens when nobody asks in time. */
  async function wait(user: SeededUser, payload: PushPayload, options: { id?: string; slot?: string; at?: number } = {}): Promise<string> {
    const at = options.at ?? Date.now();
    const id = options.id ?? pushId(randomUUID(), at);
    expect(await putNews(h.redis, h.app.keys, user.deviceId, 1, newsPush(payload, id, at, { slot: options.slot }), at)).toBe('put');
    return id;
  }

  const text = { title: 'New message', body: 'You have a new message.' };
  const messageAbout = (conversationId: string, messageId = h.app.ids.nextId()) => pushPayload('message', { conversationId, messageId }, { text });

  describe('a phone that asks now and then', () => {
    it('finds a match, a message and a call that still rings, each once, and nothing of a call that stopped', async () => {
      const ben = await person('Ben', 'checks');
      const ava = await person('Ava');
      expect((await like(ben, ava)).result).toBe('liked');
      const matched = await like(ava, ben);
      expect(matched.result).toBe('matched');
      const conversationId = matched.conversation!.id;
      await until(async () => (await listed(ben)) === 1);
      const messageId = await send(ava, conversationId, { body: 'Coffee tomorrow?' });
      await until(async () => (await listed(ben)) === 2);

      const first = await ask(ben);
      expect(first.items.map((item) => item.data)).toEqual([
        {
          type: 'match',
          conversationId,
          id: first.items[0]!.id,
          title: expect.any(String) as unknown,
          body: expect.any(String) as unknown,
          channel: 'matches',
          tag: `m:${conversationId}`,
          visibility: 'private',
        },
        // Generic, as every push without the previews switch.
        { type: 'message', conversationId, messageId, id: first.items[1]!.id, title: 'New message', body: 'You have a new message.', channel: 'messages', tag: `c:${conversationId}`, visibility: 'private' },
      ]);
      expect(first.nextCheckSeconds).toBe(900);
      expect(Math.abs(Date.parse(first.now) - Date.now())).toBeLessThan(5_000);
      // Until the phone says what it has, a lost answer is given again; then it goes.
      expect((await ask(ben)).items).toEqual(first.items);
      const last = first.items[1]!.id;
      const emptied = await call(h, newsUrl(last), { token: ben.token });
      expect(newsSchema.parse(emptied.json()).items).toEqual([]);
      expect(statements(emptied)).toBe(0);
      expect(await listed(ben)).toBe(0);

      const callId = await ring(ava, conversationId);
      await until(async () => (await listed(ben)) === 1);
      const ringing = await ask(ben, last);
      expect(ringing.items).toHaveLength(1);
      expect(ringing.items[0]!.data).toMatchObject({ type: 'call_incoming', callId, conversationId, kind: 'audio', peerName: 'Ava' });
      expect(ringing.items[0]!.expiresAt).toBe(ringing.items[0]!.data['expiresAt']);
      // It rings there now: that it stopped is news.
      await hangUp(ava, callId);
      await until(async () => (await ask(ben)).items[0]?.data['type'] === 'call_cancel');
      const stopped = await ask(ben, ringing.items[0]!.id);
      expect(stopped.items.map((item) => item.data)).toEqual([{ type: 'call_cancel', callId, reason: 'cancelled', id: stopped.items[0]!.id }]);
      expect(typesOf(await ask(ben, stopped.items[0]!.id))).not.toContain('call_cancel');

      // One that stopped before the phone asked: it never hears of it ringing.
      const missed = await ring(ava, conversationId);
      await until(async () => (await listed(ben)) >= 1);
      await hangUp(ava, missed);
      await until(async () => !(await h.redis.hexists(h.app.keys.news(ben.deviceId), ringSlot(missed))));
      expect(typesOf(await ask(ben)).filter((type) => type === 'call_incoming' || type === 'call_cancel')).toEqual([]);
    }, 40_000);

    it('gets the push FCM carries under the same id, with the same data', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks', 'e2e-news-both-ways');
      const { id } = await matchOf(h, ava.id, ben.id);
      await send(ava, id, { body: 'hello' });
      await until(async () => (await listed(ben)) === 1 && fcm.ofType('message').some((r) => r.token === 'e2e-news-both-ways'));
      const [item, ...more] = (await ask(ben)).items;
      expect(more).toEqual([]);
      const byFcm = fcm.ofType('message').filter((r) => r.token === 'e2e-news-both-ways');
      expect(byFcm).toHaveLength(1);
      expect(byFcm[0]!.body.message.data).toEqual(item!.data);
      expect(item!.data['id']).toBe(item!.id);
      expect(byFcm[0]!.body.message.android).not.toHaveProperty('notification');
    });

    it('leaves no sign of use: no last seen, no online mark, no activity, no receipt, and the next message is pushed all the same', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'live');
      const { id } = await matchOf(h, ava.id, ben.id);
      await send(ava, id, { body: 'one' });
      await until(async () => (await listed(ben)) === 1);
      const presenceUrl = `/v1/conversations/${id}/presence`;
      const seen = async () => json(await call(h, presenceUrl, { token: ava.token }));
      const before = await seen();
      const user = await row(db, 'SELECT * FROM users WHERE id = $1', [ben.id]);
      const kept = await snapshot();

      const { items } = await ask(ben);
      expect(items).toHaveLength(1);
      await post(ben, '/v1/devices/current/news/token', undefined, 200, (value) => newsTokenSchema.parse(value));
      expect((await ask(ben, items[0]!.id)).items).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 60));

      const now = await snapshot();
      const changed = [...new Set([...kept.keys(), ...now.keys()])].filter((key) => kept.get(key) !== now.get(key));
      // Its own list, its own rate limit and the day's count of news given: nothing else in Valkey moved.
      const own = [h.app.keys.news(ben.deviceId), h.app.keys.newsAsk(ben.deviceId), h.app.keys.statsCounter('news_live', utcDay(Date.now()))];
      expect(changed.filter((key) => !own.includes(key) && !/news(-token)?:[0-9]+$/.test(key))).toEqual([]);
      expect(await row(db, 'SELECT * FROM users WHERE id = $1', [ben.id])).toEqual(user);
      expect(await h.redis.exists(chatKeys(h.app.keys).lastSeen(ben.id), chatKeys(h.app.keys).viewing(ben.id))).toBe(0);
      expect(await h.redis.sismember(h.app.keys.activeDay(utcDay(Date.now())), ben.id)).toBe(0);
      expect(await seen()).toEqual(before);

      // Another conversation's message, and this one's once it was read: a phone that asks is no app that is open.
      const cleo = await person('Cleo');
      const other = await matchOf(h, cleo.id, ben.id);
      await send(cleo, other.id, { body: 'two' });
      await until(async () => (await listed(ben)) === 1);
      expect((await ask(ben)).items[0]!.data['conversationId']).toBe(other.id);
    });

    /** Every key of this suite with a digest of its value, without what the server's own rounds move (queues, leases, how far the writers are). */
    async function snapshot(): Promise<Map<string, string>> {
      const keys = (await h.redis.keys(`${h.prefix}*`)).filter((key) => !/:q:|bull|lease|gen:|:wb:[a-z]+:wm$/.test(key));
      const out = new Map<string, string>();
      for (const key of keys) out.set(key, (await h.redis.dumpBuffer(key))?.toString('base64') ?? '');
      return out;
    }

    it('costs no statement while nothing waits, however often it asks', async () => {
      const ben = await person('Ben', 'checks');
      for (const after of [undefined, h.app.ids.nextId(), undefined]) {
        const response = await call(h, newsUrl(after), { token: ben.token });
        expect(newsSchema.parse(response.json()).items).toEqual([]);
        expect(statements(response)).toBe(0);
      }
    });

    it('is counted once for each push it gets, by the way it asks', async () => {
      const day = utcDay(Date.now());
      const count = async (way: 'news_checks' | 'news_live') => Number((await h.redis.get(h.app.keys.statsCounter(way, day))) ?? 0);
      const ben = await person('Ben', 'checks');
      const before = await count('news_checks');
      await wait(ben, pushPayload('support', { ticketId: '7' }, { text }));
      await wait(ben, pushPayload('like', { total: '2' }, { text }));
      await ask(ben);
      await ask(ben);
      await until(async () => (await count('news_checks')) === before + 2);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(await count('news_checks')).toBe(before + 2);
    });
  });

  describe('what is still of use when the phone asks', () => {
    it('is no message its sender took back, and the one after it is pushed again', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks');
      const { id } = await matchOf(h, ava.id, ben.id);
      const regretted = await send(ava, id, { body: 'something regretted' });
      await until(async () => (await listed(ben)) === 1);
      await send(ava, id, { kind: 'unsend', refId: regretted });
      expect((await ask(ben)).items).toEqual([]);
      expect(await listed(ben)).toBe(0);
      const next = await send(ava, id, { body: 'sorry, hello' });
      await until(async () => (await listed(ben)) === 1);
      expect((await ask(ben)).items.map((item) => item.data['messageId'])).toEqual([next]);
    });

    it('is a message that came after the one taken back, in words that say nothing of that one', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks');
      const { id } = await matchOf(h, ava.id, ben.id);
      const only = async () => {
        const { items } = await ask(ben);
        expect(items).toHaveLength(1);
        return items[0]!.data;
      };
      // The next message comes within the ten minutes that one push speaks for: no push of its own.
      const regretted = await send(ava, id, { body: 'something regretted' });
      await until(async () => (await listed(ben)) === 1);
      await send(ava, id, { kind: 'unsend', refId: regretted });
      const kept = await send(ava, id, { body: 'sorry, hello' });
      expect(await only()).toMatchObject({ type: 'message', conversationId: id, messageId: kept, title: 'New message', body: 'You have a new message.', tag: `c:${id}` });

      // With previews on the push held the regretted words: they are gone, the name stays.
      const cleo = await person('Cleo', 'checks');
      await db.sql.query('UPDATE users SET notify_flags = notify_flags | 32 WHERE id = $1', [cleo.id]);
      const other = await matchOf(h, ava.id, cleo.id);
      const words = await send(ava, other.id, { body: 'something regretted' });
      await until(async () => (await listed(cleo)) === 1);
      await send(ava, other.id, { kind: 'unsend', refId: words });
      const next = await send(ava, other.id, { body: 'hello Cleo' });
      const { items } = await ask(cleo);
      expect(items.map((item) => item.data)).toEqual([expect.objectContaining({ messageId: next, title: 'Ava', body: 'Sent you a message.' })]);
      expect(JSON.stringify(items)).not.toContain('regretted');

      // That one taken back too, or read: nothing is left to tell.
      await send(ava, other.id, { kind: 'unsend', refId: next });
      expect((await ask(cleo)).items).toEqual([]);
    });

    it('is no message the person read on another phone', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks');
      const { id } = await matchOf(h, ava.id, ben.id);
      const messageId = await send(ava, id, { body: 'hello' });
      await until(async () => (await listed(ben)) === 1);
      const read = await call(h, `/v1/conversations/${id}/receipts`, { method: 'POST', token: ben.token, body: { readUpTo: messageId } });
      expect(read.statusCode).toBe(204);
      expect((await ask(ben)).items).toEqual([]);
    });

    it('is nothing about a conversation that ended, and all the rest', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks');
      const { id } = await matchOf(h, ava.id, ben.id);
      await wait(ben, messageAbout(id));
      await wait(ben, pushPayload('match', { conversationId: id }, { text }));
      await wait(ben, pushPayload('call_missed', { callId: '71', conversationId: id }, { text }));
      const support = await wait(ben, pushPayload('support', { ticketId: '7' }, { text }));
      expect((await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: ava.token })).statusCode).toBe(204);
      expect((await ask(ben)).items.map((item) => item.id)).toEqual([support]);
      expect(await listed(ben)).toBe(1);
    });

    it('is no ring whose call is over, though its stop has not come yet', async () => {
      const ava = await person('Ava');
      const ben = await person('Ben', 'checks');
      const { id } = await matchOf(h, ava.id, ben.id);
      const callId = await ring(ava, id);
      await hangUp(ava, callId);
      // Its own jobs are done: the ring they put by, if any, is out of the list again.
      await until(async () => ['stopped', 'cancelled'].includes((await h.redis.hget(callKeys(h.app.keys).call(callId), 'rp')) ?? ''));
      await until(async () => !(await h.redis.hexists(h.app.keys.news(ben.deviceId), ringSlot(callId))));
      const late = pushPayload('call_incoming', { callId, conversationId: id, kind: 'audio', peerName: 'Ava', expiresAt: new Date(Date.now() + 40_000).toISOString() });
      await wait(ben, late, { id: ringPushIds(callId).ring, slot: ringSlot(callId) });
      expect(typesOf(await ask(ben))).not.toContain('call_incoming');
      expect(await h.redis.hexists(h.app.keys.news(ben.deviceId), ringSlot(callId))).toBe(0);
    });

    it('is nothing past its own time', async () => {
      const ben = await person('Ben', 'checks');
      await wait(ben, pushPayload('nudge', { conversationId: '5', kind: 'turn' }, { text }), { at: Date.now() - 13 * 3_600_000 });
      const support = await wait(ben, pushPayload('support', { ticketId: '7' }, { text }), { at: Date.now() - 13 * 3_600_000 });
      expect((await ask(ben)).items.map((item) => item.id)).toEqual([support]);
    });

    it('reads a conversation it has no copy of once, in one statement for all, and waits while PostgreSQL is away', async () => {
      const ava = await person('Ava');
      const cleo = await person('Cleo');
      const ben = await person('Ben', 'checks');
      const [one, two] = [await matchOf(h, ava.id, ben.id), await matchOf(h, cleo.id, ben.id)];
      const ids = [await wait(ben, messageAbout(one.id)), await wait(ben, messageAbout(two.id))];
      const support = await wait(ben, pushPayload('support', { ticketId: '7' }, { text }));
      const forget = () => h.redis.del(h.app.keys.matchState(one.id), h.app.keys.matchState(two.id));
      await forget();
      const query = h.app.pg.query;
      h.app.pg.query = () => Promise.reject(new Error('PostgreSQL is away'));
      try {
        expect((await ask(ben)).items.map((item) => item.id)).toEqual([support]);
      } finally {
        h.app.pg.query = query;
      }
      expect(await listed(ben)).toBe(3);
      const response = await call(h, newsUrl(support), { token: ben.token });
      expect(newsSchema.parse(response.json()).items.map((item) => item.id)).toEqual(ids);
      expect(statements(response)).toBe(1);
      expect(statements(await call(h, newsUrl(), { token: ben.token }))).toBe(0);
    });
  });

  describe('who may ask, and when', () => {
    it('refuses everybody while the switch is off, and the quiet connection while live is off; the panel’s minutes slow everybody down', async () => {
      const ben = await person('Ben', 'live');
      const token = () => call(h, '/v1/devices/current/news/token', { method: 'POST', token: ben.token });
      try {
        await setAppConfig(h, 'news.settings', { ...SETTINGS, live: false, check_minutes: 60 });
        expect((await ask(ben)).nextCheckSeconds).toBe(3_600);
        const refused = await token();
        expect([refused.statusCode, json(refused)['code']]).toEqual([403, 'news_live_off']);
        await setAppConfig(h, 'news.settings', { ...SETTINGS, enabled: false });
        for (const response of [await call(h, newsUrl(), { token: ben.token }), await token()]) {
          expect([response.statusCode, json(response)['code']]).toEqual([403, 'news_off']);
        }
      } finally {
        await setAppConfig(h, 'news.settings', SETTINGS);
      }
    });

    it('answers only a signed-in phone, a well-formed question, and an old build as well', async () => {
      const ben = await person('Ben', 'checks');
      expect((await call(h, newsUrl())).statusCode).toBe(401);
      expect((await call(h, newsUrl('x'), { token: ben.token })).statusCode).toBe(400);
      const limited = await seedUser(h, { name: 'Sue', status: 6, scope: 'restricted' });
      expect((await call(h, newsUrl(), { token: limited.token })).statusCode).toBe(403);
      const versions = await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'app.min_version'`);
      try {
        await setAppConfig(h, 'app.min_version', { cafe_bazaar: { required: 500, recommended: 500 }, google_play: { required: 0, recommended: 0 } });
        expect((await call(h, '/v1/me', { token: ben.token })).statusCode).toBe(426);
        expect((await call(h, newsUrl(), { token: ben.token })).statusCode).toBe(200);
      } finally {
        await setAppConfig(h, 'app.min_version', versions.value);
      }
    });

    it('answers 503 with a time to come back while Valkey is away', async () => {
      const ben = await person('Ben', 'checks');
      const evalsha = h.app.redis.evalsha;
      const evaluate = h.app.redis.eval;
      const away = (() => Promise.reject(new Error('Valkey is away'))) as never;
      h.app.redis.evalsha = away;
      h.app.redis.eval = away;
      try {
        const response = await call(h, newsUrl(), { token: ben.token });
        expect([response.statusCode, response.headers['retry-after']]).toEqual([503, '60']);
      } finally {
        h.app.redis.evalsha = evalsha;
        h.app.redis.eval = evaluate;
      }
    });
  });

  describe('the registration', () => {
    const wayOf = async (user: SeededUser) => (await row<{ news: number }>(db, 'SELECT news FROM devices WHERE id = $1', [user.deviceId])).news;

    it('says how the phone asks; an app that says nothing asks for nothing, and an unchanged one costs no statement', async () => {
      const ben = await person('Ben', 'checks');
      expect(await wayOf(ben)).toBe(1);
      expect(statements(await register(ben, 'checks'))).toBe(0);
      expect((await register(ben, 'live')).statusCode).toBe(204);
      expect(await wayOf(ben)).toBe(2);
      await wait(ben, pushPayload('support', { ticketId: '7' }, { text }));
      // An older build on the same phone: it cannot ask, so nothing is kept for it.
      expect((await register(ben)).statusCode).toBe(204);
      expect(await wayOf(ben)).toBe(0);
      expect(await h.redis.exists(h.app.keys.news(ben.deviceId), h.app.keys.newsAsk(ben.deviceId))).toBe(0);
      expect((await register(ben, 'sometimes' as Way)).statusCode).toBe(400);
    });

    it('that may show no notifications keeps nothing waiting, nor does a sign-out or a phone that changed hands', async () => {
      const kept = (user: SeededUser) => h.redis.exists(h.app.keys.news(user.deviceId), h.app.keys.newsAsk(user.deviceId));
      const muted = await person('Mia', 'checks');
      await wait(muted, pushPayload('support', { ticketId: '7' }, { text }));
      expect(await kept(muted)).toBe(2);
      expect((await register(muted, 'checks', null, { notificationsEnabled: false })).statusCode).toBe(204);
      expect(await kept(muted)).toBe(0);

      const leaving = await person('Lea', 'live');
      await wait(leaving, pushPayload('support', { ticketId: '7' }, { text }));
      expect((await call(h, '/v1/auth/logout', { method: 'POST', token: leaving.token })).statusCode).toBe(204);
      expect(await kept(leaving)).toBe(0);

      const earlier = await person('Eve', 'checks', 'e2e-news-shared-phone');
      await wait(earlier, pushPayload('support', { ticketId: '7' }, { text }));
      await person('Flo', 'checks', 'e2e-news-shared-phone');
      expect(await h.redis.exists(h.app.keys.news(earlier.deviceId))).toBe(0);
    });
  });
});
