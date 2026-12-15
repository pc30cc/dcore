import { adminReviewAccountListSchema, grantsAllow, type AdminReviewAccountList } from '@app/shared';
import { reviewCodeHash } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, migratedDatabase, row, rows, seedUser, setAppConfig, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { device } from './authSupport.js';
import { seedPhone } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';
import { waitUntil } from './systemSupport.js';

/**
 * The review numbers: added, listed and removed from the panel as keyed
 * hashes only (the same ones sign-in computes, so the number and its code
 * sign in through the unchanged path), never a number or a code in an
 * answer, an audit row or a log line; a number a person signs in with is
 * refused; the permission is restricted and held by no seeded role; the
 * writes ask for the second factor.
 */

const KEY = 'auth.review_accounts';

let counter = 0;
/** A fresh US number. */
function number(): string {
  counter += 1;
  return `+1415${String((Date.now() + counter * 7_919) % 10_000_000).padStart(7, '0')}`;
}

/** Whether `text` holds `value` as a whole number (not inside a longer run of digits, as an id or a time may). */
function holds(text: string, value: string): boolean {
  const escaped = value.replace(/[+]/g, '\\+');
  return new RegExp(`(?<![0-9])${escaped}(?![0-9])`).test(text);
}

describe.skipIf(!hasInfrastructure)('admin: the review numbers', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const list = (session: AdminSession = owner) => admin(h, '/v1/admin/review-accounts', undefined, { token: session.accessToken });
  const add = (body: Record<string, unknown>, session: AdminSession = owner) => admin(h, '/v1/admin/review-accounts', body, { token: session.accessToken });
  const remove = (id: string, session: AdminSession = owner) => admin(h, `/v1/admin/review-accounts/${id}`, undefined, { token: session.accessToken, method: 'DELETE' });
  const parsed = (res: LightMyRequestResponse): AdminReviewAccountList => adminReviewAccountListSchema.parse(res.json());
  const stored = async () => (await row<{ value: unknown }>(db, 'SELECT value FROM app_config WHERE key = $1', [KEY])).value as Record<string, unknown>[];
  const loaded = () => h.app.authSettings.get().reviewAccounts;

  it('adds, lists and removes a number; the stored hashes are sign-in\'s, and the number signs in with its code', async () => {
    const logsBefore = h.logs.length;
    const answers: string[] = [];
    const phone = number();
    const code = '482916';
    expect(h.app.authSettings.get().otp.length).toBe(code.length);

    const empty = await list();
    answers.push(empty.body);
    expect(empty.statusCode, empty.body).toBe(200);
    expect(statements(empty)).toBe(1);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(parsed(empty)).toEqual({ items: [], max: 50, codeLength: 6 });

    const added = await add({ phone, code, label: 'Play review' });
    answers.push(added.body);
    expect(added.statusCode, added.body).toBe(200);
    expect(statements(added)).toBeLessThanOrEqual(4);
    const [item] = parsed(added).items;
    const phoneHash = h.app.otp.phoneKeyHash(phone);
    expect(item).toEqual({ id: phoneHash.slice(0, 12), label: 'Play review', tail: phone.slice(-2), addedAt: expect.any(String) as string });
    // What sign-in computes for the number and the code, and nothing else of them.
    expect(await stored()).toEqual([
      { phone_hash: phoneHash, otp_hash: reviewCodeHash(h.app.secrets.hasher, code), label: 'Play review', tail: phone.slice(-2), added_at: expect.any(Number) as number },
    ]);
    const audit = await lastAudit(db, { action: 'auth.review_account_add' });
    expect(audit?.detail).toEqual({ label: 'Play review', tail: phone.slice(-2) });
    const listed = await list();
    answers.push(listed.body);
    expect(parsed(listed).items).toEqual([item]);

    // Every API process loads the list again; the number signs in with its code, and nothing is sent.
    await waitUntil(() => loaded().length === 1);
    const start = await call(h, '/v1/auth/otp/start', { method: 'POST', body: { phone, locale: 'en' } });
    expect(start.statusCode, start.body).toBe(200);
    const challengeId = start.json<{ challengeId: string }>().challengeId;
    const wrong = await call(h, '/v1/auth/otp/verify', { method: 'POST', body: { challengeId, code: '000000', ...device('en') } });
    expect(wrong.json()).toMatchObject({ code: 'otp_invalid' });
    const verify = await call(h, '/v1/auth/otp/verify', { method: 'POST', body: { challengeId, code, ...device('en') } });
    expect(verify.statusCode, verify.body).toBe(200);
    const userId = h.app.publicIds.user.decodeId(verify.json<{ user: { id: string } }>().user.id);
    expect((await row<{ flags: number }>(db, 'SELECT flags FROM users WHERE id = $1', [userId])).flags).toBe(1);

    const removed = await remove(item!.id);
    answers.push(removed.body);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(statements(removed)).toBeLessThanOrEqual(3);
    expect(parsed(removed).items).toEqual([]);
    expect(await stored()).toEqual([]);
    expect((await lastAudit(db, { action: 'auth.review_account_remove' }))?.detail).toEqual({ label: 'Play review', tail: phone.slice(-2) });
    await waitUntil(() => loaded().length === 0);
    const again = await remove(item!.id);
    expect(again.statusCode).toBe(404);

    // Never the number, the code or their hashes in an answer, an audit row or a log line.
    const auditDetails = JSON.stringify(await rows(db, `SELECT target_type, target_id, action, detail FROM audit_log WHERE action LIKE 'auth.%'`));
    const logs = h.logs.slice(logsBefore).join('\n');
    for (const text of [...answers, auditDetails, logs]) {
      for (const secret of [phone, phone.slice(1), code]) expect(holds(text, secret), secret).toBe(false);
      for (const hash of [phoneHash, reviewCodeHash(h.app.secrets.hasher, code)]) expect(text).not.toContain(hash);
    }
  });

  it('refuses a number a person signs in with (409 phone_in_use, one read), not a test account\'s or a purged one\'s', async () => {
    const adds = async () => (await rows(db, `SELECT 1 FROM audit_log WHERE action = 'auth.review_account_add'`)).length;
    const addsBefore = await adds();
    const person = await seedUser(h, { name: 'Holder' });
    const held = number();
    await seedPhone(h, person.id, held);
    const refused = await add({ phone: held, code: '123456', label: 'Taken' });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'conflict', reason: 'phone_in_use' });
    expect(statements(refused)).toBe(1);
    expect(await stored()).toEqual([]);
    expect(await adds()).toBe(addsBefore);

    const tester = await seedUser(h, { name: 'Tester' });
    await db.sql.query('UPDATE users SET flags = flags | 1 WHERE id = $1', [tester.id]);
    const testNumber = number();
    await seedPhone(h, tester.id, testNumber);
    expect((await add({ phone: testNumber, code: '123456', label: 'QA' })).statusCode).toBe(200);

    const purged = await seedUser(h, { status: 8 });
    const purgedNumber = number();
    await seedPhone(h, purged.id, purgedNumber);
    const reused = await add({ phone: purgedNumber, code: '654321', label: 'Reused' });
    expect(reused.statusCode, reused.body).toBe(200);
    expect(parsed(reused).items.map((i) => i.label)).toEqual(['QA', 'Reused']);
    await setAppConfig(h, KEY, []);
  });

  it('checks the number, the code\'s length, the label, a number listed twice and the most numbers', async () => {
    const phone = number();
    const field = (res: LightMyRequestResponse) => res.json<{ errors?: { pointer: string; code: string }[] }>().errors?.[0];
    const badPhone = await add({ phone: '09121234567', code: '123456', label: 'x' });
    expect(badPhone.statusCode).toBe(422);
    expect(field(badPhone)).toMatchObject({ pointer: '/phone', code: 'phone_invalid' });
    const shortCode = await add({ phone, code: '12345', label: 'x' });
    expect(shortCode.statusCode).toBe(422);
    expect(field(shortCode)).toMatchObject({ pointer: '/code', code: 'invalid' });
    expect((await add({ phone, code: '12345a', label: 'x' })).statusCode).toBe(400);
    expect((await add({ phone, code: '123456', label: ' ' })).statusCode).toBe(400);
    expect((await add({ phone, code: '123456', label: 'x'.repeat(41) })).statusCode).toBe(400);
    expect((await add({ phone, code: '123456', label: 'a\u0007b' })).statusCode).toBe(400);
    // Spaces and Persian digits are read as the number they write.
    const spaced = `${phone.slice(0, 2)} ${phone.slice(2, 5)} ${phone.slice(5)}`;
    expect((await add({ phone: spaced, code: '123456', label: 'x'.repeat(40) })).statusCode).toBe(200);
    const twice = await add({ phone, code: '654321', label: 'Again' });
    expect(twice.statusCode).toBe(422);
    expect(field(twice)).toMatchObject({ pointer: '/phone', code: 'already_listed' });

    const filler = Array.from({ length: 50 }, (_, i) => ({ phone_hash: i.toString(16).padStart(64, 'a'), otp_hash: 'b'.repeat(64) }));
    await setAppConfig(h, KEY, filler);
    const full = await add({ phone: number(), code: '123456', label: 'One more' });
    expect(full.statusCode).toBe(409);
    expect(full.json()).toMatchObject({ reason: 'too_many' });
    // Rows written before labels read: no label, tail or time.
    const old = parsed(await list()).items[0];
    expect(old).toEqual({ id: filler[0]!.phone_hash.slice(0, 12), label: null, tail: null, addedAt: null });
    await setAppConfig(h, KEY, []);
  });

  it('needs auth.review_accounts, which no seeded role holds and config.* does not cover, and the second factor on the writes', async () => {
    const grants = await rows<{ key: string; grants: string[] }>(
      db,
      `SELECT r.key, array_agg(p.permission ORDER BY p.permission) AS grants FROM admin_roles r JOIN admin_role_permissions p ON p.role_id = r.id GROUP BY r.key`,
    );
    for (const role of grants) expect(grantsAllow(role.grants, 'auth.review_accounts'), role.key).toBe(role.key === 'superadmin');
    expect(grantsAllow(['config.*', 'auth.*'], 'auth.review_accounts')).toBe(false);
    for (const key of grants.map((g) => g.key).filter((k) => k !== 'superadmin')) {
      const session = await adminAs(h, key);
      const res = await list(session);
      expect(res.statusCode, key).toBe(403);
      expect(res.json()).toMatchObject({ reason: 'role' });
      expect((await add({ phone: number(), code: '123456', label: 'x' }, session)).statusCode).toBe(403);
    }
    const routes = h.app.routesRequiringMfa();
    expect(routes).toContain('POST /v1/admin/review-accounts');
    expect(routes).toContain('DELETE /v1/admin/review-accounts/:id');
    expect(routes).not.toContain('GET /v1/admin/review-accounts');
  });
});
