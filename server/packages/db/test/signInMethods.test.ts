import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SqlState,
  attachGoogle,
  createPool,
  detachGoogle,
  googleProbe,
  hasSqlState,
  instrumentPool,
  runMigrations,
  signInMethods,
  signInMethodsStatement,
  statementCounter,
  withTransaction,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/** A signed-in account's sign-in methods on the real migrations: the read, the Google probe, adding and removing Google. */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const hash32 = () => randomBytes(32);

describe.skipIf(!hasDatabase)('sign-in method queries', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-sign-in-methods-test', max: 2 }));
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  const next = async () => (await client.query<{ id: string }>('SELECT id_next()::text AS id')).rows[0]!.id;

  /** A user (in onboarding, or purged) with the identities asked for: `[provider, subject hash, sealed]`. */
  async function user(identities: [provider: number, hash: Buffer, sealed?: Buffer][], purged = false): Promise<string> {
    const userId = await next();
    await client.query('INSERT INTO users (id, status) VALUES ($1, 1)', [userId]);
    for (const [provider, hash, sealed] of identities) {
      await client.query('INSERT INTO auth_identities (id, user_id, provider, subject_hash, subject_enc) VALUES (id_next(), $1, $2, $3, $4)', [userId, provider, hash, sealed ?? null]);
    }
    if (purged) await client.query('UPDATE users SET status = 8, deleted_at = now() WHERE id = $1', [userId]);
    return userId;
  }

  const providers = async (userId: string) =>
    (await client.query<{ provider: number }>('SELECT provider::integer AS provider FROM auth_identities WHERE user_id = $1 ORDER BY provider', [userId])).rows.map((r) => r.provider);

  it('reads the phone sealed and Google as a flag in 1 statement, on auth_identities_user_idx', async () => {
    const sealed = randomBytes(40);
    const both = await user([[1, hash32(), sealed], [2, hash32()]]);
    const { result, tally } = await statementCounter.measure(() => signInMethods(pool, both));
    expect(tally.statements).toBe(1);
    expect(result.google).toBe(true);
    expect(Buffer.compare(result.phone?.sealed ?? Buffer.alloc(0), sealed)).toBe(0);
    expect(await signInMethods(pool, await user([[2, hash32()]]))).toEqual({ phone: null, google: true });
    const phoneOnly = await signInMethods(pool, await user([[1, hash32(), sealed]]));
    expect(phoneOnly.google).toBe(false);
    expect(Buffer.isBuffer(phoneOnly.phone?.sealed)).toBe(true);
    // A phone identity without a sealed number (never written so) reads as a phone with nothing to open.
    expect(await signInMethods(pool, await user([[1, hash32()]]))).toEqual({ phone: { sealed: null }, google: false });
    expect(await signInMethods(pool, await next())).toEqual({ phone: null, google: false });

    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const query = signInMethodsStatement(both).toQuery();
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
      expect(rows.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/auth_identities_user_idx/);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('probes the holder, the caller\'s other Google account and a Google ban in 1 statement', async () => {
    const google = hash32();
    const other = hash32();
    const owner = await user([[1, hash32()], [2, google]]);
    const caller = await user([[1, hash32()]]);
    const withOther = await user([[1, hash32()], [2, other]]);

    const { result, tally } = await statementCounter.measure(() => googleProbe(pool, { userId: caller, hashes: [google] }));
    expect(tally.statements).toBe(1);
    const ownerIdentity = (await client.query<{ id: string }>('SELECT id::text FROM auth_identities WHERE user_id = $1 AND provider = 2', [owner])).rows[0]?.id;
    expect(result).toEqual({ holder: { userId: owner, identityId: ownerIdentity, purged: false }, otherLinked: false, banned: false });
    // Its own: the holder is the caller, and that identity is not "another".
    expect(await googleProbe(pool, { userId: owner, hashes: [hash32(), google] })).toMatchObject({ holder: { userId: owner }, otherLinked: false });
    expect(await googleProbe(pool, { userId: withOther, hashes: [hash32()] })).toEqual({ holder: null, otherLinked: true, banned: false });

    // A ban of kind 3 counts, an expired one or one of another kind does not.
    const banned = hash32();
    await client.query(`INSERT INTO device_bans (id, kind, value_hash, reason) VALUES (id_next(), 3, $1, 'test')`, [banned]);
    await client.query(`INSERT INTO device_bans (id, kind, value_hash, reason, expires_at) VALUES (id_next(), 3, $1, 'test', now() - interval '1 day')`, [other]);
    const phoneBanned = hash32();
    await client.query(`INSERT INTO device_bans (id, kind, value_hash, reason) VALUES (id_next(), 2, $1, 'test')`, [phoneBanned]);
    expect((await googleProbe(pool, { userId: caller, hashes: [banned] })).banned).toBe(true);
    expect((await googleProbe(pool, { userId: caller, hashes: [other] })).banned).toBe(false);
    expect((await googleProbe(pool, { userId: caller, hashes: [phoneBanned] })).banned).toBe(false);

    // A purged account's identity reads as purged; a live holder comes first.
    const kept = hash32();
    await user([[2, kept]], true);
    expect((await googleProbe(pool, { userId: caller, hashes: [kept] })).holder).toMatchObject({ purged: true });
  });

  it('adds Google in 1 statement (2 over a purged account\'s identity), once per account, and the unique key refuses another account\'s', async () => {
    const caller = await user([[1, hash32()]]);
    const google = hash32();
    const { result, tally } = await statementCounter.measure(() =>
      withTransaction(pool, async (tx) => attachGoogle(tx, { userId: caller, newIdentityId: await next(), subject: { kid: 1, hash: google }, purgedIdentityId: null })),
    );
    expect(result).toBe(true);
    expect(tally.statements).toBe(1);
    const stored = await client.query<{ provider: number; hash_kid: number; subject_enc: Buffer | null; used: boolean }>(
      'SELECT provider::integer AS provider, hash_kid::integer AS hash_kid, subject_enc, last_used_at IS NOT NULL AS used FROM auth_identities WHERE user_id = $1 AND provider = 2',
      [caller],
    );
    expect(stored.rows).toEqual([{ provider: 2, hash_kid: 1, subject_enc: null, used: true }]);

    // A second Google account: nothing written.
    expect(await withTransaction(pool, async (tx) => attachGoogle(tx, { userId: caller, newIdentityId: await next(), subject: { kid: 1, hash: hash32() }, purgedIdentityId: null }))).toBe(false);
    expect(await providers(caller)).toEqual([1, 2]);

    // Another account's Google account: the unique key.
    const someone = await user([[1, hash32()]]);
    const refused = await withTransaction(pool, async (tx) => attachGoogle(tx, { userId: someone, newIdentityId: await next(), subject: { kid: 1, hash: google }, purgedIdentityId: null })).catch(
      (error: unknown) => error,
    );
    expect(hasSqlState(refused, SqlState.uniqueViolation)).toBe(true);
    expect(await providers(someone)).toEqual([1]);

    // A purged account's identity of it is removed first.
    const kept = hash32();
    await user([[2, kept]], true);
    const probe = await googleProbe(pool, { userId: someone, hashes: [kept] });
    const taken = await statementCounter.measure(() =>
      withTransaction(pool, async (tx) => attachGoogle(tx, { userId: someone, newIdentityId: await next(), subject: { kid: 1, hash: kept }, purgedIdentityId: probe.holder?.identityId ?? null })),
    );
    expect(taken.result).toBe(true);
    expect(taken.tally.statements).toBe(2);
    expect((await googleProbe(pool, { userId: someone, hashes: [kept] })).holder).toMatchObject({ userId: someone, purged: false });
  });

  it('removes Google in 1 statement when a phone stays, and refuses to remove the last way in', async () => {
    const both = await user([[1, hash32()], [2, hash32()]]);
    const { result, tally } = await statementCounter.measure(() => detachGoogle(pool, both));
    expect(tally.statements).toBe(1);
    expect(result).toEqual({ google: true, phone: true });
    expect(await providers(both)).toEqual([1]);
    expect(await detachGoogle(pool, both)).toEqual({ google: false, phone: true });

    const googleOnly = await user([[2, hash32()]]);
    expect(await detachGoogle(pool, googleOnly)).toEqual({ google: true, phone: false });
    expect(await providers(googleOnly)).toEqual([2]);

    // A banned number does not count as a way in; an expired ban does not hold.
    const number = hash32();
    const banned = await user([[1, number], [2, hash32()]]);
    const ban = await next();
    await client.query(`INSERT INTO device_bans (id, kind, value_hash, reason) VALUES ($1, 2, $2, 'test')`, [ban, number]);
    expect(await detachGoogle(pool, banned)).toEqual({ google: true, phone: false });
    expect(await providers(banned)).toEqual([1, 2]);
    await client.query(`UPDATE device_bans SET expires_at = now() - interval '1 minute' WHERE id = $1`, [ban]);
    expect(await detachGoogle(pool, banned)).toEqual({ google: true, phone: true });
    expect(await providers(banned)).toEqual([1]);
  });

  it('removes a purged account\'s identity only while that account is still purged', async () => {
    const google = hash32();
    const tomb = await user([[2, google]], true);
    const probe = await googleProbe(pool, { userId: tomb, hashes: [google] });
    expect(probe.holder).toMatchObject({ userId: tomb, purged: true });
    // A Google sign-up takes the tombstone's identity row over (same id, a live account) before the delete runs.
    const newcomer = await user([]);
    await client.query(`UPDATE auth_identities SET user_id = $2 WHERE id = $1`, [probe.holder?.identityId, newcomer]);
    const someone = await user([[1, hash32()]]);
    const refused = await withTransaction(pool, async (tx) =>
      attachGoogle(tx, { userId: someone, newIdentityId: await next(), subject: { kid: 1, hash: google }, purgedIdentityId: probe.holder?.identityId ?? null }),
    ).catch((error: unknown) => error);
    expect(hasSqlState(refused, SqlState.uniqueViolation)).toBe(true);
    expect(await providers(newcomer)).toEqual([2]);
    expect(await providers(someone)).toEqual([1]);
  });
});
