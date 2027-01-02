import { randomUUID } from 'node:crypto';
import { chatMediaLinkSchema, chatMediaTicketSchema, idFloor, idTime, messagesPageSchema, sentMessageSchema, type ChatMediaTicket } from '@app/shared';
import { chatMediaKey, chatMediaKeys, FakeObjectStorage, FakeRealtimePublisher, type MediaStore } from '@app/shared/server';
import { mediaOrphanJob, mediaPurgeJob, unmatchPurgeJob, unsendClearJob } from '@app/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, seedUser, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf, fakeJob, matchOf, openChatMedia, setPlanSwitch, startChatPipeline, type ChatPipeline, until } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Voice messages end to end: the upload ticket, the send held to it (the
 * stored file's size and container), the members' link, the take-back,
 * the jobs that delete recordings (never sent, taken back, purged), and the
 * plan's `chat_voice` switch on the ticket.
 */

/** An MPEG-4 file's first box, `ftyp`, then audio-looking bytes. */
function m4a(size: number): Buffer {
  const head = Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  return Buffer.concat([head, Buffer.alloc(size - head.length, 9)]);
}

describe.skipIf(!hasInfrastructure)('voice messages (PostgreSQL, Valkey)', () => {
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

  function ticketFor(user: SeededUser, conversationId: string, body: Record<string, unknown>) {
    return call(h, `/v1/conversations/${conversationId}/media`, { method: 'POST', token: user.token, body });
  }

  async function upload(user: SeededUser, conversationId: string, file: Buffer, durationMs = 7_420): Promise<ChatMediaTicket> {
    const res = await ticketFor(user, conversationId, { kind: 'voice', mime: 'audio/mp4', bytes: file.length, durationMs });
    expect(res.statusCode).toBe(201);
    const ticket = chatMediaTicketSchema.parse(res.json());
    storage.upload(ticket.upload.url, file, 'audio/mp4');
    return ticket;
  }

  function send(user: SeededUser, conversationId: string, body: Record<string, unknown>) {
    return call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: randomUUID(), ...body } });
  }

  function link(user: SeededUser, conversationId: string, mediaId: string) {
    return call(h, `/v1/conversations/${conversationId}/media/${mediaId}`, { token: user.token });
  }

  async function durable(conversationId: string, n: number): Promise<void> {
    await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM messages WHERE match_id = $1`, [conversationId])).n) >= n);
  }

  it('hands out an upload held to the recording, sends it as a voice message and links it for both members', async () => {
    const { a, b, id } = await pair();
    const file = m4a(5_000);
    const res = await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: file.length, durationMs: 7_420 });
    expect(res.statusCode).toBe(201);
    // A cold conversation state costs one read, as a send's does.
    expect(statements(res)).toBeLessThanOrEqual(1);
    const ticket = chatMediaTicketSchema.parse(res.json());
    expect(ticket.upload.headers).toMatchObject({ 'Content-Type': 'audio/mp4', 'Content-Length': String(file.length) });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    // The orphan check is queued for after the send window.
    const orphan = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'media-orphan' && j.data['mediaId'] === ticket.mediaId);
    expect(orphan?.options.delayMs).toBe(120 * 60_000);

    // Sent before the file is there: refused, and nothing is written.
    const early = await send(a, id, { kind: 'voice', mediaId: ticket.mediaId });
    expect(early.statusCode).toBe(422);
    expect(json(early)['code']).toBe('upload_missing');
    expect(json(early)['errors']).toEqual([expect.objectContaining({ pointer: '/mediaId', code: 'upload_missing' })]);

    storage.upload(ticket.upload.url, file, 'audio/mp4');
    const sentRes = await send(a, id, { kind: 'voice', mediaId: ticket.mediaId });
    expect(sentRes.statusCode).toBe(201);
    // No statement of its own (the push's sender name, read once and cached, may cost one).
    expect(statements(sentRes)).toBeLessThanOrEqual(1);
    const sent = sentMessageSchema.parse(sentRes.json()).message;
    expect(sent.kind).toBe('voice');
    expect(sent.media).toEqual({ id: ticket.mediaId, mime: 'audio/mp4', durationMs: 7_420 });
    expect(sent.refId).toBeUndefined();
    expect(sent.body).toBeUndefined();
    // The other person hears of it as of any message.
    await until(() => eventsOf(realtime, h.app.publicIds.user.encode(b.id), 'message').some((e) => (e.d as { id: string }).id === sent.id));

    // Stored with the recording as its ref and a summary as its body; read back the same way.
    await durable(id, 1);
    const stored = await row<{ kind: number; ref: string; body: string }>(db, `SELECT kind, ref_id::text AS ref, body FROM messages WHERE id = $1`, [sent.id]);
    expect(stored).toEqual({ kind: 3, ref: ticket.mediaId, body: JSON.stringify({ v: 1, mt: 'audio/mp4', ms: 7_420 }) });
    const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${id}/messages`, { token: b.token })).json());
    expect(page.items.find((m) => m.id === sent.id)?.media).toEqual({ id: ticket.mediaId, mime: 'audio/mp4', durationMs: 7_420 });
    // The list shows the kind, never the summary.
    const list = await call(h, '/v1/conversations', { token: b.token });
    expect(JSON.stringify(list.json())).not.toContain('"mt"');

    // Both members get a short link to the file; nobody else does.
    for (const user of [a, b]) {
      const res = await link(user, id, ticket.mediaId);
      expect(res.statusCode).toBe(200);
      expect(statements(res)).toBe(0);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const body = chatMediaLinkSchema.parse(res.json());
      expect(body.url).toContain(chatMediaKey(id, ticket.mediaId));
    }
    const stranger = await seedUser(h, { name: 'Cem' });
    seeded.push(stranger);
    expect((await link(stranger, id, ticket.mediaId)).statusCode).toBe(404);

    // One recording, one message.
    const again = await send(a, id, { kind: 'voice', mediaId: ticket.mediaId });
    expect(again.statusCode).toBe(409);
    // The orphan check finds it sent.
    expect(await mediaOrphanJob(fakeJob('media-orphan', { matchId: id, mediaId: ticket.mediaId }), pipeline.context)).toEqual({ outcome: 'sent' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([chatMediaKey(id, ticket.mediaId)]);
  });

  it('holds a send to its upload: the sender, the conversation, the size and the container', async () => {
    const { a, b, id } = await pair();
    const other = await pair();
    // Only within the limits, and only a member asks.
    expect((await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 5_000, durationMs: 121_000 })).statusCode).toBe(400);
    expect((await ticketFor(a, id, { kind: 'voice', mime: 'audio/mpeg', bytes: 5_000, durationMs: 2_000 })).statusCode).toBe(400);
    expect((await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 3_000_000, durationMs: 2_000 })).statusCode).toBe(400);
    expect((await ticketFor(other.a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 5_000, durationMs: 2_000 })).statusCode).toBe(404);
    // A voice message has no body or reply.
    expect((await send(a, id, { kind: 'voice', mediaId: '1287390234923417850', body: 'x' })).statusCode).toBe(400);

    const ticket = await upload(a, id, m4a(4_000));
    // Another person, another conversation: not theirs to send.
    expect((await send(b, id, { kind: 'voice', mediaId: ticket.mediaId })).statusCode).toBe(422);
    const elsewhere = await matchOf(h, a.id, other.b.id);
    expect((await send(a, elsewhere.id, { kind: 'voice', mediaId: ticket.mediaId })).statusCode).toBe(422);
    // The other member cannot fetch a recording that was not sent.
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(404);
    expect((await link(a, id, ticket.mediaId)).statusCode).toBe(200);

    // A file that is not the container announced is deleted and refused.
    const fake = Buffer.alloc(4_000, 1);
    const bad = await upload(a, id, fake);
    const refused = await send(a, id, { kind: 'voice', mediaId: bad.mediaId });
    expect(refused.statusCode).toBe(415);
    expect(storage.keys('uploads', chatMediaKey(id, bad.mediaId))).toEqual([]);
    expect(await h.redis.get(chatMediaKeys(h.app.keys).intent(bad.mediaId))).toBeNull();
    expect((await send(a, id, { kind: 'voice', mediaId: bad.mediaId })).statusCode).toBe(422);

    // A file of another size than announced is refused too.
    const short = await upload(a, id, m4a(4_000));
    await storage.putObject('uploads', chatMediaKey(id, short.mediaId), m4a(3_000), { contentType: 'audio/mp4' });
    expect((await send(a, id, { kind: 'voice', mediaId: short.mediaId })).statusCode).toBe(415);

    // An upload not sent within its window is not sent at all.
    const late = await upload(a, id, m4a(4_000));
    const intentKey = chatMediaKeys(h.app.keys).intent(late.mediaId);
    const intent = JSON.parse((await h.redis.get(intentKey))!) as Record<string, unknown>;
    await h.redis.set(intentKey, JSON.stringify({ ...intent, t: Date.now() - 101 * 60_000 }), 'KEEPTTL');
    expect((await send(a, id, { kind: 'voice', mediaId: late.mediaId })).statusCode).toBe(422);
    // An Ogg recording is checked for its own header.
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(996, 3)]);
    const res = await ticketFor(a, id, { kind: 'voice', mime: 'audio/ogg', bytes: ogg.length, durationMs: 1_500 });
    const oggTicket = chatMediaTicketSchema.parse(res.json());
    storage.upload(oggTicket.upload.url, ogg, 'audio/ogg');
    const sent = sentMessageSchema.parse((await send(a, id, { kind: 'voice', mediaId: oggTicket.mediaId })).json()).message;
    expect(sent.media).toEqual({ id: oggTicket.mediaId, mime: 'audio/ogg', durationMs: 1_500 });
  });

  it('refuses a recording ticket on a plan without voice messages while photos stay allowed, and sends one uploaded before', async () => {
    const { a, b, id } = await pair();
    const before = await upload(a, id, m4a(4_000));
    try {
      await setPlanSwitch(h, 'chat_voice', { free: false });
      const orphans = jobs.jobs.filter((j) => j.name === 'media-orphan').length;
      const refused = await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 4_000, durationMs: 3_000 });
      expect(refused.statusCode).toBe(403);
      expect(problemExt('chat_media_not_allowed', refused.json())).toMatchObject({ kind: 'voice', reason: 'plan' });
      // A cold plan costs one statement, a cold conversation state one more.
      expect(statements(refused)).toBeLessThanOrEqual(2);
      expect(jobs.jobs.filter((j) => j.name === 'media-orphan').length).toBe(orphans);
      // The other person is on the same plan; the photo switch is still on for both.
      expect((await ticketFor(b, id, { kind: 'voice', mime: 'audio/mp4', bytes: 4_000, durationMs: 3_000 })).statusCode).toBe(403);
      const photo = await ticketFor(a, id, { kind: 'image', mime: 'image/jpeg', bytes: 5_000 });
      expect(photo.statusCode).toBe(201);
      expect(statements(photo)).toBe(0);
      // Asked for a conversation that is not theirs: 404 first, as ever.
      const stranger = await seedUser(h, { name: 'Dag' });
      seeded.push(stranger);
      expect((await ticketFor(stranger, id, { kind: 'voice', mime: 'audio/mp4', bytes: 4_000, durationMs: 3_000 })).statusCode).toBe(404);
      // The recording made while voice messages were allowed goes, and both members hear it.
      const sent = await send(a, id, { kind: 'voice', mediaId: before.mediaId });
      expect(sent.statusCode, sent.body).toBe(201);
      for (const user of [a, b]) expect((await link(user, id, before.mediaId)).statusCode).toBe(200);
    } finally {
      await setPlanSwitch(h, 'chat_voice', null);
    }
    expect((await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 4_000, durationMs: 3_000 })).statusCode).toBe(201);
  });

  it('refuses a taken-back recording at once and deletes it with the body', async () => {
    const { a, b, id } = await pair();
    const ticket = await upload(a, id, m4a(4_000));
    const sent = sentMessageSchema.parse((await send(a, id, { kind: 'voice', mediaId: ticket.mediaId })).json()).message;
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(200);
    expect((await send(a, id, { kind: 'unsend', refId: sent.id })).statusCode).toBe(201);
    // The link goes at once, for both.
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(404);
    expect((await link(a, id, ticket.mediaId)).statusCode).toBe(404);
    // Before the clear job, the history hands out no recording.
    await durable(id, 2);
    const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${id}/messages`, { token: b.token })).json());
    expect(page.items.find((m) => m.id === sent.id)?.media).toBeUndefined();
    // The clear job removes the body and the file; a retry deletes again and finds nothing more.
    const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'unsend-clear' && j.data['targetId'] === sent.id);
    expect(job).toBeDefined();
    expect(await unsendClearJob(fakeJob('unsend-clear', job!.data), pipeline.context)).toEqual({ outcome: 'cleared', recording: 'deleted' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    expect(await unsendClearJob(fakeJob('unsend-clear', job!.data), pipeline.context)).toEqual({ outcome: 'nothing', recording: 'deleted' });
    const stored = await row<{ flags: number; body: string | null }>(db, `SELECT flags, body FROM messages WHERE id = $1`, [sent.id]);
    expect(stored).toEqual({ flags: 8, body: null });
  });

  it('keeps a taken-back recording while a legal hold stands', async () => {
    const { a, id } = await pair();
    const ticket = await upload(a, id, m4a(4_000));
    const sent = sentMessageSchema.parse((await send(a, id, { kind: 'voice', mediaId: ticket.mediaId })).json()).message;
    expect((await send(a, id, { kind: 'unsend', refId: sent.id })).statusCode).toBe(201);
    await durable(id, 2);
    await h.db.sql.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [h.app.ids.nextId(), id]);
    const job = fakeJob('unsend-clear', { matchId: id, targetId: sent.id, senderId: a.id });
    await expect(unsendClearJob(job, pipeline.context)).rejects.toThrow();
    expect(job.delayedUntil).toBeGreaterThan(Date.now());
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([chatMediaKey(id, ticket.mediaId)]);
  });

  it('deletes a recording never sent, once the stream is durable past its window', async () => {
    const { a, id } = await pair();
    const kept = await upload(a, id, m4a(4_000));
    const lost = await upload(a, id, m4a(4_000));
    const sent = sentMessageSchema.parse((await send(a, id, { kind: 'voice', mediaId: kept.mediaId })).json()).message;
    await durable(id, 1);
    // The flush that made it durable writes the watermark after its ack: wait for that write, so it cannot land on the one set below.
    const watermarkKey = h.app.keys.streamWatermark('msg');
    await until(async () => BigInt((await h.redis.get(watermarkKey)) ?? '0') >= idFloor(idTime(sent.id).getTime() - 5_000));
    // A send whose mark was lost: the orphan check asks PostgreSQL before it deletes.
    const intentKey = chatMediaKeys(h.app.keys).intent(kept.mediaId);
    const intent = JSON.parse((await h.redis.get(intentKey))!) as Record<string, unknown>;
    expect(intent['s']).toBe(sent.id);
    const lostMark = { ...intent, t: Date.now() - 3 * 3_600_000 };
    delete (lostMark as { s?: string }).s;
    await h.redis.set(intentKey, JSON.stringify(lostMark), 'KEEPTTL');
    const lostKey = chatMediaKeys(h.app.keys).intent(lost.mediaId);
    const lostIntent = JSON.parse((await h.redis.get(lostKey))!) as Record<string, unknown>;
    await h.redis.set(lostKey, JSON.stringify({ ...lostIntent, t: Date.now() - 3 * 3_600_000 }), 'KEEPTTL');
    // The stream is not durable past the window yet: the job waits.
    const watermark = await h.redis.get(watermarkKey);
    await h.redis.set(watermarkKey, '1');
    const waiting = fakeJob('media-orphan', { matchId: id, mediaId: lost.mediaId });
    await expect(mediaOrphanJob(waiting, pipeline.context)).rejects.toThrow();
    expect(waiting.delayedUntil).toBeGreaterThan(Date.now());
    // Durable past the sent message, long after the faked uploads' windows.
    expect(watermark).not.toBeNull();
    await h.redis.set(watermarkKey, watermark!);
    expect(await mediaOrphanJob(fakeJob('media-orphan', { matchId: id, mediaId: kept.mediaId }), pipeline.context)).toEqual({ outcome: 'sent' });
    expect(await mediaOrphanJob(fakeJob('media-orphan', { matchId: id, mediaId: lost.mediaId }), pipeline.context)).toEqual({ outcome: 'deleted' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([chatMediaKey(id, kept.mediaId)]);
    expect(await h.redis.get(lostKey)).toBeNull();
  });

  it('purges a conversation’s recordings with its messages, after an unmatch and with an account', async () => {
    const { a, b, id } = await pair();
    const ticket = await upload(a, id, m4a(4_000));
    expect((await send(a, id, { kind: 'voice', mediaId: ticket.mediaId })).statusCode).toBe(201);
    const unsent = await upload(b, id, m4a(4_000));
    await durable(id, 1);
    expect((await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: b.token })).statusCode).toBe(204);
    // The ended conversation's links go at once.
    expect((await link(a, id, ticket.mediaId)).statusCode).toBe(404);
    const result = await unmatchPurgeJob(fakeJob('unmatch-purge', { matchId: id }), pipeline.context);
    expect(result).toEqual({ outcome: 'purged', objects: 2 });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    expect(unsent.mediaId).toBeDefined();

    // An account purge queues one job per conversation; each deletes that conversation's files.
    const other = await pair();
    await upload(other.a, other.id, m4a(4_000));
    await upload(other.a, other.id, m4a(4_000));
    expect(await mediaPurgeJob(fakeJob('media-purge', { matchId: other.id }), pipeline.context)).toEqual({ outcome: 'purged', objects: 2 });
    expect(storage.keys('uploads', `m/${other.id}/`)).toEqual([]);
  });
});
