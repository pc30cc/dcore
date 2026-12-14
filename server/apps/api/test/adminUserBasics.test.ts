import { adminUserChangeSchema, composeId, problemSchemaFor } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migratedDatabase, row, rows, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { hasInfrastructure } from './support.js';
import { ageOn } from '../src/services/me.js';

/** The age a birth date gives today, as the audit row records it. */
const age = (birthDate: string): number => ageOn(birthDate, new Date());

/**
 * `PATCH /v1/admin/users/{id}/basics` on PostgreSQL and Valkey: each field,
 * both, the age bound at the account's creation and today, the 1900 bound,
 * the statuses refused, the support request of another person, the audit
 * row, the copies the deck and the cards read, the version bumps, the
 * person's own deck, the permission and the 20-an-hour limit.
 */

const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';
const REASON = 'Asked through support with a document.';

type Change = ReturnType<typeof adminUserChangeSchema.parse>;

describe.skipIf(!hasInfrastructure)("admin: correcting a person's birth date or gender", () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const tokens = new Map<string, string>();
  const bodies: string[] = [];
  const rawIds: string[] = [];
  let sequence = 0;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    for (const role of ['superadmin', 'admin', 'support', 'moderator']) tokens.set(role, (await adminAs(h, role)).accessToken);
  }, 120_000);

  afterAll(async () => {
    // People are public ids on the admin wire: no seeded raw id in any answer of the suite.
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  /** A person with a profile, listed in discovery and in social discovery (born 1994-05-17, a man). */
  async function listed(status = 3): Promise<SeededUser> {
    const user = await seedUser(h, { name: `Person ${(sequence += 1)}`, interestedIn: 2 });
    rawIds.push(user.id);
    await db.sql.query(`INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ${POINT})`, [user.id, CELL]);
    await db.sql.query(`INSERT INTO photos (id, user_id, position, status, width, height) VALUES ($2, $1, 0, 3, 10, 10), ($3, $1, 1, 3, 10, 10)`, [
      user.id,
      h.app.ids.nextId(),
      h.app.ids.nextId(),
    ]);
    await db.sql.query(`UPDATE profiles SET mode_social = true WHERE user_id = $1`, [user.id]);
    await db.sql.query(`INSERT INTO social_profiles (user_id, purposes) VALUES ($1, 1)`, [user.id]);
    if (status !== 3) await db.sql.query(`UPDATE users SET status = $2 WHERE id = $1`, [user.id, status]);
    return user;
  }

  /** An account made on 2026-01-02 (its id's time), born 2008-06-01: 18 today, 17 when it was made. */
  async function madeLongAgo(): Promise<{ id: string; publicUid: string }> {
    const id = String(composeId({ ms: Date.parse('2026-01-02T00:00:00Z'), generator: 7, sequence: (sequence += 1) }));
    rawIds.push(id);
    await db.sql.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, '1994-05-17', 2, 'IR', 0)`, [id]);
    await db.sql.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Early One')`, [id]);
    return { id, publicUid: h.app.publicIds.user.encode(id) };
  }

  async function ticketOf(userId: string): Promise<string> {
    const id = h.app.ids.nextId();
    await db.sql.query(`INSERT INTO support_tickets (id, user_id, category) VALUES ($1, $2, 1)`, [id, userId]);
    return id;
  }

  async function correct(publicUid: string, body: Record<string, unknown>, role = 'support', token?: string): Promise<LightMyRequestResponse> {
    const response = await admin(h, `/v1/admin/users/${publicUid}/basics`, body, { method: 'PATCH', token: token ?? tokens.get(role)! });
    bodies.push(response.body);
    return response;
  }

  /** A correction answered 200: the write with the view, and its audit row (none when nothing changed). */
  async function corrected(publicUid: string, body: Record<string, unknown>, role = 'support', expected = 2): Promise<Change> {
    const response = await correct(publicUid, body, role);
    expect(response.statusCode, response.body).toBe(200);
    expect(statements(response)).toBe(expected);
    return adminUserChangeSchema.parse(response.json());
  }

  interface Copies {
    users: { birth_date: string | null; gender: number | null };
    discovery: { birth_date: string; gender: number } | null;
    social: { birth_date: string; gender: number } | null;
    profileVersion: number;
  }

  async function copies(userId: string): Promise<Copies> {
    const users = await row<Copies['users']>(db, `SELECT birth_date::text, gender FROM users WHERE id = $1`, [userId]);
    const [discovery] = await rows<NonNullable<Copies['discovery']>>(db, `SELECT birth_date::text, gender FROM discovery WHERE user_id = $1`, [userId]);
    const [social] = await rows<NonNullable<Copies['social']>>(db, `SELECT birth_date::text, gender FROM social_discovery WHERE user_id = $1`, [userId]);
    const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [userId]);
    return { users, discovery: discovery ?? null, social: social ?? null, profileVersion: version };
  }

  const meVersion = async (userId: string) => Number((await h.redis.get(h.app.keys.meVersion(userId))) ?? 0);
  const marked = (userId: string) => h.redis.zscore(h.app.keys.profilesChanged(), userId);

  it('corrects the birth date: users, discovery, social discovery and the card in one transaction, then the own view, the card mark and the deck', async () => {
    const kim = await listed();
    const before = await copies(kim.id);
    expect(before).toMatchObject({ users: { birth_date: '1994-05-17', gender: 2 }, discovery: { birth_date: '1994-05-17', gender: 2 }, social: { birth_date: '1994-05-17', gender: 2 } });
    const version = await meVersion(kim.id);
    await h.redis.rpush(h.app.keys.deckQueue(kim.id), 'x');
    await h.redis.set(h.app.keys.deckMeta(kim.id), 'x');
    await h.redis.zrem(h.app.keys.profilesChanged(), kim.id);

    const answer = await corrected(kim.publicUid, { birthDate: '1990-03-04', reason: REASON });
    expect(answer.sideEffects).toBe('done');
    expect(answer.user).toMatchObject({ id: kim.publicUid, birthDate: '1990-03-04', gender: 'man' });
    const after = await copies(kim.id);
    expect(after).toEqual({
      users: { birth_date: '1990-03-04', gender: 2 },
      discovery: { birth_date: '1990-03-04', gender: 2 },
      social: { birth_date: '1990-03-04', gender: 2 },
      profileVersion: before.profileVersion + 1,
    });
    expect(answer.user.profile?.version).toBe(after.profileVersion);
    expect(await meVersion(kim.id)).toBeGreaterThan(version);
    expect(await marked(kim.id)).not.toBeNull();
    expect(await h.redis.exists(h.app.keys.deckQueue(kim.id), h.app.keys.deckMeta(kim.id))).toBe(0);

    const rows = await auditRows(db, { action: 'user.basics', targetId: kim.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target_type: 1, detail: { changed: ['birthDate'], ageBefore: age('1994-05-17'), ageAfter: age('1990-03-04'), reason: REASON, ticketId: null } });
    // Never the dates themselves: audit rows outlive the account.
    expect(JSON.stringify(rows[0]?.detail)).not.toMatch(/1994|1990/);
    // The person is not told: no record of their own, no message.
    expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM moderation_actions WHERE user_id = $1`, [kim.id])).n).toBe(0);
  });

  it('corrects the gender with the support request that asked for it, and both at once', async () => {
    const lee = await listed();
    const ticketId = await ticketOf(lee.id);
    const version = (await copies(lee.id)).profileVersion;
    expect((await corrected(lee.publicUid, { gender: 'woman', reason: REASON, ticketId })).user).toMatchObject({ gender: 'woman', birthDate: '1994-05-17' });
    expect(await copies(lee.id)).toEqual({
      users: { birth_date: '1994-05-17', gender: 1 },
      discovery: { birth_date: '1994-05-17', gender: 1 },
      social: { birth_date: '1994-05-17', gender: 1 },
      profileVersion: version + 1,
    });
    expect((await auditRows(db, { action: 'user.basics', targetId: lee.id })).map((r) => r.detail)).toEqual([
      { changed: ['gender'], reason: REASON, ticketId },
    ]);

    // Both: one row with both values; a value given as it was is left out of it.
    expect((await corrected(lee.publicUid, { birthDate: '1988-12-01', gender: 'nonbinary', reason: REASON }, 'admin')).user).toMatchObject({ gender: 'nonbinary', birthDate: '1988-12-01' });
    expect((await copies(lee.id)).discovery).toEqual({ birth_date: '1988-12-01', gender: 3 });
    expect((await corrected(lee.publicUid, { birthDate: '1988-12-01', gender: 'man', reason: REASON })).user.gender).toBe('man');
    expect((await auditRows(db, { action: 'user.basics', targetId: lee.id })).slice(1).map((r) => r.detail)).toEqual([
      { changed: ['birthDate', 'gender'], ageBefore: age('1994-05-17'), ageAfter: age('1988-12-01'), reason: REASON, ticketId: null },
      { changed: ['gender'], reason: REASON, ticketId: null },
    ]);
  });

  it('writes nothing and no row for values that are already set, and still repairs the after-commit side', async () => {
    const ray = await listed();
    const before = await copies(ray.id);
    const version = await meVersion(ray.id);
    const answer = await corrected(ray.publicUid, { birthDate: '1994-05-17', gender: 'man', reason: REASON }, 'support', 1);
    expect(answer.sideEffects).toBe('done');
    expect(answer.user.profile?.version).toBe(before.profileVersion);
    expect(await copies(ray.id)).toEqual(before);
    expect(await auditRows(db, { action: 'user.basics', targetId: ray.id })).toEqual([]);
    expect(await meVersion(ray.id)).toBeGreaterThan(version);
  });

  it('keeps the person 18 or older at the account’s creation and today, and not born before 1900', async () => {
    const early = await madeLongAgo();
    const field = (response: LightMyRequestResponse, pointer: string, code: string) => {
      expect(response.statusCode, response.body).toBe(422);
      expect(problemSchemaFor('field_invalid').parse(response.json()).errors).toEqual([expect.objectContaining({ pointer, code })]);
    };
    // 18 today, 17 when the account was made (users_adult).
    field(await correct(early.publicUid, { birthDate: '2008-06-01', reason: REASON }), '/birthDate', 'under_age');
    // Under 18 today (and so at creation too), and a birth date in the future.
    const kid = await listed();
    const today = new Date();
    const seventeen = `${today.getUTCFullYear() - 17}-01-01`;
    field(await correct(kid.publicUid, { birthDate: seventeen, reason: REASON }), '/birthDate', 'under_age');
    field(await correct(kid.publicUid, { birthDate: `${today.getUTCFullYear() + 1}-01-01`, reason: REASON }), '/birthDate', 'under_age');
    field(await correct(kid.publicUid, { birthDate: '1899-12-31', reason: REASON }), '/birthDate', 'invalid');
    expect((await copies(kid.id)).users.birth_date).toBe('1994-05-17');
    expect((await row<{ birth_date: string }>(db, `SELECT birth_date::text FROM users WHERE id = $1`, [early.id])).birth_date).toBe('1994-05-17');
    // The bounds themselves: 1900-01-01, and 18 exactly on the account's first day.
    expect((await corrected(kid.publicUid, { birthDate: '1900-01-01', reason: REASON })).user.birthDate).toBe('1900-01-01');
    expect((await corrected(early.publicUid, { birthDate: '2008-01-02', reason: REASON })).user.birthDate).toBe('2008-01-02');
  });

  it('corrects an account in review, snoozed, suspended or banned, and refuses one in onboarding, deleted or purged (409)', async () => {
    for (const status of [2, 4, 5, 6]) {
      const user = await listed(status);
      expect((await corrected(user.publicUid, { gender: 'woman', reason: REASON })).user.gender, String(status)).toBe('woman');
    }
    for (const status of [1, 7, 8]) {
      const user = await seedUser(h, { status });
      rawIds.push(user.id);
      const before = await row<{ birth_date: string | null; gender: number | null }>(db, `SELECT birth_date::text, gender FROM users WHERE id = $1`, [user.id]);
      const response = await correct(user.publicUid, { birthDate: '1990-01-01', gender: 'woman', reason: REASON });
      expect(response.statusCode, `${status} ${response.body}`).toBe(409);
      expect(problemSchemaFor('conflict').parse(response.json())).toMatchObject({ reason: 'account_not_editable' });
      expect(await row(db, `SELECT birth_date::text, gender FROM users WHERE id = $1`, [user.id])).toEqual(before);
      expect(await auditRows(db, { action: 'user.basics', targetId: user.id })).toEqual([]);
    }
    expect((await correct(h.app.publicIds.user.encode('99999999999999'), { gender: 'woman', reason: REASON })).statusCode).toBe(404);
  });

  it('refuses a support request of another person or none (422 at /ticketId), and a body without a value or a reason (400)', async () => {
    const amy = await listed();
    const other = await listed();
    for (const ticketId of [await ticketOf(other.id), h.app.ids.nextId()]) {
      const response = await correct(amy.publicUid, { gender: 'woman', reason: REASON, ticketId });
      expect(response.statusCode, response.body).toBe(422);
      expect(problemSchemaFor('field_invalid').parse(response.json()).errors).toEqual([expect.objectContaining({ pointer: '/ticketId', code: 'not_their_ticket' })]);
    }
    // A role that may correct but not read support requests names none: it would learn whose a request is.
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (47, 'basics_only', '{"en": "Basics only"}') ON CONFLICT (key) DO NOTHING`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (47, 'users.read'), (47, 'users.basics') ON CONFLICT DO NOTHING`);
    await h.app.adminAuth.roles.reload();
    tokens.set('basics_only', (await adminAs(h, 'basics_only')).accessToken);
    for (const ticketId of [await ticketOf(amy.id), await ticketOf(other.id)]) {
      const refused = await correct(amy.publicUid, { gender: 'woman', reason: REASON, ticketId }, 'basics_only');
      expect(refused.statusCode, refused.body).toBe(403);
      expect(problemSchemaFor('forbidden').parse(refused.json())).toMatchObject({ reason: 'role', permissions: ['support.read'] });
      expect(statements(refused)).toBe(0);
    }
    // Without naming one it corrects as before (another person: this one's audit stays empty below).
    const bo = await listed();
    expect((await corrected(bo.publicUid, { gender: 'woman', reason: REASON }, 'basics_only')).user.gender).toBe('woman');
    expect((await copies(amy.id)).users.gender).toBe(2);
    for (const body of [
      { reason: REASON },
      { gender: 'woman' },
      { gender: 'woman', reason: 'no' },
      { gender: 'woman', reason: 'x'.repeat(501) },
      { gender: 'other', reason: REASON },
      { birthDate: '1990-02-30', reason: REASON },
      { gender: 'woman', reason: REASON, note: 'extra' },
    ]) {
      expect((await correct(amy.publicUid, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await auditRows(db, { action: 'user.basics', targetId: amy.id })).toEqual([]);
  });

  it('is for users.basics only: support holds it by name, admin through users.*, a moderator not at all', async () => {
    const pat = await listed();
    const refused = await correct(pat.publicUid, { gender: 'woman', reason: REASON }, 'moderator');
    expect(refused.statusCode).toBe(403);
    expect(problemSchemaFor('forbidden').parse(refused.json())).toMatchObject({ reason: 'role' });
    expect((await correct(pat.publicUid, { gender: 'woman', reason: REASON }, 'admin')).statusCode).toBe(200);
    expect((await correct(pat.publicUid, { gender: 'man', reason: REASON }, 'support')).statusCode).toBe(200);
    const roles = await rows<{ key: string; permission: string }>(
      db,
      `SELECT r.key, p.permission FROM admin_role_permissions p JOIN admin_roles r ON r.id = p.role_id WHERE p.permission IN ('users.basics', 'users.*') AND r.key IN ('admin', 'support') ORDER BY r.key, p.permission`,
    );
    expect(roles).toEqual([
      { key: 'admin', permission: 'users.*' },
      { key: 'support', permission: 'users.basics' },
    ]);
  });

  it('takes at most 20 corrections an hour per admin (a refused one is not counted), and fails closed', async () => {
    const busy = await adminAs(h, 'support');
    const person = await listed();
    const onboarding = await seedUser(h, { status: 1 });
    rawIds.push(onboarding.id);
    expect((await correct(onboarding.publicUid, { gender: 'woman', reason: REASON }, 'support', busy.accessToken)).statusCode).toBe(409);
    for (let i = 0; i < 20; i += 1) {
      const gender = i % 2 === 0 ? 'woman' : 'man';
      expect((await correct(person.publicUid, { gender, reason: REASON }, 'support', busy.accessToken)).statusCode, String(i)).toBe(200);
    }
    const limited = await correct(person.publicUid, { gender: 'nonbinary', reason: REASON }, 'support', busy.accessToken);
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await copies(person.id)).users.gender).toBe(2);
    // Another admin's hour is their own; Valkey down is 503 with nothing written.
    vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
    expect((await correct(person.publicUid, { gender: 'nonbinary', reason: REASON }, 'superadmin')).statusCode).toBe(503);
    expect((await copies(person.id)).users.gender).toBe(2);
    expect((await correct(person.publicUid, { gender: 'nonbinary', reason: REASON }, 'superadmin')).statusCode).toBe(200);
  });
});
