import { randomUUID } from 'node:crypto';
import { chatMediaLinkSchema, chatMediaTicketSchema, messagesPageSchema, sentMessageSchema, type ChatMediaTicket } from '@app/shared';
import { chatMediaKey, chatMediaKeys, FakeObjectStorage, FakeRealtimePublisher, type MediaStore } from '@app/shared/server';
import { mediaOrphanJob, unsendClearJob } from '@app/worker';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatImagePreparer, prepareChatImage } from '../src/services/chatImages.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, seedUser, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { dropCachedPlan, eventsOf, fakeJob, matchOf, openChatMedia, planReadsDuring, setPlanSwitch, startChatPipeline, type ChatPipeline, until } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Photo messages end to end: the upload ticket, the send held to it and
 * re-encoding it (upright, fitted, no metadata, a placeholder), the members'
 * link to the copy, the take-back and the jobs that delete it, and the
 * plan's `chat_photos` switch on the ticket.
 */

/** A camera-like JPEG: sideways (EXIF orientation 6) and carrying EXIF of its own. */
function cameraJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } })
    .jpeg({ quality: 80 })
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Copyright: 'Ava camera', Artist: 'Ava' } })
    .toBuffer();
}

describe('chat photos: preparing', () => {
  it('turns a photo upright, fits it, drops its metadata and gives a placeholder', async () => {
    const input = await cameraJpeg(2400, 1200);
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const prepared = await prepareChatImage(input);
    // Sideways 2400×1200 is 1200×2400 upright, fitted to 1600 on its long side.
    expect({ mime: prepared.mime, width: prepared.width, height: prepared.height }).toEqual({ mime: 'image/webp', width: 800, height: 1600 });
    expect(prepared.blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{6,64}$/);
    const out = await sharp(prepared.body).metadata();
    expect({ format: out.format, width: out.width, height: out.height }).toEqual({ format: 'webp', width: 800, height: 1600 });
    expect(out.exif).toBeUndefined();
    expect(out.icc).toBeUndefined();
    expect(out.orientation).toBeUndefined();
    expect(prepared.body.includes(Buffer.from('Ava camera'))).toBe(false);
  });

  it('keeps a small photo at its size and refuses what is not one', async () => {
    const small = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#336699' } }).webp().toBuffer();
    expect(await prepareChatImage(small)).toMatchObject({ width: 640, height: 480 });
    const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#336699' } }).png().toBuffer();
    await expect(prepareChatImage(png)).rejects.toMatchObject({ reason: 'format' });
    const strip = await sharp({ create: { width: 640, height: 8, channels: 3, background: '#336699' } }).jpeg().toBuffer();
    await expect(prepareChatImage(strip)).rejects.toMatchObject({ reason: 'too_small' });
    // JPEG's first bytes and nothing a decoder can read.
    await expect(prepareChatImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2_000, 7)]))).rejects.toMatchObject({ reason: 'decode' });
  });

  it('prepares a few at a time and turns away what waited too long', async () => {
    const input = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#aa3300' } }).jpeg().toBuffer();
    const one = new ChatImagePreparer(1, 0);
    const [first, second] = await Promise.all([one.prepare(input), one.prepare(input)]);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    // Once it is free again, the next one goes.
    expect(await one.prepare(input)).not.toBeNull();
    const patient = new ChatImagePreparer(1, 30_000);
    const both = await Promise.all([patient.prepare(input), patient.prepare(input)]);
    expect(both.every((p) => p !== null)).toBe(true);
  });
});

describe.skipIf(!hasInfrastructure)('photo messages (PostgreSQL, Valkey)', () => {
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

  async function upload(user: SeededUser, conversationId: string, file: Buffer, mime = 'image/jpeg'): Promise<ChatMediaTicket> {
    const res = await ticketFor(user, conversationId, { kind: 'image', mime, bytes: file.length });
    expect(res.statusCode).toBe(201);
    const ticket = chatMediaTicketSchema.parse(res.json());
    storage.upload(ticket.upload.url, file, mime);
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

  it('sends a photo as the copy the server wrote, and links it for both members', async () => {
    const { a, b, id } = await pair();
    const file = await cameraJpeg(2400, 1200);
    const res = await ticketFor(a, id, { kind: 'image', mime: 'image/jpeg', bytes: file.length });
    expect(res.statusCode).toBe(201);
    expect(statements(res)).toBeLessThanOrEqual(1);
    const ticket = chatMediaTicketSchema.parse(res.json());
    expect(ticket.upload.headers).toMatchObject({ 'Content-Type': 'image/jpeg', 'Content-Length': String(file.length) });
    expect(jobs.jobs.some((j) => j.queue === 'chat' && j.name === 'media-orphan' && j.data['mediaId'] === ticket.mediaId)).toBe(true);

    const early = await send(a, id, { kind: 'image', mediaId: ticket.mediaId });
    expect(early.statusCode).toBe(422);
    expect(json(early)['code']).toBe('upload_missing');

    storage.upload(ticket.upload.url, file, 'image/jpeg');
    const sentRes = await send(a, id, { kind: 'image', mediaId: ticket.mediaId });
    expect(sentRes.statusCode).toBe(201);
    expect(statements(sentRes)).toBeLessThanOrEqual(1);
    const sent = sentMessageSchema.parse(sentRes.json()).message;
    expect(sent.kind).toBe('image');
    expect(sent.media).toMatchObject({ id: ticket.mediaId, mime: 'image/webp', w: 800, h: 1600 });
    expect(sent.media?.blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{6,64}$/);
    expect(sent.refId).toBeUndefined();
    expect(sent.body).toBeUndefined();
    await until(() => eventsOf(realtime, h.app.publicIds.user.encode(b.id), 'message').some((e) => (e.d as { id: string }).id === sent.id));

    // The stored file is now the server's own copy: WebP, upright, fitted, without the camera's metadata.
    const key = chatMediaKey(id, ticket.mediaId);
    const stored = (await storage.getObject('uploads', key))!;
    const meta = await sharp(stored).metadata();
    expect({ format: meta.format, width: meta.width, height: meta.height, exif: meta.exif }).toEqual({ format: 'webp', width: 800, height: 1600, exif: undefined });
    expect((await storage.headObject('uploads', key))?.contentType).toBe('image/webp');
    // The intent notes the copy, so a retried send finds it.
    const intent = JSON.parse((await h.redis.get(chatMediaKeys(h.app.keys).intent(ticket.mediaId)))!) as Record<string, unknown>;
    expect(intent['p']).toEqual({ b: stored.length, w: 800, h: 1600, bh: sent.media!.blurhash });
    expect(intent['s']).toBe(sent.id);

    await durable(id, 1);
    const saved = await row<{ kind: number; ref: string; body: string }>(db, `SELECT kind, ref_id::text AS ref, body FROM messages WHERE id = $1`, [sent.id]);
    expect(saved).toEqual({ kind: 2, ref: ticket.mediaId, body: JSON.stringify({ v: 1, mt: 'image/webp', w: 800, h: 1600, bh: sent.media!.blurhash }) });
    const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${id}/messages`, { token: b.token })).json());
    expect(page.items.find((m) => m.id === sent.id)?.media).toEqual(sent.media);
    const list = await call(h, '/v1/conversations', { token: b.token });
    expect(JSON.stringify(list.json())).not.toContain('"bh"');

    for (const user of [a, b]) {
      const res = await link(user, id, ticket.mediaId);
      expect(res.statusCode).toBe(200);
      expect(statements(res)).toBe(0);
      expect(chatMediaLinkSchema.parse(res.json()).url).toContain(key);
    }
    expect((await send(a, id, { kind: 'image', mediaId: ticket.mediaId })).statusCode).toBe(409);
    expect(await mediaOrphanJob(fakeJob('media-orphan', { matchId: id, mediaId: ticket.mediaId }), pipeline.context)).toEqual({ outcome: 'sent' });
  });

  it('refuses what is not a usable photo of the type announced, and an upload of the other kind', async () => {
    const { a, id } = await pair();
    // Within the limits only.
    expect((await ticketFor(a, id, { kind: 'image', mime: 'image/png', bytes: 5_000 })).statusCode).toBe(400);
    expect((await ticketFor(a, id, { kind: 'image', mime: 'image/jpeg', bytes: 4_000_001 })).statusCode).toBe(400);
    expect((await ticketFor(a, id, { kind: 'image', mime: 'image/jpeg', bytes: 100 })).statusCode).toBe(400);
    expect((await send(a, id, { kind: 'image', mediaId: '1287390234923417850', body: 'x' })).statusCode).toBe(400);

    const refusedWith = async (file: Buffer, mime = 'image/jpeg') => {
      const ticket = await upload(a, id, file, mime);
      const res = await send(a, id, { kind: 'image', mediaId: ticket.mediaId });
      expect(storage.keys('uploads', chatMediaKey(id, ticket.mediaId))).toEqual([]);
      expect(await h.redis.get(chatMediaKeys(h.app.keys).intent(ticket.mediaId))).toBeNull();
      return res.statusCode;
    };
    // A PNG called a JPEG, a WebP called a JPEG, a strip of pixels, bytes that only start like a JPEG.
    const noisy = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#000000', noise: { type: 'gaussian', mean: 128, sigma: 40 } } });
    expect(await refusedWith(await noisy(64, 64).png().toBuffer())).toBe(415);
    expect(await refusedWith(await noisy(64, 64).webp().toBuffer())).toBe(415);
    expect(await refusedWith(await sharp({ create: { width: 640, height: 4, channels: 3, background: '#123456' } }).jpeg().toBuffer())).toBe(415);
    expect(await refusedWith(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2_000, 7)]))).toBe(415);

    // A recording's upload is not a photo, nor the other way round.
    const recording = Buffer.concat([Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70]), Buffer.alloc(992, 9)]);
    const voiceRes = await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: recording.length, durationMs: 2_000 });
    const voice = chatMediaTicketSchema.parse(voiceRes.json());
    storage.upload(voice.upload.url, recording, 'audio/mp4');
    const asPhoto = await send(a, id, { kind: 'image', mediaId: voice.mediaId });
    expect(asPhoto.statusCode).toBe(422);
    expect(json(asPhoto)['code']).toBe('field_invalid');
    const photo = await upload(a, id, await cameraJpeg(800, 600));
    expect((await send(a, id, { kind: 'voice', mediaId: photo.mediaId })).statusCode).toBe(422);
    // Both are still there to be sent as what they are.
    expect((await send(a, id, { kind: 'voice', mediaId: voice.mediaId })).statusCode).toBe(201);
    expect((await send(a, id, { kind: 'image', mediaId: photo.mediaId })).statusCode).toBe(201);
  });

  it('a retried send finds the copy it made and does not make it again', async () => {
    const { a, id } = await pair();
    const ticket = await upload(a, id, await cameraJpeg(1200, 900));
    const key = chatMediaKey(id, ticket.mediaId);
    // As after a send that wrote the copy and then failed: the copy noted, nothing sent.
    const first = await send(a, id, { kind: 'image', mediaId: ticket.mediaId });
    expect(first.statusCode).toBe(201);
    const intentKey = chatMediaKeys(h.app.keys).intent(ticket.mediaId);
    const intent = JSON.parse((await h.redis.get(intentKey))!) as Record<string, unknown>;
    delete intent['s'];
    await h.redis.set(intentKey, JSON.stringify(intent), 'KEEPTTL');
    const copy = (await storage.getObject('uploads', key))!;
    const again = await send(a, id, { kind: 'image', mediaId: ticket.mediaId });
    expect(again.statusCode).toBe(201);
    expect(sentMessageSchema.parse(again.json()).message.media).toEqual(sentMessageSchema.parse(first.json()).message.media);
    expect(Buffer.compare(Buffer.from((await storage.getObject('uploads', key))!), Buffer.from(copy))).toBe(0);
  });

  it('holds a photo ticket to the plan: no read while every plan allows photos, 403 on a plan without them, and a photo uploaded before still sends', async () => {
    const { a, b, id } = await pair();
    const asked = () => ticketFor(a, id, { kind: 'image', mime: 'image/jpeg', bytes: 5_000 });
    // Every plan allows photos: the ticket reads no plan, even a cold one (warm conversation state: no statement).
    expect((await asked()).statusCode).toBe(201);
    await dropCachedPlan(h, a.id);
    const open = await planReadsDuring(h, a.id, asked);
    expect(open.result.statusCode).toBe(201);
    expect(statements(open.result)).toBe(0);
    expect(open.planKeysRead).toBe(0);
    // Uploaded while photos were allowed.
    const before = await upload(a, id, await cameraJpeg(1200, 900));
    try {
      // Another plan turns photos off: the caller's own plan (free) is read, cold once (one statement), then from Valkey.
      await setPlanSwitch(h, 'chat_photos', { plus: false });
      const cold = await asked();
      expect(cold.statusCode).toBe(201);
      expect(statements(cold)).toBe(1);
      const warm = await planReadsDuring(h, a.id, asked);
      expect(warm.result.statusCode).toBe(201);
      expect(statements(warm.result)).toBe(0);
      expect(warm.planKeysRead).toBeGreaterThan(0);

      // The caller's plan turns photos off: refused before anything is written or presigned.
      await setPlanSwitch(h, 'chat_photos', { free: false });
      const orphans = jobs.jobs.filter((j) => j.name === 'media-orphan').length;
      const intents = (await h.redis.keys(`${h.prefix}cmd:*`)).length;
      const refused = await asked();
      expect(refused.statusCode).toBe(403);
      expect(problemExt('chat_media_not_allowed', refused.json())).toMatchObject({ kind: 'photo', reason: 'plan' });
      expect(statements(refused)).toBe(0);
      expect(jobs.jobs.filter((j) => j.name === 'media-orphan').length).toBe(orphans);
      expect((await h.redis.keys(`${h.prefix}cmd:*`)).length).toBe(intents);
      // A recording is another switch.
      expect((await ticketFor(a, id, { kind: 'voice', mime: 'audio/mp4', bytes: 2_000, durationMs: 2_000 })).statusCode).toBe(201);
      // Someone outside the conversation still learns nothing of it.
      const stranger = await seedUser(h, { name: 'Cem' });
      seeded.push(stranger);
      expect((await ticketFor(stranger, id, { kind: 'image', mime: 'image/jpeg', bytes: 5_000 })).statusCode).toBe(404);

      // The photo uploaded while allowed is sent: its upload was allowed when it was made.
      const sent = await send(a, id, { kind: 'image', mediaId: before.mediaId });
      expect(sent.statusCode, sent.body).toBe(201);
      expect(sentMessageSchema.parse(sent.json()).message.kind).toBe('image');
      // Seeing it is never limited.
      expect((await link(b, id, before.mediaId)).statusCode).toBe(200);
    } finally {
      await setPlanSwitch(h, 'chat_photos', null);
    }
    expect((await asked()).statusCode).toBe(201);
  });

  it('refuses a taken-back photo at once and deletes it with the body', async () => {
    const { a, b, id } = await pair();
    const ticket = await upload(a, id, await cameraJpeg(1200, 900));
    const sent = sentMessageSchema.parse((await send(a, id, { kind: 'image', mediaId: ticket.mediaId })).json()).message;
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(200);
    expect((await send(a, id, { kind: 'unsend', refId: sent.id })).statusCode).toBe(201);
    expect((await link(b, id, ticket.mediaId)).statusCode).toBe(404);
    await durable(id, 2);
    const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${id}/messages`, { token: b.token })).json());
    expect(page.items.find((m) => m.id === sent.id)?.media).toBeUndefined();
    const job = jobs.jobs.find((j) => j.queue === 'chat' && j.name === 'unsend-clear' && j.data['targetId'] === sent.id);
    expect(await unsendClearJob(fakeJob('unsend-clear', job!.data), pipeline.context)).toEqual({ outcome: 'cleared', recording: 'deleted' });
    expect(storage.keys('uploads', `m/${id}/`)).toEqual([]);
    expect(await row<{ flags: number; body: string | null }>(db, `SELECT flags, body FROM messages WHERE id = $1`, [sent.id])).toEqual({ flags: 8, body: null });
  });
});
