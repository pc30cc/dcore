import { configSchema, meSchema, openedProfileCardSchema, profileVideoCompletedSchema, profileVideoTicketSchema, type ProfileVideoTicket } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, bumpVersion, profileVideoJobIds, profileVideoKey, profileVideoPosterKey, profileVideoUploadKey, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JobsUnavailableError, MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The profile video end to end on the API: the upload ticket (held to the
 * switch, its type, size and length, its sweep queued, no statement), the
 * completion (the stored file checked; 415 for one that is not an MP4, 422
 * for one not there yet; the process job queued with the switch's length at
 * that time; a repeat answers the row), a replacement (the old row deleted
 * and its files' sweep queued in the same transaction, which a sweep that
 * cannot be queued rolls back), the delete (also while off), the own view,
 * the card (approved only, hidden while off without a row touched, built
 * again when the version moves) and `/v1/config`.
 */

/** An MP4's first box, `ftyp`, then video-looking bytes. */
function mp4(size: number): Buffer {
  const head = Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  return Buffer.concat([head, Buffer.alloc(size - head.length, 7)]);
}

const ON = { enabled: true, maxSeconds: 15 };
const BLURHASH = 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH';

describe.skipIf(!hasInfrastructure)('the profile video (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  let jobs: MemoryJobProducer;
  let storage: FakeObjectStorage;
  const seeded: SeededUser[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    jobs = new MemoryJobProducer();
    storage = new FakeObjectStorage();
    const media: MediaStore = {
      storage,
      privateBucket: 'uploads',
      mediaBucket: 'media',
      urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'profile-video-cdn-signing-key-0123456', scheme: 'hmac' }),
    };
    h = await startHarness(db, {}, { media, jobs });
    await setAppConfig(h, 'profile.video', ON);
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

  const ticketFor = (user: SeededUser, body: Record<string, unknown>) => call(h, '/v1/me/video', { method: 'POST', token: user.token, body });
  const complete = (user: SeededUser, videoId: string) => call(h, `/v1/me/video/${videoId}/complete`, { method: 'POST', token: user.token });
  const remove = (user: SeededUser) => call(h, '/v1/me/video', { method: 'DELETE', token: user.token });
  const stored = async (bucket: string, key: string) => (await storage.getObject(bucket, key)) !== null;
  const codeOf = (res: LightMyRequestResponse) => res.json<{ code?: string }>().code;

  async function ticket(user: SeededUser, bytes = 4_096, durationMs = 9_960): Promise<ProfileVideoTicket> {
    const res = await ticketFor(user, { mime: 'video/mp4', bytes, durationMs });
    expect(res.statusCode, res.body).toBe(201);
    return profileVideoTicketSchema.parse(res.json());
  }

  async function uploaded(user: SeededUser, file: Buffer = mp4(4_096)): Promise<ProfileVideoTicket> {
    const t = await ticket(user, file.length);
    storage.upload(t.upload.url, file, 'video/mp4');
    return t;
  }

  async function me(user: SeededUser) {
    const res = await call(h, '/v1/me', { token: user.token });
    expect(res.statusCode, res.body).toBe(200);
    const profile = meSchema.parse(res.json()).profile;
    if (!profile) throw new Error('no profile');
    return profile;
  }

  async function open(viewer: SeededUser, target: SeededUser) {
    expect((await call(h, '/v1/me', { token: viewer.token })).statusCode).toBe(200);
    const res = await call(h, `/v1/profiles/${target.publicUid}`, { token: viewer.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(1);
    return openedProfileCardSchema.parse(res.json());
  }

  /** A video as the worker leaves it (by SQL), the own view's cache moved on. */
  async function finished(user: SeededUser, videoId: string, status: 2 | 3) {
    await db.sql.query(`UPDATE profile_videos SET status = $3, duration_ms = 9960, w = 720, h = 1280, bytes = 812345, blurhash = $4 WHERE id = $1 AND user_id = $2`, [
      videoId,
      user.id,
      status,
      BLURHASH,
    ]);
    await bumpVersion(h.redis, h.app.keys.meVersion(user.id));
  }

  it('refuses tickets while off, with /v1/config saying so, and hands one out once on, held to its bounds, without a statement', async () => {
    const user = await person('Ava');
    await setAppConfig(h, 'profile.video', { enabled: false, maxSeconds: 15 });
    try {
      const config = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json());
      expect(config.profileVideo).toEqual({ enabled: false, maxSeconds: 15 });
      const off = await ticketFor(user, { mime: 'video/mp4', bytes: 4_096, durationMs: 9_960 });
      expect(off.statusCode).toBe(403);
      expect(codeOf(off)).toBe('profile_video_off');
    } finally {
      await setAppConfig(h, 'profile.video', ON);
    }
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).profileVideo).toEqual(ON);

    const res = await ticketFor(user, { mime: 'video/mp4', bytes: 8_421_337, durationMs: 16_000 });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(0);
    const t = profileVideoTicketSchema.strict().parse(res.json());
    expect(t.upload.method).toBe('PUT');
    expect(t.upload.url).toContain(profileVideoUploadKey(user.publicUid, t.videoId));
    expect(t.upload.headers['Content-Type']).toBe('video/mp4');
    const sweep = jobs.jobs.find((job) => job.id === profileVideoJobIds.sweep(t.videoId, 'upload'));
    expect(sweep).toMatchObject({ queue: 'video', name: 'video-sweep', data: { userId: user.id, videoId: t.videoId, reason: 'upload' } });
    // A quarter of an hour after the two-hour intent is gone.
    expect(sweep?.options.delayMs).toBe(2 * 3_600_000 + 15 * 60_000);

    for (const body of [
      { mime: 'video/quicktime', bytes: 4_096, durationMs: 9_960 },
      { mime: 'video/mp4', bytes: 0, durationMs: 9_960 },
      { mime: 'video/mp4', bytes: 26_214_401, durationMs: 9_960 },
      { mime: 'video/mp4', bytes: 4_096, durationMs: 999 },
      { mime: 'video/mp4', bytes: 4_096, durationMs: 31_001 },
    ]) {
      const refused = await ticketFor(user, body);
      expect(refused.statusCode, JSON.stringify(body)).toBe(400);
      expect(codeOf(refused)).toBe('validation_failed');
    }
    // Within the longest switch but past this one's: refused on its length.
    const long = await ticketFor(user, { mime: 'video/mp4', bytes: 4_096, durationMs: 16_001 });
    expect(long.statusCode).toBe(400);
    expect(long.json<{ errors: { pointer: string }[] }>().errors[0]?.pointer).toBe('/durationMs');
  });

  it('allows ten tickets a day', async () => {
    const user = await person('Bo');
    for (let i = 0; i < 10; i += 1) expect((await ticketFor(user, { mime: 'video/mp4', bytes: 4_096, durationMs: 9_960 })).statusCode).toBe(201);
    expect((await ticketFor(user, { mime: 'video/mp4', bytes: 4_096, durationMs: 9_960 })).statusCode).toBe(429);
  });

  it('completes a stored MP4 once: the row processing, its job queued; a repeat answers the row; other files refused', async () => {
    const user = await person('Cy');
    const stranger = await person('Dee');

    expect((await complete(user, '1287390234923410999')).statusCode).toBe(404);
    const theirs = await uploaded(stranger);
    expect((await complete(user, theirs.videoId)).statusCode).toBe(404);

    const pending = await ticket(user);
    const missing = await complete(user, pending.videoId);
    expect(missing.statusCode).toBe(422);
    expect(codeOf(missing)).toBe('upload_missing');
    // Part of it only.
    await storage.putObject('uploads', profileVideoUploadKey(user.publicUid, pending.videoId), mp4(1_024), { contentType: 'video/mp4' });
    expect(codeOf(await complete(user, pending.videoId))).toBe('upload_missing');

    // A text file sent as a video: refused and deleted.
    const text = await ticket(user, 2_048);
    storage.upload(text.upload.url, Buffer.alloc(2_048, 0x41), 'video/mp4');
    const refused = await complete(user, text.videoId);
    expect(refused.statusCode).toBe(415);
    expect(await stored('uploads', profileVideoUploadKey(user.publicUid, text.videoId))).toBe(false);
    expect((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM profile_videos WHERE user_id = $1`, [user.id])).n).toBe('0');

    const t = await uploaded(user);
    const done = await complete(user, t.videoId);
    expect(done.statusCode, done.body).toBe(202);
    expect(statements(done)).toBeLessThanOrEqual(2);
    expect(profileVideoCompletedSchema.strict().parse(done.json())).toEqual({ video: { id: t.videoId, status: 'processing' } });
    expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.process(t.videoId))).toMatchObject({
      queue: 'video',
      name: 'process',
      data: { videoId: t.videoId, userId: user.id, maxSeconds: 15 },
      options: { attempts: 3 },
    });
    expect(await row<{ status: number }>(db, `SELECT status FROM profile_videos WHERE id = $1`, [t.videoId])).toEqual({ status: 1 });

    const before = jobs.jobs.length;
    const again = await complete(user, t.videoId);
    expect(again.statusCode).toBe(202);
    expect(statements(again)).toBe(1);
    expect(again.json()).toEqual(done.json());
    expect(jobs.jobs.length).toBe(before);
    expect((await me(user)).video).toEqual({ id: t.videoId, status: 'processing' });

    // Switched off, a completion is refused (the row stays).
    await setAppConfig(h, 'profile.video', { enabled: false, maxSeconds: 15 });
    try {
      expect((await complete(user, t.videoId)).statusCode).toBe(403);
    } finally {
      await setAppConfig(h, 'profile.video', ON);
    }

    // The length is the switch's when the upload is completed, not when its ticket was handed out.
    const shorter = await uploaded(user);
    await setAppConfig(h, 'profile.video', { enabled: true, maxSeconds: 8 });
    try {
      expect((await complete(user, shorter.videoId)).statusCode).toBe(202);
    } finally {
      await setAppConfig(h, 'profile.video', ON);
    }
    expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.process(shorter.videoId))?.data).toEqual({ videoId: shorter.videoId, userId: user.id, maxSeconds: 8 });
  });

  it('replaces the video: the old row goes and its files\' sweep is queued', async () => {
    const user = await person('Eve');
    const first = await uploaded(user);
    expect((await complete(user, first.videoId)).statusCode).toBe(202);
    await finished(user, first.videoId, 3);
    expect((await me(user)).video).toMatchObject({ id: first.videoId, status: 'approved' });

    const second = await uploaded(user);
    const res = await complete(user, second.videoId);
    expect(res.statusCode, res.body).toBe(202);
    expect(statements(res)).toBe(2);
    expect((await row<{ ids: string[] }>(db, `SELECT array_agg(id::text) AS ids FROM profile_videos WHERE user_id = $1`, [user.id])).ids).toEqual([second.videoId]);
    expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.sweep(first.videoId, 'replaced'))).toMatchObject({
      queue: 'video',
      name: 'video-sweep',
      data: { userId: user.id, videoId: first.videoId, reason: 'replaced' },
      options: { delayMs: 10_000, attempts: 10 },
    });
    expect((await me(user)).video).toEqual({ id: second.videoId, status: 'processing' });
    // The replaced video's completion no longer answers.
    expect((await complete(user, first.videoId)).statusCode).toBe(404);

    // The sweep is queued in the replacement's transaction: when it cannot be, the replacement is rolled back.
    const third = await uploaded(user);
    const add = jobs.add.bind(jobs);
    jobs.add = async (queue, name, id, data, options) => {
      if (name === 'video-sweep') throw new JobsUnavailableError(new Error('valkey down'));
      return add(queue, name, id, data, options);
    };
    try {
      const refused = await complete(user, third.videoId);
      expect(refused.statusCode).toBe(503);
      expect(codeOf(refused)).toBe('service_unavailable');
    } finally {
      jobs.add = add;
    }
    expect((await row<{ ids: string[] }>(db, `SELECT array_agg(id::text) AS ids FROM profile_videos WHERE user_id = $1`, [user.id])).ids).toEqual([second.videoId]);
    expect(jobs.jobs.some((job) => job.id === profileVideoJobIds.sweep(second.videoId, 'replaced'))).toBe(false);
    // Sent again once jobs are back, it goes through.
    expect((await complete(user, third.videoId)).statusCode).toBe(202);
    expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.sweep(second.videoId, 'replaced'))?.data).toEqual({ userId: user.id, videoId: second.videoId, reason: 'replaced' });
  });

  it('deletes the video in one statement, also while off, and queues its sweep', async () => {
    const user = await person('Fia');
    const t = await uploaded(user);
    expect((await complete(user, t.videoId)).statusCode).toBe(202);
    await setAppConfig(h, 'profile.video', { enabled: false, maxSeconds: 15 });
    try {
      const res = await remove(user);
      expect(res.statusCode).toBe(204);
      expect(statements(res)).toBe(1);
      expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.sweep(t.videoId, 'deleted'))).toMatchObject({
        queue: 'video',
        name: 'video-sweep',
        data: { userId: user.id, videoId: t.videoId, reason: 'deleted' },
      });
      expect((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM profile_videos WHERE user_id = $1`, [user.id])).n).toBe('0');
      expect((await me(user)).video).toBeUndefined();
      const none = await remove(user);
      expect(none.statusCode).toBe(204);
      expect(statements(none)).toBe(1);
    } finally {
      await setAppConfig(h, 'profile.video', ON);
    }
  });

  it('shows an approved video on the card and the own view, hides it while off without touching the row, and follows the version', async () => {
    const [viewer, target] = [await person('Gus'), await person('Hana')];
    const t = await uploaded(target);
    expect((await complete(target, t.videoId)).statusCode).toBe(202);
    expect((await open(viewer, target)).video).toBeUndefined();

    await finished(target, t.videoId, 2);
    expect((await open(viewer, target)).video).toBeUndefined();
    const waiting = (await me(target)).video;
    expect(waiting).toEqual({
      id: t.videoId,
      status: 'review',
      durationMs: 9_960,
      w: 720,
      h: 1280,
      blurhash: BLURHASH,
      posterUrl: expect.stringContaining(`https://cdn.test.invalid/${profileVideoPosterKey(target.publicUid, t.videoId)}?`) as string,
      url: expect.stringContaining(`https://cdn.test.invalid/${profileVideoKey(target.publicUid, t.videoId)}?`) as string,
    });

    const version = async () => (await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [target.id])).version;
    const before = await version();
    await finished(target, t.videoId, 3);
    expect(await version()).toBeGreaterThan(before);
    const card = await open(viewer, target);
    expect(card.video).toEqual({
      url: expect.stringContaining(`https://cdn.test.invalid/${profileVideoKey(target.publicUid, t.videoId)}?`) as string,
      posterUrl: expect.stringContaining(`https://cdn.test.invalid/${profileVideoPosterKey(target.publicUid, t.videoId)}?`) as string,
      w: 720,
      h: 1280,
      durationMs: 9_960,
      blurhash: BLURHASH,
    });
    // Never one of the photos.
    expect(card.photos.some((p) => p.url.includes('/pv/'))).toBe(false);
    expect((await me(target)).video).toMatchObject({ status: 'approved' });

    await setAppConfig(h, 'profile.video', { enabled: false, maxSeconds: 15 });
    try {
      expect((await open(viewer, target)).video).toBeUndefined();
      expect(await row<{ status: number }>(db, `SELECT status FROM profile_videos WHERE id = $1`, [t.videoId])).toEqual({ status: 3 });
    } finally {
      await setAppConfig(h, 'profile.video', ON);
    }
    expect((await open(viewer, target)).video).toMatchObject({ durationMs: 9_960 });

    // Rejected later (a report): the card is built again under the new version, without it.
    await db.sql.query(`UPDATE profile_videos SET status = 4, reject_reason = 2 WHERE id = $1`, [t.videoId]);
    expect((await open(viewer, target)).video).toBeUndefined();
  });
});
