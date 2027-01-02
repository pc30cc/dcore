import { randomUUID } from 'node:crypto';
import { chatMediaLinkSchema, chatMediaTicketSchema, conversationsPageSchema, idFloor, messagesPageSchema, sentMessageSchema, type ChatMediaTicket, type Message } from '@app/shared';
import {
  chatKeys,
  chatMediaKey,
  evidenceMediaKey,
  FakeObjectStorage,
  FakeRealtimePublisher,
  viewOnceJobIds,
  viewOnceKeys,
  type MediaStore,
} from '@app/shared/server';
import { reportEvidenceJob, unsendClearJob, viewOnceClearJob, viewOnceOpenedJob, viewOnceSweepJob } from '@app/worker';
import { Queue } from 'bullmq';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, seedUser, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf, fakeJob, matchOf, openChatMedia, startChatPipeline, type ChatPipeline, until } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * View-once photos end to end: the send (flag 16, `"vo":1`, a wire media
 * without size or placeholder everywhere a message goes), the recipient's
 * one opening and its 60 s link, `message_opened`, the jobs that mark the
 * row and delete the file, the daily expiry, an unsend before the opening,
 * a report's copy, and the push.
 */

const DAY_MS = 86_400_000;

function photo(width = 1200, height = 900): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 30, g: 140, b: 90 } } })
    .jpeg({ quality: 80 })
    .toBuffer();
}

describe.skipIf(!hasInfrastructure)('view-once photos (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  let realtime: FakeRealtimePublisher;
  let jobs: MemoryJobProducer;
  let storage: FakeObjectStorage;
  let media: MediaStore;
  let pipeline: ChatPipeline;
  const seeded: SeededUser[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    realtime = new FakeRealtimePublisher();
    jobs = new MemoryJobProducer();
    storage = new FakeObjectStorage();
    media = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    h = await startHarness(db, {}, { realtime, jobs, media });
    await openChatMedia(h);
    pipeline = await startChatPipeline(h, realtime, { claimIdleMs: 3_000 });
    Object.assign(pipeline.context.services, { media });
  }, 90_000);

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    for (const user of seeded) for (const body of h?.bodies ?? []) expect(body.includes(`"${user.id}"`), `raw id ${user.id} in a response`).toBe(false);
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

  async function upload(user: SeededUser, conversationId: string): Promise<ChatMediaTicket> {
    const file = await photo();
    const res = await call(h, `/v1/conversations/${conversationId}/media`, { method: 'POST', token: user.token, body: { kind: 'image', mime: 'image/jpeg', bytes: file.length } });
    expect(res.statusCode).toBe(201);
    const ticket = chatMediaTicketSchema.parse(res.json());
    storage.upload(ticket.upload.url, file, 'image/jpeg');
    return ticket;
  }

  function send(user: SeededUser, conversationId: string, body: Record<string, unknown>, clientId: string = randomUUID()) {
    return call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId, ...body } });
  }

  async function sendViewOnce(user: SeededUser, conversationId: string): Promise<{ ticket: ChatMediaTicket; message: Message }> {
    const ticket = await upload(user, conversationId);
    const res = await send(user, conversationId, { kind: 'image', mediaId: ticket.mediaId, viewOnce: true });
    expect(res.statusCode, res.body).toBe(201);
    return { ticket, message: sentMessageSchema.parse(res.json()).message };
  }

  function open(user: SeededUser, conversationId: string, mediaId: string) {
    return call(h, `/v1/conversations/${conversationId}/media/${mediaId}/open`, { method: 'POST', token: user.token });
  }

  function link(user: SeededUser, conversationId: string, mediaId: string) {
    return call(h, `/v1/conversations/${conversationId}/media/${mediaId}`, { token: user.token });
  }

  async function page(user: SeededUser, conversationId: string) {
    const res = await call(h, `/v1/conversations/${conversationId}/messages`, { token: user.token });
    expect(res.statusCode).toBe(200);
    return messagesPageSchema.parse(res.json());
  }

  async function listed(user: SeededUser, conversationId: string) {
    const res = await call(h, '/v1/conversations', { token: user.token });
    expect(res.statusCode).toBe(200);
    return conversationsPageSchema.parse(res.json()).items.find((c) => c.id === conversationId);
  }

  async function durable(conversationId: string, n: number): Promise<void> {
    await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM messages WHERE match_id = $1`, [conversationId])).n) >= n);
  }

  async function flagsOf(messageId: string): Promise<number> {
    return (await row<{ flags: number }>(db, `SELECT flags FROM messages WHERE id = $1`, [messageId])).flags;
  }

  async function sweep(nowMs: number) {
    await h.redis.del(h.app.keys.jobLease('view-once-sweep'));
    return viewOnceSweepJob(pipeline.context, () => nowMs);
  }

  it('sends a view-once photo: flag 16 and "vo":1, and a media without size or placeholder everywhere it goes', async () => {
    const { a, b, id } = await pair();
    const ticket = await upload(a, id);
    const clientId = randomUUID();
    const res = await send(a, id, { kind: 'image', mediaId: ticket.mediaId, viewOnce: true }, clientId);
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBeLessThanOrEqual(1);
    const sent = sentMessageSchema.parse(res.json()).message;
    const shown = { id: ticket.mediaId, mime: 'image/webp', viewOnce: true };
    expect(sent.media).toEqual(shown);
    expect(sent.body).toBeUndefined();
    expect(res.body).not.toContain('blurhash');

    // The other person's copy, a replay of the send, a page and the list say the same.
    await until(() => eventsOf(realtime, b.publicUid, 'message').some((e) => (e.d as Message).id === sent.id));
    expect((eventsOf(realtime, b.publicUid, 'message').find((e) => (e.d as Message).id === sent.id)!.d as Message).media).toEqual(shown);
    const replay = await send(a, id, { kind: 'image', mediaId: ticket.mediaId, viewOnce: true }, clientId);
    expect(replay.statusCode).toBe(200);
    expect(sentMessageSchema.parse(replay.json()).message.media).toEqual(shown);
    await durable(id, 1);
    const saved = await row<{ flags: number; body: string }>(db, `SELECT flags, body FROM messages WHERE id = $1`, [sent.id]);
    expect(saved.flags).toBe(16);
    expect(JSON.parse(saved.body)).toMatchObject({ v: 1, mt: 'image/webp', vo: 1 });
    for (const user of [a, b]) {
      expect((await page(user, id)).items.find((m) => m.id === sent.id)?.media).toEqual(shown);
      const conversation = await listed(user, id);
      expect(conversation?.lastMessage).toMatchObject({ id: sent.id, kind: 'image', media: shown });
      expect(conversation?.lastMessage?.media).toEqual(shown);
    }
    // The push carries that it is one (its words are the worker's).
    const push = jobs.jobs.find((j) => j.queue === 'push' && j.data['messageId'] === sent.id);
    expect(push?.data).toMatchObject({ type: 'message', userId: b.id, viewOnce: true });
    expect(push?.data['preview']).toBeUndefined();
  });

  it('takes viewOnce only with a photo, and never in a message request', async () => {
    const { a, id } = await pair();
    expect((await send(a, id, { kind: 'text', body: 'hi', viewOnce: true })).statusCode).toBe(400);
    expect((await send(a, id, { kind: 'voice', mediaId: '1287390234923417850', viewOnce: true })).statusCode).toBe(400);
    expect((await send(a, id, { kind: 'image', mediaId: '1287390234923417850', viewOnce: false })).statusCode).toBe(400);
    const stranger = await seedUser(h, { name: 'Cleo' });
    seeded.push(stranger);
    const request = await call(h, '/v1/message-requests', { method: 'POST', token: stranger.token, body: { to: a.publicUid, body: 'hello', clientId: randomUUID(), viewOnce: true } });
    expect(request.statusCode).toBe(422);
    expect(json(request)).toMatchObject({ code: 'field_invalid', errors: [{ pointer: '/viewOnce' }] });
    // Without it, the same request goes.
    const plain = await call(h, '/v1/message-requests', { method: 'POST', token: stranger.token, body: { to: a.publicUid, body: 'hello', clientId: randomUUID() } });
    expect(plain.statusCode).toBe(201);
  });

  it('opens once for its recipient: 404 to the sender and anyone else, a 60 s link, the same end within it, then 410', async () => {
    const { a, b, id } = await pair();
    const { ticket, message } = await sendViewOnce(a, id);
    const key = chatMediaKey(id, ticket.mediaId);
    // Never through the media link, for either member.
    for (const user of [a, b]) expect((await link(user, id, ticket.mediaId)).statusCode).toBe(404);
    // The sender, and a person of another conversation, get 404.
    expect((await open(a, id, ticket.mediaId)).statusCode).toBe(404);
    const other = await seedUser(h, { name: 'Dana' });
    seeded.push(other);
    await matchOf(h, other.id, b.id);
    expect((await open(other, id, ticket.mediaId)).statusCode).toBe(404);
    expect((await open(b, id, '1287390234923417850')).statusCode).toBe(404);
    expect(await h.redis.get(viewOnceKeys(h.app.keys).mark(ticket.mediaId))).toBeNull();

    const before = Date.now();
    const first = await open(b, id, ticket.mediaId);
    expect(first.statusCode, first.body).toBe(200);
    expect(statements(first)).toBe(0);
    expect(first.headers['cache-control']).toBe('private, no-store');
    const opened = chatMediaLinkSchema.parse(first.json());
    expect(opened.url).toContain(key);
    const ends = Date.parse(opened.expiresAt);
    expect(ends).toBeGreaterThanOrEqual(Math.floor(before / 1_000) * 1_000 + 60_000);
    expect(ends).toBeLessThanOrEqual(Date.now() + 60_000);
    const mark = Number(await h.redis.get(viewOnceKeys(h.app.keys).mark(ticket.mediaId)));
    expect(ends - mark).toBe(60_000);

    // Both members hear it; the worker is asked to mark the row.
    for (const user of [a, b]) {
      await until(() => eventsOf(realtime, user.publicUid, 'message_opened').some((e) => (e.d as { messageId: string }).messageId === message.id));
      expect(eventsOf(realtime, user.publicUid, 'message_opened').at(-1)?.d).toEqual({ conversationId: id, messageId: message.id });
    }
    const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'view-once' && j.data['mediaId'] === ticket.mediaId);
    expect(job?.id).toBe(viewOnceJobIds.opened(ticket.mediaId));
    expect(job?.data).toEqual({ matchId: id, messageId: message.id, mediaId: ticket.mediaId, openedAtMs: mark });

    // Again within the 60 s: a link that ends at the same moment.
    const again = await open(b, id, ticket.mediaId);
    expect(again.statusCode).toBe(200);
    expect(chatMediaLinkSchema.parse(again.json()).expiresAt).toBe(opened.expiresAt);
    expect(jobs.jobs.filter((j) => j.name === 'view-once' && j.data['mediaId'] === ticket.mediaId)).toHaveLength(1);

    // Reads say it was opened (from the mark: the row is not marked yet).
    const shown = { id: ticket.mediaId, mime: 'image/webp', viewOnce: true, opened: true };
    await durable(id, 1);
    expect(await flagsOf(message.id)).toBe(16);
    for (const user of [a, b]) {
      expect((await page(user, id)).items.find((m) => m.id === message.id)?.media).toEqual(shown);
      expect((await listed(user, id))?.lastMessage?.media).toEqual(shown);
    }

    // After the 60 s: 410 view_once_opened.
    vi.useFakeTimers({ toFake: ['Date'], now: mark + 60_001 });
    const late = await open(b, id, ticket.mediaId);
    expect(late.statusCode).toBe(410);
    expect(json(late)['code']).toBe('view_once_opened');
    vi.useRealTimers();
  });

  it('marks the row opened once the stream is durable, deletes the file a day later, and keeps it while a hold stands', async () => {
    const { a, b, id } = await pair();
    const { ticket, message } = await sendViewOnce(b, id);
    expect((await open(a, id, ticket.mediaId)).statusCode).toBe(200);
    const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'view-once' && j.data['mediaId'] === ticket.mediaId)!;
    await durable(id, 1);
    await until(async () => {
      const wm = await h.redis.get(h.app.keys.streamWatermark('msg'));
      return wm !== null && BigInt(wm) > BigInt(message.id);
    });
    expect(await viewOnceOpenedJob(fakeJob('view-once', job.data), pipeline.context)).toMatchObject({ outcome: 'marked' });
    expect(await flagsOf(message.id)).toBe(16 | 32);
    expect(await h.redis.hget(chatKeys(h.app.keys).lastMessage(id), 'f')).toBe(String(16 | 32));
    // Run again: nothing more to mark.
    expect(await viewOnceOpenedJob(fakeJob('view-once', job.data), pipeline.context)).toMatchObject({ outcome: 'nothing' });

    // The clear job waits a day after the opening.
    const queue = new Queue('chat', { connection: pipeline.context.redis, prefix: pipeline.context.config.queuePrefix });
    const clear = await queue.getJob(viewOnceJobIds.clear(ticket.mediaId));
    expect(clear?.name).toBe('view-once-clear');
    expect(clear?.data).toEqual({ matchId: id, messageId: message.id, mediaId: ticket.mediaId });
    expect(clear!.timestamp + clear!.delay).toBeGreaterThanOrEqual(Number(job.data['openedAtMs']) + DAY_MS - 1_000);
    expect(clear!.timestamp + clear!.delay).toBeLessThanOrEqual(Number(job.data['openedAtMs']) + DAY_MS + 1_000);
    await clear!.remove();
    await queue.close();

    // A hold keeps the file and the row as they are; the job looks again a day later.
    const holdId = h.app.ids.nextId();
    await db.sql.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 2)`, [holdId, id]);
    const held = fakeJob('view-once-clear', clear!.data);
    await expect(viewOnceClearJob(held, pipeline.context)).rejects.toThrow();
    expect(held.delayedUntil).toBeGreaterThan(Date.now() + DAY_MS - 60_000);
    expect(await storage.headObject('uploads', chatMediaKey(id, ticket.mediaId))).not.toBeNull();
    expect(await flagsOf(message.id)).toBe(16 | 32);
    await db.sql.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [holdId]);

    expect(await viewOnceClearJob(fakeJob('view-once-clear', clear!.data), pipeline.context)).toEqual({ outcome: 'cleared', file: 'deleted' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    expect(await flagsOf(message.id)).toBe(16 | 32 | 64);
    // Still opened, for good; the open answers 410 opened (a day on); the media link 404.
    for (const user of [a, b]) expect((await page(user, id)).items.find((m) => m.id === message.id)?.media).toEqual({ id: ticket.mediaId, mime: 'image/webp', viewOnce: true, opened: true });
    expect((await link(a, id, ticket.mediaId)).statusCode).toBe(404);
    vi.useFakeTimers({ toFake: ['Date'], now: Number(job.data['openedAtMs']) + 60_001 });
    expect(json(await open(a, id, ticket.mediaId))['code']).toBe('view_once_opened');
    vi.useRealTimers();
  });

  it('expires unopened: past the days the open answers 410, and the daily sweep marks it and deletes its file', async () => {
    const { a, b, id } = await pair();
    const { ticket, message } = await sendViewOnce(a, id);
    await durable(id, 1);
    const v = viewOnceKeys(h.app.keys);
    // Older than chat.view_once_days (as its record would be): 410 expired, and nothing is marked.
    const record = (await h.redis.get(v.record(ticket.mediaId)))!;
    const oldId = String(idFloor(Date.now() - 15 * DAY_MS));
    await h.redis.set(v.record(ticket.mediaId), JSON.stringify({ ...JSON.parse(record), i: oldId }), 'KEEPTTL');
    expect(json(await open(b, id, ticket.mediaId))['code']).toBe('view_once_expired');
    expect(await h.redis.get(v.mark(ticket.mediaId))).toBeNull();
    await h.redis.set(v.record(ticket.mediaId), record, 'KEEPTTL');

    // The daily sweep, 15 days on.
    const result = await sweep(Date.now() + 15 * DAY_MS);
    expect(result).toMatchObject({ leased: true });
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(await h.redis.get(v.mark(ticket.mediaId))).toBe('x');
    expect(await h.redis.zscore(v.due(), `${id}:${ticket.mediaId}:${message.id}`)).toBeNull();
    expect(await flagsOf(message.id)).toBe(16 | 64);
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    const expired = await open(b, id, ticket.mediaId);
    expect(expired.statusCode).toBe(410);
    expect(json(expired)['code']).toBe('view_once_expired');
    const shown = { id: ticket.mediaId, mime: 'image/webp', viewOnce: true, expired: true };
    for (const user of [a, b]) {
      expect((await page(user, id)).items.find((m) => m.id === message.id)?.media).toEqual(shown);
      expect((await listed(user, id))?.lastMessage?.media).toEqual(shown);
    }
  });

  it('leaves an opened photo to its own clear, and a held one in place for the next run', async () => {
    const { a, b, id } = await pair();
    const opened = await sendViewOnce(a, id);
    const held = await sendViewOnce(b, id);
    await durable(id, 2);
    expect((await open(b, id, opened.ticket.mediaId)).statusCode).toBe(200);
    const v = viewOnceKeys(h.app.keys);
    // An opening the sweep races: still in the set, its mark an opening.
    await h.redis.zadd(v.due(), 1, `${id}:${opened.ticket.mediaId}:${opened.message.id}`);
    const holdId = h.app.ids.nextId();
    await db.sql.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 2)`, [holdId, id]);
    const first = await sweep(Date.now() + 15 * DAY_MS);
    expect(first.opened).toBeGreaterThanOrEqual(1);
    expect(first.held).toBeGreaterThanOrEqual(1);
    expect(Number(await h.redis.get(v.mark(opened.ticket.mediaId)))).toBeGreaterThan(0);
    expect(await h.redis.zscore(v.due(), `${id}:${opened.ticket.mediaId}:${opened.message.id}`)).toBeNull();
    // The held one: expired for the people, its file and row kept, still due.
    expect(await h.redis.get(v.mark(held.ticket.mediaId))).toBe('x');
    expect(await storage.headObject('uploads', chatMediaKey(id, held.ticket.mediaId))).not.toBeNull();
    expect(await flagsOf(held.message.id)).toBe(16);
    expect(await h.redis.zscore(v.due(), `${id}:${held.ticket.mediaId}:${held.message.id}`)).not.toBeNull();
    expect(json(await open(a, id, held.ticket.mediaId))['code']).toBe('view_once_expired');
    await db.sql.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [holdId]);
    await sweep(Date.now() + 16 * DAY_MS);
    expect(await flagsOf(held.message.id)).toBe(16 | 64);
    expect(await storage.headObject('uploads', chatMediaKey(id, held.ticket.mediaId))).toBeNull();
    expect(await h.redis.zscore(v.due(), `${id}:${held.ticket.mediaId}:${held.message.id}`)).toBeNull();
  });

  it('deletes a photo unsent before its opening as any photo, and refuses its opening', async () => {
    const { a, b, id } = await pair();
    const { ticket, message } = await sendViewOnce(a, id);
    expect((await send(a, id, { kind: 'unsend', refId: message.id })).statusCode).toBe(201);
    expect((await open(b, id, ticket.mediaId)).statusCode).toBe(404);
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(404);
    const v = viewOnceKeys(h.app.keys);
    expect(JSON.parse((await h.redis.get(v.record(ticket.mediaId)))!)).toMatchObject({ u: 1 });
    expect(await h.redis.zscore(v.due(), `${id}:${ticket.mediaId}:${message.id}`)).toBeNull();
    await durable(id, 2);
    expect((await page(b, id)).items.find((m) => m.id === message.id)?.media).toBeUndefined();
    const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'unsend-clear' && j.data['targetId'] === message.id);
    expect(await unsendClearJob(fakeJob('unsend-clear', job!.data), pipeline.context)).toEqual({ outcome: 'cleared', recording: 'deleted' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    expect(await row<{ flags: number; body: string | null }>(db, `SELECT flags, body FROM messages WHERE id = $1`, [message.id])).toEqual({ flags: 16 | 8, body: null });
    // Even once the withdrawal mark is gone.
    await h.redis.del(`${h.prefix}cmx:${ticket.mediaId}`);
    expect((await open(b, id, ticket.mediaId)).statusCode).toBe(404);
  });

  async function report(reporter: SeededUser, target: SeededUser, conversationId: string, messageId: string): Promise<{ reportId: string; job: Record<string, unknown> }> {
    const filed = await call(h, '/v1/reports', {
      method: 'POST',
      token: reporter.token,
      body: { target: target.publicUid, context: 'chat', reason: 'harassment', conversationId, messageIds: [messageId] },
    });
    expect(filed.statusCode, filed.body).toBe(202);
    const reportId = String(json(filed)['reportId']);
    const job = jobs.jobs.find((j) => j.queue === 'safety' && j.name === 'report-evidence' && j.data['reportId'] === reportId)!;
    await until(async () => {
      const wm = await h.redis.get(h.app.keys.streamWatermark('msg'));
      return wm !== null && BigInt(wm) > BigInt(String(job.data['filingId']));
    });
    expect(await reportEvidenceJob(fakeJob('report-evidence', job.data), pipeline.context)).toMatchObject({ outcome: 'copied' });
    return { reportId, job: job.data };
  }

  it('a report within the day keeps a copy; once the file is deleted, the evidence says so', async () => {
    const { a, b, id } = await pair();
    const kept = await sendViewOnce(b, id);
    await durable(id, 1);
    expect((await open(a, id, kept.ticket.mediaId)).statusCode).toBe(200);
    const first = await report(a, b, id, kept.message.id);
    // Copied as photos are: the report's own copy outlives the clear.
    expect(await storage.headObject('uploads', evidenceMediaKey(first.reportId, kept.ticket.mediaId))).not.toBeNull();
    await viewOnceClearJob(fakeJob('view-once-clear', { matchId: id, messageId: kept.message.id, mediaId: kept.ticket.mediaId }), pipeline.context);
    expect(await storage.headObject('uploads', chatMediaKey(id, kept.ticket.mediaId))).toBeNull();
    expect(await storage.headObject('uploads', evidenceMediaKey(first.reportId, kept.ticket.mediaId))).not.toBeNull();
    const evidence = await row<{ evidence: { chat: { messages: { id: string; flags: number }[] }[] } }>(db, `SELECT evidence FROM reports WHERE id = $1`, [first.reportId]);
    expect(evidence.evidence.chat[0]!.messages.find((m) => m.id === kept.message.id)?.flags).toBe(16);

    // Another pair: the photo opened and its file deleted before the report.
    const other = await pair();
    const gone = await sendViewOnce(other.b, other.id);
    await durable(other.id, 1);
    expect((await open(other.a, other.id, gone.ticket.mediaId)).statusCode).toBe(200);
    await viewOnceClearJob(fakeJob('view-once-clear', { matchId: other.id, messageId: gone.message.id, mediaId: gone.ticket.mediaId }), pipeline.context);
    const late = await report(other.a, other.b, other.id, gone.message.id);
    expect(await storage.headObject('uploads', evidenceMediaKey(late.reportId, gone.ticket.mediaId))).toBeNull();
    const snapshot = await row<{ evidence: { chat: { messages: { id: string; flags: number }[] }[] } }>(db, `SELECT evidence FROM reports WHERE id = $1`, [late.reportId]);
    // The evidence view reads "cleared" from this flag (64).
    expect(snapshot.evidence.chat[0]!.messages.find((m) => m.id === gone.message.id)?.flags).toBe(16 | 32 | 64);
  });
});
