import { signInMethodsSchema } from '@app/shared';
import { hashDomains } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SIGN_IN_METHOD_WRITES_PER_HOUR } from '../src/auth/googleLink.js';
import {
  BAZAAR,
  GOOGLE_CLIENT,
  PLAY,
  authApp,
  device,
  migratedDatabase,
  phone,
  post,
  row,
  rows,
  signInWithPhone,
  statements,
  type AuthHarness,
  type TempDatabase,
} from './authSupport.js';
import { TEST_REDIS_URL, hasInfrastructure } from './support.js';

/**
 * A signed-in account's sign-in methods: `GET /v1/me/sign-in`, adding a
 * Google account (`POST /v1/me/google`) and removing it
 * (`DELETE /v1/me/google`), against the real migrations and Valkey, with
 * Google's verifier faked.
 */

interface Pair {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
}

describe.skipIf(!hasInfrastructure)('sign-in methods: Google in Settings (PostgreSQL and Valkey)', () => {
  let db: TempDatabase;
  let h: AuthHarness;
  let redis: Redis;

  beforeAll(async () => {
    db = await migratedDatabase();
    redis = new Redis(TEST_REDIS_URL ?? '');
  }, 60_000);
  afterAll(async () => {
    await redis.quit();
    await db.drop();
  });
  afterEach(async () => {
    await h?.close();
  });

  const bearer = (pair: { accessToken: string }, client = PLAY) => ({ authorization: `Bearer ${pair.accessToken}`, 'x-client': client });
  const methods = (pair: { accessToken: string }, client = PLAY) => h.app.inject({ method: 'GET', url: '/v1/me/sign-in', headers: bearer(pair, client) });
  const unlink = (pair: { accessToken: string }, client = PLAY) => h.app.inject({ method: 'DELETE', url: '/v1/me/google', headers: bearer(pair, client) });
  const nonce = async () => (await post(h, '/v1/auth/google/nonce', {})).json<{ nonceId: string; nonce: string }>();
  /** Links the Google account `sub` with a fresh nonce. */
  const link = async (pair: { accessToken: string }, sub: string, options: { client?: string; email?: string } = {}) => {
    const n = await nonce();
    const idToken = h.google.mint({ sub, audience: GOOGLE_CLIENT, nonce: n.nonce, email: options.email });
    return post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(pair, options.client));
  };
  const googleSignIn = async (sub: string) => {
    const n = await nonce();
    return post(h, '/v1/auth/google', { idToken: h.google.mint({ sub, audience: GOOGLE_CLIENT, nonce: n.nonce }), nonceId: n.nonceId, ...device() });
  };
  const userIdOf = (publicUid: string) => h.app.publicIds.user.decodeId(publicUid) ?? '';
  const identities = async (pair: Pair) =>
    rows<{ provider: number; subject_hash: Buffer; subject_enc: Buffer | null }>(
      db,
      'SELECT provider::integer AS provider, subject_hash, subject_enc FROM auth_identities WHERE user_id = $1 ORDER BY provider',
      [userIdOf(pair.user.id)],
    );
  const refused = (answer: LightMyRequestResponse, status: number, code: string, reason?: string) => {
    expect(answer.statusCode, answer.body).toBe(status);
    expect(answer.json()).toMatchObject(reason === undefined ? { code } : { code, reason });
  };
  let subs = 0;
  /** A fresh Google `sub` (digits, as Google's are). */
  const newSub = () => `1170${String(Date.now()).slice(-9)}${String((subs += 1)).padStart(4, '0')}`;

  it('reads the number as its last two digits and Google as a flag, in 1 statement, never stored', async () => {
    h = await authApp(db);
    const number = phone('ir');
    const signedIn = (await signInWithPhone(h, number)).json<Pair>();
    const read = await methods(signedIn);
    expect(read.statusCode).toBe(200);
    expect(statements(read)).toBe(1);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(signInMethodsSchema.strict().parse(read.json())).toEqual({ phone: { last2: number.slice(-2) }, google: false });
    expect(read.body).not.toContain(number.slice(1, -2));

    const google = (await googleSignIn(newSub())).json<Pair>();
    expect((await methods(google)).json()).toEqual({ phone: null, google: true });
    // A signed-out request.
    expect((await h.app.inject({ method: 'GET', url: '/v1/me/sign-in', headers: { 'x-client': PLAY } })).statusCode).toBe(401);

    // A sealed number that does not open is a 500, logged without it.
    await db.sql.query(`UPDATE auth_identities SET subject_enc = $2 WHERE user_id = $1 AND provider = 1`, [userIdOf(signedIn.user.id), Buffer.alloc(40, 7)]);
    refused(await methods(signedIn), 500, 'internal');
    expect(h.logs.some((line) => line.includes('the sealed number does not open'))).toBe(true);
    expect(h.logs.join('\n')).not.toContain(number.slice(1));
  });

  it('serves a restricted session, and answers a restore session with the account\'s own state', async () => {
    h = await authApp(db);
    const number = phone('ir');
    const signedIn = (await signInWithPhone(h, number)).json<Pair>();
    const userId = userIdOf(signedIn.user.id);
    await db.sql.query(`INSERT INTO moderation_actions (id, user_id, kind, reason_code, reason_text, ends_at) VALUES (id_next(), $1, 2, 1, 'Cool down.', now() + interval '1 day')`, [userId]);
    await db.sql.query(`UPDATE users SET status = 5, birth_date = DATE '1995-01-01', gender = 1 WHERE id = $1`, [userId]);
    const restricted = (await post(h, '/v1/auth/refresh', { refreshToken: signedIn.refreshToken })).json<Pair>();
    const read = await methods(restricted);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({ phone: { last2: number.slice(-2) }, google: false });
    // The writes need a full session: the account's own reason.
    refused(await link(restricted, newSub()), 403, 'account_suspended');
    refused(await unlink(restricted), 403, 'account_suspended');

    await db.sql.query(`UPDATE moderation_actions SET revoked_at = now() WHERE user_id = $1`, [userId]);
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [userId]);
    const restore = (await post(h, '/v1/auth/refresh', { refreshToken: restricted.refreshToken })).json<Pair>();
    const deleted = await methods(restore);
    refused(deleted, 403, 'account_deleted');
    expect(statements(deleted)).toBe(1);
  });

  it('adds a Google account to a phone account, with the keyed hash of sub only, and Google then signs in to it', async () => {
    h = await authApp(db);
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const sub = newSub();
    const added = await link(signedIn, sub, { email: 'linked.person@example.com' });
    expect(added.statusCode, added.body).toBe(204);
    expect(statements(added)).toBe(2);
    const stored = await identities(signedIn);
    expect(stored.map((i) => i.provider)).toEqual([1, 2]);
    expect(stored[1]?.subject_enc).toBeNull();
    expect(Buffer.compare(stored[1]?.subject_hash ?? Buffer.alloc(0), h.app.secrets.hasher.hash(hashDomains.google, sub).hash)).toBe(0);
    expect((await methods(signedIn)).json()).toMatchObject({ google: true });

    // Already this account's: 204 again, the probe only.
    const again = await link(signedIn, sub);
    expect(again.statusCode).toBe(204);
    expect(statements(again)).toBe(1);
    expect((await identities(signedIn)).length).toBe(2);

    // Google now signs in to the phone account.
    expect((await googleSignIn(sub)).json()).toMatchObject({ isNew: false, user: { id: signedIn.user.id } });
    // The other sessions stay signed in.
    expect((await rows<{ revoked: boolean }>(db, 'SELECT revoked_at IS NOT NULL AS revoked FROM sessions WHERE user_id = $1', [userIdOf(signedIn.user.id)])).every((s) => !s.revoked)).toBe(true);
    expect((await post(h, '/v1/auth/refresh', { refreshToken: signedIn.refreshToken })).statusCode).toBe(200);
  });

  it('answers a double tap that adds the same Google account twice at once 204 both times, with one identity', async () => {
    h = await authApp(db);
    for (let round = 0; round < 3; round += 1) {
      const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
      const sub = newSub();
      const answers = await Promise.all([link(signedIn, sub), link(signedIn, sub)]);
      for (const answer of answers) expect(answer.statusCode, answer.body).toBe(204);
      expect((await identities(signedIn)).map((i) => i.provider)).toEqual([1, 2]);
    }
  });

  it('takes the nonce once, and refuses a token Google\'s checks refuse', async () => {
    h = await authApp(db);
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const n = await nonce();
    const idToken = h.google.mint({ sub: newSub(), audience: GOOGLE_CLIENT, nonce: n.nonce });
    expect((await post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(signedIn))).statusCode).toBe(204);
    await unlink(signedIn);
    const replay = await post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(signedIn));
    refused(replay, 400, 'google_token_invalid');
    expect(statements(replay)).toBe(0);
    // A nonce from a sign-in's own request works here too, once; a token for it with another nonce or audience does not.
    const n2 = await nonce();
    refused(await post(h, '/v1/me/google', { idToken: h.google.mint({ sub: newSub(), audience: GOOGLE_CLIENT, nonce: 'other' }), nonceId: n2.nonceId }, bearer(signedIn)), 400, 'google_token_invalid');
    const n3 = await nonce();
    refused(await post(h, '/v1/me/google', { idToken: h.google.mint({ sub: newSub(), audience: 'other', nonce: n3.nonce }), nonceId: n3.nonceId }, bearer(signedIn)), 400, 'google_token_invalid');
    expect((await identities(signedIn)).map((i) => i.provider)).toEqual([1]);
  });

  it('refuses a bazaar session, and a bazaar build, before anything else', async () => {
    h = await authApp(db);
    const onBazaar = (await signInWithPhone(h, phone('ir'), device(), { 'x-client': BAZAAR })).json<Pair>();
    const n = await nonce();
    const idToken = h.google.mint({ sub: newSub(), audience: GOOGLE_CLIENT, nonce: n.nonce });
    const fromBazaar = await post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(onBazaar, BAZAAR));
    refused(fromBazaar, 403, 'store_not_supported');
    expect(statements(fromBazaar)).toBe(0);
    // The session's own build counts, whatever the header says.
    refused(await post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(onBazaar, PLAY)), 403, 'store_not_supported');
    // And a play session from a bazaar build.
    const onPlay = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    refused(await post(h, '/v1/me/google', { idToken, nonceId: n.nonceId }, bearer(onPlay, BAZAAR)), 403, 'store_not_supported');
    // None of them took the nonce.
    expect(await redis.exists(h.app.keys.googleNonce(n.nonceId))).toBe(1);
    expect((await identities(onBazaar)).map((i) => i.provider)).toEqual([1]);
  });

  it('refuses a banned Google account as sign-in does', async () => {
    h = await authApp(db);
    const sub = newSub();
    await db.sql.query(`INSERT INTO device_bans (id, kind, value_hash, reason) VALUES (id_next(), 3, $1, 'test')`, [h.app.secrets.hasher.hash(hashDomains.google, sub).hash]);
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const answer = await link(signedIn, sub);
    refused(answer, 403, 'phone_banned');
    expect(statements(answer)).toBe(1);
    refused(await googleSignIn(sub), 403, 'phone_banned');
    expect((await identities(signedIn)).map((i) => i.provider)).toEqual([1]);
  });

  it('refuses another account\'s Google account and a second one of its own', async () => {
    h = await authApp(db);
    const taken = newSub();
    const holder = (await googleSignIn(taken)).json<Pair>();
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const inUse = await link(signedIn, taken);
    refused(inUse, 409, 'conflict', 'google_in_use');
    expect(statements(inUse)).toBe(1);
    expect((await identities(holder)).map((i) => i.provider)).toEqual([2]);

    expect((await link(signedIn, newSub())).statusCode).toBe(204);
    const second = await link(signedIn, newSub());
    refused(second, 409, 'conflict', 'google_already_linked');
    expect(statements(second)).toBe(1);
    expect((await identities(signedIn)).map((i) => i.provider)).toEqual([1, 2]);

    // A Google account with no phone: its own Google is "already this account's"; another is a second one.
    expect((await link(holder, taken)).statusCode).toBe(204);
    refused(await link(holder, newSub()), 409, 'conflict', 'google_already_linked');
  });

  it('removes Google while a number stays (also when there is none), and never the last way in', async () => {
    h = await authApp(db);
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const sub = newSub();
    expect((await link(signedIn, sub)).statusCode).toBe(204);
    const removed = await unlink(signedIn);
    expect(removed.statusCode).toBe(204);
    expect(statements(removed)).toBe(1);
    expect((await identities(signedIn)).map((i) => i.provider)).toEqual([1]);
    expect((await methods(signedIn)).json()).toMatchObject({ google: false });
    const none = await unlink(signedIn);
    expect(none.statusCode).toBe(204);
    expect(statements(none)).toBe(1);
    // The session that removed it, and the account's others, stay signed in.
    expect((await post(h, '/v1/auth/refresh', { refreshToken: signedIn.refreshToken })).statusCode).toBe(200);
    // That Google account now signs up afresh.
    expect((await googleSignIn(sub)).json()).toMatchObject({ isNew: true });

    const googleOnly = (await googleSignIn(newSub())).json<Pair>();
    const last = await unlink(googleOnly);
    refused(last, 409, 'conflict', 'last_sign_in_method');
    expect(statements(last)).toBe(1);
    expect((await identities(googleOnly)).map((i) => i.provider)).toEqual([2]);
    // A banned number is no way in (sign-in refuses it): Google stays.
    const bannedNumber = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    expect((await link(bannedNumber, newSub())).statusCode).toBe(204);
    const number = (await identities(bannedNumber)).find((i) => i.provider === 1)!;
    await db.sql.query(`INSERT INTO device_bans (id, kind, value_hash, reason) VALUES (id_next(), 2, $1, 'test')`, [number.subject_hash]);
    const lockedOut = await unlink(bannedNumber);
    refused(lockedOut, 409, 'conflict', 'last_sign_in_method');
    expect(statements(lockedOut)).toBe(1);
    expect((await identities(bannedNumber)).map((i) => i.provider)).toEqual([1, 2]);
    // A bazaar build may remove one too (it has no Google sign-in, but the account may).
    const onBazaar = (await signInWithPhone(h, phone('ir'), device(), { 'x-client': BAZAAR })).json<Pair>();
    expect((await unlink(onBazaar, BAZAAR)).statusCode).toBe(204);
  });

  it(`takes ${SIGN_IN_METHOD_WRITES_PER_HOUR} adds and ${SIGN_IN_METHOD_WRITES_PER_HOUR} removals an hour per account`, async () => {
    h = await authApp(db);
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    for (let i = 0; i < SIGN_IN_METHOD_WRITES_PER_HOUR; i += 1) expect((await unlink(signedIn)).statusCode).toBe(204);
    const limited = await unlink(signedIn);
    refused(limited, 429, 'rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(statements(limited)).toBe(0);

    // Adds count apart from removals; a refused add counts too.
    for (let i = 0; i < SIGN_IN_METHOD_WRITES_PER_HOUR; i += 1) {
      const answer = await post(h, '/v1/me/google', { idToken: 'not-a-token', nonceId: 'abcdefghijkl' }, bearer(signedIn));
      refused(answer, 400, 'google_token_invalid');
    }
    const n = await nonce();
    const over = await post(h, '/v1/me/google', { idToken: h.google.mint({ sub: newSub(), audience: GOOGLE_CLIENT, nonce: n.nonce }), nonceId: n.nonceId }, bearer(signedIn));
    refused(over, 429, 'rate_limited');
    // The nonce is still there: a limited request takes nothing.
    expect(await redis.exists(h.app.keys.googleNonce(n.nonceId))).toBe(1);

    // Another account has its own count.
    const other = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    expect((await unlink(other)).statusCode).toBe(204);
  });

  it('never logs, answers or stores the Google e-mail or sub', async () => {
    h = await authApp(db);
    const email = 'never.logged.person@example.com';
    const sub = newSub();
    const signedIn = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    const answers = [await link(signedIn, sub, { email }), await link(signedIn, sub, { email }), await methods(signedIn)];
    const holder = (await signInWithPhone(h, phone('ir'))).json<Pair>();
    answers.push(await link(holder, sub, { email }), await unlink(signedIn), await unlink(holder));
    for (const answer of answers) {
      expect(answer.body).not.toContain(email);
      expect(answer.body).not.toContain(sub);
    }
    const log = h.logs.join('\n');
    expect(log).toContain('/v1/me/google');
    expect(log).not.toContain(email);
    expect(log).not.toContain(sub);
    const leaked = await row<{ n: number }>(
      db,
      `SELECT (SELECT array_length(array_agg(id), 1) FROM auth_identities
                WHERE position(convert_to($1, 'UTF8') IN coalesce(subject_enc, ''::bytea)) > 0
                   OR position(convert_to($2, 'UTF8') IN coalesce(subject_enc, ''::bytea)) > 0)::integer AS n`,
      [email, sub],
    );
    expect(leaked.n ?? 0).toBe(0);
  });
});
