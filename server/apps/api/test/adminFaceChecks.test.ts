import { adminFaceDecisionSchema, adminFaceQueueSchema, problemSchemaFor, realtimePayloads, userChannel, verificationRejectReason, type RealtimeEnvelope } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, FakeRealtimePublisher, accountJobNames, faceCheckClipKey, faceCheckUploadKey, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FACE_CLIPS_PER_HOUR } from '../src/routes/adminFaceChecks.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { seedFaceCheck, seedPhoto, type FaceCheckSeed } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The face check queue and its decisions on PostgreSQL and Valkey: the
 * queue (order, paging, the photos to compare with, the earlier checks, who
 * waits longest), the clip handed over as bytes with an audit row and never
 * as a link, each decision's one audit row, the badge, the one super like,
 * the event and the push that does not say what it is about, the clip gone
 * from storage after every decision (and kept under a legal hold), two
 * admins deciding at once, a main photo that changed, the queue going on
 * while the check is off, and that nothing the suite saw or logged says
 * where a clip is.
 */

const ADMIN_IP = '93.184.216.34';
const USER_TARGET = 1;
const ON = { enabled: true, keep_days: 7, super_like: true };
/** A clip's bytes: what the worker wrote. */
const CLIP = Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4]);

describe.skipIf(!hasInfrastructure)('admin: face checks', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const storage = new FakeObjectStorage();
  const media: MediaStore = {
    storage,
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'admin-faces-cdn-signing-key-01234567', scheme: 'hmac' }),
  };
  const tokens = new Map<string, string>();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    // The clips' own limit is above the requests of a minute.
    h = await startAdminHarness(db, { RATE_LIMIT_MAX: '100000' }, { jobs, realtime, media });
    for (const role of ['admin', 'moderator', 'support', 'analyst']) tokens.set(role, (await adminAs(h, role)).accessToken);
    await setAppConfig(h, 'profile.face_check', ON);
  }, 120_000);

  afterAll(async () => {
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    // Where a clip is stands in no answer and in no log line.
    const paths = /fcu\/|\/fc\/|fc\/[0-9A-Za-z]/;
    for (const text of [...bodies, ...(h?.logs ?? [])]) expect(text).not.toMatch(paths);
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    realtime.failWith = null;
    jobs.failWith = null;
    await refuseAudit(db);
  });

  async function person(name: string, options: { status?: number; photos?: number } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, ...(options.status ? { status: options.status } : {}) });
    rawIds.push(user.id);
    for (let position = 0; position < (options.photos ?? 1); position += 1) await seedPhoto(h, user.id, { position, status: 3 });
    return user;
  }

  const clipOf = (user: SeededUser, checkId: string) => faceCheckClipKey(user.publicUid, checkId);
  const uploadOf = (user: SeededUser, checkId: string) => faceCheckUploadKey(user.publicUid, checkId);

  /** A check waiting for a human with its clip in storage (and, as a worker that lost its last step leaves it, the upload). */
  async function waiting(user: SeededUser, options: FaceCheckSeed = {}): Promise<string> {
    const checkId = await seedFaceCheck(h, user.id, options);
    await storage.putObject('uploads', clipOf(user, checkId), CLIP, { contentType: 'video/mp4' });
    await storage.putObject('uploads', uploadOf(user, checkId), CLIP, { contentType: 'video/mp4' });
    return checkId;
  }

  const filesOf = async (user: SeededUser, checkId: string) =>
    (await Promise.all([clipOf(user, checkId), uploadOf(user, checkId)].map((key) => storage.headObject('uploads', key)))).filter((found) => found !== null).length;

  async function send(url: string, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, { token: tokens.get(role)!, ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  async function post(url: string, body: unknown = {}, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, body, { token: tokens.get(role)!, method: 'POST', ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  const approve = (checkId: string, role?: string) => post(`/v1/admin/moderation/faces/${checkId}/approve`, {}, role);
  const reject = (checkId: string, reason: string, role?: string) => post(`/v1/admin/moderation/faces/${checkId}/reject`, { reason }, role);
  const watch = (checkId: string, role?: string) => post(`/v1/admin/moderation/faces/${checkId}/clip`, {}, role);

  function events(user: SeededUser, type?: RealtimeEnvelope['t']): RealtimeEnvelope[] {
    return realtime.on(userChannel(user.publicUid)).filter((e) => type === undefined || e.t === type);
  }

  const checkRow = (id: string) =>
    row<{ status: number; reason: number | null; reviewed_by: number | null; due: boolean }>(
      db,
      `SELECT status, reject_reason AS reason, reviewed_by, media_purge_at IS NOT NULL AS due FROM verifications WHERE id = $1`,
      [id],
    );
  const badge = async (user: SeededUser) => (await row<{ v: boolean }>(db, `SELECT is_verified AS v FROM users WHERE id = $1`, [user.id])).v;
  const superLikes = async (user: SeededUser) =>
    row<{ balance: number; credits: number }>(
      db,
      `SELECT coalesce((SELECT sum(balance) FROM wallet_balances WHERE user_id = $1 AND item = 1), 0)::int AS balance,
              (SELECT count(*) FROM wallet_ledger WHERE user_id = $1 AND reason = 10)::int AS credits`,
      [user.id],
    );
  const pushes = (user: SeededUser) => jobs.jobs.filter((job) => job.queue === 'push' && job.data['userId'] === user.id);
  const audits = async (user: SeededUser) =>
    (await Promise.all(['verification.view_clip', 'verification.approve', 'verification.reject'].map((action) => auditRows(db, { action, targetType: USER_TARGET, targetId: user.id })))).flat();
  const conflictReason = (res: LightMyRequestResponse) => (problemSchemaFor('conflict').parse(res.json()) as Record<string, unknown>)['reason'];

  it('lists who waits, oldest first, with the photos to compare with, the movements asked and the earlier checks', async () => {
    const a = await person('Queue A', { photos: 3 });
    await db.sql.query(`UPDATE users SET birth_date = (current_date - interval '30 years 2 days')::date, gender = 1, country = 'TR' WHERE id = $1`, [a.id]);
    // Its second photo is still in review: nobody compares with that.
    await db.sql.query(`UPDATE photos SET status = 2 WHERE user_id = $1 AND position = 1`, [a.id]);
    const no = await seedFaceCheck(h, a.id, { status: 4, reason: 3, hoursAgo: 50 });
    await seedFaceCheck(h, a.id, { status: 5, sent: false, hoursAgo: 40 });
    const lapsed = await seedFaceCheck(h, a.id, { status: 6, hoursAgo: 30 });
    const first = await waiting(a, { hoursAgo: 5, prompts: [1, 4] });
    const gone = await person('Queue Deleted');
    await waiting(gone, { hoursAgo: 4 });
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone.id]);
    const b = await person('Queue B');
    const second = await waiting(b, { hoursAgo: 3 });
    const c = await person('Queue C');
    const third = await waiting(c, { hoursAgo: 2 });
    // Not theirs to decide: one being prepared, one started, one decided.
    await seedFaceCheck(h, (await person('Queue Preparing')).id, { status: 1, sent: true });
    await seedFaceCheck(h, (await person('Queue Started')).id, { status: 1 });
    await seedFaceCheck(h, (await person('Queue Verified')).id, { status: 3 });

    const page = await send('/v1/admin/moderation/faces?limit=2');
    expect(page.statusCode, page.body).toBe(200);
    expect(statements(page)).toBe(1);
    const body = adminFaceQueueSchema.parse(page.json());
    expect(body.items.map((check) => check.id)).toEqual([first, second]);
    expect(body.waiting).toBe(3);
    expect(Math.abs(Date.parse(body.oldestAt!) - (Date.now() - 5 * 3_600_000))).toBeLessThan(60_000);
    const item = body.items[0]!;
    expect(item).toMatchObject({
      prompts: ['turn_right', 'blink'],
      durationMs: 9_200,
      user: { id: a.publicUid, name: 'Queue A', age: 30, gender: 'woman', country: 'TR', verified: false },
    });
    expect(item.photos.map((photo) => photo.position)).toEqual([0, 2]);
    expect(item.photos[0]?.url).toMatch(/^https:\/\/cdn\.test\.invalid\/.*1080/);
    expect(item.photos[0]?.thumbUrl).toMatch(/^https:\/\/cdn\.test\.invalid\/.*320/);
    expect(item.earlier.map((check) => [check.id, check.status, check.reason])).toEqual([
      [lapsed, 'lapsed', undefined],
      [no, 'rejected', 'unclear'],
    ]);
    const next = adminFaceQueueSchema.parse((await send(`/v1/admin/moderation/faces?limit=2&cursor=${body.nextCursor}`)).json());
    expect(next.items.map((check) => check.id)).toEqual([third]);
    expect(next.nextCursor).toBeNull();
    expect(next.waiting).toBe(3);
    expect((await send('/v1/admin/moderation/faces?cursor=bm9wZQ')).statusCode).toBe(400);
    expect((await send('/v1/admin/moderation/faces', 'support')).statusCode).toBe(403);
    expect((await admin(h, '/v1/admin/moderation/faces')).statusCode).toBe(401);
    // Decided, they leave the queue; empty, it names no time.
    for (const id of [first, second, third]) expect((await reject(id, 'other')).statusCode).toBe(200);
    expect(adminFaceQueueSchema.parse((await send('/v1/admin/moderation/faces')).json())).toEqual({ items: [], nextCursor: null, waiting: 0 });
  });

  it('hands a waiting clip over as bytes, each view with its audit row, to who may give the badge', async () => {
    const user = await person('Clip');
    const check = await waiting(user);
    const res = await watch(check);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.rawPayload.equals(CLIP)).toBe(true);
    expect((await watch(check, 'admin')).statusCode).toBe(200);
    const views = await auditRows(db, { action: 'verification.view_clip', targetType: USER_TARGET, targetId: user.id });
    expect(views.map((view) => view.detail)).toEqual([{ checkId: check }, { checkId: check }]);
    expect(views[0]).toMatchObject({ ip: ADMIN_IP });

    for (const role of ['support', 'analyst']) {
      expect((await watch(check, role)).statusCode, role).toBe(403);
      expect((await approve(check, role)).statusCode, role).toBe(403);
      expect((await reject(check, 'other', role)).statusCode, role).toBe(403);
    }
    expect((await admin(h, `/v1/admin/moderation/faces/${check}/clip`, {}, { method: 'POST' })).statusCode).toBe(401);

    // No audit row, no clip.
    await refuseAudit(db, 'verification.view_clip');
    const refused = await watch(check);
    expect(refused.statusCode).toBe(500);
    expect(refused.rawPayload.includes(CLIP)).toBe(false);
    await refuseAudit(db);

    // Not in the queue: nothing to watch, nothing audited.
    const before = (await audits(user)).length;
    const preparing = await seedFaceCheck(h, (await person('Clip preparing')).id, { status: 1, sent: true });
    expect(conflictReason(await watch(preparing))).toBe('processing');
    for (const [status, reason] of [[3, 'already_decided'], [4, 'already_decided'], [5, 'check_expired'], [6, 'photo_changed']] as const) {
      const over = await person(`Clip over ${status}`);
      const id = await waiting(over, { status });
      const late = await watch(id);
      expect(late.statusCode).toBe(409);
      expect(conflictReason(late)).toBe(reason);
      expect(await audits(over)).toEqual([]);
    }
    await storage.deleteObject('uploads', clipOf(user, check));
    expect((await watch(check)).statusCode).toBe(404);
    expect((await watch('99999999999')).statusCode).toBe(404);
    expect((await audits(user)).length).toBe(before);
  });

  it('stops one admin at the hourly number of clips, and counts only the ones shown', async () => {
    const watcher = (await adminAs(h, 'moderator')).accessToken;
    const check = await waiting(await person('Clip limit'));
    const once = () => admin(h, `/v1/admin/moderation/faces/${check}/clip`, {}, { method: 'POST', token: watcher, ip: ADMIN_IP });
    // Nothing shown, nothing counted.
    expect((await admin(h, `/v1/admin/moderation/faces/99999999999/clip`, {}, { method: 'POST', token: watcher, ip: ADMIN_IP })).statusCode).toBe(404);
    let shown = 0;
    let last = await once();
    for (; last.statusCode === 200; last = await once()) shown += 1;
    expect(shown).toBe(FACE_CLIPS_PER_HOUR);
    expect(last.statusCode).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    // Somebody else's count is their own.
    expect((await watch(check)).statusCode).toBe(200);
  }, 60_000);

  it('says yes: the badge, one super like, one audit row, the event, a push that says nothing, and the clip is gone', async () => {
    const user = await person('Yes');
    // They open their own profile: no badge yet.
    expect(json(await call(h, '/v1/me', { token: user.token }))['profile']).toMatchObject({ verified: false });
    const check = await waiting(user);
    expect(await filesOf(user, check)).toBe(2);
    const res = await approve(check);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    expect(adminFaceDecisionSchema.strict().parse(res.json())).toEqual({ check: { id: check, status: 'approved' }, superLike: true, sideEffects: 'done' });
    expect(await badge(user)).toBe(true);
    expect(await checkRow(check)).toMatchObject({ status: 3, reason: null });
    expect((await checkRow(check)).reviewed_by).not.toBeNull();
    expect(await superLikes(user)).toEqual({ balance: 1, credits: 1 });
    expect(await filesOf(user, check)).toBe(0);
    const trail = await audits(user);
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ action: 'verification.approve', ip: ADMIN_IP, detail: { checkId: check, reason: null, superLike: true } });
    expect(events(user, 'profile').map((event) => realtimePayloads.profile.parse(event.d))).toEqual([{ verification: 'verified' }]);
    expect(pushes(user)).toEqual([expect.objectContaining({ name: 'send', id: `send.verification.${check}`, data: { type: 'verification', userId: user.id } })]);
    // Their own profile reads it at once.
    expect(json(await call(h, '/v1/me', { token: user.token }))['profile']).toMatchObject({ verified: true });
    // An invite may have waited for it.
    expect(jobs.jobs.some((job) => job.queue === 'account' && job.name === accountJobNames.referral && job.data['userId'] === user.id)).toBe(true);
  });

  it('says no with each reason: no badge, the reason kept for the app and out of the push, and the clip is gone', async () => {
    for (const reason of verificationRejectReason.names.filter((name) => name !== 'unreadable')) {
      const user = await person(`No ${reason}`);
      const check = await waiting(user);
      const res = await reject(check, reason);
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      expect(adminFaceDecisionSchema.strict().parse(res.json())).toEqual({ check: { id: check, status: 'rejected', reason }, superLike: false, sideEffects: 'done' });
      expect(await badge(user)).toBe(false);
      expect(await checkRow(check)).toMatchObject({ status: 4, reason: verificationRejectReason.code(reason) });
      expect(await superLikes(user)).toEqual({ balance: 0, credits: 0 });
      expect(await filesOf(user, check), reason).toBe(0);
      const trail = await audits(user);
      expect(trail.map((entry) => [entry.action, entry.detail])).toEqual([['verification.reject', { checkId: check, reason }]]);
      expect(events(user, 'profile').map((event) => event.d)).toEqual([{ verification: 'refused' }]);
      expect(pushes(user).map((job) => job.data)).toEqual([{ type: 'verification', userId: user.id }]);
      expect(json(await call(h, '/v1/me/verification', { token: user.token }))).toMatchObject({ state: 'refused', reason });
    }
    const user = await person('No unreadable');
    const check = await waiting(user);
    const wrong = await reject(check, 'unreadable');
    expect(wrong.statusCode).toBe(422);
    expect((json(wrong)['errors'] as unknown[])[0]).toMatchObject({ pointer: '/reason', code: 'wrong_reason' });
    expect((await reject(check, 'ugly')).statusCode).toBe(400);
    expect((await post(`/v1/admin/moderation/faces/${check}/reject`, {})).statusCode).toBe(400);
    expect(await checkRow(check)).toMatchObject({ status: 2 });
    expect(await filesOf(user, check)).toBe(2);
  });

  it('gives one decision when two admins decide at once', async () => {
    for (let round = 0; round < 6; round += 1) {
      const user = await person(`Two ${round}`);
      const check = await waiting(user);
      const answers = await Promise.all([approve(check, 'moderator'), reject(check, 'not_same_person', 'admin'), approve(check, 'admin')]);
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409, 409]);
      for (const late of answers.filter((answer) => answer.statusCode === 409)) expect(conflictReason(late)).toBe('already_decided');
      const won = adminFaceDecisionSchema.parse(answers.find((answer) => answer.statusCode === 200)!.json());
      expect(await checkRow(check)).toMatchObject({ status: won.check.status === 'approved' ? 3 : 4 });
      expect(await badge(user)).toBe(won.check.status === 'approved');
      expect(await audits(user)).toHaveLength(1);
      expect(pushes(user)).toHaveLength(1);
      expect(events(user, 'profile')).toHaveLength(1);
      expect((await superLikes(user)).credits).toBe(won.check.status === 'approved' ? 1 : 0);
    }
  });

  it('cannot give the badge once the main photo changed since the clip was sent', async () => {
    const user = await person('Swapped', { photos: 2 });
    const check = await waiting(user);
    // The second photo becomes the main one (as PUT /v1/me/photos/order writes it).
    await db.sql.query(`UPDATE photos SET position = CASE position WHEN 0 THEN 1 ELSE 0 END WHERE user_id = $1`, [user.id]);
    expect(await checkRow(check)).toMatchObject({ status: 6 });
    for (const res of [await approve(check), await reject(check, 'other')]) {
      expect(res.statusCode).toBe(409);
      expect(conflictReason(res)).toBe('photo_changed');
    }
    expect(await badge(user)).toBe(false);
    expect(await audits(user)).toEqual([]);
    expect(pushes(user)).toEqual([]);

    // Even when nothing noted the change: the decision looks for itself, and the check stays over.
    const quiet = await person('Swapped quietly', { photos: 2 });
    const missed = await waiting(quiet);
    await db.sql.query(`ALTER TABLE photos DISABLE TRIGGER USER`);
    try {
      await db.sql.query(`UPDATE photos SET position = CASE position WHEN 0 THEN 1 ELSE 0 END WHERE user_id = $1`, [quiet.id]);
    } finally {
      await db.sql.query(`ALTER TABLE photos ENABLE TRIGGER USER`);
    }
    expect(await checkRow(missed)).toMatchObject({ status: 2 });
    const late = await approve(missed);
    expect(late.statusCode).toBe(409);
    expect(conflictReason(late)).toBe('photo_changed');
    expect(await checkRow(missed)).toMatchObject({ status: 6, due: true });
    expect(await badge(quiet)).toBe(false);
    expect(await audits(quiet)).toEqual([]);
    expect(json(await call(h, '/v1/me/verification', { token: quiet.token }))).toMatchObject({ state: 'lapsed' });
  });

  it('brings the super like once in the life of an account, and never while the switch keeps it', async () => {
    const user = await person('Twice', { photos: 2 });
    expect(adminFaceDecisionSchema.parse((await approve(await waiting(user))).json()).superLike).toBe(true);
    // Another main photo: the badge lapses and they are checked again.
    await db.sql.query(`UPDATE photos SET position = CASE position WHEN 0 THEN 1 ELSE 0 END WHERE user_id = $1`, [user.id]);
    expect(await badge(user)).toBe(false);
    expect(adminFaceDecisionSchema.parse((await approve(await waiting(user))).json()).superLike).toBe(false);
    expect(await badge(user)).toBe(true);
    expect(await superLikes(user)).toEqual({ balance: 1, credits: 1 });

    const plain = await person('No gift');
    const check = await waiting(plain);
    await setAppConfig(h, 'profile.face_check', { ...ON, super_like: false });
    try {
      expect(adminFaceDecisionSchema.parse((await approve(check)).json())).toEqual({ check: { id: check, status: 'approved' }, superLike: false, sideEffects: 'done' });
    } finally {
      await setAppConfig(h, 'profile.face_check', ON);
    }
    expect(await superLikes(plain)).toEqual({ balance: 0, credits: 0 });
  });

  it('keeps the clip of an account under a legal hold, and leaves one it could not delete to the sweep', async () => {
    const held = await person('Held');
    const kept = await waiting(held);
    await db.sql.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 1)`, [held.id]);
    expect(adminFaceDecisionSchema.parse((await reject(kept, 'not_same_person')).json()).sideEffects).toBe('done');
    expect(await filesOf(held, kept)).toBe(2);
    expect(await checkRow(kept)).toMatchObject({ status: 4, due: true });

    const user = await person('Storage away');
    const check = await waiting(user);
    const remove = storage.deleteObject.bind(storage);
    storage.deleteObject = async () => {
      throw new Error('storage is away');
    };
    try {
      const res = await approve(check);
      expect(res.statusCode).toBe(200);
      expect(adminFaceDecisionSchema.parse(res.json()).sideEffects).toBe('failed');
    } finally {
      storage.deleteObject = remove;
    }
    // The decision stands, the person is told, and the files are still due.
    expect(await badge(user)).toBe(true);
    expect(pushes(user)).toHaveLength(1);
    expect(await filesOf(user, check)).toBe(2);
    expect(await checkRow(check)).toMatchObject({ status: 3, due: true });
  });

  it('rolls back with a refused audit row: no badge, no super like, the clip still there, nothing sent', async () => {
    for (const [decision, action] of [['approve', 'verification.approve'], ['reject', 'verification.reject']] as const) {
      const user = await person(`Refused ${decision}`);
      const check = await waiting(user);
      await refuseAudit(db, action);
      const res = decision === 'approve' ? await approve(check) : await reject(check, 'other');
      expect(res.statusCode).toBe(500);
      expect(await checkRow(check)).toMatchObject({ status: 2 });
      expect(await badge(user)).toBe(false);
      expect(await superLikes(user)).toEqual({ balance: 0, credits: 0 });
      expect(await filesOf(user, check)).toBe(2);
      expect(events(user)).toEqual([]);
      expect(pushes(user)).toEqual([]);
      await refuseAudit(db);
    }
  });

  it('goes on while the check is off: who was filmed before is still looked at and answered', async () => {
    const yes = await person('Filmed before');
    const no = await person('Filmed before too');
    const [first, second] = [await waiting(yes), await waiting(no)];
    await setAppConfig(h, 'profile.face_check', { ...ON, enabled: false });
    try {
      const queue = adminFaceQueueSchema.parse((await send('/v1/admin/moderation/faces?limit=50')).json());
      expect(queue.items.map((item) => item.id)).toEqual(expect.arrayContaining([first, second]));
      const clip = await watch(first);
      expect(clip.statusCode).toBe(200);
      expect(clip.rawPayload.equals(CLIP)).toBe(true);
      expect((await approve(first)).statusCode).toBe(200);
      expect((await reject(second, 'unclear')).statusCode).toBe(200);
      expect(await badge(yes)).toBe(true);
      expect(await badge(no)).toBe(false);
      expect(await checkRow(second)).toMatchObject({ status: 4 });
      // Nobody new can send one meanwhile.
      expect((await call(h, '/v1/me/verification', { method: 'POST', token: no.token })).statusCode).toBe(404);
    } finally {
      await setAppConfig(h, 'profile.face_check', ON);
    }
  });

  it('answers a late decision with what happened to the check meanwhile', async () => {
    const expired = await person('Late');
    const over = await waiting(expired, { status: 5, hoursAgo: 200 });
    expect(conflictReason(await approve(over))).toBe('check_expired');
    const preparing = await seedFaceCheck(h, (await person('Early')).id, { status: 1, sent: true });
    expect(conflictReason(await approve(preparing))).toBe('processing');
    const unsent = await seedFaceCheck(h, (await person('Not sent')).id, { status: 1 });
    expect((await approve(unsent)).statusCode).toBe(404);
    expect((await approve('99999999999')).statusCode).toBe(404);
    const gone = await person('Deleted meanwhile');
    const check = await waiting(gone);
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone.id]);
    expect((await approve(check)).statusCode).toBe(404);
    expect((await watch(check)).statusCode).toBe(404);
    expect(await badge(gone)).toBe(false);
  });
});
