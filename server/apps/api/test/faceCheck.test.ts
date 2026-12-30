import {
  configSchema,
  FACE_CHECK_MAX_BYTES,
  meSchema,
  openedProfileCardSchema,
  preferencesSchema,
  verificationPrompt,
  verificationSchema,
  verificationTicketSchema,
  verificationUploadTicketSchema,
  type VerificationTicket,
} from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, faceCheckJobIds, faceCheckUploadKey, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STATEMENTS_HEADER } from '../src/plugins/pgBudget.js';
import { FACE_CHECK_REQUESTS_PER_HOUR, FACE_CHECK_STARTS_PER_DAY } from '../src/routes/faceCheck.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { drawFacePrompts } from '../src/services/verification.js';
import { call, json, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, startHarness, statements, type CallOptions, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { seedFaceCheck, seedPhoto } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The face check as the person's app meets it: switched off, every route of
 * it answers as a path that does not exist and "verified only" stays off;
 * switched on, a start (its two movements, who may and how often), the
 * upload (a link for the clip's exact size, never past the check), the
 * submit (the file held to its bounds, a refused one replaced by another,
 * one job however often it is sent), every state the read answers, and that
 * no answer, card or log line says where a clip is.
 */

/** An MP4's first box, `ftyp`, then video-looking bytes. */
function mp4(size: number): Buffer {
  const head = Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  return Buffer.concat([head, Buffer.alloc(size - head.length, 7)]);
}

const ON = { enabled: true, keep_days: 7, super_like: true };
const OFF = { ...ON, enabled: false };
const HOUR_MS = 3_600_000;

describe('the movements of a check', () => {
  it('are two different ones, each pair in each order', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2_000; i += 1) {
      const prompts = drawFacePrompts();
      expect(prompts).toHaveLength(2);
      expect(new Set(prompts).size).toBe(2);
      seen.add(prompts.join(','));
    }
    // 4 movements, 2 of them, the order counting: 12.
    expect(seen.size).toBe(12);
  });
});

describe.skipIf(!hasInfrastructure)('the face check (PostgreSQL, Valkey)', () => {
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
      urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'face-check-cdn-signing-key-01234567890', scheme: 'hmac' }),
    };
    h = await startHarness(db, {}, { media, jobs });
    await setAppConfig(h, 'profile.face_check', ON);
  }, 90_000);

  afterAll(async () => {
    for (const user of seeded) for (const body of h?.bodies ?? []) expect(body.includes(`"${user.id}"`), `raw id ${user.id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  /** An active person with `photos` approved photos. */
  async function person(name: string, options: { photos?: number; locale?: string } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, interestedIn: 2 });
    seeded.push(user);
    for (let position = 0; position < (options.photos ?? 1); position += 1) await seedPhoto(h, user.id, { position, status: 3 });
    return user;
  }

  const start = (user: SeededUser) => call(h, '/v1/me/verification', { method: 'POST', token: user.token });
  const submit = (user: SeededUser, checkId: string) => call(h, `/v1/me/verification/${checkId}/submit`, { method: 'POST', token: user.token });
  const codeOf = (res: LightMyRequestResponse) => res.json<{ code?: string }>().code;
  const stored = async (user: SeededUser, checkId: string) => (await storage.headObject('uploads', faceCheckUploadKey(user.publicUid, checkId))) !== null;
  const jobOf = (checkId: string) => jobs.jobs.filter((job) => job.id === faceCheckJobIds.process(checkId));

  const link = (user: SeededUser, checkId: string, bytes: unknown) => call(h, `/v1/me/verification/${checkId}/upload`, { method: 'POST', token: user.token, body: { bytes } });

  async function started(user: SeededUser): Promise<VerificationTicket> {
    const res = await start(user);
    expect(res.statusCode, res.body).toBe(201);
    return verificationTicketSchema.strict().parse(res.json());
  }

  async function linked(user: SeededUser, checkId: string, bytes: number) {
    const res = await link(user, checkId, bytes);
    expect(res.statusCode, res.body).toBe(201);
    return verificationUploadTicketSchema.strict().parse(res.json()).upload;
  }

  /** The clip as the app sends it: a link for its size, then the PUT. */
  async function film(user: SeededUser, checkId: string, file: Buffer = mp4(4_096)): Promise<void> {
    storage.upload((await linked(user, checkId, file.length)).url, file, 'video/mp4');
  }

  async function where(user: SeededUser, options: CallOptions = {}) {
    const res = await call(h, '/v1/me/verification', { token: user.token, ...options });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(res.headers['cache-control']).toBe('no-store');
    return verificationSchema.strict().parse(res.json());
  }

  it('does not exist while it is off: every route answers as an unknown path does, whoever asks and whatever is sent', async () => {
    const user = await person('Off');
    const check = await started(user);
    await film(user, check.checkId);
    await setAppConfig(h, 'profile.face_check', OFF);
    try {
      const headerNames = (res: LightMyRequestResponse) => Object.keys(res.headers).filter((name) => name !== STATEMENTS_HEADER).sort();
      const routes: [method: 'GET' | 'POST', url: string][] = [
        ['GET', '/v1/me/verification'],
        ['POST', '/v1/me/verification'],
        ['POST', `/v1/me/verification/${check.checkId}/upload`],
        ['POST', `/v1/me/verification/${check.checkId}/submit`],
        ['POST', '/v1/me/verification/not-an-id/submit'],
        ['GET', '/v1/admin/moderation/faces'],
        ['GET', '/v1/admin/moderation/faces?limit=nonsense'],
        ['POST', `/v1/admin/moderation/faces/${check.checkId}/clip`],
        ['POST', `/v1/admin/moderation/faces/${check.checkId}/approve`],
        ['POST', `/v1/admin/moderation/faces/${check.checkId}/reject`],
      ];
      for (const [method, url] of routes) {
        for (const token of [user.token, undefined, 'not-a-token']) {
          const options: CallOptions = { method, ...(token ? { token } : {}), ...(method === 'POST' && url.includes('admin') ? { body: { nonsense: true } } : {}) };
          const off = await call(h, url, options);
          const unknown = await call(h, url.replace('verification', 'nothing-here').replace('faces', 'nothing-here'), options);
          expect(unknown.statusCode).toBe(404);
          expect(off.statusCode, `${method} ${url}`).toBe(404);
          const { requestId: _a, instance, detail, ...rest } = json(off);
          const { requestId: _b, instance: _i, detail: _d, ...same } = json(unknown);
          expect(rest).toEqual(same);
          const path = url.split('?')[0]!;
          expect(instance).toBe(path);
          expect(detail).toBe(`No route for ${method} ${path}`);
          expect(headerNames(off)).toEqual(headerNames(unknown));
          expect(statements(off)).toBe(0);
        }
      }
      expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).verification).toEqual({ enabled: false });
      expect((await row<{ status: number; sent: boolean }>(db, `SELECT status, submitted_at IS NOT NULL AS sent FROM verifications WHERE id = $1`, [check.checkId]))).toEqual({ status: 1, sent: false });
      expect(jobOf(check.checkId)).toEqual([]);
    } finally {
      await setAppConfig(h, 'profile.face_check', ON);
    }
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).verification).toEqual({ enabled: true });
    // Back on, the check that was under way goes on.
    expect((await submit(user, check.checkId)).statusCode).toBe(202);
  });

  it('keeps "verified only" off while the check is off, and lets it on with it', async () => {
    const user = await person('Filter');
    const flags = async () => (await row<{ f: number }>(db, 'SELECT flags AS f FROM preferences WHERE user_id = $1', [user.id])).f;
    const own = async () => meSchema.parse((await call(h, '/v1/me', { token: user.token })).json()).preferences?.verifiedOnly;
    const on = await call(h, '/v1/me/preferences', { method: 'PATCH', token: user.token, body: { verifiedOnly: true } });
    expect(preferencesSchema.parse(on.json()).verifiedOnly).toBe(true);
    expect(await flags()).toBe(2);
    expect(await own()).toBe(true);
    // Something else changed, nothing said about it: it stays.
    expect(preferencesSchema.parse((await call(h, '/v1/me/preferences', { method: 'PATCH', token: user.token, body: { ageMin: 20 } })).json()).verifiedOnly).toBe(true);

    await setAppConfig(h, 'profile.face_check', OFF);
    try {
      // The stored wish is not shown and, with the next change, forgotten.
      expect(await own()).toBe(false);
      expect(await flags()).toBe(2);
      expect(preferencesSchema.parse((await call(h, '/v1/me/preferences', { method: 'PATCH', token: user.token, body: { verifiedOnly: true } })).json()).verifiedOnly).toBe(false);
      expect(await flags()).toBe(0);
    } finally {
      await setAppConfig(h, 'profile.face_check', ON);
    }
    expect(await own()).toBe(false);
  });

  it('starts with two movements the server kept and an hour to send the clip, in one statement', async () => {
    const user = await person('Start');
    expect(await where(user)).toEqual({ state: 'none', superLike: true });
    const res = await start(user);
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(1);
    expect(res.headers['cache-control']).toBe('no-store');
    const ticket = verificationTicketSchema.strict().parse(res.json());
    const left = Date.parse(ticket.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(59 * 60_000);
    expect(left).toBeLessThan(61 * 60_000);
    const kept = await row<{ status: number; method: number; prompts: number[]; photo: boolean }>(
      db,
      `SELECT v.status, v.method, v.prompts, v.photo_id = (SELECT p.id FROM photos p WHERE p.user_id = v.user_id AND p.position = 0) AS photo FROM verifications v WHERE v.id = $1`,
      [ticket.checkId],
    );
    expect(kept).toEqual({ status: 1, method: 2, prompts: ticket.prompts.map((prompt) => verificationPrompt.code(prompt)), photo: true });

    expect(await where(user)).toEqual({ state: 'started', checkId: ticket.checkId, expiresAt: ticket.expiresAt, superLike: true });
  });

  it('gives the filmed clip a private link for exactly its size, which storage then holds it to', async () => {
    const user = await person('Link');
    const { checkId } = await started(user);
    const res = await link(user, checkId, 1_800_000);
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(1);
    expect(res.headers['cache-control']).toBe('no-store');
    const { upload } = verificationUploadTicketSchema.strict().parse(res.json());
    expect(upload.method).toBe('PUT');
    expect(upload.url).toContain(`/uploads/${faceCheckUploadKey(user.publicUid, checkId)}?`);
    expect(upload.headers).toEqual({ 'Content-Type': 'video/mp4', 'Content-Length': '1800000' });
    const left = Date.parse(upload.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(14 * 60_000);
    expect(left).toBeLessThanOrEqual(15 * 60_000);
    for (const size of [1, 1_799_999, 1_800_001, 5_000_000]) expect(() => storage.upload(upload.url, Buffer.alloc(size), 'video/mp4'), `${size} bytes`).toThrow(/content length/);
    expect(await stored(user, checkId)).toBe(false);
    storage.upload(upload.url, mp4(1_800_000), 'video/mp4');

    // Filmed again: a link for the new clip, in the place of the first; neither costs a start.
    await film(user, checkId, mp4(900_000));
    expect((await storage.headObject('uploads', faceCheckUploadKey(user.publicUid, checkId)))?.size).toBe(900_000);
    expect(await rows(db, `SELECT 1 FROM verifications WHERE user_id = $1`, [user.id])).toHaveLength(1);

    // More than a clip may have: no link, and nothing asked of the database.
    const large = await link(user, checkId, FACE_CHECK_MAX_BYTES + 1);
    expect(large.statusCode).toBe(413);
    expect(codeOf(large)).toBe('payload_too_large');
    expect(statements(large)).toBe(0);
    expect((await linked(user, checkId, FACE_CHECK_MAX_BYTES)).headers['Content-Length']).toBe('2500000');
    for (const bytes of [0, -1, 1.5, '4096', null]) expect(codeOf(await link(user, checkId, bytes)), String(bytes)).toBe('validation_failed');
  });

  it('gives no link that outlives the check, and none for a check that is sent, over, replaced or somebody else\'s', async () => {
    const user = await person('Late link');
    const other = await person('Other link');
    const first = await started(user);
    const { checkId } = await started(user);
    const none = async (who: SeededUser, id: string) => {
      const res = await link(who, id, 4_096);
      expect(res.statusCode, res.body).toBe(404);
      expect(codeOf(res)).toBe('not_found');
    };
    await none(user, first.checkId);
    await none(other, checkId);
    await none(user, '99999999999');

    const endsIn = (minutes: number) => db.sql.query(`UPDATE verifications SET media_purge_at = now() + make_interval(mins => $2) WHERE id = $1`, [checkId, minutes]);
    await endsIn(10);
    const left = Date.parse((await linked(user, checkId, 4_096)).expiresAt) - Date.now();
    // Two minutes before the check: what was begun in its last second has arrived when the sweep comes.
    expect(left).toBeGreaterThan(7 * 60_000);
    expect(left).toBeLessThanOrEqual(8 * 60_000);
    await endsIn(2);
    await none(user, checkId);
    await endsIn(60);
    await film(user, checkId);
    expect((await submit(user, checkId)).statusCode).toBe(202);
    await none(user, checkId);
  });

  it('gives a fresh check in place of one that was not sent, three times in 24 hours', async () => {
    const user = await person('Again');
    const first = await started(user);
    await film(user, first.checkId);
    const second = await started(user);
    expect(second.checkId).not.toBe(first.checkId);
    // The first is over, whatever was uploaded for it.
    const old = await submit(user, first.checkId);
    expect(old.statusCode).toBe(404);
    expect(jobOf(first.checkId)).toEqual([]);
    const third = await started(user);
    expect(await where(user)).toMatchObject({ state: 'started', checkId: third.checkId, nextStartAt: expect.any(String) as string });

    const fourth = await start(user);
    expect(fourth.statusCode).toBe(429);
    const ext = problemExt('quota_exceeded', fourth.json());
    expect(ext).toMatchObject({ feature: 'face_check', canBuy: false });
    const startedAt = (await row<{ ms: string }>(db, `SELECT (extract(epoch FROM id_time($1::bigint)) * 1000)::bigint::text AS ms`, [first.checkId])).ms;
    expect(Math.abs(Date.parse(String(ext['resetsAt'])) - (Number(startedAt) + 24 * HOUR_MS))).toBeLessThan(1_000);
    // The third is still there to be sent.
    await film(user, third.checkId);
    expect((await submit(user, third.checkId)).statusCode).toBe(202);
  });

  it('counts the starts of a day that were made, free ones too, and none that was refused', async () => {
    const user = await person('Eager', { photos: 0 });
    for (let i = 0; i <= FACE_CHECK_STARTS_PER_DAY; i += 1) expect(codeOf(await start(user)), `tap ${i + 1}`).toBe('main_photo_required');
    await seedPhoto(h, user.id, { position: 0, status: 3 });
    // Each comes back unreadable, which costs none of the three: these are bounded by the day alone.
    for (let i = 0; i < FACE_CHECK_STARTS_PER_DAY; i += 1) {
      const { checkId } = await started(user);
      await db.sql.query(`UPDATE verifications SET submitted_at = now(), decided_at = now(), status = 4, reject_reason = 5 WHERE id = $1`, [checkId]);
    }
    const over = await start(user);
    expect(over.statusCode).toBe(429);
    expect(codeOf(over)).toBe('rate_limited');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(23 * 3_600);
    expect(await rows(db, `SELECT 1 FROM verifications WHERE user_id = $1`, [user.id])).toHaveLength(FACE_CHECK_STARTS_PER_DAY);
  });

  it('bounds what an account may ask of each route in an hour, whatever the answer was', async () => {
    const [user, other] = [await person('Busy hand'), await person('Calm hand')];
    const { checkId } = await started(user);
    for (let i = 0; i < FACE_CHECK_REQUESTS_PER_HOUR; i += 1) expect((await link(user, checkId, i % 2 === 0 ? 4_096 : FACE_CHECK_MAX_BYTES + 1)).statusCode).toBe(i % 2 === 0 ? 201 : 413);
    const over = await link(user, checkId, 4_096);
    expect(over.statusCode).toBe(429);
    expect(codeOf(over)).toBe('rate_limited');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Each route counts for itself, and each account.
    expect(codeOf(await submit(user, checkId))).toBe('upload_missing');
    expect((await linked(other, (await started(other)).checkId, 4_096)).method).toBe('PUT');
  });

  it('refuses a start without an approved main photo, while one is with the team, and once verified', async () => {
    const bare = await person('Bare', { photos: 0 });
    const none = await start(bare);
    expect(none.statusCode).toBe(422);
    expect(codeOf(none)).toBe('main_photo_required');
    // One in review in the first place, an approved one after it: still none to compare with.
    await seedPhoto(h, bare.id, { position: 0, status: 2 });
    await seedPhoto(h, bare.id, { position: 1, status: 3 });
    expect(codeOf(await start(bare))).toBe('main_photo_required');
    expect(await rows(db, `SELECT 1 FROM verifications WHERE user_id = $1`, [bare.id])).toEqual([]);

    const busy = await person('Busy');
    await seedFaceCheck(h, busy.id);
    const open = await start(busy);
    expect(open.statusCode).toBe(409);
    expect(codeOf(open)).toBe('face_check_open');

    const done = await person('Done');
    await seedFaceCheck(h, done.id, { status: 3 });
    const again = await start(done);
    expect(again.statusCode).toBe(409);
    expect(codeOf(again)).toBe('already_verified');

    const outside = await call(h, '/v1/me/verification', { method: 'POST' });
    expect(outside.statusCode).toBe(401);
  });

  it('hands a clip to the team once: checked, one job, the same answer however often it is asked', async () => {
    const user = await person('Send');
    const ticket = await started(user);
    const early = await submit(user, ticket.checkId);
    expect(early.statusCode).toBe(422);
    expect(codeOf(early)).toBe('upload_missing');
    expect((await where(user)).state).toBe('started');

    await film(user, ticket.checkId, mp4(1_800_000));
    const res = await submit(user, ticket.checkId);
    expect(res.statusCode, res.body).toBe(202);
    expect(statements(res)).toBe(3);
    const answer = verificationSchema.strict().parse(res.json());
    expect(answer).toEqual({ state: 'pending', checkId: ticket.checkId, sentAt: expect.any(String) as string, superLike: true });
    expect(jobOf(ticket.checkId)).toEqual([
      expect.objectContaining({ queue: 'video', name: 'face-process', data: { checkId: ticket.checkId, userId: user.id }, options: { attempts: 3, backoffMs: 15_000 } }),
    ]);
    const kept = await row<{ days: number }>(db, `SELECT round(extract(epoch FROM media_purge_at - submitted_at) / 86400)::int AS days FROM verifications WHERE id = $1`, [ticket.checkId]);
    expect(kept.days).toBe(7);

    // The answer was lost and the app sends it again; the worker has taken the upload meanwhile.
    await storage.deleteObject('uploads', faceCheckUploadKey(user.publicUid, ticket.checkId));
    const repeat = await submit(user, ticket.checkId);
    expect(repeat.statusCode).toBe(202);
    expect(repeat.json()).toEqual(res.json());
    expect(jobOf(ticket.checkId)).toHaveLength(1);
    expect(await where(user)).toEqual(answer);
    expect(codeOf(await start(user))).toBe('face_check_open');
  });

  it('refuses a file that is too large or no video, deletes it, and takes another one for the same check', async () => {
    const user = await person('Bad file');
    const ticket = await started(user);
    for (const [file, status, code] of [
      [mp4(2_500_001), 413, 'payload_too_large'],
      [Buffer.alloc(4_096, 1), 415, 'unsupported_media_type'],
      [Buffer.alloc(0), 415, 'unsupported_media_type'],
    ] as const) {
      // Put there past the link, as storage that does not hold an upload to its size would take it.
      await storage.putObject('uploads', faceCheckUploadKey(user.publicUid, ticket.checkId), file, { contentType: 'video/mp4' });
      const res = await submit(user, ticket.checkId);
      expect(res.statusCode, `${file.length} bytes`).toBe(status);
      expect(codeOf(res)).toBe(code);
      expect(await stored(user, ticket.checkId)).toBe(false);
      expect((await where(user)).state).toBe('started');
    }
    expect(jobOf(ticket.checkId)).toEqual([]);
    await film(user, ticket.checkId, mp4(2_500_000));
    expect((await submit(user, ticket.checkId)).statusCode).toBe(202);
  });

  it('asks for the main photo again when it is gone at the submit, and answers 404 for a check that is not theirs or is over', async () => {
    const user = await person('Photo gone');
    const other = await person('Other');
    const ticket = await started(user);
    await film(user, ticket.checkId);
    const foreign = await submit(other, ticket.checkId);
    expect(foreign.statusCode).toBe(404);
    expect(codeOf(foreign)).toBe('not_found');
    expect((await submit(user, '99999999999')).statusCode).toBe(404);
    expect((await submit(user, 'abc')).statusCode).toBe(400);

    await db.sql.query(`UPDATE photos SET status = 4, reject_reason = 2 WHERE user_id = $1`, [user.id]);
    const res = await submit(user, ticket.checkId);
    expect(res.statusCode).toBe(422);
    expect(codeOf(res)).toBe('main_photo_required');
    expect(jobOf(ticket.checkId)).toEqual([]);

    // An hour later it is over.
    await db.sql.query(`UPDATE photos SET status = 3, reject_reason = NULL WHERE user_id = $1`, [user.id]);
    await db.sql.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [ticket.checkId]);
    expect((await submit(user, ticket.checkId)).statusCode).toBe(404);
    expect((await where(user)).state).toBe('none');
  });

  it('says every state in the words the app needs', async () => {
    const at = expect.any(String) as string;
    const refused = await person('Refused');
    await seedFaceCheck(h, refused.id, { status: 4, reason: 3, hoursAgo: 2 });
    expect(await where(refused)).toEqual({ state: 'refused', sentAt: at, decidedAt: at, reason: 'unclear', reasonText: 'The clip was too dark or blurry. Try again in good light.', superLike: true });
    expect((await where(refused, { headers: { 'accept-language': 'fa' } })).reasonText).toBe('ویدیو تاریک یا ناواضح بود. یه جای پرنور دوباره بگیر.');
    // The panel's own words, when it has some.
    await db.sql.query(`INSERT INTO i18n_strings (locale, key, value) VALUES ('fa', 'face.reject.3', 'نور کم بود.') ON CONFLICT DO NOTHING`);
    await setAppConfig(h, 'profile.face_check', ON);
    expect((await where(refused, { headers: { 'accept-language': 'fa' } })).reasonText).toBe('نور کم بود.');

    // Three noes within a day: when the next start is allowed.
    const thrice = await person('Thrice');
    for (const hoursAgo of [9, 6, 3]) await seedFaceCheck(h, thrice.id, { status: 4, reason: 1, hoursAgo });
    const wait = await where(thrice);
    expect(wait.state).toBe('refused');
    expect(Math.abs(Date.parse(wait.nextStartAt!) - (Date.now() + 15 * HOUR_MS))).toBeLessThan(60_000);
    expect(codeOf(await start(thrice))).toBe('quota_exceeded');
    // A clip that could not be opened is not one of the three.
    const free = await person('Free');
    for (const hoursAgo of [9, 6]) await seedFaceCheck(h, free.id, { status: 4, reason: 1, hoursAgo });
    for (const hoursAgo of [5, 4, 3]) await seedFaceCheck(h, free.id, { status: 4, reason: 5, hoursAgo });
    const opened = await where(free);
    expect(opened).toMatchObject({ state: 'refused', reason: 'unreadable' });
    expect(opened.nextStartAt).toBeUndefined();
    expect((await start(free)).statusCode).toBe(201);

    const lapsed = await person('Lapsed');
    await seedFaceCheck(h, lapsed.id, { status: 6, hoursAgo: 30 });
    expect(await where(lapsed)).toEqual({ state: 'lapsed', decidedAt: at, superLike: true });
    // Nobody looked in time: nothing was decided, and a new one costs nothing.
    const expired = await person('Expired');
    await seedFaceCheck(h, expired.id, { status: 5, hoursAgo: 10 });
    expect(await where(expired)).toEqual({ state: 'none', expiredAt: at, superLike: true });
    // A start that was never sent leaves what was true before it.
    const shy = await person('Shy');
    await seedFaceCheck(h, shy.id, { status: 4, reason: 2, hoursAgo: 20 });
    await seedFaceCheck(h, shy.id, { status: 5, sent: false, hoursAgo: 5 });
    expect(await where(shy)).toMatchObject({ state: 'refused', reason: 'prompts_not_followed' });

    const verified = await person('Verified');
    await seedFaceCheck(h, verified.id, { status: 3 });
    expect(await where(verified)).toEqual({ state: 'verified', decidedAt: at, superLike: true });
    // The super like came already, or the switch brings none.
    await db.sql.query(`INSERT INTO wallet_ledger (id, user_id, delta, balance_after, item, store, reason) VALUES (id_next(), $1, 1, 1, 1, 0, 10)`, [refused.id]);
    expect((await where(refused)).superLike).toBe(false);
    await setAppConfig(h, 'profile.face_check', { ...ON, super_like: false });
    try {
      expect((await where(lapsed)).superLike).toBe(false);
    } finally {
      await setAppConfig(h, 'profile.face_check', ON);
    }
  });

  it('keeps a sent check when its job cannot be queued, and starts nothing without storage', async () => {
    const user = await person('Queue down');
    const ticket = await started(user);
    await film(user, ticket.checkId);
    jobs.failWith = new Error('no queue');
    try {
      const res = await submit(user, ticket.checkId);
      expect(res.statusCode, res.body).toBe(202);
      expect(verificationSchema.parse(res.json()).state).toBe('pending');
    } finally {
      jobs.failWith = null;
    }
    expect(h.logs.some((line) => line.includes('the sweep queues it'))).toBe(true);

    const waitingUser = await person('Storage down');
    const next = await started(waitingUser);
    const head = storage.headObject.bind(storage);
    storage.headObject = async () => {
      throw new Error('storage is away');
    };
    try {
      const res = await submit(waitingUser, next.checkId);
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('30');
    } finally {
      storage.headObject = head;
    }
    expect((await where(waitingUser)).state).toBe('started');
  });

  it('says nowhere where a clip is: not in a card, the own view, the state or a log line', async () => {
    const viewer = await person('Viewer');
    const user = await person('Shown');
    const ticket = await started(user);
    await film(user, ticket.checkId);
    expect((await submit(user, ticket.checkId)).statusCode).toBe(202);
    const own = await call(h, '/v1/me', { token: user.token });
    expect((await call(h, '/v1/me', { token: viewer.token })).statusCode).toBe(200);
    const card = await call(h, `/v1/profiles/${user.publicUid}`, { token: viewer.token });
    expect(openedProfileCardSchema.parse(card.json()).verified).toBe(false);
    const state = await call(h, '/v1/me/verification', { token: user.token });
    // The upload's link alone names a place, once, to the person whose clip it is.
    const paths = /fcu\/|\/fc\/|fc\/[0-9A-Za-z]/;
    for (const res of [own, card, state]) expect(res.body).not.toMatch(paths);
    expect(card.body).not.toContain(ticket.checkId);
    for (const line of h.logs) expect(line).not.toMatch(paths);
  });
});
