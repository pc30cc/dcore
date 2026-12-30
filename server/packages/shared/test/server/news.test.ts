import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NEWS_KEEP_MS, NEWS_LIST_MAX, deviceNews, idTime, idSchema, pushDataSchema, pushPayload, type PushPayload } from '../../src/index.js';
import {
  NEWS_ASK_SECONDS,
  NEWS_UNSENT_SECONDS,
  createKeys,
  forgetNews,
  giveNews,
  newsKeys,
  newsPush,
  noteUnsent,
  openNews,
  pushId,
  putNews,
  ringPushIds,
  ringSlot,
  stopNews,
  takeNews,
} from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

/**
 * A phone's own list of pushes: what is put by, what takes whose place, what
 * a taken-back ring leaves behind, what an asking hands out and what it lets
 * go of, and how long any of it stays. And the id a push has on both ways.
 */

describe('the id of a push', () => {
  it('is the same however often it is made, an id of its time, and another one for another name', () => {
    const at = Date.parse('2026-12-01T10:00:00.250Z');
    const id = pushId('send.message.42', at);
    expect(pushId('send.message.42', at)).toBe(id);
    expect(idSchema.safeParse(id).success).toBe(true);
    expect(idTime(id).getTime()).toBe(at);
    expect(pushId('send.message.43', at)).not.toBe(id);
    // The later one is the greater one, whatever the names hash to.
    for (let i = 0; i < 50; i += 1) expect(BigInt(pushId(`a${i}`, at + 1)) > BigInt(pushId(`b${i}`, at))).toBe(true);
  });

  it('puts a call’s stop after its ring, whichever call it is', () => {
    for (const callId of ['1', '77', '1287390234923430001', '1287390234923430002']) {
      const { ring, stop } = ringPushIds(callId);
      expect(ringPushIds(callId)).toEqual({ ring, stop });
      expect(BigInt(stop) > BigInt(ring), callId).toBe(true);
    }
  });
});

describe.skipIf(!hasRedis)('a phone’s list (Valkey)', () => {
  const prefix = testPrefix();
  const keys = createKeys(prefix);
  let redis: Redis;
  let phone = 7_000;
  const NOW = Date.parse('2026-12-01T10:00:00.000Z');
  const LIVE = deviceNews.code('live');
  const CHECKS = deviceNews.code('checks');

  beforeAll(() => {
    redis = testRedis();
  });
  afterAll(async () => {
    await dropPrefix(redis, prefix);
    await redis.quit();
  });
  beforeEach(() => {
    phone += 1;
  });

  const text = { title: 'New message', body: 'You have a new message.' };
  const message = (conversationId: string, messageId = '900'): PushPayload => pushPayload('message', { conversationId, messageId }, { text });
  const did = () => String(phone);
  const put = (payload: PushPayload, id: string, at = NOW, way = CHECKS) => putNews(redis, keys, did(), way, newsPush(payload, id, at), at);
  const take = (after?: string, at = NOW) => takeNews(redis, keys, did(), after, at);
  /** Asks and is handed everything there is; the ids in order. */
  async function handed(after?: string, at = NOW): Promise<string[]> {
    const { items } = await take(after, at);
    const given = await giveNews(redis, keys, did(), items, []);
    return items.filter((i) => given.has(i.number)).map((i) => i.id);
  }

  it('puts nothing by for a phone that never registered or asked, and makes no key for it', async () => {
    expect(await put(message('1'), '10')).toBe('gone');
    expect(await redis.exists(...newsKeys(keys, [did()]))).toBe(0);
    await openNews(redis, keys, did());
    expect(await put(message('1'), '10')).toBe('put');
    expect(await handed()).toEqual(['10']);
  });

  it('is told in the order things came, says how the phone asked, and carries what FCM would', async () => {
    expect(await take()).toEqual({ way: 'none', items: [] });
    const match = pushPayload('match', { conversationId: '5' }, { text: { title: 'You have a new match', body: 'Say hello.' } });
    // The second one was decided earlier and arrives later: the phone is told in the order they came.
    await put(match, '2000');
    await put(message('6'), '1999', NOW + 5, LIVE);
    const { way, items } = await take();
    expect(way).toBe('live');
    expect(items.map((i) => [i.id, i.sentMs, i.expiresMs, i.given])).toEqual([
      ['2000', NOW, NOW + 86_400_000, false],
      ['1999', NOW + 5, NOW + 5 + 86_400_000, false],
    ]);
    expect(items[1]!.data).toEqual({
      type: 'message',
      conversationId: '6',
      messageId: '900',
      id: '1999',
      title: 'New message',
      body: 'You have a new message.',
      channel: 'messages',
      tag: 'c:6',
      visibility: 'private',
    });
    for (const item of items) expect(() => pushDataSchema.parse(item.data)).not.toThrow();
  });

  it('keeps one push per tag, the newest: a late older one never takes its place', async () => {
    await openNews(redis, keys, did());
    expect(await put(message('1', '900'), '100')).toBe('put');
    expect(await put(message('1', '901'), '300')).toBe('put');
    expect(await put(message('1', '902'), '200')).toBe('older');
    // The same push again (its job ran twice) changes nothing.
    expect(await put(message('1', '901'), '300')).toBe('same');
    const { items } = await take();
    expect(items.map((i) => [i.id, i.data['messageId']])).toEqual([['300', '901']]);
    // A push with no tag of its own replaces nothing.
    const notice = pushPayload('account', {}, { text: { title: 'a', body: 'b' } });
    await put(notice, '400');
    await put(notice, '401');
    expect((await take()).items.map((i) => i.id)).toEqual(['300', '400', '401']);
  });

  it('hands out again what the phone has not said it got, and lets go of it once it has', async () => {
    await openNews(redis, keys, did());
    await put(message('1'), '10');
    await put(message('2'), '20');
    expect(await handed()).toEqual(['10', '20']);
    // The answer was lost: the phone asks as before.
    const again = await take();
    expect(again.items.map((i) => [i.id, i.given])).toEqual([['10', true], ['20', true]]);
    await put(message('3'), '30');
    // The last it got: everything handed out up to it goes, what came since stays.
    expect(await handed('20')).toEqual(['30']);
    expect(await handed('30')).toEqual([]);
    // An id the list never had lets nothing go.
    await put(message('4'), '40');
    expect(await handed('9999')).toEqual(['40']);
    expect(await handed('9999')).toEqual(['40']);
  });

  it('knows the last push it handed out even when a newer one took its place meanwhile', async () => {
    await openNews(redis, keys, did());
    await put(message('1'), '10');
    await put(message('2', '900'), '20');
    expect(await handed()).toEqual(['10', '20']);
    await put(message('2', '901'), '21');
    expect(await handed('20')).toEqual(['21']);
  });

  it('never lets go of a push it held back, even when a later one was handed out and taken', async () => {
    await openNews(redis, keys, did());
    await put(message('1'), '10');
    await put(message('2'), '20');
    const { items } = await take();
    // The first could not be checked this time: only the second is told.
    await giveNews(redis, keys, did(), [items[1]!], []);
    expect((await take('20')).items.map((i) => [i.id, i.given])).toEqual([['10', false]]);
  });

  it('counts a push once however often it is handed out, and drops what is of no use', async () => {
    await openNews(redis, keys, did());
    await put(message('1'), '10');
    await put(message('2'), '20');
    const { items } = await take();
    const first = await giveNews(redis, keys, did(), [items[0]!], [items[1]!]);
    expect([...first.values()]).toEqual([{ first: true }]);
    const second = await giveNews(redis, keys, did(), (await take()).items, []);
    expect([...second.values()]).toEqual([{ first: false }]);
    expect((await take()).items.map((i) => i.id)).toEqual(['10']);
  });

  it('holds thirty at most, the oldest going first, and nothing past its time', async () => {
    await openNews(redis, keys, did());
    await put(message('500'), '1', NOW);
    for (let i = 0; i < NEWS_LIST_MAX + 4; i += 1) await put(message(String(1_000 + i)), String(100 + i), NOW + 1_000);
    const { items } = await take(undefined, NOW + 1_000);
    expect(items).toHaveLength(NEWS_LIST_MAX);
    expect(items[0]!.id).toBe('104');
    expect(items.at(-1)!.id).toBe(String(100 + NEWS_LIST_MAX + 3));
    // A message's push is of no use after a day.
    expect((await take(undefined, NOW + 1_000 + 86_400_000)).items).toEqual([]);
    // A campaign that may wait a week still waits three days here.
    const offer = pushPayload('offer', { campaignId: '4', deeplink: '/store' }, { text, ttlSeconds: 7 * 86_400 });
    expect(newsPush(offer, '7', NOW).expiresMs).toBe(NOW + NEWS_KEEP_MS);
    // What is past its time makes room before anything that is not does.
    phone += 1;
    await openNews(redis, keys, did());
    await put(message('1'), '1', NOW - 86_400_000 + 1);
    for (let i = 0; i < NEWS_LIST_MAX; i += 1) await put(message(String(2_000 + i)), String(100 + i), NOW + 1);
    expect((await take(undefined, NOW + 1)).items.map((i) => i.id)).toEqual(Array.from({ length: NEWS_LIST_MAX }, (_, i) => String(100 + i)));
  });

  describe('a call that stopped ringing', () => {
    const ring = pushPayload('call_incoming', { callId: '77', conversationId: '5', kind: 'audio', peerName: 'Sam', expiresAt: new Date(NOW + 45_000).toISOString() });
    const cancel = pushPayload('call_cancel', { callId: '77', reason: 'cancelled' });
    const slot = ringSlot('77');
    const ringing = () => putNews(redis, keys, did(), LIVE, newsPush(ring, '50', NOW, { slot, expiresMs: NOW + 45_000 }), NOW);
    const stop = (push = newsPush(cancel, '51', NOW + 2_000)) => stopNews(redis, keys, did(), LIVE, slot, push, NOW + 2_000);

    it('is as if it never rang for a phone that had not asked yet', async () => {
      await openNews(redis, keys, did());
      await ringing();
      expect(await stop()).toBe('removed');
      expect((await take()).items).toEqual([]);
    });

    it('is told to a phone that rings, in the ring’s place, once', async () => {
      await openNews(redis, keys, did());
      await ringing();
      expect(await handed()).toEqual(['50']);
      expect(await stop()).toBe('put');
      expect(await stop()).toBe('same');
      const { items } = await take();
      expect(items.map((i) => [i.id, i.data['type'], i.data['reason']])).toEqual([['51', 'call_cancel', 'cancelled']]);
      // A ring's job that comes late does not ring again.
      expect(await ringing()).toBe('older');
    });

    it('is told to a phone that took the ring and let go of it', async () => {
      await openNews(redis, keys, did());
      await ringing();
      expect(await handed()).toEqual(['50']);
      expect(await handed('50')).toEqual([]);
      expect(await stop()).toBe('put');
      expect(await handed()).toEqual(['51']);
    });

    it('only goes from the phone that answered', async () => {
      await openNews(redis, keys, did());
      await ringing();
      await handed();
      expect(await stopNews(redis, keys, did(), LIVE, slot, null, NOW + 2_000)).toBe('removed');
      expect((await take()).items).toEqual([]);
    });

    it('is not handed out when it stops between the asking and the answer', async () => {
      await openNews(redis, keys, did());
      await ringing();
      const { items } = await take();
      await stop();
      expect((await giveNews(redis, keys, did(), items, [])).size).toBe(0);
    });

    it('ends with the ring’s own time', async () => {
      await openNews(redis, keys, did());
      await ringing();
      expect((await take(undefined, NOW + 44_999)).items).toHaveLength(1);
      expect((await take(undefined, NOW + 45_000)).items).toHaveLength(0);
    });
  });

  it('is written to no more two weeks after its phone last asked: a push neither makes the mark nor keeps it', async () => {
    await openNews(redis, keys, did());
    const mark = keys.newsAsk(did());
    expect(await redis.ttl(mark)).toBeGreaterThan(NEWS_ASK_SECONDS - 5);
    await redis.expire(mark, 100);
    await put(message('1'), '10');
    expect(await redis.ttl(mark)).toBeLessThanOrEqual(100);
    await redis.del(mark);
    expect(await put(message('2'), '20')).toBe('gone');
    // It comes back: what still waits is told, and what comes now comes after it.
    await take();
    expect(await redis.ttl(mark)).toBeGreaterThan(NEWS_ASK_SECONDS - 5);
    await put(message('3'), '30');
    expect(await handed()).toEqual(['10', '30']);
    await forgetNews(redis, keys, [did()]);
    expect(await redis.exists(...newsKeys(keys, [did()]))).toBe(0);
    await forgetNews(redis, keys, []);
  });

  it('is gone from the server with the last push’s own time, whether or not the phone ever asks again', async () => {
    await openNews(redis, keys, did());
    const left = async () => (await redis.pttl(keys.news(did()))) / 1_000;
    await put(pushPayload('call_cancel', { callId: '7', reason: 'missed' }), '1');
    expect(await left()).toBeLessThanOrEqual(45);
    await put(message('1'), '10');
    expect(await left()).toBeGreaterThan(86_400 - 5);
    // A shorter one never cuts a longer one short.
    await put(pushPayload('call_cancel', { callId: '8', reason: 'missed' }), '11');
    expect(await left()).toBeGreaterThan(86_400 - 5);
    await put(pushPayload('offer', { campaignId: '4', deeplink: '/store' }, { text, ttlSeconds: 7 * 86_400 }), '12');
    expect(await left()).toBeLessThanOrEqual(NEWS_KEEP_MS / 1_000);
    expect(NEWS_KEEP_MS).toBe(3 * 86_400_000);
  });

  it('remembers a message taken back for as long as a push about it may wait', async () => {
    await noteUnsent(redis, keys, '424242');
    expect(await redis.ttl(keys.newsUnsent('424242'))).toBeGreaterThan(NEWS_UNSENT_SECONDS - 5);
    expect(NEWS_UNSENT_SECONDS).toBe(3 * 86_400);
  });
});
