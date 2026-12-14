import { randomBytes } from 'node:crypto';
import {
  adminAccessTokenSchema,
  adminLoginTicketSchema,
  adminPasskeyCreationOptionsSchema,
  adminPasskeyListSchema,
  adminPasskeyRequestOptionsSchema,
  adminPasskeySchema,
} from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { passkeyRpIdProblem } from '../src/config.js';
import { migratedDatabase, row, type TestDatabase } from './accountSupport.js';
import {
  admin,
  adminAs,
  auditCount,
  auditRows,
  code,
  installAuditFailure,
  lastAudit,
  refuseAudit,
  seedAdmin,
  setCookie,
  signIn,
  startAdminHarness,
  type AdminHarness,
  type SeededAdmin,
  type SignedIn,
} from './adminSupport.js';
import { statements } from './authSupport.js';
import { SoftAuthenticator, b64u, seedPasskey } from './passkeySupport.js';
import { ADMIN_ORIGIN, hasInfrastructure, testConfig } from './support.js';

/**
 * Admin passkeys against PostgreSQL and Valkey, with a software
 * authenticator (node:crypto keys, "none" attestations and real
 * assertions): adding one (the password first, the 10 cap, the handle),
 * signing in with one in place of the code (single-use challenges under the
 * ticket, the lockout and address limit shared with codes, a counter that
 * goes back), the relying party by Origin and by ADMIN_PASSKEY_RP_ID, the
 * own routes and the resets, and the audit rows.
 */

const OTHER_ORIGIN = 'https://ops.test.invalid';

let ipSeq = 0;
function freshIp(): string {
  ipSeq += 1;
  return `10.77.${Math.floor(ipSeq / 250) % 250}.${(ipSeq % 250) + 1}`;
}

// ─── Flows ─────────────────────────────────────────────────────────────────

function problemOf(response: LightMyRequestResponse): Record<string, unknown> {
  return response.json<Record<string, unknown>>();
}

async function addOptions(h: AdminHarness, session: SignedIn, password: string, origin = ADMIN_ORIGIN): Promise<LightMyRequestResponse> {
  return admin(h, '/v1/admin/me/passkeys/options', { currentPassword: password }, { token: session.accessToken, origin });
}

/** Adds `key` to the signed-in account through the routes; the list item. */
async function addPasskey(h: AdminHarness, session: SignedIn, account: SeededAdmin, key: SoftAuthenticator, name = 'Laptop', origin = ADMIN_ORIGIN) {
  const options = await addOptions(h, session, account.password, origin);
  expect(options.statusCode, options.body).toBe(200);
  const added = await admin(h, '/v1/admin/me/passkeys', { name, credential: key.create(adminPasskeyCreationOptionsSchema.parse(options.json()), { origin }) }, { token: session.accessToken, origin });
  expect(added.statusCode, added.body).toBe(201);
  return adminPasskeySchema.parse(added.json());
}

async function ticketOf(h: AdminHarness, account: SeededAdmin, ip: string, origin: string | null = ADMIN_ORIGIN) {
  const login = await admin(h, '/v1/admin/auth/login', { email: account.email, password: account.password }, { ip, origin });
  expect(login.statusCode, login.body).toBe(200);
  return { ticket: adminLoginTicketSchema.parse(login.json()), login };
}

async function signInOptions(h: AdminHarness, mfaToken: string, ip: string, origin = ADMIN_ORIGIN): Promise<LightMyRequestResponse> {
  return admin(h, '/v1/admin/auth/passkey/options', { mfaToken }, { ip, origin });
}

async function passkeyStep(h: AdminHarness, mfaToken: string, credential: unknown, ip: string, origin = ADMIN_ORIGIN): Promise<LightMyRequestResponse> {
  return admin(h, '/v1/admin/auth/passkey', { mfaToken, credential }, { ip, origin });
}

/** Password, options, assertion: the whole passkey sign-in. */
async function passkeySignIn(h: AdminHarness, account: SeededAdmin, key: SoftAuthenticator, ip = freshIp(), origin = ADMIN_ORIGIN) {
  const { ticket } = await ticketOf(h, account, ip, origin);
  const options = await signInOptions(h, ticket.mfaToken, ip, origin);
  expect(options.statusCode, options.body).toBe(200);
  const signedIn = await passkeyStep(h, ticket.mfaToken, key.get(adminPasskeyRequestOptionsSchema.parse(options.json())), ip, origin);
  return { ticket, options, signedIn };
}

async function failures(h: AdminHarness, adminId: number): Promise<number> {
  return (await row<{ n: number }>(h.db, `SELECT failed_logins::integer AS n FROM admin_users WHERE id = $1`, [adminId])).n;
}

async function passkeyCount(h: AdminHarness, adminId: number): Promise<number> {
  return (await row<{ n: number }>(h.db, `SELECT count(*)::integer AS n FROM admin_passkeys WHERE admin_id = $1`, [adminId])).n;
}

/** An admin with TOTP, signed in with a code, with `keys` added through the routes. */
async function withPasskeys(h: AdminHarness, keys: SoftAuthenticator[], roles?: string[]) {
  const account = await seedAdmin(h, roles ? { roles } : {});
  const session = await signIn(h, account, freshIp());
  const items = [];
  for (const [i, key] of keys.entries()) items.push(await addPasskey(h, session, account, key, `Key ${i + 1}`));
  return { account, session, items };
}

describe('ADMIN_PASSKEY_RP_ID', () => {
  it('is a registrable suffix of every panel origin, checked at start', () => {
    expect(passkeyRpIdProblem('example.com', ['https://admin.example.com', 'https://example.com'])).toBeNull();
    expect(passkeyRpIdProblem('admin.example.com', ['https://admin.example.com:8443'])).toBeNull();
    expect(passkeyRpIdProblem('localhost', ['http://localhost:5173'])).toBeNull();
    expect(passkeyRpIdProblem('example.com', ['https://admin.example.com', 'https://panel.example.net'])).toContain('https://panel.example.net');
    expect(passkeyRpIdProblem('xample.com', ['https://admin.example.com'])).not.toBeNull();
    expect(passkeyRpIdProblem('com', ['https://admin.example.com'])).not.toBeNull();
    expect(passkeyRpIdProblem('10.0.0.1', ['https://10.0.0.1'])).not.toBeNull();
    expect(passkeyRpIdProblem('example.com', [])).not.toBeNull();

    expect(testConfig({ CORS_ADMIN_ORIGINS: 'https://admin.example.com', ADMIN_PASSKEY_RP_ID: 'example.com' }).admin.passkeyRpId).toBe('example.com');
    expect(testConfig().admin.passkeyRpId).toBeNull();
    for (const value of ['other.com', 'Example.com', 'https://example.com', 'example.com.', 'com']) {
      expect(() => testConfig({ CORS_ADMIN_ORIGINS: 'https://admin.example.com', ADMIN_PASSKEY_RP_ID: value }), value).toThrow(/ADMIN_PASSKEY_RP_ID/);
    }
  });
});

describe.skipIf(!hasInfrastructure)('admin passkeys', () => {
  let db: TestDatabase;
  let h: AdminHarness;

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db);
  }, 60_000);
  afterEach(async () => {
    await refuseAudit(db);
  });
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  it('adds a passkey after the current password: none attestation, user verification, a random handle that stays', async () => {
    const account = await seedAdmin(h);
    const session = await signIn(h, account, freshIp());

    const wrong = await addOptions(h, session, 'not the password');
    expect(wrong.statusCode).toBe(422);
    expect(problemOf(wrong)).toMatchObject({ code: 'field_invalid', errors: [{ in: 'body', pointer: '/currentPassword', code: 'wrong' }] });

    const answer = await addOptions(h, session, account.password);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(statements(answer)).toBe(1);
    const options = adminPasskeyCreationOptionsSchema.parse(answer.json());
    expect(options.rp).toEqual({ name: expect.any(String) as string, id: 'admin.test.invalid' });
    expect(options.user.name).toBe(account.email);
    expect(Buffer.from(options.user.id, 'base64url')).toHaveLength(32);
    expect(options.attestation).toBe('none');
    expect(options.authenticatorSelection).toMatchObject({ residentKey: 'preferred', userVerification: 'required' });
    expect(options.pubKeyCredParams.map((param) => param.alg)).toEqual([-7, -8, -257]);
    expect(options.excludeCredentials).toEqual([]);
    // Nothing stored before a passkey is added.
    expect((await row<{ h: Buffer | null }>(db, `SELECT passkey_handle AS h FROM admin_users WHERE id = $1`, [account.id])).h).toBeNull();

    const key = new SoftAuthenticator();
    const added = await admin(h, '/v1/admin/me/passkeys', { name: '  Work laptop  ', credential: key.create(options) }, { token: session.accessToken });
    expect(added.statusCode, added.body).toBe(201);
    expect(statements(added)).toBe(3);
    const item = adminPasskeySchema.parse(added.json());
    expect(item).toEqual({ id: expect.any(String) as string, name: 'Work laptop', createdAt: expect.any(String) as string, lastUsedAt: null, backedUp: false, thisDomain: true });
    const stored = await row<{ rp_id: string; transports: string[]; backed_up: boolean; credential_id: Buffer; sign_count: string; handle: Buffer }>(
      db,
      `SELECT p.rp_id, p.transports, p.backed_up, p.credential_id, p.sign_count::text, u.passkey_handle AS handle
         FROM admin_passkeys p JOIN admin_users u ON u.id = p.admin_id WHERE p.id = $1`,
      [item.id],
    );
    expect(stored).toMatchObject({ rp_id: 'admin.test.invalid', transports: ['internal', 'hybrid'], backed_up: false, sign_count: '0' });
    expect(stored.credential_id.equals(key.credentialId)).toBe(true);
    expect(b64u(stored.handle)).toBe(options.user.id);
    expect((await lastAudit(db, { action: 'admin.passkey_add', targetId: account.id }))?.detail).toEqual({
      passkeyId: item.id,
      name: 'Work laptop',
      rpId: 'admin.test.invalid',
      backedUp: false,
    });

    // A second one: the same handle, the first excluded; a synced one says so.
    const again = adminPasskeyCreationOptionsSchema.parse((await addOptions(h, session, account.password)).json());
    expect(again.user.id).toBe(options.user.id);
    expect(again.excludeCredentials).toEqual([{ id: b64u(key.credentialId), type: 'public-key', transports: ['internal', 'hybrid'] }]);
    const synced = new SoftAuthenticator('EdDSA');
    const second = await admin(h, '/v1/admin/me/passkeys', { name: 'Phone', credential: synced.create(again, { backedUp: true }) }, { token: session.accessToken });
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json()).toMatchObject({ name: 'Phone', backedUp: true, thisDomain: true });

    const list = await admin(h, '/v1/admin/me/passkeys', undefined, { token: session.accessToken });
    expect(list.statusCode).toBe(200);
    expect(statements(list)).toBe(1);
    expect(adminPasskeyListSchema.parse(list.json()).items.map((entry) => entry.name)).toEqual(['Work laptop', 'Phone']);
  });

  it('refuses an attestation that does not verify, an old or missing challenge, a duplicate, and one without user verification', async () => {
    const account = await seedAdmin(h);
    const session = await signIn(h, account, freshIp());
    const add = (credential: unknown, name = 'Key') => admin(h, '/v1/admin/me/passkeys', { name, credential }, { token: session.accessToken });
    const options = async () => adminPasskeyCreationOptionsSchema.parse((await addOptions(h, session, account.password)).json());
    const refusedAt = (response: LightMyRequestResponse) => {
      expect(response.statusCode, response.body).toBe(422);
      expect(problemOf(response)).toMatchObject({ code: 'field_invalid', errors: [{ pointer: '/credential', code: 'passkey_invalid' }] });
    };

    // Signed over another challenge; then options used already.
    refusedAt(await add(new SoftAuthenticator().create(await options(), { challenge: b64u(randomBytes(32)) })));
    const used = await options();
    expect((await add(new SoftAuthenticator().create(used))).statusCode).toBe(201);
    refusedAt(await add(new SoftAuthenticator().create(used)));
    expect(await passkeyCount(h, account.id)).toBe(1);

    refusedAt(await add(new SoftAuthenticator().create(await options(), { uv: false })));
    refusedAt(await add(new SoftAuthenticator().create(await options(), { origin: 'https://evil.test.invalid' })));
    refusedAt(await add(new SoftAuthenticator().create(await options(), { rpId: 'evil.test.invalid' })));
    const late = await options();
    await options();
    // A newer request replaced it.
    refusedAt(await add(new SoftAuthenticator().create(late)));

    const key = new SoftAuthenticator('RS256');
    expect((await add(key.create(await options()))).statusCode).toBe(201);
    const duplicate = await add(key.create(await options()));
    expect(duplicate.statusCode).toBe(409);
    expect(problemOf(duplicate)).toMatchObject({ code: 'conflict', reason: 'passkey_exists' });
    expect(await passkeyCount(h, account.id)).toBe(2);
    expect(await auditCount(db, 'admin.passkey_add', account.id)).toBe(2);
  });

  it('holds at most 10 passkeys per admin', async () => {
    const account = await seedAdmin(h);
    const session = await signIn(h, account, freshIp());
    await addPasskey(h, session, account, new SoftAuthenticator());
    for (let i = 0; i < 8; i += 1) await seedPasskey(db, account.id, { name: `Seeded ${i}` });
    // The tenth: options taken at 9, then one more appears before the add.
    const options = adminPasskeyCreationOptionsSchema.parse((await addOptions(h, session, account.password)).json());
    await seedPasskey(db, account.id, { name: 'Elsewhere', rpId: 'other.test.invalid' });
    const late = await admin(h, '/v1/admin/me/passkeys', { name: 'Eleventh', credential: new SoftAuthenticator().create(options) }, { token: session.accessToken });
    expect(late.statusCode).toBe(409);
    expect(problemOf(late)).toMatchObject({ code: 'conflict', reason: 'too_many' });
    const full = await addOptions(h, session, account.password);
    expect(full.statusCode).toBe(409);
    expect(problemOf(full)).toMatchObject({ code: 'conflict', reason: 'too_many' });
    expect(await passkeyCount(h, account.id)).toBe(10);
  });

  it('signs in with a passkey in place of the code: the same answer, a session with the second factor, the ticket spent', async () => {
    const key = new SoftAuthenticator();
    const { account, items } = await withPasskeys(h, [key]);
    const ip = freshIp();

    const { ticket, login } = await ticketOf(h, account, ip);
    expect(ticket).toMatchObject({ enrollRequired: false, passkey: true });
    expect(statements(login)).toBe(2);
    // Without the panel's Origin no passkey is offered.
    expect((await ticketOf(h, account, ip, null)).ticket.passkey).toBe(false);

    const answer = await signInOptions(h, ticket.mfaToken, ip);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(statements(answer)).toBe(1);
    const options = adminPasskeyRequestOptionsSchema.parse(answer.json());
    expect(options).toMatchObject({ rpId: 'admin.test.invalid', userVerification: 'required', allowCredentials: [{ id: b64u(key.credentialId), type: 'public-key', transports: ['internal', 'hybrid'] }] });

    const before = Date.now();
    const signed = await passkeyStep(h, ticket.mfaToken, key.get(options), ip);
    expect(signed.statusCode, signed.body).toBe(200);
    expect(statements(signed)).toBe(3);
    const token = adminAccessTokenSchema.parse(signed.json());
    const cookie = setCookie(signed);
    expect(cookie?.attributes).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/v1/admin/auth']));
    const sessionId = cookie!.value.split('.')[1]!;
    expect((await row<{ mfa: boolean }>(db, `SELECT mfa FROM admin_sessions WHERE id = $1`, [sessionId])).mfa).toBe(true);
    const me = await admin(h, '/v1/admin/me', undefined, { token: token.accessToken });
    expect(me.statusCode).toBe(200);
    const audit = await lastAudit(db, { action: 'admin.login', targetId: account.id });
    expect(audit?.detail).toEqual({ sessionId, mfa: true, via: 'passkey' });
    expect(audit?.session_id).toBe(sessionId);
    const used = await row<{ sign_count: string; last_used_ms: number }>(
      db,
      `SELECT sign_count::text, (extract(epoch FROM last_used_at) * 1000)::float8 AS last_used_ms FROM admin_passkeys WHERE id = $1`,
      [items[0]!.id],
    );
    expect(used.sign_count).toBe('1');
    expect(used.last_used_ms).toBeGreaterThanOrEqual(before - 1_000);

    // The ticket is spent: no other step takes it.
    for (const [url, body] of [
      ['/v1/admin/auth/passkey/options', { mfaToken: ticket.mfaToken }],
      ['/v1/admin/auth/totp', { mfaToken: ticket.mfaToken, code: code(h, account.secret!) }],
    ] as const) {
      const spent = await admin(h, url, body, { ip });
      expect(spent.statusCode, url).toBe(401);
      expect(problemOf(spent)).toMatchObject({ code: 'unauthorized' });
    }

    // Every algorithm offered signs in.
    for (const alg of ['EdDSA', 'RS256'] as const) {
      const other = new SoftAuthenticator(alg);
      const { account: holder } = await withPasskeys(h, [other]);
      expect((await passkeySignIn(h, holder, other)).signedIn.statusCode, alg).toBe(200);
    }
  });

  it('counts a wrong passkey as a wrong code: attempts left, the lockout, and a challenge that is used once', async () => {
    const key = new SoftAuthenticator();
    const { account } = await withPasskeys(h, [key]);
    const ip = freshIp();
    const { ticket } = await ticketOf(h, account, ip);
    const options = async () => adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip)).json());
    const refused = (response: LightMyRequestResponse, attemptsLeft?: number) => {
      expect(response.statusCode, response.body).toBe(401);
      const body = problemOf(response);
      expect(body).toMatchObject({ code: 'passkey_invalid', status: 401, type: 'urn:problem-type:passkey-invalid' });
      if (attemptsLeft === undefined) expect(body).not.toHaveProperty('attemptsLeft');
      else expect(body).toMatchObject({ attemptsLeft });
    };

    // A wrong code first: both count against the same five.
    h.tick();
    const right = code(h, account.secret!);
    const wrongCode = await admin(h, '/v1/admin/auth/totp', { mfaToken: ticket.mfaToken, code: right === '000000' ? '111111' : '000000' }, { ip });
    expect(wrongCode.json()).toMatchObject({ code: 'otp_invalid', attemptsLeft: 4 });

    // Not one of the account's passkeys.
    const stranger = await passkeyStep(h, ticket.mfaToken, new SoftAuthenticator().get(await options()), ip);
    refused(stranger, 3);
    expect(statements(stranger)).toBe(2);

    // The account's credential id, signed by another key.
    const forged = new SoftAuthenticator('ES256', { credentialId: key.credentialId });
    forged.handle = key.handle;
    refused(await passkeyStep(h, ticket.mfaToken, forged.get(await options()), ip), 2);

    // A challenge is used once: the first answer spends it, whatever it was; the second is not counted.
    const first = await options();
    const valid = key.get(first);
    refused(await passkeyStep(h, ticket.mfaToken, key.get(first, { uv: false }), ip), 1);
    const replay = await passkeyStep(h, ticket.mfaToken, valid, ip);
    refused(replay, undefined);
    expect(statements(replay)).toBe(0);
    expect(await failures(h, account.id)).toBe(4);

    // The fifth locks the account and closes the ticket.
    const fifth = await passkeyStep(h, ticket.mfaToken, key.get(await options(), { handle: b64u(randomBytes(32)) }), ip);
    expect(fifth.statusCode).toBe(429);
    expect(problemOf(fifth)).toMatchObject({ code: 'otp_locked' });
    expect((await signInOptions(h, ticket.mfaToken, ip)).statusCode).toBe(401);
    expect(await auditCount(db, 'admin.login', account.id)).toBe(1);
  });

  it('refuses an assertion for another origin, another relying party or an older challenge', async () => {
    const key = new SoftAuthenticator();
    const { account } = await withPasskeys(h, [key]);
    const ip = freshIp();
    const { ticket } = await ticketOf(h, account, ip);
    const options = async () => adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip)).json());
    const older = await options();
    expect((await passkeyStep(h, ticket.mfaToken, key.get(await options(), { origin: 'https://evil.test.invalid' }), ip)).json()).toMatchObject({ code: 'passkey_invalid', attemptsLeft: 4 });
    expect((await passkeyStep(h, ticket.mfaToken, key.get(await options(), { rpId: 'evil.test.invalid' }), ip)).json()).toMatchObject({ code: 'passkey_invalid', attemptsLeft: 3 });
    await options();
    // A newer request replaced the older challenge.
    expect((await passkeyStep(h, ticket.mfaToken, key.get(older), ip)).json()).toMatchObject({ code: 'passkey_invalid', attemptsLeft: 2 });
    // And it still signs in with a fresh one.
    const signed = await passkeyStep(h, ticket.mfaToken, key.get(await options()), ip);
    expect(signed.statusCode, signed.body).toBe(200);
    expect(await failures(h, account.id)).toBe(0);
  });

  it('refuses a counter that does not go up as a copied authenticator, and audits it', async () => {
    const key = new SoftAuthenticator();
    const { account, items } = await withPasskeys(h, [key]);
    expect((await passkeySignIn(h, account, key)).signedIn.statusCode).toBe(200);
    expect((await passkeySignIn(h, account, key)).signedIn.statusCode).toBe(200);
    expect(key.counter).toBe(2);

    for (const presented of [2, 1, 0]) {
      const ip = freshIp();
      const { ticket } = await ticketOf(h, account, ip);
      const options = adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip)).json());
      const copy = await passkeyStep(h, ticket.mfaToken, key.get(options, { counter: presented }), ip);
      expect(copy.statusCode, String(presented)).toBe(401);
      expect(problemOf(copy)).toMatchObject({ code: 'passkey_invalid' });
      expect(statements(copy)).toBe(3);
      expect((await lastAudit(db, { action: 'admin.passkey_clone', targetId: account.id }))?.detail).toEqual({
        passkeyId: items[0]!.id,
        storedCount: 2,
        presentedCount: presented,
      });
    }
    expect(await auditCount(db, 'admin.passkey_clone', account.id)).toBe(3);
    expect(await failures(h, account.id)).toBe(3);
    expect((await row<{ n: string }>(db, `SELECT sign_count::text AS n FROM admin_passkeys WHERE id = $1`, [items[0]!.id])).n).toBe('2');
    // The real one moves on.
    key.counter = 2;
    expect((await passkeySignIn(h, account, key)).signedIn.statusCode).toBe(200);

    // An authenticator without a counter (always 0) signs in every time.
    const counterless = new SoftAuthenticator('ES256', { counts: false });
    const { account: holder } = await withPasskeys(h, [counterless]);
    for (let i = 0; i < 2; i += 1) expect((await passkeySignIn(h, holder, counterless)).signedIn.statusCode).toBe(200);
  });

  it('nothing signs in when the audit row cannot be written', async () => {
    const key = new SoftAuthenticator();
    const { account, items } = await withPasskeys(h, [key]);
    await refuseAudit(db, 'admin.login');
    const { signedIn } = await passkeySignIn(h, account, key);
    expect(signedIn.statusCode).toBe(500);
    expect((await row<{ n: string; used: Date | null }>(db, `SELECT sign_count::text AS n, last_used_at AS used FROM admin_passkeys WHERE id = $1`, [items[0]!.id]))).toEqual({ n: '0', used: null });
    expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM admin_sessions WHERE admin_id = $1`, [account.id])).n).toBe(1);
  });

  it('shares the code step’s address limit, and refuses an enrolment ticket or an account without a passkey here', async () => {
    const ip = freshIp();
    for (let i = 0; i < 30; i += 1) {
      const refused = await signInOptions(h, `amf1.${b64u(randomBytes(32))}`, ip);
      expect(refused.statusCode).toBe(401);
    }
    const limited = await signInOptions(h, `amf1.${b64u(randomBytes(32))}`, ip);
    expect(limited.statusCode).toBe(429);
    expect(problemOf(limited)).toMatchObject({ code: 'rate_limited' });
    expect((await admin(h, '/v1/admin/auth/totp', { mfaToken: `amf1.${b64u(randomBytes(32))}`, code: '123456' }, { ip })).statusCode).toBe(429);
    expect((await passkeyStep(h, `amf1.${b64u(randomBytes(32))}`, new SoftAuthenticator().get({ challenge: b64u(randomBytes(32)), rpId: 'admin.test.invalid' }), ip)).statusCode).toBe(429);

    const enrolling = await seedAdmin(h, { totp: 'none' });
    const enrol = await ticketOf(h, enrolling, freshIp());
    expect(enrol.ticket).toMatchObject({ enrollRequired: true, passkey: false });
    const first = await signInOptions(h, enrol.ticket.mfaToken, freshIp());
    expect(first.statusCode).toBe(409);
    expect(problemOf(first)).toMatchObject({ reason: 'enroll_first' });

    const plain = await seedAdmin(h);
    const ticket = await ticketOf(h, plain, freshIp());
    expect(ticket.ticket.passkey).toBe(false);
    const none = await signInOptions(h, ticket.ticket.mfaToken, freshIp());
    expect(none.statusCode).toBe(409);
    expect(problemOf(none)).toMatchObject({ reason: 'no_passkey' });

    // Only from the panel's page.
    const key = new SoftAuthenticator();
    const { account } = await withPasskeys(h, [key]);
    const real = await ticketOf(h, account, freshIp());
    for (const origin of [null, 'https://evil.test.invalid']) {
      const refused = await admin(h, '/v1/admin/auth/passkey/options', { mfaToken: real.ticket.mfaToken }, { origin });
      expect(refused.statusCode).toBe(403);
      expect(problemOf(refused)).toMatchObject({ code: 'forbidden', reason: 'origin' });
    }
  });

  it('renames and removes one’s own passkeys: the password for removal, the audit rows, no sign-out', async () => {
    const key = new SoftAuthenticator();
    const spare = new SoftAuthenticator();
    const { account, session, items } = await withPasskeys(h, [key, spare]);
    const [first, second] = items;

    const renamed = await admin(h, `/v1/admin/me/passkeys/${first!.id}`, { name: 'YubiKey' }, { token: session.accessToken, method: 'PATCH' });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(statements(renamed)).toBe(2);
    expect(renamed.json()).toMatchObject({ id: first!.id, name: 'YubiKey', thisDomain: true });
    expect((await lastAudit(db, { action: 'admin.passkey_rename', targetId: account.id }))?.detail).toEqual({ passkeyId: first!.id, before: 'Key 1', after: 'YubiKey' });
    const same = await admin(h, `/v1/admin/me/passkeys/${first!.id}`, { name: 'YubiKey' }, { token: session.accessToken, method: 'PATCH' });
    expect(same.statusCode).toBe(200);
    expect(await auditCount(db, 'admin.passkey_rename', account.id)).toBe(1);
    const tooLong = await admin(h, `/v1/admin/me/passkeys/${first!.id}`, { name: 'x'.repeat(41) }, { token: session.accessToken, method: 'PATCH' });
    expect(tooLong.statusCode).toBe(400);

    // Someone else's passkey is not one's own.
    const other = await adminAs(h, 'superadmin');
    for (const [method, body] of [
      ['PATCH', { name: 'Mine now' }],
      ['DELETE', { currentPassword: other.account.password }],
    ] as const) {
      const foreign = await admin(h, `/v1/admin/me/passkeys/${first!.id}`, body, { token: other.accessToken, method });
      expect(foreign.statusCode, method).toBe(404);
    }

    const wrong = await admin(h, `/v1/admin/me/passkeys/${second!.id}`, { currentPassword: 'nope' }, { token: session.accessToken, method: 'DELETE' });
    expect(wrong.statusCode).toBe(422);
    expect(problemOf(wrong)).toMatchObject({ errors: [{ pointer: '/currentPassword', code: 'wrong' }] });
    expect(await passkeyCount(h, account.id)).toBe(2);

    const removed = await admin(h, `/v1/admin/me/passkeys/${second!.id}`, { currentPassword: account.password }, { token: session.accessToken, method: 'DELETE' });
    expect(removed.statusCode, removed.body).toBe(204);
    expect(statements(removed)).toBe(3);
    expect((await lastAudit(db, { action: 'admin.passkey_remove', targetId: account.id }))?.detail).toEqual({ passkeyId: second!.id, name: 'Key 2', rpId: 'admin.test.invalid' });
    expect((await admin(h, `/v1/admin/me/passkeys/${second!.id}`, { currentPassword: account.password }, { token: session.accessToken, method: 'DELETE' })).statusCode).toBe(404);
    // Removing a passkey signs nothing out.
    expect((await admin(h, '/v1/admin/me', undefined, { token: session.accessToken })).statusCode).toBe(200);
    expect((await admin(h, '/v1/admin/me/passkeys', undefined, { token: session.accessToken })).json()).toMatchObject({ items: [{ id: first!.id, name: 'YubiKey' }] });

    // The one removed no longer signs in; the other does.
    expect((await passkeySignIn(h, account, spare)).signedIn.json()).toMatchObject({ code: 'passkey_invalid' });
    expect((await passkeySignIn(h, account, key)).signedIn.statusCode).toBe(200);
  });

  it('limits the own routes like a password change (and shares its count for the password checks)', async () => {
    const account = await seedAdmin(h);
    const session = await signIn(h, account, freshIp());
    for (let i = 0; i < 10; i += 1) expect((await addOptions(h, session, 'wrong guess')).statusCode).toBe(422);
    const limited = await addOptions(h, session, account.password);
    expect(limited.statusCode).toBe(429);
    const password = await admin(h, '/v1/admin/me/password', { currentPassword: account.password, newPassword: 'a whole new passphrase 42' }, { token: session.accessToken, method: 'PUT' });
    expect(password.statusCode).toBe(429);
    // Renaming has a count of its own.
    expect((await admin(h, '/v1/admin/me/passkeys/1', { name: 'x' }, { token: session.accessToken, method: 'PATCH' })).statusCode).toBe(404);
  });

  it('an owner removes someone’s passkeys, with a TOTP reset or alone; never their own here', async () => {
    const owner = await adminAs(h, 'superadmin');
    const keys = [new SoftAuthenticator(), new SoftAuthenticator()];
    const target = await withPasskeys(h, keys, ['moderator']);

    const self = await admin(h, `/v1/admin/admins/${owner.account.id}/passkeys`, undefined, { token: owner.accessToken, method: 'DELETE' });
    expect(self.statusCode).toBe(409);
    expect(problemOf(self)).toMatchObject({ reason: 'self_change' });
    const moderator = await adminAs(h, 'moderator');
    const notAllowed = await admin(h, `/v1/admin/admins/${target.account.id}/passkeys`, undefined, { token: moderator.accessToken, method: 'DELETE' });
    expect(notAllowed.statusCode).toBe(403);

    const reset = await admin(h, `/v1/admin/admins/${target.account.id}/passkeys`, undefined, { token: owner.accessToken, method: 'DELETE' });
    expect(reset.statusCode, reset.body).toBe(204);
    expect(statements(reset)).toBe(3);
    expect(await passkeyCount(h, target.account.id)).toBe(0);
    const audit = await lastAudit(db, { action: 'admin.passkey_reset', targetId: target.account.id });
    expect(audit).toMatchObject({ admin_id: owner.account.id, detail: { passkeysRemoved: 2 } });
    // Nothing left: nothing changes, nothing recorded; the target stays signed in.
    expect((await admin(h, `/v1/admin/admins/${target.account.id}/passkeys`, undefined, { token: owner.accessToken, method: 'DELETE' })).statusCode).toBe(204);
    expect(await auditCount(db, 'admin.passkey_reset', target.account.id)).toBe(1);
    expect((await admin(h, '/v1/admin/me', undefined, { token: target.session.accessToken })).statusCode).toBe(200);

    // A TOTP reset takes the passkeys too, and says how many.
    const again = await withPasskeys(h, [new SoftAuthenticator(), new SoftAuthenticator(), new SoftAuthenticator()], ['moderator']);
    const totp = await admin(h, `/v1/admin/admins/${again.account.id}/reset-totp`, {}, { token: owner.accessToken });
    expect(totp.statusCode, totp.body).toBe(200);
    expect(await passkeyCount(h, again.account.id)).toBe(0);
    expect((await lastAudit(db, { action: 'admin.totp_reset', targetId: again.account.id }))?.detail).toMatchObject({ passkeysRemoved: 3, signedOutSessions: 1 });

    // Nothing is removed when the audit row cannot be written.
    const kept = await withPasskeys(h, [new SoftAuthenticator()], ['moderator']);
    await refuseAudit(db, 'admin.passkey_reset');
    expect((await admin(h, `/v1/admin/admins/${kept.account.id}/passkeys`, undefined, { token: owner.accessToken, method: 'DELETE' })).statusCode).toBe(500);
    expect(await passkeyCount(h, kept.account.id)).toBe(1);
  });

  it('never logs the credential, the challenge or the handle', async () => {
    const key = new SoftAuthenticator();
    const { account } = await withPasskeys(h, [key]);
    const ip = freshIp();
    const { ticket } = await ticketOf(h, account, ip);
    const options = adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip)).json());
    const assertion = key.get(options) as { response: { signature: string; clientDataJSON: string; authenticatorData: string } };
    await passkeyStep(h, ticket.mfaToken, { ...assertion, response: { ...assertion.response, signature: b64u(randomBytes(64)) } }, ip);
    const second = adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip)).json());
    const good = key.get(second) as typeof assertion;
    expect((await passkeyStep(h, ticket.mfaToken, good, ip)).statusCode).toBe(200);
    const logged = h.logs.join('\n');
    for (const secret of [options.challenge, second.challenge, key.handle!, b64u(key.credentialId), good.response.signature, good.response.clientDataJSON, ticket.mfaToken]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe.skipIf(!hasInfrastructure)('admin passkeys: the relying party', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await migratedDatabase();
  }, 60_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('is the host of the panel origin the request came from; another host’s passkeys are listed, never offered', async () => {
    const h = await startAdminHarness(db, { CORS_ADMIN_ORIGINS: `${ADMIN_ORIGIN},${OTHER_ORIGIN}` });
    try {
      const key = new SoftAuthenticator();
      const { account, session } = await withPasskeys(h, [key]);
      const otherOptions = adminPasskeyCreationOptionsSchema.parse((await addOptions(h, session, account.password, OTHER_ORIGIN)).json());
      expect(otherOptions.rp.id).toBe('ops.test.invalid');
      expect(otherOptions.excludeCredentials).toEqual([]);

      const listed = await admin(h, '/v1/admin/me/passkeys', undefined, { token: session.accessToken, origin: OTHER_ORIGIN });
      expect(listed.json()).toMatchObject({ items: [{ thisDomain: false }] });
      expect((await admin(h, '/v1/admin/me/passkeys', undefined, { token: session.accessToken })).json()).toMatchObject({ items: [{ thisDomain: true }] });

      const ip = freshIp();
      const { ticket } = await ticketOf(h, account, ip, OTHER_ORIGIN);
      expect(ticket.passkey).toBe(false);
      const none = await signInOptions(h, ticket.mfaToken, ip, OTHER_ORIGIN);
      expect(problemOf(none)).toMatchObject({ reason: 'no_passkey' });
      // Signed for the first host and sent from the other: not this relying party's credential.
      const options = adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, (await ticketOf(h, account, ip)).ticket.mfaToken, ip)).json());
      const ticket2 = (await ticketOf(h, account, ip, OTHER_ORIGIN)).ticket;
      const crossed = await passkeyStep(h, ticket2.mfaToken, key.get(options), ip, OTHER_ORIGIN);
      expect(crossed.statusCode).toBe(401);

      expect((await passkeySignIn(h, account, key)).signedIn.statusCode).toBe(200);
    } finally {
      await h.close();
    }
  });

  it('is ADMIN_PASSKEY_RP_ID when set: a passkey made on one panel host signs in on another under it', async () => {
    const h = await startAdminHarness(db, { CORS_ADMIN_ORIGINS: `${ADMIN_ORIGIN},${OTHER_ORIGIN}`, ADMIN_PASSKEY_RP_ID: 'test.invalid' });
    try {
      const key = new SoftAuthenticator();
      const account = await seedAdmin(h);
      const session = await signIn(h, account, freshIp());
      const options = adminPasskeyCreationOptionsSchema.parse((await addOptions(h, session, account.password)).json());
      expect(options.rp.id).toBe('test.invalid');
      const added = await admin(h, '/v1/admin/me/passkeys', { name: 'Shared', credential: key.create(options) }, { token: session.accessToken });
      expect(added.statusCode, added.body).toBe(201);
      expect((await row<{ rp: string }>(db, `SELECT rp_id AS rp FROM admin_passkeys WHERE admin_id = $1`, [account.id])).rp).toBe('test.invalid');

      const ip = freshIp();
      const { ticket } = await ticketOf(h, account, ip, OTHER_ORIGIN);
      expect(ticket.passkey).toBe(true);
      const request = adminPasskeyRequestOptionsSchema.parse((await signInOptions(h, ticket.mfaToken, ip, OTHER_ORIGIN)).json());
      expect(request.rpId).toBe('test.invalid');
      const signed = await passkeyStep(h, ticket.mfaToken, key.get(request, { origin: OTHER_ORIGIN }), ip, OTHER_ORIGIN);
      expect(signed.statusCode, signed.body).toBe(200);
      expect((await admin(h, '/v1/admin/me/passkeys', undefined, { token: session.accessToken, origin: OTHER_ORIGIN })).json()).toMatchObject({
        items: [{ name: 'Shared', thisDomain: true }],
      });
      expect(await auditRows(db, { action: 'admin.login', targetId: account.id })).toHaveLength(2);
    } finally {
      await h.close();
    }
  });
});
