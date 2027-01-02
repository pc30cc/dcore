import { randomUUID } from 'node:crypto';
import { chatMediaTicketSchema, conversationsPageSchema, messagesPageSchema, sentMessageSchema, SPAM_DEFAULT, type Message } from '@app/shared';
import { FakeObjectStorage, FakeRealtimePublisher, type MediaStore } from '@app/shared/server';
import { unsendClearJob } from '@app/worker';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, problemExt, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf, fakeJob, matchOf, openChatMedia, startChatPipeline, type ChatPipeline, until } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * A text message's `caution` end to end: the flags the send stores (a
 * banned term let through: 1 and 128; one confirmed after the question: 1
 * and 4; a risky pattern: 1, also once confirmed after its own question),
 * and the caution worked out from them in the
 * send's answer, both realtime copies, the history page and the list's
 * newest message. A like note's caution comes from its flags, else from its
 * body on read (banned terms included). Hidden, taken-back and media
 * messages carry none.
 */

/** An MPEG-4 file's first box, `ftyp`, then audio-looking bytes. */
function m4a(size: number): Buffer {
  const head = Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  return Buffer.concat([head, Buffer.alloc(size - head.length, 9)]);
}

describe.skipIf(!hasInfrastructure)('message cautions (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  let realtime: FakeRealtimePublisher;
  let jobs: MemoryJobProducer;
  let storage: FakeObjectStorage;
  let pipeline: ChatPipeline;
  const seeded: SeededUser[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    realtime = new FakeRealtimePublisher();
    jobs = new MemoryJobProducer();
    storage = new FakeObjectStorage();
    const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    h = await startHarness(db, {}, { realtime, jobs, media });
    await openChatMedia(h);
    pipeline = await startChatPipeline(h, realtime, { claimIdleMs: 3_000 });
    Object.assign(pipeline.context.services, { media });
    // Severity 2 (let through) and 1 (asked once), for messages.
    await h.db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (2, 2, 8, 'harshword'), (2, 1, 8, 'doubtword')`);
    await setAppConfig(h, 'chat.max_body_chars', 2_000);
    // The flags and cautions of messages sent as they are: the pattern question has its own suite.
    await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: false });
  }, 90_000);

  afterAll(async () => {
    await pipeline?.stop();
    await h?.close();
    await db?.drop();
  });

  async function pair() {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    seeded.push(a, b);
    const m = await matchOf(h, a.id, b.id);
    return { a, b, id: m.id };
  }

  function send(user: SeededUser, conversationId: string, body: Record<string, unknown>) {
    return call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: randomUUID(), ...body } });
  }

  async function sent(user: SeededUser, conversationId: string, body: Record<string, unknown>): Promise<Message> {
    const res = await send(user, conversationId, body);
    expect(res.statusCode, res.body).toBe(201);
    return sentMessageSchema.parse(res.json()).message;
  }

  async function durable(conversationId: string, n: number): Promise<void> {
    await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM messages WHERE match_id = $1`, [conversationId])).n) >= n);
  }

  async function storedFlags(conversationId: string, messageId: string): Promise<number> {
    return (await row<{ flags: number }>(db, `SELECT flags FROM messages WHERE match_id = $1 AND id = $2`, [conversationId, messageId])).flags;
  }

  /** The realtime copies of a message on both members' channels (the same data). */
  function copies(messageId: string, ...users: SeededUser[]): Message[] {
    return users.map((u) => {
      const event = eventsOf(realtime, u.publicUid, 'message').find((e) => e.id === messageId);
      expect(event, `no message event for ${u.publicUid}`).toBeDefined();
      return event!.d as Message;
    });
  }

  async function page(user: SeededUser, conversationId: string): Promise<Message[]> {
    const res = await call(h, `/v1/conversations/${conversationId}/messages`, { token: user.token });
    expect(res.statusCode, res.body).toBe(200);
    return messagesPageSchema.parse(res.json()).items;
  }

  async function newest(user: SeededUser, conversationId: string): Promise<Message | null | undefined> {
    const res = await call(h, '/v1/conversations', { token: user.token });
    expect(res.statusCode, res.body).toBe(200);
    return conversationsPageSchema.parse(res.json()).items.find((c) => c.id === conversationId)?.lastMessage;
  }

  describe('the send path', () => {
    it('stores 1 and 128 for a term let through, and says harsh everywhere the message is served', async () => {
      const { a, b, id } = await pair();
      const clientId = randomUUID();
      const message = await sent(a, id, { clientId, kind: 'text', body: 'you harshword, send usdt' });
      expect(message.caution).toBe('harsh');
      for (const copy of copies(message.id, a, b)) expect(copy).toMatchObject({ id: message.id, body: 'you harshword, send usdt', caution: 'harsh' });
      // A retry with the same client id answers the same message, caution included.
      const retry = await send(a, id, { clientId, kind: 'text', body: 'you harshword, send usdt' });
      expect(retry.statusCode).toBe(200);
      expect(sentMessageSchema.parse(retry.json()).message.caution).toBe('harsh');
      expect(await newest(b, id)).toMatchObject({ id: message.id, caution: 'harsh' });
      await durable(id, 1);
      expect(await storedFlags(id, message.id)).toBe(1 | 128);
      expect((await page(b, id)).find((m) => m.id === message.id)).toMatchObject({ caution: 'harsh' });
      // The sender reads the same message the same way.
      expect((await page(a, id)).find((m) => m.id === message.id)).toMatchObject({ caution: 'harsh' });
    });

    it('keeps 4 and 1 (not 128) for a term the sender confirmed, and says harsh', async () => {
      const { a, b, id } = await pair();
      const clientId = randomUUID();
      const ask = await send(a, id, { clientId, kind: 'text', body: 'a doubtword here' });
      expect(ask.statusCode).toBe(409);
      const ext = problemExt('confirm_required', ask.json());
      expect(ext['category']).toBe('banned_term');
      const message = await sent(a, id, { clientId, kind: 'text', body: 'a doubtword here', confirm: ext['confirmToken'] });
      expect(message.caution).toBe('harsh');
      for (const copy of copies(message.id, a, b)) expect(copy.caution).toBe('harsh');
      await durable(id, 1);
      expect(await storedFlags(id, message.id)).toBe(1 | 4);
      expect((await page(b, id)).find((m) => m.id === message.id)?.caution).toBe('harsh');
    });

    it('names money, link and contact for a risky message: the answer, both copies, the page and the list', async () => {
      const { a, b, id } = await pair();
      const cases: [string, Message['caution']][] = [
        ['send me usdt please', 'money'],
        ['my wallet is at example.com', 'money'],
        ['see example.com', 'link'],
        ['https://example.org/x and 09123456789', 'link'],
        ['call 0912 345 6789', 'contact'],
        ['۰۹۱۲ ۳۴۵ ۶۷۸۹', 'contact'],
        ['x@gmail.com', 'contact'],
      ];
      const messages: Message[] = [];
      for (const [body, caution] of cases) {
        const message = await sent(a, id, { kind: 'text', body });
        expect(message.caution, body).toBe(caution);
        for (const copy of copies(message.id, a, b)) expect(copy.caution, body).toBe(caution);
        expect((await newest(b, id))?.caution, body).toBe(caution);
        messages.push(message);
      }
      await durable(id, cases.length);
      const items = await page(b, id);
      for (const [i, [body, caution]] of cases.entries()) {
        expect(await storedFlags(id, messages[i]!.id), body).toBe(1);
        expect(items.find((m) => m.id === messages[i]!.id)?.caution, body).toBe(caution);
      }
    });

    it('gives none to a plain message, and flags it with nothing', async () => {
      const { a, b, id } = await pair();
      const message = await sent(a, id, { kind: 'text', body: 'see you at six' });
      expect(message).not.toHaveProperty('caution');
      for (const copy of copies(message.id, a, b)) expect(copy).not.toHaveProperty('caution');
      expect(await newest(b, id)).not.toHaveProperty('caution');
      await durable(id, 1);
      expect(await storedFlags(id, message.id)).toBe(0);
      expect((await page(b, id)).find((m) => m.id === message.id)).not.toHaveProperty('caution');
    });
  });

  describe('after the pattern question', () => {
    it('stores a confirmed pattern risky, never warned, and serves its own caution everywhere', async () => {
      await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: true });
      try {
        const cases: [string, string, Message['caution']][] = [
          ['send me usdt please', 'money', 'money'],
          ['see example.com', 'links', 'link'],
          ['call 0912 345 6789', 'contact', 'contact'],
          ['x@gmail.com', 'contact', 'contact'],
        ];
        for (const [body, category, caution] of cases) {
          // A new conversation each: every pattern asks there.
          const { a, b, id } = await pair();
          const clientId = randomUUID();
          const ask = await send(a, id, { clientId, kind: 'text', body });
          // The conversation's state is read before the question (its first send reads it), which adds nothing.
          expect([ask.statusCode, statements(ask)], body).toEqual([409, 1]);
          const ext = problemExt('confirm_required', ask.json());
          expect(ext['category'], body).toBe(category);
          const message = await sent(a, id, { clientId, kind: 'text', body, confirm: ext['confirmToken'] });
          expect(message.caution, body).toBe(caution);
          for (const copy of copies(message.id, a, b)) expect(copy.caution, body).toBe(caution);
          expect((await newest(b, id))?.caution, body).toBe(caution);
          await durable(id, 1);
          expect(await storedFlags(id, message.id), body).toBe(1);
          for (const user of [a, b]) expect((await page(user, id)).find((m) => m.id === message.id)?.caution, body).toBe(caution);
        }
      } finally {
        await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: false });
      }
    });

    it('keeps 1 and 4, and harsh, for a severity-1 term confirmed in a text that also holds a pattern', async () => {
      await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: true });
      try {
        const { a, b, id } = await pair();
        const clientId = randomUUID();
        const ask = await send(a, id, { clientId, kind: 'text', body: 'a doubtword, send usdt' });
        expect(ask.statusCode).toBe(409);
        const ext = problemExt('confirm_required', ask.json());
        expect(ext['category']).toBe('banned_term');
        const message = await sent(a, id, { clientId, kind: 'text', body: 'a doubtword, send usdt', confirm: ext['confirmToken'] });
        expect(message.caution).toBe('harsh');
        for (const copy of copies(message.id, a, b)) expect(copy.caution).toBe('harsh');
        expect((await newest(b, id))?.caution).toBe('harsh');
        await durable(id, 1);
        expect(await storedFlags(id, message.id)).toBe(1 | 4);
        expect((await page(b, id)).find((m) => m.id === message.id)?.caution).toBe('harsh');
      } finally {
        await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: false });
      }
    });
  });

  describe('messages without one', () => {
    it('drops it with the body of a message taken back, before and after the clear job', async () => {
      const { a, b, id } = await pair();
      const message = await sent(a, id, { kind: 'text', body: 'you harshword' });
      expect(message.caution).toBe('harsh');
      const unsend = await sent(a, id, { kind: 'unsend', refId: message.id });
      expect(unsend).not.toHaveProperty('caution');
      for (const copy of copies(unsend.id, a, b)) expect(copy).not.toHaveProperty('caution');
      await durable(id, 2);
      const before = (await page(b, id)).find((m) => m.id === message.id);
      expect(before).toBeDefined();
      expect(before).not.toHaveProperty('body');
      expect(before).not.toHaveProperty('caution');
      const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'unsend-clear' && j.data['targetId'] === message.id);
      expect(job).toBeDefined();
      expect(await unsendClearJob(fakeJob('unsend-clear', job!.data), pipeline.context)).toMatchObject({ outcome: 'cleared' });
      expect(await storedFlags(id, message.id)).toBe(1 | 8 | 128);
      const after = (await page(b, id)).find((m) => m.id === message.id);
      expect(after).not.toHaveProperty('body');
      expect(after).not.toHaveProperty('caution');
    });

    it('gives none to a hidden message, nor to a photo, a recording or a GIF, whatever their flags', async () => {
      const { a, b, id } = await pair();
      // Sent for real: a photo, a recording and a GIF.
      const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#336699' } }).jpeg().toBuffer();
      const photoTicket = chatMediaTicketSchema.parse((await call(h, `/v1/conversations/${id}/media`, { method: 'POST', token: a.token, body: { kind: 'image', mime: 'image/jpeg', bytes: jpeg.length } })).json());
      storage.upload(photoTicket.upload.url, jpeg, 'image/jpeg');
      const photo = await sent(a, id, { kind: 'image', mediaId: photoTicket.mediaId });
      const recording = m4a(5_000);
      const voiceTicket = chatMediaTicketSchema.parse(
        (await call(h, `/v1/conversations/${id}/media`, { method: 'POST', token: a.token, body: { kind: 'voice', mime: 'audio/mp4', bytes: recording.length, durationMs: 2_000 } })).json(),
      );
      storage.upload(voiceTicket.upload.url, recording, 'audio/mp4');
      const voice = await sent(a, id, { kind: 'voice', mediaId: voiceTicket.mediaId });
      await h.app.cache.set(h.app.keys.gifMeta('kl:usdtwallet'), JSON.stringify({ w: 10, h: 10, s: 'https://media.example/s.jpg', a: 'https://media.example/a.webp' }), 'EX', 600);
      const gif = await sent(a, id, { kind: 'gif', body: 'kl:usdtwallet' });
      for (const message of [photo, voice, gif]) {
        expect(message, message.kind).not.toHaveProperty('caution');
        for (const copy of copies(message.id, a, b)) expect(copy, message.kind).not.toHaveProperty('caution');
      }
      await durable(id, 3);

      // Rows as the writer would leave them, every caution bit set: a hidden text and the media kinds.
      const all = 1 | 4 | 128;
      const rows: [kind: number, flags: number, ref: string | null, body: string | null][] = [
        [1, all | 2, null, 'you harshword, send usdt'],
        [1, 1 | 2, null, 'see example.com'],
        [2, all, h.app.ids.nextId(), '{"v":1,"mt":"image/webp","w":800,"h":600,"bh":"LEHV6nWB2yk8pyo0adR*.7kCMdnj"}'],
        [3, all, h.app.ids.nextId(), '{"v":1,"mt":"audio/mp4","ms":2000}'],
        [4, all, null, 'kl:usdtwallet 10x10'],
        [6, all | 2, h.app.ids.nextId(), 'usdt at example.com'],
        [6, 8, h.app.ids.nextId(), 'see example.com'],
      ];
      const seededIds: string[] = [];
      for (const [kind, flags, ref, body] of rows) {
        const messageId = h.app.ids.nextId();
        seededIds.push(messageId);
        await db.sql.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, messageId, a.id, ref, kind, flags, body]);
      }
      const items = await page(b, id);
      for (const messageId of [photo.id, voice.id, gif.id, ...seededIds]) {
        const item = items.find((m) => m.id === messageId);
        expect(item, messageId).toBeDefined();
        expect(item, `${item?.kind} ${messageId}`).not.toHaveProperty('caution');
      }
      // The hidden texts keep no body either.
      for (const messageId of seededIds.slice(0, 2)) expect(items.find((m) => m.id === messageId)).not.toHaveProperty('body');
    });
  });

  describe('like notes', () => {
    it('says harsh for a stored harsh bit, else works the caution out from the body on read, banned terms included', async () => {
      const { a, b, id } = await pair();
      const cases: [flags: number, body: string, caution: Message['caution'] | null][] = [
        [128, 'Love your smile', 'harsh'],
        [1 | 4, 'Love your smile', 'harsh'],
        [1, 'send me usdt please', 'money'],
        [1, 'Love your smile', null],
        [0, 'you harshword', 'harsh'],
        [0, 'a doubtword here', 'harsh'],
        [0, 'send me usdt please', 'money'],
        [0, 'see example.com', 'link'],
        [0, 'call 0912 345 6789', 'contact'],
        [0, 'x@gmail.com', 'contact'],
        [0, 'Love your smile', null],
      ];
      const noteIds: string[] = [];
      for (const [flags, body] of cases) {
        const noteId = h.app.ids.nextId();
        noteIds.push(noteId);
        await db.sql.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body) VALUES ($1, $2, $3, NULL, 6, $4, $5)`, [id, noteId, a.id, flags, body]);
      }
      for (const user of [a, b]) {
        const items = await page(user, id);
        for (const [i, [flags, body, caution]] of cases.entries()) {
          const item = items.find((m) => m.id === noteIds[i]);
          expect(item, `${flags} ${body}`).toMatchObject({ kind: 'like_note', body });
          if (caution === null) expect(item, `${flags} ${body}`).not.toHaveProperty('caution');
          else expect(item?.caution, `${flags} ${body}`).toBe(caution);
        }
      }
    });
  });

  it('leaks no raw user id in any answer or event of the suite', () => {
    const events = realtime.published.map((p) => JSON.stringify(p.envelope));
    for (const user of seeded) {
      for (const body of h.bodies) expect(body.includes(`"${user.id}"`), 'a response holds a raw user id').toBe(false);
      for (const event of events) expect(event.includes(`"${user.id}"`), 'an event holds a raw user id').toBe(false);
    }
  });
});
