import { adminUserVideoBodySchema, adminVideoDecisionSchema, adminVideoQueueSchema, problemSchemaFor, realtimePayloads, userChannel, type RealtimeEnvelope } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, FakeRealtimePublisher, profileVideoJobIds, profileVideoKey, profileVideoPosterKey, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { seedVideo as seedOne } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The profile video queue and its decisions on PostgreSQL and Valkey: the
 * queue's order and paging (deleted accounts left out), each decision's
 * audit row in its transaction (a refused row changes nothing), the 409s
 * (another admin's decision, a video processing, a rejected one approved),
 * the sweep of a rejected video's files, the person's `profile` event with
 * the reason in their language, the person's page, and the statement counts.
 */

const ADMIN_IP = '93.184.216.34';
const USER_TARGET = 1;

describe.skipIf(!hasInfrastructure)('admin: profile videos', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'admin-videos-cdn-signing-key-0123456', scheme: 'hmac' }),
  };
  const tokens = new Map<string, string>();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs, realtime, media });
    for (const role of ['admin', 'moderator', 'support', 'analyst']) tokens.set(role, (await adminAs(h, role)).accessToken);
  }, 120_000);

  afterAll(async () => {
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    realtime.failWith = null;
    await refuseAudit(db);
  });

  async function person(name: string, options: { status?: number; locale?: string } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, ...(options.status ? { status: options.status } : {}) });
    rawIds.push(user.id);
    if (options.locale) await db.sql.query(`UPDATE users SET locale = $2 WHERE id = $1`, [user.id, options.locale]);
    return user;
  }

  const seedVideo = (userId: string, status: 1 | 2 | 3 | 4, options: { modFlags?: number; rejectReason?: number } = {}) => seedOne(h, userId, { status, ...options });

  async function send(url: string, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, { token: tokens.get(role)!, ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  const post = async (url: string, body: unknown = {}, role = 'moderator') => {
    const response = await admin(h, url, body, { token: tokens.get(role)!, method: 'POST', ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  };

  function events(user: SeededUser, type?: RealtimeEnvelope['t']): RealtimeEnvelope[] {
    return realtime.on(userChannel(user.publicUid)).filter((e) => type === undefined || e.t === type);
  }

  const videoRow = (id: string) => row<{ status: number; reject_reason: number | null; decided_by: number | null }>(db, `SELECT status, reject_reason, decided_by FROM profile_videos WHERE id = $1`, [id]);
  const conflictReason = (res: LightMyRequestResponse) => (problemSchemaFor('conflict').parse(res.json()) as Record<string, unknown>)['reason'];

  it('lists the videos waiting, oldest first, paged by id, with the person and links; deleted accounts left out', async () => {
    const a = await person('Queue A');
    await db.sql.query(`UPDATE users SET birth_date = (current_date - interval '30 years 2 days')::date, gender = 1, country = 'TR' WHERE id = $1`, [a.id]);
    const first = await seedVideo(a.id, 2, { modFlags: 1 | 8 });
    const gone = await person('Queue Deleted', { status: 7 });
    await seedVideo(gone.id, 2);
    const b = await person('Queue B');
    const second = await seedVideo(b.id, 2);
    const c = await person('Queue C');
    const third = await seedVideo(c.id, 2);
    await seedVideo((await person('Queue Approved')).id, 3);

    const page = await send('/v1/admin/moderation/videos?limit=2');
    expect(page.statusCode, page.body).toBe(200);
    expect(statements(page)).toBe(2);
    const body = adminVideoQueueSchema.parse(page.json());
    expect(body.items.map((v) => v.id)).toEqual([first, second]);
    // All of them, whatever the page holds: the queue says how many wait.
    expect(body.waiting).toBe(3);
    expect(body.items[0]).toMatchObject({
      modFlags: ['nudity', 'possible_minor'],
      durationMs: 12_480,
      width: 720,
      height: 1280,
      user: { id: a.publicUid, name: 'Queue A', age: 30, gender: 'woman', country: 'TR', verified: false },
    });
    expect(body.items[0]?.url).toContain(`https://cdn.test.invalid/${profileVideoKey(a.publicUid, first)}?`);
    expect(body.items[0]?.posterUrl).toContain(`https://cdn.test.invalid/${profileVideoPosterKey(a.publicUid, first)}?`);
    const next = adminVideoQueueSchema.parse((await send(`/v1/admin/moderation/videos?limit=2&cursor=${body.nextCursor}`)).json());
    expect(next.items.map((v) => v.id)).toEqual([third]);
    expect(next).toMatchObject({ nextCursor: null, waiting: 3 });
    expect((await send('/v1/admin/moderation/videos?cursor=bm9wZQ')).statusCode).toBe(400);
    expect((await send('/v1/admin/moderation/videos', 'admin')).statusCode).toBe(200);
    expect((await send('/v1/admin/moderation/videos', 'support')).statusCode).toBe(403);
    expect((await admin(h, '/v1/admin/moderation/videos')).statusCode).toBe(401);
    // Decided, they leave the queue.
    for (const id of [first, second, third]) expect((await post(`/v1/admin/moderation/videos/${id}/approve`, { from: 'review' })).statusCode).toBe(200);
  });

  it('rejects with a reason: two statements, the audit row about the person, the files swept, the reason in their language', async () => {
    const u = await person('Video Fa', { locale: 'fa-IR' });
    const video = await seedVideo(u.id, 2);
    const res = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'nudity', from: 'review' });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    expect(adminVideoDecisionSchema.parse(res.json())).toEqual({ video: { id: video, status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' });
    expect(await videoRow(video)).toMatchObject({ status: 4, reject_reason: 2 });
    expect((await videoRow(video)).decided_by).not.toBeNull();
    const audits = await auditRows(db, { action: 'video.reject', targetType: USER_TARGET, targetId: u.id });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ ip: ADMIN_IP, detail: { videoId: video, reason: 'nudity', before: { status: 'review' }, after: { status: 'rejected', rejectReason: 'nudity' } } });
    expect(jobs.jobs.find((job) => job.id === profileVideoJobIds.sweep(video, 'rejected'))).toMatchObject({ queue: 'video', name: 'video-sweep', data: { userId: u.id, videoId: video, reason: 'rejected' } });
    const event = events(u, 'profile').at(-1);
    expect(realtimePayloads.profile.parse(event?.d)).toEqual({ video: { id: video, status: 'rejected', rejectReason: 'برهنگی و صحنه‌ی جنسی نمی‌شه گذاشت.' } });
    expect((await send(`/v1/admin/moderation/videos?limit=50`)).json()).not.toMatchObject({ items: [expect.objectContaining({ id: video })] });
  });

  it('approves; the same decision twice changes nothing but its side; an approved video can be rejected, a rejected one never approved', async () => {
    const u = await person('Video Back');
    const video = await seedVideo(u.id, 2);
    const approved = await post(`/v1/admin/moderation/videos/${video}/approve`);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(adminVideoDecisionSchema.parse(approved.json()).video).toEqual({ id: video, status: 'approved' });
    expect(realtimePayloads.profile.parse(events(u, 'profile').at(-1)?.d)).toEqual({ video: { id: video, status: 'approved' } });
    const heard = events(u).length;
    const again = await post(`/v1/admin/moderation/videos/${video}/approve`);
    expect(again.statusCode).toBe(200);
    expect(statements(again)).toBe(1);
    expect(events(u).length).toBe(heard + 1);
    expect(await auditRows(db, { action: 'video.approve', targetId: u.id })).toHaveLength(1);
    expect(jobs.jobs.some((job) => job.id === profileVideoJobIds.sweep(video, 'rejected'))).toBe(false);

    // A report on a live video: rejected from the person's page.
    const live = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'someone_else', from: 'approved' });
    expect(adminVideoDecisionSchema.parse(live.json()).video).toEqual({ id: video, status: 'rejected', rejectReason: 'someone_else' });
    expect(jobs.jobs.some((job) => job.id === profileVideoJobIds.sweep(video, 'rejected'))).toBe(true);
    // Its files are gone: never approved again.
    const back = await post(`/v1/admin/moderation/videos/${video}/approve`, { from: 'rejected' });
    expect(back.statusCode).toBe(409);
    expect(conflictReason(back)).toBe('files_gone');
    expect(await videoRow(video)).toMatchObject({ status: 4, reject_reason: 5 });
    expect(await auditRows(db, { action: 'video.approve', targetId: u.id })).toHaveLength(1);
  });

  it('answers 409 for a video another admin decided since it was seen, and for one processing; 404 and 422 as photos do', async () => {
    const u = await person('Two Moderators');
    const video = await seedVideo(u.id, 2);
    expect((await post(`/v1/admin/moderation/videos/${video}/approve`, { from: 'review' })).statusCode).toBe(200);
    const heard = events(u).length;
    const stale = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'violence', from: 'review' }, 'admin');
    expect(stale.statusCode).toBe(409);
    expect(conflictReason(stale)).toBe('already_decided');
    expect(json(stale)['detail']).toBe('Already decided.');
    expect(await videoRow(video)).toMatchObject({ status: 3, reject_reason: null });
    expect(await auditRows(db, { action: 'video.reject', targetId: u.id })).toHaveLength(0);
    expect(events(u).length).toBe(heard);

    const processing = await seedVideo((await person('Video Busy')).id, 1);
    const busy = await post(`/v1/admin/moderation/videos/${processing}/approve`);
    expect(busy.statusCode).toBe(409);
    expect(conflictReason(busy)).toBe('processing');
    expect((await post('/v1/admin/moderation/videos/99999999999/approve')).statusCode).toBe(404);
    for (const reason of ['unreadable', 'no_face']) {
      const wrong = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason });
      expect(wrong.statusCode, reason).toBe(422);
      expect((json(wrong)['errors'] as unknown[])[0]).toMatchObject({ pointer: '/reason', code: 'wrong_reason' });
    }
    expect((await post(`/v1/admin/moderation/videos/${video}/approve`, { from: 'sideways' })).statusCode).toBe(400);
    expect((await post(`/v1/admin/moderation/videos/${video}/approve`, {}, 'support')).statusCode).toBe(403);
    expect((await admin(h, `/v1/admin/moderation/videos/${video}/approve`, {}, { method: 'POST' })).statusCode).toBe(401);
  });

  it('refuses a video for its dress only while the photo rules offer it', async () => {
    const u = await person('Video Dress');
    await db.sql.query(`UPDATE users SET locale = 'fa-IR' WHERE id = $1`, [u.id]);
    const video = await seedVideo(u.id, 2);
    const off = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'dress', from: 'review' });
    expect(off.statusCode).toBe(422);
    expect((json(off)['errors'] as unknown[])[0]).toMatchObject({ pointer: '/reason', code: 'wrong_reason' });
    expect(await videoRow(video)).toMatchObject({ status: 2 });
    await setAppConfig(h, 'photos.rules', { dress: true, alert_minutes: 120 });
    try {
      const res = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'dress', from: 'review' });
      expect(res.statusCode, res.body).toBe(200);
      expect(await videoRow(video)).toMatchObject({ status: 4, reject_reason: 10 });
      expect(events(u).at(-1)?.d).toMatchObject({ video: { id: video, status: 'rejected', rejectReason: 'این ویدیو با قوانین اپ جور نیست؛ یه ویدیو با پوشش معمولی بذار.' } });
    } finally {
      await setAppConfig(h, 'photos.rules', { dress: false, alert_minutes: 120 });
    }
  });

  it('rolls back with a refused audit row: the video as it was, nothing sent, nothing swept', async () => {
    const u = await person('Video Refused');
    const video = await seedVideo(u.id, 2);
    await refuseAudit(db, 'video.reject');
    const published = realtime.published.length;
    const res = await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'violence' });
    expect(res.statusCode).toBe(500);
    expect(await videoRow(video)).toEqual({ status: 2, reject_reason: null, decided_by: null });
    expect(realtime.published.length).toBe(published);
    expect(jobs.jobs.some((job) => job.id === profileVideoJobIds.sweep(video, 'rejected'))).toBe(false);
  });

  it('answers the decision when the app side fails after the commit', async () => {
    const u = await person('Video Late');
    const video = await seedVideo(u.id, 2);
    realtime.failWith = new Error('centrifugo down');
    const res = await post(`/v1/admin/moderation/videos/${video}/approve`);
    expect(res.statusCode).toBe(200);
    expect(adminVideoDecisionSchema.parse(res.json()).sideEffects).toBe('failed');
    expect((await videoRow(video)).status).toBe(3);
  });

  it('shows the person\'s video on their page in any state, with links only while it is served', async () => {
    const u = await person('Video Page');
    const none = await send(`/v1/admin/users/${u.publicUid}/video`);
    expect(none.statusCode, none.body).toBe(200);
    expect(statements(none)).toBe(1);
    expect(adminUserVideoBodySchema.parse(none.json())).toEqual({ video: null });

    const video = await seedVideo(u.id, 2, { modFlags: 2 });
    const waiting = adminUserVideoBodySchema.parse((await send(`/v1/admin/users/${u.publicUid}/video`)).json()).video;
    expect(waiting).toMatchObject({ id: video, status: 'review', modFlags: ['violence'], durationMs: 12_480, width: 720, height: 1280, decidedAt: null, decidedBy: null });
    expect(waiting?.url).toContain(profileVideoKey(u.publicUid, video));
    expect(waiting?.posterUrl).toContain(profileVideoPosterKey(u.publicUid, video));

    expect((await post(`/v1/admin/moderation/videos/${video}/reject`, { reason: 'text_or_contact' })).statusCode).toBe(200);
    const rejected = adminUserVideoBodySchema.parse((await send(`/v1/admin/users/${u.publicUid}/video`, 'support')).json()).video;
    expect(rejected).toMatchObject({ id: video, status: 'rejected', rejectReason: 'text_or_contact', decidedBy: { displayName: expect.any(String) as string } });
    expect(rejected?.url).toBeUndefined();
    expect(rejected?.posterUrl).toBeUndefined();

    expect((await send('/v1/admin/users/bq3vx7k2mze4a/video')).statusCode).toBe(404);
    expect((await send(`/v1/admin/users/${u.publicUid}/video`, 'analyst')).statusCode).toBe(403);
  });
});
