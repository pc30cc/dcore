import { randomUUID } from 'node:crypto';
import { BULK_USERS_MAX, adminBulkResultSchema, auditPageSchema, moderationReason, realtimePayloads, userChannel, type AdminBulkKind, type AdminBulkResult } from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import type { FastifyReply, FastifyRequest, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PENALTY_PG_BUDGET } from '../src/admin/penalties.js';
import { englishReason, reasonTextFor } from '../src/admin/reasons.js';
import { SIGN_OUT_PG_BUDGET } from '../src/admin/signOut.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, rows, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, auditRows, installAuditFailure, refuseAudit, seedAdmin, signIn, startAdminHarness, type AdminHarness, type AdminSession, type AuditRowView } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The bulk actions on people, on PostgreSQL and Valkey: each chosen person
 * written as the single route writes them, in their own transaction with
 * their audit row naming the request; `already`, `missing` and `failed`
 * (a refused row rolls back that person alone); the request's summary row
 * and the answer when it is refused; the typed count, the list's bounds,
 * the permissions, the second factor, the hourly limit and the request id
 * taken once; the statements within the bound.
 */

const ADMIN_IP = '93.184.216.34';
const DAY = 86_400_000;
const USER_TARGET = 1;
const PER_PERSON = 2;

describe.skipIf(!hasInfrastructure)('admin: bulk actions on people', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    // A refusal of one person's rows (by target), for the `failed` outcome.
    await db.sql.query(`CREATE TABLE test_bulk_refused (target_id bigint PRIMARY KEY)`);
    await db.sql.query(`CREATE FUNCTION test_bulk_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.target_type = 1 AND EXISTS (SELECT 1 FROM test_bulk_refused r WHERE r.target_id = NEW.target_id) THEN
          RAISE EXCEPTION 'audit row refused by the test';
        END IF;
        RETURN NEW;
      END $$`);
    await db.sql.query(`CREATE TRIGGER test_bulk_refuse BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_bulk_refuse()`);
    h = await startAdminHarness(db, {}, { jobs, realtime });
  }, 120_000);

  afterAll(async () => {
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    jobs.jobs.length = 0;
    realtime.failWith = null;
    await refuseAudit(db);
    await db.sql.query(`DELETE FROM test_bulk_refused`);
    vi.restoreAllMocks();
  });

  async function person(name: string, options: { status?: number; locale?: string; shadowbanned?: boolean } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, ...(options.status ? { status: options.status } : {}) });
    rawIds.push(user.id);
    await db.sql.query(`UPDATE users SET locale = $2, is_shadowbanned = $3 WHERE id = $1`, [user.id, options.locale ?? 'en', options.shadowbanned ?? false]);
    return user;
  }

  async function people(count: number, prefix: string): Promise<SeededUser[]> {
    const out: SeededUser[] = [];
    for (let i = 0; i < count; i += 1) out.push(await person(`${prefix} ${i + 1}`));
    return out;
  }

  let ipSeq = 0;
  /** Each test its own admin (the hourly limit is per admin), signed in from an address of its own (the sign-in limit per address). */
  async function signedIn(role = 'admin'): Promise<AdminSession> {
    ipSeq += 1;
    const account = await seedAdmin(h, { roles: [role] });
    return { account, ...(await signIn(h, account, `10.78.${ipSeq % 250}.${Math.floor(ipSeq / 250) + 9}`)) };
  }

  function bodyFor(users: readonly (SeededUser | string)[], extra: Record<string, unknown> = {}): Record<string, unknown> {
    const ids = users.map((u) => (typeof u === 'string' ? u : u.publicUid));
    return { requestId: randomUUID(), users: ids, confirm: ids.length, ...extra };
  }

  async function bulk(session: AdminSession, kind: AdminBulkKind, body: Record<string, unknown>): Promise<LightMyRequestResponse> {
    const response = await admin(h, `/v1/admin/users/bulk/${kind}`, body, { token: session.accessToken, method: 'POST', ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  function result(response: LightMyRequestResponse): AdminBulkResult {
    expect(response.statusCode, response.body).toBe(200);
    return adminBulkResultSchema.parse(response.json());
  }

  /** The person's row of this request: one, signed by the admin's session from this address, naming the request. */
  async function personRow(action: string, user: SeededUser, session: AdminSession, bulkId: string): Promise<AuditRowView> {
    const found = (await auditRows(db, { action, targetType: USER_TARGET, targetId: user.id })).filter((r) => r.detail?.['bulkId'] === bulkId);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ admin_id: session.account.id, session_id: session.sessionId, ip: ADMIN_IP });
    return found[0]!;
  }

  async function summaryRow(bulkId: string): Promise<AuditRowView | undefined> {
    return (await auditRows(db, { action: 'user.bulk' })).find((r) => r.detail?.['bulkId'] === bulkId);
  }

  async function reasonTextOf(actionId: string): Promise<string> {
    return (await row<{ reason_text: string }>(db, `SELECT reason_text FROM moderation_actions WHERE id = $1`, [actionId])).reason_text;
  }

  function cfg() {
    return h.app.cfg.get();
  }

  // ─── Each action on several people ────────────────────────────────────

  it('warns several people: each one written as the single route does, in their language, with the request named; then the summary row', async () => {
    const session = await signedIn();
    const fa = await person('Warn Fa', { locale: 'fa' });
    const en = await person('Warn En', { locale: 'en-GB' });
    const tr = await person('Warn Tr', { locale: 'tr' });
    const texts = { fa: 'لطفا لینک نفرستید.', en: 'Please do not send links.' };
    const res = await bulk(session, 'warn', bodyFor([fa, en, tr], { reason: 'spam', reasonTexts: texts, note: 'link wave' }));
    const body = result(res);
    expect(body.summaryRecorded).toBe(true);
    expect(body.results.map((r) => [r.user.id, r.outcome, r.sideEffects])).toEqual([
      [fa.publicUid, 'done', 'done'],
      [en.publicUid, 'done', 'done'],
      [tr.publicUid, 'done', 'done'],
    ]);
    // Three statements a person (the state read, the write, its row) and the summary row.
    expect(statements(res)).toBe(3 * 3 + 1);
    expect(statements(res)).toBeLessThanOrEqual(3 * (PENALTY_PG_BUDGET + PER_PERSON));

    // The catalogue's text in Turkish for the one whose language the admin left out.
    const trText = reasonTextFor(cfg(), 'moderation', moderationReason.code('spam'), 'tr');
    const expected = [texts.fa, texts.en, trText];
    for (const [i, user] of [fa, en, tr].entries()) {
      const item = body.results[i]!;
      expect(await reasonTextOf(item.actionId!)).toBe(expected[i]);
      const audit = await personRow('user.warn', user, session, body.bulkId);
      expect(audit.detail).toMatchObject({ actionId: item.actionId, reason: 'spam', reasonText: expected[i], note: 'link wave', reportId: null, bulkId: body.bulkId });
      const heard = realtimePayloads.account.parse(realtime.on(userChannel(user.publicUid)).filter((e) => e.t === 'account').at(-1)!.d);
      expect(heard).toMatchObject({ status: 'active', moderation: { kind: 'warning', reasonText: expected[i] } });
    }
    const summary = await summaryRow(body.bulkId);
    expect(summary).toMatchObject({ admin_id: session.account.id, session_id: session.sessionId, ip: ADMIN_IP, target_type: USER_TARGET, target_id: null });
    expect(summary!.detail).toEqual({ bulkId: body.bulkId, kind: 'warn', requested: 3, done: 3, already: 0, missing: 0, failed: 0 });
  });

  it('suspends several until a time: each one’s end job, their tokens stop', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Suspend');
    const endsAt = new Date(Date.now() + 3 * DAY);
    const body = result(await bulk(session, 'suspend', bodyFor([a!, b!], { reason: 'harassment', endsAt: endsAt.toISOString() })));
    expect(body.results.map((r) => r.outcome)).toEqual(['done', 'done']);
    for (const [i, user] of [a!, b!].entries()) {
      const actionId = body.results[i]!.actionId!;
      expect(body.results[i]!.user).toMatchObject({ id: user.publicUid, status: 'suspended' });
      const end = jobs.jobs.find((j) => j.name === 'moderation-end' && j.id === `moderation-end.${actionId}`);
      expect(end).toMatchObject({ queue: 'safety', data: { actionId, userId: user.id } });
      expect(Math.abs((end?.options.delayMs ?? 0) - 3 * DAY)).toBeLessThan(10_000);
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(401);
      expect((await personRow('user.suspend', user, session, body.bulkId)).detail).toMatchObject({ actionId, endsAt: endsAt.toISOString(), after: { status: 'suspended' } });
    }
    expect((await summaryRow(body.bulkId))!.detail).toMatchObject({ kind: 'suspend', requested: 2, done: 2 });
  });

  it('bans several: their sessions end and they are disconnected', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Ban');
    const res = await bulk(session, 'ban', bodyFor([a!, b!], { reason: 'scam', reasonTexts: { en: 'Banned for scams.' } }));
    const body = result(res);
    expect(body.results.map((r) => [r.outcome, (r.user as { status?: string }).status])).toEqual([
      ['done', 'banned'],
      ['done', 'banned'],
    ]);
    expect(statements(res)).toBeLessThanOrEqual(2 * (PENALTY_PG_BUDGET + PER_PERSON));
    for (const user of [a!, b!]) {
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(401);
      expect(realtime.disconnected).toContain(user.publicUid);
      expect((await personRow('user.ban', user, session, body.bulkId)).detail).toMatchObject({ reasonText: 'Banned for scams.', after: { status: 'banned' }, bulkId: body.bulkId });
    }
  });

  it('shadowbans several silently: the English label is stored, nobody hears a word', async () => {
    const session = await signedIn();
    const fa = await person('Shadow Fa', { locale: 'fa' });
    const en = await person('Shadow En');
    const body = result(await bulk(session, 'shadowban', bodyFor([fa, en], { reason: 'spam', note: 'link farm' })));
    const label = englishReason(cfg(), 'moderation', moderationReason.code('spam'));
    for (const [i, user] of [fa, en].entries()) {
      expect(body.results[i]).toMatchObject({ outcome: 'done', user: { id: user.publicUid, status: 'active' } });
      expect((await row<{ s: boolean }>(db, `SELECT is_shadowbanned AS s FROM users WHERE id = $1`, [user.id])).s).toBe(true);
      expect(await reasonTextOf(body.results[i]!.actionId!)).toBe(label);
      expect(realtime.on(userChannel(user.publicUid))).toEqual([]);
      const audit = await personRow('user.shadowban', user, session, body.bulkId);
      expect(audit.detail).not.toHaveProperty('reasonText');
    }
    // A shadowban takes no message: the body refuses one.
    const refused = await bulk(session, 'shadowban', bodyFor([fa, en], { reason: 'spam', reasonTexts: { en: 'x' } }));
    expect(refused.statusCode).toBe(400);
  });

  it('signs several out everywhere: the sessions counted, one with none is done with 0', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Sign Out');
    await db.sql.query(`UPDATE sessions SET revoked_at = now(), revoke_reason = 1 WHERE user_id = $1`, [b!.id]);
    const res = await bulk(session, 'revoke-sessions', bodyFor([a!, b!], { note: 'stolen phones' }));
    const body = result(res);
    expect(body.results.map((r) => [r.outcome, r.sessions, r.sideEffects])).toEqual([
      ['done', 1, 'done'],
      ['done', 0, 'done'],
    ]);
    expect(statements(res)).toBe(2 * 3 + 1);
    expect(statements(res)).toBeLessThanOrEqual(2 * (SIGN_OUT_PG_BUDGET + PER_PERSON));
    expect((await call(h, '/v1/me', { token: a!.token })).statusCode).toBe(401);
    expect((await personRow('user.revoke_sessions', a!, session, body.bulkId)).detail).toMatchObject({ sessions: 1, note: 'stolen phones', actionId: body.results[0]!.actionId });
    expect((await personRow('user.revoke_sessions', b!, session, body.bulkId)).detail).toMatchObject({ sessions: 0 });
    expect((await summaryRow(body.bulkId))!.detail).toEqual({ bulkId: body.bulkId, kind: 'revoke_sessions', requested: 2, done: 2, already: 0, missing: 0, failed: 0 });
  });

  // ─── Outcomes ─────────────────────────────────────────────────────────

  it('writes nothing for one already in the state, and names unknown, deleted and unreadable ids missing', async () => {
    const session = await signedIn();
    const banned = await person('Already Banned', { status: 6 });
    const active = await person('Still Active');
    const deleted = await person('Deleted One', { status: 7 });
    const unknown = h.app.publicIds.user.encode('88888888888888');
    const unreadable = 'zzzzzzzzzzzzz';
    const res = await bulk(session, 'ban', bodyFor([banned, active, deleted, unknown, unreadable], { reason: 'scam' }));
    const body = result(res);
    expect(body.results).toMatchObject([
      { user: { id: banned.publicUid, status: 'banned' }, outcome: 'already' },
      { user: { id: active.publicUid }, outcome: 'done' },
      {},
      {},
      {},
    ]);
    expect(body.results[0]).not.toHaveProperty('actionId');
    expect(body.results.slice(2)).toEqual([
      { user: { id: deleted.publicUid }, outcome: 'missing' },
      { user: { id: unknown }, outcome: 'missing' },
      { user: { id: unreadable }, outcome: 'missing' },
    ]);
    // A state read for each person read (four), the write and row of the one done, the summary.
    expect(statements(res)).toBe(4 + 2 + 1);
    expect(await auditRows(db, { action: 'user.ban', targetId: banned.id })).toEqual([]);
    expect(await auditRows(db, { action: 'user.ban', targetId: deleted.id })).toEqual([]);
    expect((await summaryRow(body.bulkId))!.detail).toMatchObject({ requested: 5, done: 1, already: 1, missing: 3, failed: 0 });

    // A suspension finds the suspended and the banned already there; a shadowban the shadowbanned.
    const suspended = await person('Already Suspended', { status: 5 });
    const suspend = result(await bulk(session, 'suspend', bodyFor([suspended, banned], { reason: 'spam', endsAt: new Date(Date.now() + DAY).toISOString() })));
    expect(suspend.results.map((r) => r.outcome)).toEqual(['already', 'already']);
    const shadowed = await person('Already Shadowed', { shadowbanned: true });
    const shadow = result(await bulk(session, 'shadowban', bodyFor([shadowed, suspended], { reason: 'spam' })));
    expect(shadow.results.map((r) => r.outcome)).toEqual(['already', 'done']);
    // A warning and a sign-out are never already there.
    const warn = result(await bulk(session, 'warn', bodyFor([suspended, shadowed], { reason: 'spam' })));
    expect(warn.results.map((r) => r.outcome)).toEqual(['done', 'done']);
  });

  it('marks one whose row is refused failed: that person alone rolls back and the next one is written', async () => {
    const session = await signedIn();
    const [a, b, c] = await people(3, 'Failing');
    await db.sql.query(`INSERT INTO test_bulk_refused (target_id) VALUES ($1)`, [b!.id]);
    const before = await row(db, `SELECT u.status, (SELECT count(*)::integer FROM moderation_actions m WHERE m.user_id = u.id) AS actions FROM users u WHERE u.id = $1`, [b!.id]);
    const body = result(await bulk(session, 'ban', bodyFor([a!, b!, c!], { reason: 'scam' })));
    expect(body.results.map((r) => r.outcome)).toEqual(['done', 'failed', 'done']);
    expect(body.results[1]).toMatchObject({ user: { id: b!.publicUid, status: 'active' }, outcome: 'failed' });
    expect(Object.keys(body.results[1]!).sort()).toEqual(['outcome', 'user']);
    expect(await row(db, `SELECT u.status, (SELECT count(*)::integer FROM moderation_actions m WHERE m.user_id = u.id) AS actions FROM users u WHERE u.id = $1`, [b!.id])).toEqual(before);
    expect(realtime.on(userChannel(b!.publicUid))).toEqual([]);
    expect(realtime.disconnected).not.toContain(b!.publicUid);
    expect((await call(h, '/v1/me', { token: b!.token })).statusCode).toBe(200);
    expect(await auditRows(db, { action: 'user.ban', targetId: b!.id })).toEqual([]);
    for (const user of [a!, c!]) await personRow('user.ban', user, session, body.bulkId);
    expect((await summaryRow(body.bulkId))!.detail).toMatchObject({ requested: 3, done: 2, failed: 1 });

    // Another try for the failed one: a new request id.
    await db.sql.query(`DELETE FROM test_bulk_refused`);
    const again = result(await bulk(session, 'ban', bodyFor([b!, a!], { reason: 'scam' })));
    expect(again.results.map((r) => r.outcome)).toEqual(['done', 'already']);
  });

  it('answers 200 when the summary row is refused, says so, and keeps the people’s rows', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'No Summary');
    await refuseAudit(db, 'user.bulk');
    const body = result(await bulk(session, 'warn', bodyFor([a!, b!], { reason: 'spam' })));
    expect(body.summaryRecorded).toBe(false);
    expect(body.results.map((r) => r.outcome)).toEqual(['done', 'done']);
    for (const user of [a!, b!]) await personRow('user.warn', user, session, body.bulkId);
    expect(await summaryRow(body.bulkId)).toBeUndefined();
  });

  // ─── The body ─────────────────────────────────────────────────────────

  it('refuses a typed count that is not the number of people, repeats, one person, 51 people and fields the kind does not take', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Refused Body');
    const errors = (res: LightMyRequestResponse) => res.json<{ errors: { pointer: string; code: string }[] }>().errors;
    const mismatch = await bulk(session, 'warn', bodyFor([a!, b!], { reason: 'spam', confirm: 3 }));
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({ code: 'validation_failed' });
    expect(errors(mismatch)).toEqual([expect.objectContaining({ pointer: '/confirm', code: 'confirm_mismatch' })]);
    const repeats = await bulk(session, 'warn', bodyFor([a!, a!], { reason: 'spam' }));
    expect(repeats.statusCode).toBe(400);
    expect(errors(repeats).map((e) => e.pointer)).toEqual(['/users']);
    const one = await bulk(session, 'warn', bodyFor([a!], { reason: 'spam' }));
    expect(errors(one).map((e) => e.pointer)).toEqual(['/users']);
    const many = Array.from({ length: BULK_USERS_MAX + 1 }, (_, i) => h.app.publicIds.user.encode(String(9_000_000_000 + i)));
    const tooMany = await bulk(session, 'revoke-sessions', bodyFor(many));
    expect(tooMany.statusCode).toBe(400);
    expect(errors(tooMany).map((e) => e.pointer)).toEqual(['/users']);
    // A suspension needs its end, a warning takes none, nobody takes a report, a sign-out no reason.
    expect((await bulk(session, 'suspend', bodyFor([a!, b!], { reason: 'spam' }))).statusCode).toBe(400);
    expect((await bulk(session, 'warn', bodyFor([a!, b!], { reason: 'spam', endsAt: new Date(Date.now() + DAY).toISOString() }))).statusCode).toBe(400);
    expect((await bulk(session, 'ban', bodyFor([a!, b!], { reason: 'spam', reportId: '1' }))).statusCode).toBe(400);
    expect((await bulk(session, 'revoke-sessions', bodyFor([a!, b!], { reason: 'spam' }))).statusCode).toBe(400);
    expect((await bulk(session, 'warn', bodyFor([a!, b!], { reason: 'spam', requestId: 'not-a-uuid' }))).statusCode).toBe(400);
    // An end in the past or too far, as the single route refuses it.
    const past = await bulk(session, 'suspend', bodyFor([a!, b!], { reason: 'spam', endsAt: new Date(Date.now() - DAY).toISOString() }));
    expect(past.statusCode).toBe(422);
    expect(errors(past)).toEqual([expect.objectContaining({ pointer: '/endsAt', code: 'ends_in_past' })]);
    const far = await bulk(session, 'ban', bodyFor([a!, b!], { reason: 'spam', endsAt: new Date(Date.now() + 3_700 * DAY).toISOString() }));
    expect(errors(far)).toEqual([expect.objectContaining({ pointer: '/endsAt', code: 'ends_too_far' })]);
    expect(await auditRows(db, { action: 'user.warn', targetId: a!.id })).toEqual([]);
    expect((await auditRows(db, { action: 'user.bulk' })).filter((r) => r.admin_id === session.account.id)).toEqual([]);
  });

  // ─── Who may ──────────────────────────────────────────────────────────

  it('is for users.bulk with the action’s own permission: users.* does not hold it, nor does users.bulk alone', async () => {
    const [a, b] = await people(2, 'Permission');
    const refusedWith = async (session: AdminSession, kind: AdminBulkKind, extra: Record<string, unknown>) => {
      const res = await bulk(session, kind, bodyFor([a!, b!], extra));
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toMatchObject({ code: 'forbidden', reason: 'role' });
    };
    // The moderator holds every penalty but not users.bulk.
    const moderator = await signedIn('moderator');
    await refusedWith(moderator, 'warn', { reason: 'spam' });
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (46, 'all_users', '{"en": "All users"}'), (47, 'bulk_reader', '{"en": "Bulk reader"}'), (48, 'bulk_warner', '{"en": "Bulk warner"}')`);
    await db.sql.query(
      `INSERT INTO admin_role_permissions (role_id, permission) VALUES (46, 'users.*'), (47, 'users.bulk'), (47, 'users.read'), (48, 'users.bulk'), (48, 'users.read'), (48, 'users.warn')`,
    );
    await h.app.adminAuth.roles.reload();
    await refusedWith(await signedIn('all_users'), 'warn', { reason: 'spam' });
    await refusedWith(await signedIn('bulk_reader'), 'warn', { reason: 'spam' });
    await refusedWith(await signedIn('bulk_reader'), 'revoke-sessions', {});
    const warner = await signedIn('bulk_warner');
    await refusedWith(warner, 'ban', { reason: 'spam' });
    await refusedWith(warner, 'revoke-sessions', {});
    expect(result(await bulk(warner, 'warn', bodyFor([a!, b!], { reason: 'spam' }))).results.map((r) => r.outcome)).toEqual(['done', 'done']);
    // The superadmin role holds it through '*'.
    expect(result(await bulk(await signedIn('superadmin'), 'revoke-sessions', bodyFor([a!, b!]))).results.map((r) => r.outcome)).toEqual(['done', 'done']);
  });

  it('needs a session opened with the second factor', async () => {
    const routes = h.app.routesRequiringMfa();
    for (const kind of ['warn', 'suspend', 'ban', 'shadowban', 'revoke-sessions', 'gift']) expect(routes).toContain(`POST /v1/admin/users/bulk/${kind}`);
    const session = await signedIn();
    const [a, b] = await people(2, 'Second Factor');
    const { token } = await h.app.tokens.issue({ kind: 'admin', subject: String(session.account.id), sessionId: session.sessionId, roles: ['admin'], mfa: false, ttlSeconds: 60 });
    const without = await admin(h, '/v1/admin/users/bulk/warn', bodyFor([a!, b!], { reason: 'spam' }), { token, method: 'POST' });
    bodies.push(without.body);
    expect(without.statusCode).toBe(401);
    const request = { principal: { kind: 'admin', subject: String(session.account.id), sessionId: session.sessionId, roles: ['admin'], mfa: false } } as unknown as FastifyRequest;
    await expect(h.app.requireMfa(request, {} as FastifyReply)).rejects.toMatchObject({ code: 'forbidden', init: { extensions: { reason: 'mfa_required' } } });
    expect(await auditRows(db, { action: 'user.warn', targetId: a!.id })).toEqual([]);
  });

  it('takes 10 requests an hour per admin and fails closed', async () => {
    const session = await signedIn();
    const nobody = [h.app.publicIds.user.encode('88888888888801'), h.app.publicIds.user.encode('88888888888802')];
    for (let i = 0; i < 10; i += 1) expect(result(await bulk(session, 'revoke-sessions', bodyFor(nobody))).results.map((r) => r.outcome)).toEqual(['missing', 'missing']);
    const limited = await bulk(session, 'revoke-sessions', bodyFor(nobody));
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Another admin has their own count; Valkey unreachable answers 503.
    const other = await signedIn();
    expect((await bulk(other, 'revoke-sessions', bodyFor(nobody))).statusCode).toBe(200);
    vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
    expect((await bulk(other, 'revoke-sessions', bodyFor(nobody))).statusCode).toBe(503);
  });

  it('takes a request id once when it wrote someone, and gives it back when it wrote nobody', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Once');
    const first = bodyFor([a!, b!], { reason: 'spam' });
    const done = result(await bulk(session, 'warn', first));
    expect(done.results.map((r) => r.outcome)).toEqual(['done', 'done']);
    const repeated = await bulk(session, 'warn', first);
    expect(repeated.statusCode).toBe(409);
    expect(repeated.json()).toMatchObject({ code: 'conflict', reason: 'duplicate_request' });
    expect(await auditRows(db, { action: 'user.warn', targetId: a!.id })).toHaveLength(1);
    // Nobody written (both already banned): the same request may be sent again.
    const banned = [await person('Once Banned 1', { status: 6 }), await person('Once Banned 2', { status: 6 })];
    const idle = bodyFor(banned, { reason: 'spam' });
    expect(result(await bulk(session, 'ban', idle)).results.map((r) => r.outcome)).toEqual(['already', 'already']);
    expect(result(await bulk(session, 'ban', idle)).results.map((r) => r.outcome)).toEqual(['already', 'already']);
    // Every row refused: nobody written, the id is free again and the retry writes them.
    await refuseAudit(db, 'user.suspend', 'user.bulk');
    const retried = bodyFor([a!, b!], { reason: 'spam', endsAt: new Date(Date.now() + DAY).toISOString() });
    const refused = result(await bulk(session, 'suspend', retried));
    expect(refused).toMatchObject({ summaryRecorded: false });
    expect(refused.results.map((r) => r.outcome)).toEqual(['failed', 'failed']);
    await refuseAudit(db);
    expect(result(await bulk(session, 'suspend', retried)).results.map((r) => r.outcome)).toEqual(['done', 'done']);
  });

  // ─── Statements and the audit list ────────────────────────────────────

  it('stays within its statement bound for 50 people', async () => {
    const session = await signedIn();
    const fifty = await people(BULK_USERS_MAX, 'Fifty');
    const res = await bulk(session, 'warn', bodyFor(fifty, { reason: 'spam' }));
    const body = result(res);
    expect(body.results).toHaveLength(BULK_USERS_MAX);
    expect(body.results.every((r) => r.outcome === 'done')).toBe(true);
    expect(statements(res)).toBe(BULK_USERS_MAX * 3 + 1);
    expect(statements(res)).toBeLessThanOrEqual(BULK_USERS_MAX * (PENALTY_PG_BUDGET + PER_PERSON));
    const out = await bulk(session, 'revoke-sessions', bodyFor(fifty));
    expect(result(out).results.every((r) => r.outcome === 'done')).toBe(true);
    expect(statements(out)).toBeLessThanOrEqual(BULK_USERS_MAX * (SIGN_OUT_PG_BUDGET + PER_PERSON));
  }, 60_000);

  it('hides the summary of a bulk shadowban from a reader who may not see shadowbans', async () => {
    const session = await signedIn();
    const [a, b] = await people(2, 'Audited Bulk');
    const shadow = result(await bulk(session, 'shadowban', bodyFor([a!, b!], { reason: 'spam' })));
    const warn = result(await bulk(session, 'warn', bodyFor([a!, b!], { reason: 'spam' })));
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (49, 'auditor', '{"en": "Auditor"}') ON CONFLICT (key) DO NOTHING`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (49, 'audit.read') ON CONFLICT DO NOTHING`);
    await h.app.adminAuth.roles.reload();
    const page = async (reader: AdminSession) => {
      const res = await admin(h, '/v1/admin/audit?action=user.bulk&limit=100', undefined, { token: reader.accessToken });
      expect(res.statusCode, res.body).toBe(200);
      return auditPageSchema.parse(res.json()).items.map((e) => e.detail?.['bulkId']);
    };
    const auditor = await page(await signedIn('auditor'));
    expect(auditor).toContain(warn.bulkId);
    expect(auditor).not.toContain(shadow.bulkId);
    const full = await page(await signedIn('superadmin'));
    expect(full).toEqual(expect.arrayContaining([warn.bulkId, shadow.bulkId]));
    expect(await rows(db, `SELECT 1 FROM audit_log WHERE action = 'user.bulk' AND target_id IS NOT NULL`)).toEqual([]);
  });
});
