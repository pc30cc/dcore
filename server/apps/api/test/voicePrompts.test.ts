import { ownProfileSchema, voicePromptTicketSchema, type VoicePromptTicket } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, bumpVersion, voicePromptJobIds, voicePromptKey, voicePromptUploadKey, type MediaStore } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCard } from '../src/services/cards.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Voice prompts end to end: the upload ticket (held to its type, size and
 * length, its sweep queued), the profile edit that checks the stored file
 * and copies it for the profile, the owner's link to it, a prompt moved,
 * replaced and removed (the old recording's sweep queued), and the edits
 * refused (a voice prompt in text, a text prompt with a recording, a
 * recording never uploaded, uploaded by someone else, or not a recording).
 */

/** An MPEG-4 file's first box, `ftyp`, then audio-looking bytes. */
function m4a(size: number): Buffer {
  const head = Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  return Buffer.concat([head, Buffer.alloc(size - head.length, 9)]);
}

describe.skipIf(!hasInfrastructure)('voice prompts (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  let jobs: MemoryJobProducer;
  let storage: FakeObjectStorage;
  let text: number;
  let voice: number;
  let other: number;
  const seeded: SeededUser[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    jobs = new MemoryJobProducer();
    storage = new FakeObjectStorage();
    const media: MediaStore = {
      storage,
      privateBucket: 'uploads',
      mediaBucket: 'media',
      urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'voice-prompts-cdn-signing-key-0123456', scheme: 'hmac' }),
    };
    h = await startHarness(db, {}, { media, jobs });
    text = (await row<{ id: number }>(db, `INSERT INTO prompt_defs (kind, i18n) VALUES (1, '{"en": "A good day"}') RETURNING id`)).id;
    voice = (await row<{ id: number }>(db, `INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "In my voice"}') RETURNING id`)).id;
    other = (await row<{ id: number }>(db, `INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "My laugh"}') RETURNING id`)).id;
    // The catalogue is read again with the new prompts.
    await setAppConfig(h, 'deck.pass_return_days', 30);
  }, 90_000);

  afterAll(async () => {
    for (const user of seeded) for (const body of h?.bodies ?? []) expect(body.includes(`"${user.id}"`), `raw id ${user.id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  async function person(name: string): Promise<SeededUser> {
    const user = await seedUser(h, { name });
    seeded.push(user);
    await call(h, '/v1/me', { token: user.token });
    return user;
  }

  function ticketFor(user: SeededUser, body: Record<string, unknown>) {
    return call(h, '/v1/me/prompts/voice', { method: 'POST', token: user.token, body });
  }

  async function upload(user: SeededUser, file: Buffer, durationMs = 7_420): Promise<VoicePromptTicket> {
    const res = await ticketFor(user, { mime: 'audio/mp4', bytes: file.length, durationMs });
    expect(res.statusCode, res.body).toBe(201);
    const ticket = voicePromptTicketSchema.parse(res.json());
    storage.upload(ticket.upload.url, file, 'audio/mp4');
    return ticket;
  }

  function edit(user: SeededUser, prompts: Record<string, unknown>[]) {
    return call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body: { prompts } });
  }

  const stored = async (bucket: string, key: string) => (await storage.getObject(bucket, key)) !== null;
  const pointerOf = (body: unknown) => (body as { errors?: { pointer: string; code: string }[] }).errors?.[0];

  it('hands out an upload held to its type, size and length, and queues its sweep', async () => {
    const user = await person('Ava');
    const res = await ticketFor(user, { mime: 'audio/mp4', bytes: 48_000, durationMs: 7_420 });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(0);
    const ticket = voicePromptTicketSchema.strict().parse(res.json());
    expect(ticket.upload.method).toBe('PUT');
    expect(ticket.upload.url).toContain(voicePromptUploadKey(user.publicUid, ticket.mediaId));
    const sweep = jobs.jobs.find((job) => job.id === voicePromptJobIds.upload(ticket.mediaId));
    expect(sweep).toMatchObject({ queue: 'photo', name: 'voice-prompt-sweep', data: { userId: user.id, mediaId: ticket.mediaId } });
    expect(sweep?.options.delayMs).toBeGreaterThanOrEqual(100 * 60_000);

    for (const body of [
      { mime: 'audio/mp4', bytes: 48_000, durationMs: 30_001 },
      { mime: 'audio/mp4', bytes: 48_000, durationMs: 999 },
      { mime: 'audio/mp4', bytes: 640_001, durationMs: 7_000 },
      { mime: 'audio/wav', bytes: 48_000, durationMs: 7_000 },
    ]) {
      expect((await ticketFor(user, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it('sets a checked copy on the profile, waiting for a moderator, with a link for its owner', async () => {
    const user = await person('Ben');
    const file = m4a(4_096);
    const ticket = await upload(user, file);
    const res = await edit(user, [{ position: 0, promptId: voice, audio: { mediaId: ticket.mediaId } }]);
    expect(res.statusCode, res.body).toBe(200);
    const profile = ownProfileSchema.strict().parse(res.json());
    expect(profile.prompts).toEqual([
      { position: 0, promptId: voice, audioMs: 7_420, audioUrl: expect.stringContaining('https://cdn.test.invalid/') as string, status: 'checking' },
    ]);
    expect(profile.prompts[0]?.audioUrl).toContain(voicePromptKey(user.publicUid, ticket.mediaId));
    // The copy for the profile, cached for good; the upload is gone.
    const copy = await storage.headObject('media', voicePromptKey(user.publicUid, ticket.mediaId));
    expect(copy).toMatchObject({ size: file.length, contentType: 'audio/mp4' });
    expect(await stored('uploads', voicePromptUploadKey(user.publicUid, ticket.mediaId))).toBe(false);
    const stored0 = await row<{ answer: string | null; audio_id: string; audio_mt: number; audio_ms: number; status: number }>(
      db,
      `SELECT answer, audio_id::text, audio_mt, audio_ms, status FROM profile_prompts WHERE user_id = $1`,
      [user.id],
    );
    expect(stored0).toEqual({ answer: null, audio_id: ticket.mediaId, audio_mt: 1, audio_ms: 7_420, status: 1 });

    // The same edit again changes nothing (no copy, no sweep).
    const before = jobs.jobs.length;
    const again = await edit(user, [{ position: 0, promptId: voice, audio: { mediaId: ticket.mediaId } }]);
    expect(again.statusCode).toBe(200);
    expect(jobs.jobs.length).toBe(before);

    // GET /v1/me carries the same link.
    const me = await call(h, '/v1/me', { token: user.token });
    expect(JSON.stringify(me.json())).toContain(voicePromptKey(user.publicUid, ticket.mediaId));
  });

  it('keeps a moved recording and its state, and sweeps one replaced or removed', async () => {
    const user = await person('Cy');
    const first = await upload(user, m4a(2_048), 5_000);
    expect((await edit(user, [{ position: 0, promptId: voice, audio: { mediaId: first.mediaId } }])).statusCode).toBe(200);
    // A moderator approves it (the decision moves the account's version).
    await db.sql.query(`UPDATE profile_prompts SET status = 2 WHERE user_id = $1`, [user.id]);
    await bumpVersion(h.redis, h.app.keys.meVersion(user.id));

    // Moved to another position: the same recording, still approved, nothing swept.
    const moved = await edit(user, [
      { position: 0, promptId: voice, answer: null },
      { position: 2, promptId: voice, audio: { mediaId: first.mediaId } },
    ]);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(ownProfileSchema.parse(moved.json()).prompts).toEqual([expect.objectContaining({ position: 2, promptId: voice, audioMs: 5_000, status: 'approved' })]);
    expect(jobs.jobs.some((job) => job.id === voicePromptJobIds.dropped(first.mediaId))).toBe(false);

    // Replaced: the new one waits for a moderator, the old one is swept.
    const second = await upload(user, m4a(3_000), 6_000);
    const replaced = await edit(user, [{ position: 2, promptId: voice, audio: { mediaId: second.mediaId } }]);
    expect(replaced.statusCode, replaced.body).toBe(200);
    expect(ownProfileSchema.parse(replaced.json()).prompts).toEqual([expect.objectContaining({ position: 2, audioMs: 6_000, status: 'checking' })]);
    expect(jobs.jobs.find((job) => job.id === voicePromptJobIds.dropped(first.mediaId))).toMatchObject({
      queue: 'photo',
      name: 'voice-prompt-sweep',
      data: { userId: user.id, mediaId: first.mediaId },
    });

    // Removed: no prompt left, its recording swept.
    const removed = await edit(user, [{ position: 2, promptId: voice, answer: null }]);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(ownProfileSchema.parse(removed.json()).prompts).toEqual([]);
    expect(jobs.jobs.some((job) => job.id === voicePromptJobIds.dropped(second.mediaId))).toBe(true);
  });

  it('refuses a voice prompt in text, a text prompt with a recording, and both at once', async () => {
    const user = await person('Di');
    const ticket = await upload(user, m4a(1_024));
    const spoken = await edit(user, [{ position: 0, promptId: voice, answer: 'Words' }]);
    expect(spoken.statusCode).toBe(422);
    expect(pointerOf(spoken.json())).toMatchObject({ pointer: '/prompts/0/audio' });
    const written = await edit(user, [{ position: 0, promptId: text, audio: { mediaId: ticket.mediaId } }]);
    expect(written.statusCode).toBe(422);
    expect(pointerOf(written.json())).toMatchObject({ pointer: '/prompts/0/answer' });
    expect((await edit(user, [{ position: 0, promptId: voice, answer: 'Words', audio: { mediaId: ticket.mediaId } }])).statusCode).toBe(400);
    expect((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM profile_prompts WHERE user_id = $1`, [user.id])).n).toBe('0');
  });

  it('shows an approved recording on a card with its signed link, and leaves it off without a CDN', () => {
    const card = {
      v: 2,
      name: 'Sam',
      gender: 1,
      verified: false,
      photos: [],
      prompts: [{ p: text, a: 'Night trains' }, { p: voice, ms: 7_420, m: '555' }],
      fields: [],
    };
    const deps = { publicIds: h.app.publicIds, cities: h.app.cities, media: h.app.media };
    const owner = h.app.publicIds.user.encode('123');
    const shown = renderCard(deps, '123', card, {}, 'en');
    expect(shown.prompts).toEqual([
      { promptId: text, answer: 'Night trains' },
      { promptId: voice, audioMs: 7_420, audioUrl: expect.stringContaining(`https://cdn.test.invalid/${voicePromptKey(owner, '555')}?`) as string },
    ]);
    expect(renderCard({ ...deps, media: null }, '123', card, {}, 'en').prompts).toEqual([{ promptId: text, answer: 'Night trains' }]);
  });

  it('refuses a recording never uploaded, uploaded by someone else, or not a recording', async () => {
    const user = await person('Eli');
    const stranger = await person('Fay');

    const pending = voicePromptTicketSchema.parse((await ticketFor(user, { mime: 'audio/mp4', bytes: 2_048, durationMs: 3_000 })).json());
    const missing = await edit(user, [{ position: 0, promptId: voice, audio: { mediaId: pending.mediaId } }]);
    expect(missing.statusCode).toBe(422);
    expect(pointerOf(missing.json())).toMatchObject({ pointer: '/prompts/0/audio/mediaId', code: 'upload_missing' });

    const theirs = await upload(stranger, m4a(2_048));
    const borrowed = await edit(user, [{ position: 0, promptId: voice, audio: { mediaId: theirs.mediaId } }]);
    expect(borrowed.statusCode).toBe(422);
    expect(pointerOf(borrowed.json())).toMatchObject({ code: 'upload_missing' });

    const fake = await upload(user, Buffer.alloc(2_048, 7));
    const refused = await edit(user, [{ position: 1, promptId: other, audio: { mediaId: fake.mediaId } }]);
    expect(refused.statusCode).toBe(415);
    expect(await stored('uploads', voicePromptUploadKey(user.publicUid, fake.mediaId))).toBe(false);
    expect(await stored('media', voicePromptKey(user.publicUid, fake.mediaId))).toBe(false);
    expect((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM profile_prompts WHERE user_id = $1`, [user.id])).n).toBe('0');
  });
});
