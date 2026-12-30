import { randomBytes } from 'node:crypto';
import { ADMIN_FRESH_MINUTES, adminConfirmedSchema, adminPasskeyCreationOptionsSchema, adminPasskeyRequestOptionsSchema, adminPasskeySchema, problemSchemaFor } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { migratedDatabase, row, statements, type TestDatabase } from './accountSupport.js';
import { admin, auditCount, auditRows, seedAdmin, setCookie, signIn, startAdminHarness, type AdminHarness, type SeededAdmin, type SignedIn } from './adminSupport.js';
import { SoftAuthenticator } from './passkeySupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The password asked again (`app.requireFresh`, `/v1/admin/auth/confirm*`)
 * against PostgreSQL and Valkey: the writes that want it (plans and prices)
 * within ten minutes of a sign-in and not after, a password or a passkey
 * that opens them again for one session and no other, a wrong one that opens
 * nothing and is counted, a passkey's challenge that is used once, a copied
 * authenticator, and Valkey away.
 */

const MINUTE = 60_000;

describe.skipIf(!hasInfrastructure)('admin: the password asked again', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let ipSeq = 0;
  const freshIp = () => {
    ipSeq += 1;
    return `10.88.0.${ipSeq}`;
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {});
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const post = (session: SignedIn, url: string, body: unknown = {}, origin?: string) => admin(h, url, body, { token: session.accessToken, method: 'POST', origin });
  const sortPlus = (session: SignedIn, sort: number) => admin(h, '/v1/admin/plans/plus', { sort }, { token: session.accessToken, method: 'PATCH' });
  /** A write that wants a fresh password and changes nothing (plus is at sort 1). */
  const write = (session: SignedIn) => sortPlus(session, 1);
  const later = (minutes: number) => {
    h.clock.now += minutes * MINUTE;
  };
  const reasonOf = (res: LightMyRequestResponse) => (problemSchemaFor('forbidden').parse(res.json()) as { reason?: string }).reason;

  async function owner(): Promise<{ account: SeededAdmin; session: SignedIn }> {
    const account = await seedAdmin(h);
    return { account, session: await signIn(h, account, freshIp()) };
  }

  async function addPasskey(session: SignedIn, account: SeededAdmin, key: SoftAuthenticator) {
    const options = await post(session, '/v1/admin/me/passkeys/options', { currentPassword: account.password });
    expect(options.statusCode, options.body).toBe(200);
    const added = await post(session, '/v1/admin/me/passkeys', { name: 'Laptop', credential: key.create(adminPasskeyCreationOptionsSchema.parse(options.json())) });
    expect(added.statusCode, added.body).toBe(201);
    return adminPasskeySchema.parse(added.json());
  }

  const optionsOf = async (session: SignedIn) => {
    const res = await post(session, '/v1/admin/auth/confirm/passkey/options');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    return adminPasskeyRequestOptionsSchema.parse(res.json());
  };
  const confirmWith = (session: SignedIn, credential: unknown) => post(session, '/v1/admin/auth/confirm/passkey', { credential });

  it('guards every write of a plan or a price, each of them the owner’s, and nothing else', () => {
    const guarded = [
      'POST /v1/admin/plans',
      'PATCH /v1/admin/plans/:key',
      'POST /v1/admin/plans/:key/successor',
      'POST /v1/admin/plans/:key/archive',
      'POST /v1/admin/plans/:key/unarchive',
      'PUT /v1/admin/plan-ranks',
      'POST /v1/admin/store-products',
      'PATCH /v1/admin/store-products/:id',
      'POST /v1/admin/store-products/:id/activate',
      'POST /v1/admin/store-products/:id/deactivate',
    ];
    expect(h.app.routesRequiringFresh().filter((route) => /\/v1\/admin\/(plans|plan-ranks|store-products)/.test(route)).sort()).toEqual([...guarded].sort());
    for (const route of guarded) expect(h.app.routesRequiringOwner(), route).toContain(route);
  });

  it('counts from the sign-in for ten minutes; then the write is refused and nothing is written, and reads never ask', async () => {
    const { session } = await owner();
    expect((await write(session)).statusCode).toBe(200);
    later(ADMIN_FRESH_MINUTES - 1);
    expect((await write(session)).statusCode).toBe(200);
    later(1);
    const before = await row<{ n: number }>(db, 'SELECT count(*)::integer AS n FROM audit_log');
    const refused = await sortPlus(session, 77);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(reasonOf(refused)).toBe('fresh_required');
    expect(statements(refused)).toBe(0);
    expect(await row(db, `SELECT sort::integer AS sort FROM plans WHERE key = 'plus'`)).toEqual({ sort: 1 });
    expect(await row<{ n: number }>(db, 'SELECT count(*)::integer AS n FROM audit_log')).toEqual(before);
    for (const url of ['/v1/admin/plans', '/v1/admin/plans/plus', '/v1/admin/store-products']) {
      expect((await admin(h, url, undefined, { token: session.accessToken })).statusCode, url).toBe(200);
    }
  });

  it('is opened again by the password, for ten minutes and for this session alone', async () => {
    const { account, session } = await owner();
    const other = await signIn(h, account, freshIp());
    later(30);
    expect((await write(session)).statusCode).toBe(403);
    const res = await post(session, '/v1/admin/auth/confirm', { password: account.password });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(adminConfirmedSchema.parse(res.json()).until).toBe(new Date(h.clock.now + ADMIN_FRESH_MINUTES * MINUTE).toISOString());
    expect((await write(session)).statusCode).toBe(200);
    expect(reasonOf(await write(other))).toBe('fresh_required');
    later(ADMIN_FRESH_MINUTES);
    expect(reasonOf(await write(session))).toBe('fresh_required');
  });

  it('is not opened by a wrong password, which is counted with the wrong passwords of a password change; a right one is free', async () => {
    const { account, session } = await owner();
    later(30);
    const wrong = await post(session, '/v1/admin/auth/confirm', { password: 'not the password' });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json<{ errors: unknown[] }>().errors).toEqual([expect.objectContaining({ in: 'body', pointer: '/password', code: 'wrong' })]);
    expect((await write(session)).statusCode).toBe(403);
    // Right ones do not count: an owner may be asked all day.
    for (let i = 0; i < 12; i += 1) expect((await post(session, '/v1/admin/auth/confirm', { password: account.password })).statusCode).toBe(200);
    for (let i = 0; i < 8; i += 1) expect((await post(session, '/v1/admin/auth/confirm', { password: `wrong ${i}` })).statusCode).toBe(422);
    const change = await admin(h, '/v1/admin/me/password', { currentPassword: 'wrong again', newPassword: 'a new long password 42' }, { token: session.accessToken, method: 'PUT' });
    expect(change.statusCode).toBe(422);
    const spent = await post(session, '/v1/admin/auth/confirm', { password: account.password });
    expect(spent.statusCode).toBe(429);
    expect(Number(spent.headers['retry-after'])).toBeGreaterThan(0);
    // The account is not locked by it: whoever gets here is signed in.
    expect(await row(db, 'SELECT failed_logins::integer AS failures, locked_until IS NULL AS open FROM admin_users WHERE id = $1', [account.id])).toEqual({ failures: 0, open: true });
    expect(await auditCount(db, 'admin.login_failed', account.id)).toBe(0);
  });

  it('is opened by a passkey of the account, whose challenge is used once and belongs to this session', async () => {
    const { account, session } = await owner();
    const key = new SoftAuthenticator();
    const added = await addPasskey(session, account, key);
    const other = await signIn(h, account, freshIp());
    later(30);
    const options = await optionsOf(session);
    expect(options.allowCredentials?.map((c) => c.id)).toHaveLength(1);
    // Another session cannot use this one's challenge.
    expect((await confirmWith(other, key.get(options))).statusCode).toBe(422);
    const answer = key.get(options);
    const res = await confirmWith(session, answer);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(2);
    expect(adminConfirmedSchema.parse(res.json()).until).toBe(new Date(h.clock.now + ADMIN_FRESH_MINUTES * MINUTE).toISOString());
    expect((await write(session)).statusCode).toBe(200);
    expect((await write(other)).statusCode).toBe(403);
    expect(await row(db, 'SELECT sign_count::integer AS count, last_used_at IS NOT NULL AS used FROM admin_passkeys WHERE id = $1', [added.id])).toEqual({ count: key.counter, used: true });
    // The same answer again: its challenge is gone.
    const replay = await confirmWith(session, answer);
    expect(replay.statusCode).toBe(422);
    expect(replay.json<{ errors: unknown[] }>().errors).toEqual([expect.objectContaining({ pointer: '/credential', code: 'passkey_invalid' })]);
  });

  it('is not opened by somebody else’s passkey, a wrong answer or a copy of the right one, which is audited', async () => {
    const { account, session } = await owner();
    const key = new SoftAuthenticator('ES256', { counter: 5 });
    await addPasskey(session, account, key);
    const stranger = await owner();
    const theirs = new SoftAuthenticator();
    await addPasskey(stranger.session, stranger.account, theirs);
    later(30);
    const refused = async (credential: unknown, why: string) => {
      const res = await confirmWith(session, credential);
      expect(res.statusCode, why).toBe(422);
      expect(reasonOf(await write(session)), why).toBe('fresh_required');
    };
    await refused(theirs.get(await optionsOf(session)), 'another account’s passkey');
    await refused(key.get(await optionsOf(session), { challenge: randomBytes(32).toString('base64url') }), 'another challenge');
    await refused(key.get(await optionsOf(session), { uv: false }), 'nobody proved who they are');
    await refused(key.get(await optionsOf(session), { origin: 'https://elsewhere.test.invalid' }), 'another page');
    expect(await auditCount(db, 'admin.passkey_clone', account.id)).toBe(0);
    const good = await confirmWith(session, key.get(await optionsOf(session)));
    expect(good.statusCode, good.body).toBe(200);
    later(30);
    await refused(key.get(await optionsOf(session), { counter: 1 }), 'a counter that went back');
    expect((await auditRows(db, { action: 'admin.passkey_clone', targetId: account.id })).at(-1)?.detail).toMatchObject({ presentedCount: 1 });
    expect(await row(db, 'SELECT failed_logins::integer AS failures FROM admin_users WHERE id = $1', [account.id])).toEqual({ failures: 0 });
  });

  it('offers no passkey to an account without one, nor to another page', async () => {
    const { session } = await owner();
    const none = await post(session, '/v1/admin/auth/confirm/passkey/options');
    expect([none.statusCode, none.json<{ reason?: string }>().reason]).toEqual([409, 'no_passkey']);
    const elsewhere = await post(session, '/v1/admin/auth/confirm/passkey/options', {}, 'https://elsewhere.test.invalid');
    expect(elsewhere.statusCode).toBe(403);
    const answer = new SoftAuthenticator().get({ challenge: randomBytes(32).toString('base64url') }, { handle: null });
    for (const [url, body] of [
      ['/v1/admin/auth/confirm', { password: 'x' }],
      ['/v1/admin/auth/confirm/passkey/options', {}],
      ['/v1/admin/auth/confirm/passkey', { credential: answer }],
    ] as const) {
      expect((await admin(h, url, body)).statusCode, url).toBe(401);
    }
  });

  it('counts a sign-in with a passkey as one with a code', async () => {
    const { account, session } = await owner();
    const key = new SoftAuthenticator();
    await addPasskey(session, account, key);
    const ip = freshIp();
    const { mfaToken } = (await admin(h, '/v1/admin/auth/login', { email: account.email, password: account.password }, { ip })).json<{ mfaToken: string }>();
    const options = adminPasskeyRequestOptionsSchema.parse((await admin(h, '/v1/admin/auth/passkey/options', { mfaToken }, { ip })).json());
    const signedIn = await admin(h, '/v1/admin/auth/passkey', { mfaToken, credential: key.get(options) }, { ip });
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const token = signedIn.json<{ accessToken: string }>().accessToken;
    expect((await admin(h, '/v1/admin/plans/plus', { sort: 1 }, { token, method: 'PATCH' })).statusCode).toBe(200);
    expect(setCookie(signedIn)).not.toBeNull();
  });

  it('lets nobody write while Valkey cannot say, and says so; a confirmation it did not keep is no confirmation', async () => {
    const { account, session } = await owner();
    const get = vi.spyOn(h.app.redis, 'get').mockRejectedValue(new Error('valkey is away'));
    const res = await write(session);
    expect(res.statusCode, res.body).toBe(503);
    get.mockRestore();
    vi.spyOn(h.app.redis, 'set').mockRejectedValue(new Error('valkey is away'));
    expect((await post(session, '/v1/admin/auth/confirm', { password: account.password })).statusCode).toBe(503);
  });
});

describe.skipIf(!hasInfrastructure)('admin: the password asked again, without a second factor', () => {
  it('counts from a sign-in with the password alone', async () => {
    const db = await migratedDatabase();
    const h = await startAdminHarness(db, { ADMIN_TOTP_REQUIRED: 'false' });
    try {
      const account = await seedAdmin(h, { totp: 'none' });
      const login = await admin(h, '/v1/admin/auth/login', { email: account.email, password: account.password });
      const token = login.json<{ session: { accessToken: string } }>().session.accessToken;
      const write = () => admin(h, '/v1/admin/plans/plus', { sort: 1 }, { token, method: 'PATCH' });
      expect((await write()).statusCode).toBe(200);
      h.clock.now += ADMIN_FRESH_MINUTES * MINUTE;
      expect((await write()).statusCode).toBe(403);
      expect((await admin(h, '/v1/admin/auth/confirm', { password: account.password }, { token })).statusCode).toBe(200);
      expect((await write()).statusCode).toBe(200);
    } finally {
      await h.close();
      await db.drop();
    }
  }, 60_000);
});
