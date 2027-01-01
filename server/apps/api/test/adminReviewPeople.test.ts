import {
  adminReviewDecideSchema,
  adminReviewPeopleSchema,
  adminTextQueueSchema,
  realtimePayloads,
  userChannel,
  type AdminReviewDecision,
  type AdminReviewItem,
  type AdminReviewPart,
  type AdminReviewPartKind,
  type RealtimeEnvelope,
} from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, FakeRealtimePublisher, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REVIEW_PEOPLE_PER_HOUR } from '../src/routes/adminReviewPeople.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { reloadConfig, seedFaceCheck, seedPhoto, seedPrompts, seedTexts, seedVideo } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';
import { waitUntil } from './systemSupport.js';

/**
 * Judging a person once, on PostgreSQL and Valkey: everything of a person
 * that waits on one card and nothing the queues do not show, the longest
 * waiting first, one audit row a part with the queues' own actions, a part
 * decided meanwhile told as such while the rest holds (nothing judged twice,
 * two helpers at once included), nothing decided that was not pressed,
 * nobody judged who left, what can be refused refused before the first
 * write, and the statement counts.
 */

const ADMIN_IP = '93.184.216.34';

describe.skipIf(!hasInfrastructure)('admin: judging a person once', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'admin-people-cdn-signing-key-012345', scheme: 'hmac' }),
  };
  const tokens = new Map<string, string>();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, { RATE_LIMIT_MAX: '100000' }, { jobs: new MemoryJobProducer(), realtime, media });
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
    // Every test starts with nobody waiting.
    await db.sql.query(`UPDATE photos SET status = 3 WHERE status = 2`);
    await db.sql.query(`UPDATE profile_videos SET status = 3 WHERE status = 2`);
    await db.sql.query(`UPDATE verifications SET status = 5 WHERE status = 2`);
    await db.sql.query(`UPDATE profiles SET text_state = 2 WHERE text_state = 1`);
    await db.sql.query(`UPDATE profile_prompts SET status = 2 WHERE status = 1`);
    await db.sql.query(`UPDATE profile_openers SET status = 2 WHERE status = 1`);
    await db.sql.query(`UPDATE users SET status = 3 WHERE status = 2`);
  });

  async function person(name: string, options: { status?: number; locale?: string } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, ...(options.status ? { status: options.status } : {}) });
    rawIds.push(user.id);
    if (options.locale) await db.sql.query(`UPDATE users SET locale = $2 WHERE id = $1`, [user.id, options.locale]);
    return user;
  }

  /** Somebody new with one of everything: two photos, a clip, words, and (with an approved main photo) a face check. */
  async function whole(name: string, options: { face?: boolean; review?: boolean } = {}) {
    const user = await person(name, options.review ? { status: 2 } : {});
    const main = options.face ? await seedPhoto(h, user.id, { position: 0, status: 3 }) : null;
    const photos = [await seedPhoto(h, user.id, { position: 1 }), await seedPhoto(h, user.id, { position: 2 })];
    const video = await seedVideo(h, user.id);
    const face = options.face ? await seedFaceCheck(h, user.id) : null;
    await seedPrompts(h, user.id, [{ position: 0, answer: 'Tea with a friend' }]);
    await seedTexts(h, user.id, { about: 'I like walking in the rain.', job: 'Teacher' });
    return { user, main, photos, video, face };
  }

  async function send(url: string, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, { token: tokens.get(role)!, ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  async function decide(user: SeededUser, parts: readonly AdminReviewDecision[], role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, `/v1/admin/moderation/people/${user.publicUid}/decide`, { parts }, { token: tokens.get(role)!, method: 'POST', ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  const list = async (query = '') => {
    const response = await send(`/v1/admin/moderation/people${query}`);
    expect(response.statusCode, response.body).toBe(200);
    return adminReviewPeopleSchema.parse(response.json());
  };
  const cardOf = async (user: SeededUser): Promise<AdminReviewItem | undefined> => (await list('?limit=50')).items.find((item) => item.user.id === user.publicUid);
  const part = <K extends AdminReviewPartKind>(item: AdminReviewItem | undefined, kind: K) => item?.parts.find((p): p is Extract<AdminReviewPart, { kind: K }> => p.kind === kind);
  const outcomes = (response: LightMyRequestResponse) => {
    expect(response.statusCode, response.body).toBe(200);
    return adminReviewDecideSchema.parse(response.json()).results.map((r) => [r.kind, r.outcome, ...(r.why ? [r.why] : [])]);
  };
  /** The actions of every audit row about the person. */
  const auditOf = async (user: SeededUser) =>
    (await db.sql.query<{ action: string }>(`SELECT action FROM audit_log WHERE target_type = 1 AND target_id = $1 ORDER BY action`, [user.id])).rows.map((r) => r.action);
  const events = (user: SeededUser): RealtimeEnvelope[] => realtime.on(userChannel(user.publicUid));
  const photoStatus = async (id: string) => (await row<{ status: number }>(db, 'SELECT status FROM photos WHERE id = $1', [id])).status;

  // ─── The card ─────────────────────────────────────────────────────────

  it('puts everything of a person that waits on one card, and nothing of them the queues do not show but the year of birth and the city', async () => {
    const { user, main, photos, video, face } = await whole('Whole', { face: true });
    await db.sql.query(`UPDATE users SET birth_date = '1995-03-20', gender = 1 WHERE id = $1`, [user.id]);
    const city = h.app.cities.search('Shiraz', 'en')[0]!;
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo)
       VALUES ($1, '608692970769612799', $2, 1, 'IR', ST_SetSRID(ST_MakePoint(52.53, 29.61), 4326)::geography)`,
      [user.id, city.id],
    );
    const response = await send('/v1/admin/moderation/people');
    expect(statements(response)).toBe(2);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = adminReviewPeopleSchema.parse(response.json());
    expect(body).toMatchObject({ waiting: 1, nextCursor: null });
    const item = body.items[0]!;
    expect(item.parts.map((p) => [p.kind, p.kind === 'text' ? null : p.id])).toEqual([
      ['photo', photos[0]],
      ['photo', photos[1]],
      ['video', video],
      ['face', face],
      ['text', null],
    ]);
    // Born on the 29th of Esfand 1373: the Persian year is not the Gregorian one's usual partner.
    expect(item.user).toMatchObject({ id: user.publicUid, name: 'Whole', gender: 'woman', birthYear: { persian: 1373, gregorian: 1995 }, city: { en: 'Shiraz' } });
    expect(item.photos.map((p) => p.id)).toEqual([main]);
    expect(item.waitingSince).toBe(item.parts.map((p) => p.at).sort()[0]);
    expect(body.oldestAt).toBe(item.waitingSince);
    expect(part(item, 'text')).toMatchObject({ about: { text: 'I like walking in the rain.', state: 'checking' }, job: { text: 'Teacher' }, prompts: [{ answer: 'Tea with a friend' }] });

    // Nothing more than this leaves the server: no phone, no birth date, no place, no address.
    expect(Object.keys(json(response)).sort()).toEqual(['items', 'nextCursor', 'oldestAt', 'waiting']);
    const raw = (json(response)['items'] as Record<string, unknown>[])[0]!;
    expect(Object.keys(raw).sort()).toEqual(['parts', 'photos', 'user', 'waitingSince']);
    expect(Object.keys(raw['user'] as object).sort()).toEqual(['age', 'birthYear', 'city', 'country', 'gender', 'id', 'joinedAt', 'locale', 'name', 'photoUrl', 'status', 'verified']);
    const keys: Record<string, string[]> = Object.fromEntries((raw['parts'] as Record<string, unknown>[]).map((p) => [String(p['kind']), Object.keys(p).sort()]));
    expect(keys).toEqual({
      photo: ['at', 'hasFace', 'height', 'id', 'kind', 'modFlags', 'position', 'thumbUrl', 'url', 'width'],
      video: ['at', 'durationMs', 'height', 'id', 'kind', 'modFlags', 'posterUrl', 'url', 'width'],
      face: ['at', 'durationMs', 'expiresAt', 'id', 'kind', 'prompts'],
      text: ['about', 'at', 'id', 'job', 'kind', 'prompts'],
    });
    expect(response.body).not.toContain('1995-03-20');
    // The place in the seeded row; a time of the answer may well hold the same digits.
    expect(response.body.replace(/"[\d-]{10}T[\d:.]+Z"/g, '')).not.toMatch(/52\.5|29\.6/);
  });

  it('lists who is shown to nobody yet first, then the longest waiting, a page at a time; a deleted account and a photo being prepared are not in it', async () => {
    const people: SeededUser[] = [];
    for (let i = 0; i < 5; i += 1) people.push(await person(`Row ${i}`));
    const [a, b, c, d, e] = people as [SeededUser, SeededUser, SeededUser, SeededUser, SeededUser];
    const hours = (n: number) => `now() - interval '${n} hours'`;
    await seedVideo(h, a.id);
    await db.sql.query(`UPDATE profile_videos SET created_at = ${hours(2)} WHERE user_id = $1`, [a.id]);
    await seedPhoto(h, a.id, { position: 1 });
    await seedTexts(h, b.id, { about: 'Hello there' });
    await db.sql.query(`ALTER TABLE profiles DISABLE TRIGGER profiles_touch`);
    await db.sql.query(`UPDATE profiles SET updated_at = ${hours(9)} WHERE user_id = $1`, [b.id]);
    await db.sql.query(`ALTER TABLE profiles ENABLE TRIGGER profiles_touch`);
    await seedPhoto(h, c.id, { status: 1 });
    await seedPhoto(h, d.id, { position: 0, status: 3 });
    await seedFaceCheck(h, d.id, { hoursAgo: 5 });
    const gone = await person('Row deleted', { status: 7 });
    await seedPhoto(h, gone.id);
    await seedPhoto(h, e.id);

    const first = await list('?limit=2');
    expect(first.items.map((i) => i.user.id)).toEqual([a.publicUid, e.publicUid]);
    expect(first.waiting).toBe(4);
    const second = await list(`?limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map((i) => i.user.id)).toEqual([b.publicUid, d.publicUid]);
    expect(second.nextCursor).toBeNull();
    expect(part(first.items[0], 'photo')).toBeDefined();
    expect((await send('/v1/admin/moderation/people?cursor=bm9wZQ')).statusCode).toBe(400);
  });

  it('answers a page of ten with two statements, however much waits on it', async () => {
    for (let i = 0; i < 11; i += 1) await whole(`Page ${i}`);
    const response = await send('/v1/admin/moderation/people');
    const body = adminReviewPeopleSchema.parse(response.json());
    expect(body.items).toHaveLength(10);
    expect(body.waiting).toBe(11);
    expect(body.nextCursor).not.toBeNull();
    expect(statements(response)).toBe(2);
  });

  it('is empty when nobody waits, and closed to who may not read the queues', async () => {
    expect(await list()).toEqual({ items: [], nextCursor: null, waiting: 0 });
    for (const role of ['support', 'analyst']) expect((await send('/v1/admin/moderation/people', role)).statusCode).toBe(403);
    const user = await person('Closed');
    const photo = await seedPhoto(h, user.id);
    for (const role of ['support', 'analyst']) expect((await decide(user, [{ kind: 'photo', id: photo, decision: 'approve' }], role)).statusCode).toBe(403);
    expect(await photoStatus(photo)).toBe(2);
  });

  it('marks the words of the banned list in what waits, here and in the text queue', async () => {
    await db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (2, 2, 31, 'تلگرام'), (3, 2, 31, '09[0-9]{9}'), (2, 1, 31, 'چای')`);
    await reloadConfig(h);
    try {
      const user = await person('Caught');
      await seedTexts(h, user.id, { about: 'چای دوست دارم، توی «تِلگرام» پیام بده.', job: 'معلم' });
      await seedPrompts(h, user.id, [
        { position: 0, answer: 'زنگ بزن ۰۹۱۲۳۴۵۶۷۸۹ لطفا' },
        { position: 1, answer: 'قبلا هم تلگرام گفته‌ام', status: 2 },
      ]);
      const caught = part(await cardOf(user), 'text')?.caught;
      const about = 'چای دوست دارم، توی «تِلگرام» پیام بده.';
      const answer = 'زنگ بزن ۰۹۱۲۳۴۵۶۷۸۹ لطفا';
      // A word that only asks (severity 1) sends nothing to a human, and an answer already approved is not looked at again.
      expect(caught).toEqual({
        about: [[about.indexOf('تِ'), about.indexOf('»')]],
        prompts: [{ position: 0, ranges: [[answer.indexOf('۰'), answer.indexOf(' لطفا')]] }],
      });
      const texts = await send('/v1/admin/moderation/texts');
      expect(statements(texts)).toBe(2);
      const queue = adminTextQueueSchema.parse(texts.json());
      expect(queue.waiting).toBe(1);
      expect(queue.oldestAt).toBeDefined();
      expect(queue.items[0]?.caught).toEqual(caught);
    } finally {
      await db.sql.query(`DELETE FROM banned_terms WHERE term IN ('تلگرام', '09[0-9]{9}', 'چای')`);
      await reloadConfig(h);
    }
  });

  // ─── Deciding ─────────────────────────────────────────────────────────

  it("decides each part with its queue's own statement, audit row and word to the person", async () => {
    const { user, photos, video, face } = await whole('Judged', { face: true });
    const words = part(await cardOf(user), 'text')!;
    const response = await decide(user, [
      { kind: 'photo', id: photos[0]!, decision: 'approve' },
      { kind: 'photo', id: photos[1]!, decision: 'reject', reason: 'text_or_contact' },
      { kind: 'video', id: video, decision: 'approve' },
      { kind: 'face', id: face!, decision: 'approve' },
      { kind: 'text', id: words.id, decision: 'reject', reason: 'offensive', pieces: { prompts: [0] } },
    ]);
    expect(outcomes(response)).toEqual([
      ['photo', 'done'],
      ['photo', 'done'],
      ['video', 'done'],
      ['face', 'done'],
      ['text', 'done'],
    ]);
    // What waits, then photo 2 + 2, clip 2, face 2, words 2.
    expect(statements(response)).toBe(11);
    expect(await auditOf(user)).toEqual(['photo.approve', 'photo.reject', 'text.reject', 'verification.approve', 'video.approve']);
    expect(await photoStatus(photos[0]!)).toBe(3);
    expect(await photoStatus(photos[1]!)).toBe(4);
    expect(await row(db, `SELECT text_state, (SELECT status FROM profile_prompts WHERE user_id = $1) AS answer FROM profiles WHERE user_id = $1`, [user.id])).toEqual({ text_state: 2, answer: 3 });
    expect((await row<{ v: boolean }>(db, 'SELECT is_verified AS v FROM users WHERE id = $1', [user.id])).v).toBe(true);
    const told = events(user).filter((e) => e.t === 'profile').map((e) => Object.keys(realtimePayloads.profile.parse(e.d)).sort());
    expect(told).toEqual([['prompts', 'textState'], ['photo'], ['photo'], ['video'], ['verification']]);
    expect(await cardOf(user)).toBeUndefined();
  });

  it('lets a new person in with their photos decided, or sends them back with what to change', async () => {
    const one = await whole('New one', { review: true });
    const card = await cardOf(one.user);
    const profile = part(card, 'profile')!;
    expect(profile).toMatchObject({ rounds: 0, decision: null });
    const answer = await decide(one.user, [
      { kind: 'profile', id: profile.id, decision: 'approve' },
      { kind: 'photo', id: one.photos[0]!, decision: 'approve' },
    ]);
    // The answer keeps the order of the request, whatever the order of the writes.
    expect(outcomes(answer)).toEqual([['profile', 'done'], ['photo', 'done']]);
    expect(await auditOf(one.user)).toEqual(['photo.approve', 'profile.approve']);
    expect(events(one.user).map((e) => e.t)).toEqual(['profile', 'account']);

    const two = await whole('New two', { review: true });
    const waiting = part(await cardOf(two.user), 'profile')!;
    expect(outcomes(await decide(two.user, [{ kind: 'profile', id: waiting.id, decision: 'needs_changes', reasonText: 'یک عکس روشن از صورتتان بگذارید.' }]))).toEqual([['profile', 'done']]);
    expect(await row(db, 'SELECT state, reason_text, rounds FROM profile_reviews WHERE user_id = $1', [two.user.id])).toEqual({ state: 2, reason_text: 'یک عکس روشن از صورتتان بگذارید.', rounds: 1 });
    // Sent again, it is another part with the former decision beside it: the old press does not count for it.
    await db.sql.query(`UPDATE profile_reviews SET state = 1, submitted_at = now() + interval '1 second' WHERE user_id = $1`, [two.user.id]);
    const again = part(await cardOf(two.user), 'profile')!;
    expect(again).toMatchObject({ rounds: 1, decision: { kind: 'needs_changes', reasonText: 'یک عکس روشن از صورتتان بگذارید.' } });
    expect(outcomes(await decide(two.user, [{ kind: 'profile', id: waiting.id, decision: 'approve' }]))).toEqual([['profile', 'stale', 'stale']]);
    expect((await row<{ status: number }>(db, 'SELECT status FROM users WHERE id = $1', [two.user.id])).status).toBe(2);
  });

  it('decides nothing that was not pressed: the rest keeps waiting', async () => {
    const { user, photos, video } = await whole('Rest');
    expect(outcomes(await decide(user, [{ kind: 'photo', id: photos[0]!, decision: 'approve' }]))).toEqual([['photo', 'done']]);
    expect((await cardOf(user))?.parts.map((p) => (p.kind === 'text' ? p.kind : p.id))).toEqual([photos[1], video, 'text']);
    expect(await auditOf(user)).toEqual(['photo.approve']);
  });

  it('tells the second helper and judges nothing twice, whatever the first decided', async () => {
    const { user, photos, video } = await whole('Twice');
    const words = part(await cardOf(user), 'text')!;
    const all: AdminReviewDecision[] = [
      { kind: 'photo', id: photos[0]!, decision: 'approve' },
      { kind: 'photo', id: photos[1]!, decision: 'approve' },
      { kind: 'video', id: video, decision: 'approve' },
      { kind: 'text', id: words.id, decision: 'approve' },
    ];
    expect(outcomes(await decide(user, all.slice(0, 1)))).toEqual([['photo', 'done']]);
    const before = events(user).length;
    // The same way as the first and the other way: neither is written again, the rest holds.
    const second = await decide(user, [{ kind: 'photo', id: photos[0]!, decision: 'reject', reason: 'nudity' }, ...all.slice(1)], 'admin');
    expect(outcomes(second)).toEqual([
      ['photo', 'stale', 'already_decided'],
      ['photo', 'done'],
      ['video', 'done'],
      ['text', 'done'],
    ]);
    expect(await photoStatus(photos[0]!)).toBe(3);
    const third = await decide(user, all, 'superadmin');
    expect(outcomes(third).every(([, outcome]) => outcome === 'stale')).toBe(true);
    expect(statements(third)).toBe(1);
    expect(await auditOf(user)).toEqual(['photo.approve', 'photo.approve', 'text.approve', 'video.approve']);
    expect(events(user).length).toBe(before + 3);
  });

  it('gives two helpers at the same moment one decision a part', async () => {
    const { user, photos, video, face } = await whole('At once', { face: true });
    const words = part(await cardOf(user), 'text')!;
    const all: AdminReviewDecision[] = [
      ...photos.map((id) => ({ kind: 'photo' as const, id, decision: 'approve' as const })),
      { kind: 'video', id: video, decision: 'approve' },
      { kind: 'face', id: face!, decision: 'approve' },
      { kind: 'text', id: words.id, decision: 'approve' },
    ];
    const both = await Promise.all([decide(user, all), decide(user, all, 'admin')]);
    const [one, two] = both.map(outcomes) as [string[][], string[][]];
    for (let i = 0; i < all.length; i += 1) expect([one[i]![1], two[i]![1]].sort(), `${all[i]!.kind} was decided once`).toEqual(['done', 'stale']);
    expect(await auditOf(user)).toEqual(['photo.approve', 'photo.approve', 'text.approve', 'verification.approve', 'video.approve']);
  });

  it('holds the words to what was read: an edit since then is not decided', async () => {
    const { user, photos } = await whole('Edited');
    const words = part(await cardOf(user), 'text')!;
    await seedTexts(h, user.id, { about: 'Something else now.', job: 'Teacher' });
    expect(outcomes(await decide(user, [{ kind: 'text', id: words.id, decision: 'approve' }, { kind: 'photo', id: photos[0]!, decision: 'approve' }]))).toEqual([
      ['text', 'stale', 'stale'],
      ['photo', 'done'],
    ]);
    expect(await auditOf(user)).toEqual(['photo.approve']);
    // A decided photo moved the profile's version, not the words: they are the same part.
    const now = part(await cardOf(user), 'text')!;
    await decide(user, [{ kind: 'photo', id: photos[1]!, decision: 'approve' }]);
    expect(part(await cardOf(user), 'text')?.id).toBe(now.id);
    expect(outcomes(await decide(user, [{ kind: 'text', id: now.id, decision: 'approve' }]))).toEqual([['text', 'done']]);
  });

  it('takes the words as read while a photo of the same person is decided at the same moment', async () => {
    // Leaving the page sends a refused photo and «the rest» together: the photo moves the profile's version under the words.
    const { user, photos } = await whole('Together');
    const words = part(await cardOf(user), 'text')!;
    const other = await db.sql.connect();
    try {
      await other.query('BEGIN');
      await other.query(`UPDATE photos SET status = 4, reject_reason = 2 WHERE id = $1`, [photos[0]]);
      const rest = decide(user, [
        { kind: 'text', id: words.id, decision: 'approve' },
        { kind: 'photo', id: photos[1]!, decision: 'approve' },
      ]);
      await waitUntil(async () => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).n > 0);
      await other.query('COMMIT');
      expect(outcomes(await rest)).toEqual([['text', 'done'], ['photo', 'done']]);
    } finally {
      await other.query('ROLLBACK').catch(() => undefined);
      other.release();
    }
    expect(await auditOf(user)).toEqual(['photo.approve', 'text.approve']);
  });

  it('writes everything of one person that is sent at once, each on its own', async () => {
    const { user, photos, video } = await whole('Left at once', { review: true });
    const more = [await seedPhoto(h, user.id, { position: 3 }), await seedPhoto(h, user.id, { position: 4 })];
    const card = await cardOf(user);
    const refused = [...photos, ...more].slice(0, 3);
    const answers = await Promise.all([
      ...refused.map((id) => decide(user, [{ kind: 'photo', id, decision: 'reject', reason: 'low_quality' }])),
      decide(user, [
        { kind: 'text', id: part(card, 'text')!.id, decision: 'approve' },
        { kind: 'photo', id: more[1]!, decision: 'approve' },
        { kind: 'video', id: video, decision: 'approve' },
        { kind: 'profile', id: part(card, 'profile')!.id, decision: 'approve' },
      ]),
    ]);
    for (const answer of answers) expect(outcomes(answer).every(([, outcome]) => outcome === 'done'), answer.body).toBe(true);
    expect(await cardOf(user)).toBeUndefined();
  });

  it('judges nobody who left, and nothing of somebody else', async () => {
    const { user, photos } = await whole('Left');
    const other = await person('Other');
    const theirs = await seedPhoto(h, other.id);
    expect(outcomes(await decide(user, [{ kind: 'photo', id: theirs, decision: 'approve' }]))).toEqual([['photo', 'stale', 'already_decided']]);
    expect(await photoStatus(theirs)).toBe(2);
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [user.id]);
    const gone = await decide(user, [{ kind: 'photo', id: photos[0]!, decision: 'approve' }]);
    expect(gone.statusCode).toBe(404);
    expect(statements(gone)).toBe(1);
    expect(await photoStatus(photos[0]!)).toBe(2);
    expect(await auditOf(user)).toEqual([]);
    expect(events(user)).toEqual([]);
    expect((await decide({ ...user, publicUid: 'aaaaaaaaaaaaa' }, [{ kind: 'photo', id: photos[0]!, decision: 'approve' }])).statusCode).toBe(404);
  });

  it('refuses before the first write: a reason no admin gives, a face check without the right to, a press said badly', async () => {
    const { user, photos, video, face } = await whole('Refused', { face: true });
    const words = part(await cardOf(user), 'text')!;
    const good: AdminReviewDecision = { kind: 'photo', id: photos[0]!, decision: 'approve' };
    const refusals: [body: unknown, status: number, pointer?: string][] = [
      [[good, { kind: 'photo', id: photos[1], decision: 'reject', reason: 'unreadable' }], 422, '/parts/1/reason'],
      // Not offered while the photo rules have it off.
      [[good, { kind: 'photo', id: photos[1], decision: 'reject', reason: 'dress' }], 422, '/parts/1/reason'],
      [[good, { kind: 'video', id: video, decision: 'reject', reason: 'no_face' }], 422, '/parts/1/reason'],
      [[good, { kind: 'face', id: face, decision: 'reject', reason: 'unreadable' }], 422, '/parts/1/reason'],
      [[good, { kind: 'text', id: words.id, decision: 'reject', reason: 'other', pieces: { opener: true } }], 422, '/parts/1/pieces/opener'],
      [[good, { kind: 'text', id: words.id, decision: 'reject', reason: 'other', pieces: { prompts: [0, 2] } }], 422, '/parts/1/pieces/prompts/1'],
      [[good, { kind: 'photo', id: photos[1], decision: 'reject' }], 400, '/parts/1/reason'],
      [[{ ...good, reason: 'nudity' }], 400, '/parts/0/reason'],
      [[good, good], 400, '/parts/1/id'],
      [[{ kind: 'profile', id: '1', decision: 'reject' }], 400, '/parts/0/reasonText'],
      [[], 400],
      [[{ kind: 'report', id: '1', decision: 'approve' }], 400],
    ];
    for (const [parts, status, pointer] of refusals) {
      const response = await decide(user, parts as AdminReviewDecision[]);
      expect(response.statusCode, `${JSON.stringify(parts)} ${response.body}`).toBe(status);
      if (pointer) expect((json(response)['errors'] as { pointer: string }[]).map((e) => e.pointer)).toContain(pointer);
    }
    // A role that decides the queues but not the badge: nothing of the press is written.
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (47, 'no_badge', '{"en": "No badge"}') ON CONFLICT (key) DO NOTHING`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (47, 'moderation.read'), (47, 'moderation.decide') ON CONFLICT DO NOTHING`);
    await h.app.adminAuth.roles.reload();
    tokens.set('no_badge', (await adminAs(h, 'no_badge')).accessToken);
    expect((await decide(user, [good, { kind: 'face', id: face!, decision: 'approve' }], 'no_badge')).statusCode).toBe(403);
    expect(await photoStatus(photos[0]!)).toBe(2);
    expect(await auditOf(user)).toEqual([]);
    expect(events(user)).toEqual([]);
  });

  it('says so when a part could not be written, keeps it waiting and decides the others', async () => {
    const { user, photos, video } = await whole('Failed');
    await refuseAudit(db, 'photo.approve');
    const response = await decide(user, [
      { kind: 'photo', id: photos[0]!, decision: 'approve' },
      { kind: 'video', id: video, decision: 'approve' },
    ]);
    expect(outcomes(response)).toEqual([['photo', 'failed'], ['video', 'done']]);
    expect(await photoStatus(photos[0]!)).toBe(2);
    expect(await auditOf(user)).toEqual(['video.approve']);
    expect(part(await cardOf(user), 'photo')?.id).toBe(photos[0]);
  });

  it('answers what an event could not say, and keeps the decision', async () => {
    const { user, photos } = await whole('Unheard');
    realtime.failWith = new Error('centrifugo down');
    const response = await decide(user, [{ kind: 'photo', id: photos[0]!, decision: 'approve' }]);
    expect(json(response)['results']).toEqual([{ kind: 'photo', id: photos[0], outcome: 'done', sideEffects: 'failed' }]);
    expect(await photoStatus(photos[0]!)).toBe(3);
  });

  it('gives the reason of the dress while the photo rules offer it, and stops a script after an hour of people', async () => {
    await setAppConfig(h, 'photos.rules', { dress: true, alert_minutes: 120 });
    const { user, photos } = await whole('Dress');
    expect(outcomes(await decide(user, [{ kind: 'photo', id: photos[0]!, decision: 'reject', reason: 'dress' }]))).toEqual([['photo', 'done']]);

    const other = await adminAs(h, 'moderator');
    tokens.set('counted', other.accessToken);
    await h.redis.set(h.app.keys.signInIpLimit('admin_review_people', String(other.account.id)), String(REVIEW_PEOPLE_PER_HOUR), 'PX', 3_600_000);
    const over = await decide(user, [{ kind: 'photo', id: photos[1]!, decision: 'approve' }], 'counted');
    expect(over.statusCode).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect(await photoStatus(photos[1]!)).toBe(2);
  });
});
