import { adminPhotoDecisionSchema, adminPhotoQueueSchema, adminTextQueueSchema, decodeCursor, problemSchemaFor, realtimePayloads, userChannel, type RealtimeEnvelope } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, FakeRealtimePublisher, voicePromptKey, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { reloadConfig, seedPhoto, seedPrompts, seedTexts } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The photo and text queues and the decisions on a photo, on PostgreSQL and
 * Valkey: the queues' order and paging from their indexes (deleted accounts
 * left out, a name-only profile not in the text queue), every decision's
 * audit row in its transaction (a refused row changes nothing and tells
 * nobody), the person's `profile` event with the reason in their language,
 * and the statement counts. The photos approved before a day come back to a
 * reviewer without leaving their cards, and a photo is refused for its dress
 * only while the photo rules offer that reason.
 */

const ADMIN_IP = '93.184.216.34';
const USER_TARGET = 1;

describe.skipIf(!hasInfrastructure)('admin: the photo and text queues', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'admin-photos-cdn-signing-key-0123456', scheme: 'hmac' }),
  };
  const tokens = new Map<string, string>();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs: new MemoryJobProducer(), realtime, media });
    for (const role of ['superadmin', 'admin', 'moderator', 'support', 'analyst']) tokens.set(role, (await adminAs(h, role)).accessToken);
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

  async function send(url: string, _body?: undefined, role = 'moderator'): Promise<LightMyRequestResponse> {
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

  const photoRow = (id: string) => row<{ status: number; reject_reason: number | null; decided_by: number | null }>(db, `SELECT status, reject_reason, decided_by FROM photos WHERE id = $1`, [id]);

  // ─── The photo queue ──────────────────────────────────────────────────

  describe('photo queue', () => {
    it('lists photos waiting, oldest first, paged by id, with the person and their other photos; deleted accounts left out', async () => {
      await db.sql.query(`UPDATE photos SET status = 3 WHERE status = 2`);
      const a = await person('Queue A');
      await db.sql.query(`UPDATE users SET birth_date = (current_date - interval '30 years 2 days')::date, gender = 1, country = 'TR' WHERE id = $1`, [a.id]);
      const first = await seedPhoto(h, a.id, { position: 0, status: 2, modFlags: 1 | 8 });
      const other = await seedPhoto(h, a.id, { position: 1, status: 3 });
      const gone = await person('Queue Deleted', { status: 7 });
      await seedPhoto(h, gone.id, { status: 2 });
      const b = await person('Queue B');
      const second = await seedPhoto(h, b.id, { status: 2 });
      const third = await seedPhoto(h, b.id, { position: 1, status: 2 });

      const page = await send('/v1/admin/moderation/photos?limit=2');
      expect(page.statusCode, page.body).toBe(200);
      expect(statements(page)).toBe(2);
      const body = adminPhotoQueueSchema.parse(page.json());
      expect(body.items.map((p) => p.id)).toEqual([first, second]);
      // All of them, whatever the page holds: the queue says how many wait.
      expect(body.waiting).toBe(3);
      expect(body.items[0]).toMatchObject({
        modFlags: ['nudity', 'possible_minor'],
        user: { id: a.publicUid, name: 'Queue A', age: 30, gender: 'woman', country: 'TR', verified: false },
        others: [{ id: other, status: 'approved' }],
      });
      expect(body.items[0]?.url).toMatch(/^https:\/\/cdn\.test\.invalid\//);
      expect(body.items[0]?.others[0]?.thumbUrl).toMatch(/^https:\/\/cdn\.test\.invalid\//);
      const next = adminPhotoQueueSchema.parse((await send(`/v1/admin/moderation/photos?limit=2&cursor=${body.nextCursor}`)).json());
      expect(next.items.map((p) => p.id)).toEqual([third]);
      expect(next).toMatchObject({ nextCursor: null, waiting: 3 });
      expect((await send('/v1/admin/moderation/photos?cursor=bm9wZQ')).statusCode).toBe(400);
    });

    it('lists the photos approved before a day, the longest approved first, while they stay on their cards', async () => {
      const a = await person('Again A');
      const b = await person('Again B');
      const gone = await person('Again Deleted', { status: 7 });
      const approved = async (user: SeededUser, position: number, at: string) => {
        const id = await seedPhoto(h, user.id, { position, status: 3 });
        await db.sql.query(`UPDATE photos SET decided_at = $2::timestamptz WHERE id = $1`, [id, at]);
        return id;
      };
      const second = await approved(a, 0, '2025-03-10T08:00:00.5Z');
      const first = await approved(b, 0, '2025-02-01T00:00:00Z');
      const third = await approved(b, 1, '2025-03-31T23:59:59Z');
      const later = await approved(b, 2, '2025-04-01T00:00:00Z');
      await approved(gone, 0, '2025-02-01T00:00:00Z');
      const waiting = await seedPhoto(h, a.id, { position: 1, status: 2 });

      const page = await send('/v1/admin/moderation/photos?approvedBefore=2025-04-01&limit=2');
      expect(page.statusCode, page.body).toBe(200);
      expect(statements(page)).toBe(1);
      const body = adminPhotoQueueSchema.parse(page.json());
      expect(body.items.map((p) => [p.id, p.approvedAt])).toEqual([
        [first, '2025-02-01T00:00:00.000Z'],
        [second, '2025-03-10T08:00:00.500Z'],
      ]);
      expect(body.items[1]).toMatchObject({ user: { id: a.publicUid, name: 'Again A' }, others: [{ id: waiting, status: 'review' }] });
      expect(body.waiting).toBeUndefined();
      const next = adminPhotoQueueSchema.parse((await send(`/v1/admin/moderation/photos?approvedBefore=2025-04-01&limit=2&cursor=${body.nextCursor}`)).json());
      expect(next.items.map((p) => p.id)).toEqual([third]);
      expect(next.nextCursor).toBeNull();
      // An instant works as a day does (the panel sends the reviewer's own midnight).
      const instant = adminPhotoQueueSchema.parse((await send('/v1/admin/moderation/photos?approvedBefore=2025-04-01T00:00:00.001Z')).json());
      expect(instant.items.map((p) => p.id)).toEqual([first, second, third, later]);
      // The photos waiting carry no such time, and a cursor belongs to its own list.
      const queue = adminPhotoQueueSchema.parse((await send('/v1/admin/moderation/photos')).json());
      expect(queue.items.map((p) => p.id)).toContain(waiting);
      expect(queue.items.every((p) => p.approvedAt === undefined)).toBe(true);
      expect((await send(`/v1/admin/moderation/photos?cursor=${body.nextCursor}`)).statusCode).toBe(200);
      const waitingCursor = adminPhotoQueueSchema.parse((await send('/v1/admin/moderation/photos?limit=1')).json()).nextCursor;
      if (waitingCursor) expect((await send(`/v1/admin/moderation/photos?approvedBefore=2025-04-01&cursor=${waitingCursor}`)).statusCode).toBe(400);
      for (const bad of ['yesterday', '2025-13-01', '']) expect((await send(`/v1/admin/moderation/photos?approvedBefore=${bad}`)).statusCode, bad).toBe(400);

      // Kept: it was looked at now, by this admin, and nothing else about it changed or was heard.
      const heard = events(b).length;
      const kept = await post(`/v1/admin/moderation/photos/${first}/approve`, { from: 'approved' });
      expect(kept.statusCode, kept.body).toBe(200);
      expect(statements(kept)).toBe(2);
      expect(adminPhotoDecisionSchema.parse(kept.json())).toEqual({ photo: { id: first, status: 'approved' }, sideEffects: 'done' });
      expect(await photoRow(first)).toMatchObject({ status: 3, reject_reason: null, decided_by: expect.any(Number) as number });
      expect(events(b).length).toBe(heard);
      expect(await auditRows(db, { action: 'photo.approve', targetId: b.id })).toHaveLength(0);
      const audits = await auditRows(db, { action: 'photo.keep', targetType: USER_TARGET, targetId: b.id });
      expect(audits.map((a) => a.detail)).toEqual([{ photoId: first }]);
      // Refused: a rejection like any other, and then there is nothing to keep.
      const refused = await post(`/v1/admin/moderation/photos/${second}/reject`, { reason: 'nudity', from: 'approved' });
      expect(adminPhotoDecisionSchema.parse(refused.json()).photo).toEqual({ id: second, status: 'rejected', rejectReason: 'nudity' });
      const stale = await post(`/v1/admin/moderation/photos/${second}/approve`, { from: 'approved' }, 'admin');
      expect(stale.statusCode).toBe(409);
      expect(json(stale)).toMatchObject({ reason: 'already_decided' });
      expect((await photoRow(second)).status).toBe(4);
      // Both have left the list; the rest is still there and still approved.
      const left = adminPhotoQueueSchema.parse((await send('/v1/admin/moderation/photos?approvedBefore=2025-04-01')).json());
      expect(left.items.map((p) => p.id)).toEqual([third]);
      expect((await photoRow(third)).status).toBe(3);

      // A photo waiting, processing or gone is not kept.
      expect((await post(`/v1/admin/moderation/photos/${waiting}/approve`, { from: 'approved' })).statusCode).toBe(409);
      const processing = await seedPhoto(h, a.id, { position: 2, status: 1 });
      expect(json(await post(`/v1/admin/moderation/photos/${processing}/approve`, { from: 'approved' }))).toMatchObject({ reason: 'processing' });
      expect((await post('/v1/admin/moderation/photos/99999999999/approve', { from: 'approved' })).statusCode).toBe(404);
    });

    it('is for the roles holding moderation.read', async () => {
      expect((await send('/v1/admin/moderation/photos', undefined, 'admin')).statusCode).toBe(200);
      const refused = await send('/v1/admin/moderation/photos', undefined, 'support');
      expect(refused.statusCode).toBe(403);
      problemSchemaFor('forbidden').parse(refused.json());
      expect((await send('/v1/admin/moderation/photos', undefined, 'analyst')).statusCode).toBe(403);
      expect((await admin(h, '/v1/admin/moderation/photos')).statusCode).toBe(401);
    });
  });

  // ─── Decisions ────────────────────────────────────────────────────────

  describe('photo decisions', () => {
    it('rejects with a reason: two statements, the record, the audit row about the person, the reason in their language', async () => {
      const u = await person('Photo Fa', { locale: 'fa-IR' });
      const photo = await seedPhoto(h, u.id, { status: 2 });
      const res = await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'nudity' });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      expect(adminPhotoDecisionSchema.parse(res.json())).toEqual({ photo: { id: photo, status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' });
      expect(await photoRow(photo)).toMatchObject({ status: 4, reject_reason: 2 });
      const record = await row<{ kind: number; reason_code: number; note: string; reason_text: string }>(db, `SELECT kind, reason_code, note, reason_text FROM moderation_actions WHERE user_id = $1`, [u.id]);
      expect(record).toEqual({ kind: 6, reason_code: 2, note: `photo ${photo}`, reason_text: 'Nudity or sexual content is not allowed.' });
      const audits = await auditRows(db, { action: 'photo.reject', targetType: USER_TARGET, targetId: u.id });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ ip: ADMIN_IP, detail: { photoId: photo, reason: 'nudity', before: { status: 'review' }, after: { status: 'rejected', rejectReason: 'nudity' } } });
      expect(audits[0]?.admin_id).not.toBeNull();
      const event = events(u, 'profile').at(-1);
      expect(realtimePayloads.profile.parse(event?.d)).toEqual({ photo: { id: photo, status: 'rejected', rejectReason: 'برهنگی و صحنه‌ی جنسی نمی‌شه گذاشت.' } });
    });

    it('answers 409 for a photo another admin decided since it was seen, keeping their decision and writing nothing', async () => {
      const u = await person('Two Moderators');
      const photo = await seedPhoto(h, u.id, { status: 2 });
      // A rejects from the queue; B approves the same photo from a stale queue page.
      expect((await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'nudity', from: 'review' })).statusCode).toBe(200);
      const heard = events(u).length;
      const stale = await post(`/v1/admin/moderation/photos/${photo}/approve`, { from: 'review' }, 'admin');
      expect(stale.statusCode).toBe(409);
      expect(json(stale)['detail']).toBe('Already decided.');
      expect(await photoRow(photo)).toMatchObject({ status: 4, reject_reason: 2 });
      expect(await auditRows(db, { action: 'photo.approve', targetId: u.id })).toHaveLength(0);
      expect(events(u).length).toBe(heard);
      // From the person's page, where it shows as rejected, it can still be approved.
      expect((await post(`/v1/admin/moderation/photos/${photo}/approve`, { from: 'rejected' }, 'admin')).json()).toMatchObject({ photo: { status: 'approved' } });
      expect((await post(`/v1/admin/moderation/photos/${photo}/approve`, { from: 'sideways' })).statusCode).toBe(400);
    });

    it('approves from waiting and from rejected, rejects an approved one; the same decision twice changes nothing but its side', async () => {
      const u = await person('Photo Back');
      const photo = await seedPhoto(h, u.id, { status: 4, rejectReason: 1 });
      const approved = await post(`/v1/admin/moderation/photos/${photo}/approve`);
      expect(adminPhotoDecisionSchema.parse(approved.json()).photo).toEqual({ id: photo, status: 'approved' });
      expect(realtimePayloads.profile.parse(events(u, 'profile').at(-1)?.d)).toEqual({ photo: { id: photo, status: 'approved' } });
      const heard = events(u).length;
      const again = await post(`/v1/admin/moderation/photos/${photo}/approve`);
      expect(again.statusCode).toBe(200);
      expect(statements(again)).toBe(1);
      // Nothing written, but the side runs again (it repairs one that failed): the same state is heard once more.
      expect(events(u).length).toBe(heard + 1);
      expect(realtimePayloads.profile.parse(events(u, 'profile').at(-1)?.d)).toEqual({ photo: { id: photo, status: 'approved' } });
      expect(await auditRows(db, { action: 'photo.approve', targetId: u.id })).toHaveLength(1);
      const live = await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'someone_else' });
      expect(adminPhotoDecisionSchema.parse(live.json()).photo).toEqual({ id: photo, status: 'rejected', rejectReason: 'someone_else' });
      expect((await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'someone_else' })).json()).toMatchObject({ photo: { status: 'rejected' } });
      expect(await auditRows(db, { action: 'photo.reject', targetId: u.id })).toHaveLength(1);
    });

    it('lapses the verified badge when the reference photo is rejected', async () => {
      const u = await person('Verified One');
      const main = await seedPhoto(h, u.id, { status: 3 });
      await db.sql.query(`INSERT INTO verifications (id, user_id, method, status, photo_id, decided_at) VALUES ($1, $2, 1, 3, $3, now())`, [h.app.ids.nextId(), u.id, main]);
      await db.sql.query(`UPDATE users SET is_verified = true WHERE id = $1`, [u.id]);
      expect((await post(`/v1/admin/moderation/photos/${main}/reject`, { reason: 'someone_else' })).statusCode).toBe(200);
      expect((await row<{ v: boolean }>(db, `SELECT is_verified AS v FROM users WHERE id = $1`, [u.id])).v).toBe(false);
    });

    it('refuses a photo still processing (409), no photo (404), the worker’s own reason (422) and other roles', async () => {
      const u = await person('Photo Errors');
      const processing = await seedPhoto(h, u.id, { status: 1 });
      const busy = await post(`/v1/admin/moderation/photos/${processing}/approve`);
      expect(busy.statusCode).toBe(409);
      problemSchemaFor('conflict').parse(busy.json());
      expect((await post('/v1/admin/moderation/photos/99999999999/approve')).statusCode).toBe(404);
      const wrong = await post(`/v1/admin/moderation/photos/${processing}/reject`, { reason: 'unreadable' });
      expect(wrong.statusCode).toBe(422);
      expect((json(wrong)['errors'] as unknown[])[0]).toMatchObject({ pointer: '/reason', code: 'wrong_reason' });
      expect((await post(`/v1/admin/moderation/photos/${processing}/approve`, {}, 'support')).statusCode).toBe(403);
      expect((await admin(h, `/v1/admin/moderation/photos/${processing}/approve`, {}, { method: 'POST' })).statusCode).toBe(401);
    });

    it('refuses a photo for its dress only while the photo rules offer it, and tells the person kindly how to mend it', async () => {
      const u = await person('Photo Dress', { locale: 'fa-IR' });
      const photo = await seedPhoto(h, u.id, { status: 2 });
      const off = await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'dress', from: 'review' });
      expect(off.statusCode).toBe(422);
      expect((json(off)['errors'] as unknown[])[0]).toMatchObject({ pointer: '/reason', code: 'wrong_reason' });
      expect(await photoRow(photo)).toMatchObject({ status: 2 });
      await setAppConfig(h, 'photos.rules', { dress: true, alert_minutes: 120 });
      try {
        const res = await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'dress', from: 'review' });
        expect(res.statusCode, res.body).toBe(200);
        expect(adminPhotoDecisionSchema.parse(res.json()).photo).toEqual({ id: photo, status: 'rejected', rejectReason: 'dress' });
        expect(await photoRow(photo)).toMatchObject({ status: 4, reject_reason: 10 });
        expect(realtimePayloads.profile.parse(events(u, 'profile').at(-1)?.d)).toEqual({
          photo: { id: photo, status: 'rejected', rejectReason: 'این عکس با قوانین اپ جور نیست؛ یه عکس با پوشش معمولی بذار.' },
        });
      } finally {
        await setAppConfig(h, 'photos.rules', { dress: false, alert_minutes: 120 });
      }
      // Off again: a photo refused before keeps its reason, and nobody is refused for it from now on.
      expect(await photoRow(photo)).toMatchObject({ status: 4, reject_reason: 10 });
      const other = await seedPhoto(h, u.id, { position: 1, status: 2 });
      expect((await post(`/v1/admin/moderation/photos/${other}/reject`, { reason: 'dress' })).statusCode).toBe(422);
    });

    it('rolls back with a refused audit row: the photo as it was, no record, nothing sent', async () => {
      const u = await person('Photo Refused');
      const photo = await seedPhoto(h, u.id, { status: 2 });
      await refuseAudit(db, 'photo.reject');
      const published = realtime.published.length;
      const res = await post(`/v1/admin/moderation/photos/${photo}/reject`, { reason: 'violence' });
      expect(res.statusCode).toBe(500);
      expect(await photoRow(photo)).toEqual({ status: 2, reject_reason: null, decided_by: null });
      expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM moderation_actions WHERE user_id = $1`, [u.id])).n).toBe(0);
      expect(realtime.published.length).toBe(published);
      expect(await auditRows(db, { action: 'photo.reject', targetId: u.id })).toEqual([]);
    });

    it('rolls an approval back with its refused audit row', async () => {
      const u = await person('Approve Refused');
      const photo = await seedPhoto(h, u.id, { status: 2 });
      await refuseAudit(db, 'photo.approve');
      const published = realtime.published.length;
      expect((await post(`/v1/admin/moderation/photos/${photo}/approve`)).statusCode).toBe(500);
      expect(await photoRow(photo)).toEqual({ status: 2, reject_reason: null, decided_by: null });
      expect(realtime.published.length).toBe(published);
    });

    it('leaves a photo looked at again as it was when its audit row is refused', async () => {
      const u = await person('Keep Refused');
      const photo = await seedPhoto(h, u.id, { status: 3 });
      await refuseAudit(db, 'photo.keep');
      expect((await post(`/v1/admin/moderation/photos/${photo}/approve`, { from: 'approved' })).statusCode).toBe(500);
      expect(await row(db, `SELECT status, decided_by, decided_at FROM photos WHERE id = $1`, [photo])).toEqual({ status: 3, decided_by: null, decided_at: null });
      await refuseAudit(db);
      expect((await post(`/v1/admin/moderation/photos/${photo}/approve`, { from: 'approved' })).statusCode).toBe(200);
      expect((await photoRow(photo)).decided_by).not.toBeNull();
    });

    it('answers the decision when the app side fails after the commit', async () => {
      const u = await person('Photo Late');
      const photo = await seedPhoto(h, u.id, { status: 2 });
      realtime.failWith = new Error('centrifugo down');
      const res = await post(`/v1/admin/moderation/photos/${photo}/approve`);
      expect(res.statusCode).toBe(200);
      expect(adminPhotoDecisionSchema.parse(res.json()).sideEffects).toBe('failed');
      expect((await photoRow(photo)).status).toBe(3);
    });
  });

  // ─── The text queue ───────────────────────────────────────────────────

  describe('text queue', () => {
    it('lists people with an about, job or answer waiting, by account; a name-only profile and a deleted account are not there', async () => {
      await db.sql.query(`UPDATE profiles SET text_state = 2`);
      await db.sql.query(`UPDATE profile_prompts SET status = 2`);
      const profileOnly = await person('Text About');
      await seedTexts(h, profileOnly.id, { about: 'I like tea', textState: 1 });
      const promptOnly = await person('Text Prompt');
      await seedTexts(h, promptOnly.id, { textState: 2 });
      await seedPrompts(h, promptOnly.id, [{ position: 0, answer: 'Mountains' }]);
      const both = await person('Text Both');
      await seedTexts(h, both.id, { job: 'Pilot', textState: 1 });
      await seedPrompts(h, both.id, [{ position: 0, answer: 'Sea', status: 2 }, { position: 1, answer: 'Sky' }]);
      const nameOnly = await person('Name Only');
      await seedTexts(h, nameOnly.id, { textState: 1 });
      const deleted = await person('Text Deleted', { status: 7 });
      await seedTexts(h, deleted.id, { about: 'Gone', textState: 1 });
      // The questions come from the catalogue in memory.
      await reloadConfig(h);

      const first = await send('/v1/admin/moderation/texts?limit=2');
      expect(first.statusCode, first.body).toBe(200);
      // The page, and how many wait since when.
      expect(statements(first)).toBe(2);
      const page = adminTextQueueSchema.parse(first.json());
      expect(page.items.map((i) => i.user.id)).toEqual([profileOnly.publicUid, promptOnly.publicUid]);
      expect(page.items[0]).toMatchObject({ about: { text: 'I like tea', state: 'checking' }, job: null, prompts: [] });
      expect(page.items[1]?.prompts).toMatchObject([{ position: 0, answer: 'Mountains', status: 'checking' }]);
      expect(page.items[1]?.prompts[0]?.question.en).toMatch(/^A good day/);
      // The cursor names the last person by public id, never by raw id.
      expect(decodeCursor(z.object({ u: z.string() }), page.nextCursor ?? '')).toEqual({ u: promptOnly.publicUid });
      const rest = adminTextQueueSchema.parse((await send(`/v1/admin/moderation/texts?cursor=${page.nextCursor}`)).json());
      expect(rest.items.map((i) => i.user.id)).toEqual([both.publicUid]);
      expect(rest.items[0]).toMatchObject({ job: { text: 'Pilot', state: 'checking' }, prompts: [{ status: 'approved' }, { status: 'checking' }] });
      expect((await send('/v1/admin/moderation/texts', undefined, 'support')).statusCode).toBe(403);
    });

    it('shows a voice answer with its length and a link to play it, and approves it with the texts', async () => {
      const u = await person('Text Voice');
      await seedTexts(h, u.id, { textState: 2 });
      const def = await row<{ id: number }>(db, `INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "In my voice"}') RETURNING id`);
      await db.sql.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, audio_id, audio_mt, audio_ms) VALUES ($1, 1, $2, 1, 8801, 1, 4200)`, [u.id, def.id]);
      await reloadConfig(h);

      const queue = adminTextQueueSchema.parse((await send('/v1/admin/moderation/texts?limit=50')).json());
      const item = queue.items.find((i) => i.user.id === u.publicUid);
      expect(item?.prompts).toEqual([
        expect.objectContaining({
          position: 1,
          promptId: Number(def.id),
          answer: null,
          voice: { durationMs: 4200, url: expect.stringContaining(`https://cdn.test.invalid/${voicePromptKey(u.publicUid, '8801')}?`) as string },
          status: 'checking',
        }),
      ]);
      const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [u.id]);
      const res = await post(`/v1/admin/moderation/texts/${u.publicUid}/approve`, { version });
      expect(res.statusCode, res.body).toBe(200);
      expect(await row<{ status: number }>(db, `SELECT status FROM profile_prompts WHERE user_id = $1`, [u.id])).toEqual({ status: 2 });
    });

    it('leaves the queue once decided: approve answers the texts after it', async () => {
      const u = await person('Text Decide');
      const version = await seedTexts(h, u.id, { about: 'Waiting', textState: 1 });
      const res = await post(`/v1/admin/moderation/texts/${u.publicUid}/approve`, { version });
      expect(res.statusCode, res.body).toBe(200);
      const queue = adminTextQueueSchema.parse((await send('/v1/admin/moderation/texts?limit=50')).json());
      expect(queue.items.map((i) => i.user.id)).not.toContain(u.publicUid);
    });
  });
});
