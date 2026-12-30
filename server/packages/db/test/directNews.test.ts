import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  campaignChunk,
  campaignEstimate,
  campaignTargets,
  createPool,
  endOwnSession,
  instrumentPool,
  phoneWays,
  pushTargetsOf,
  releasePushToken,
  runMigrations,
  statementCounter,
  writeDevice,
  type DeviceWrite,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * How a phone asks for its news (0087): written with the registration, gone
 * with a sign-out from another phone or a token that moves on, a way for a
 * push and a campaign to reach a phone without a token, and the phones per
 * way for the panel.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const NONE = 0;
const CHECKS = 1;
const LIVE = 2;

describe.skipIf(!hasDatabase)('how a phone asks for its news', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let next = 1_000_000_000_000n;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-news-test', max: 2 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    for (const table of ['sessions', 'devices', 'user_consents', 'users']) await client.query(`DELETE FROM ${table}`);
  });

  const sha256 = (value: string) => createHash('sha256').update(value).digest();

  interface Phone {
    user: string;
    device: string;
    session: string;
  }

  async function person(): Promise<string> {
    next += 1n;
    await client.query(`INSERT INTO users (id, status, birth_date, gender, country, notify_flags) VALUES ($1, 3, '1990-01-01', 1, 'IR', 31)`, [String(next)]);
    await client.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 6, 1)`, [String(next)]);
    return String(next);
  }

  async function phone(user: string, options: { token?: string; news?: number; quiet?: boolean; signedOut?: boolean } = {}): Promise<Phone> {
    next += 2n;
    const device = String(next + 500_000_000n);
    const session = String(next + 900_000_000n);
    await client.query(
      `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale, push_token, push_token_hash, news, disabled_at)
       VALUES ($1, $2, 1, 1, 2, $3, 'fa', $4, $5, $6, CASE WHEN $7 THEN now() END)`,
      [device, user, randomBytes(32), options.token ?? null, options.token ? sha256(options.token) : null, options.news ?? NONE, options.quiet === true],
    );
    await client.query(
      `INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash, revoked_at, revoke_reason)
       VALUES ($1, $2, $3, now() + interval '1 day', 2, $4, CASE WHEN $5 THEN now() END, CASE WHEN $5 THEN 1 END)`,
      [session, user, device, randomBytes(32), options.signedOut === true],
    );
    return { user, device, session };
  }

  const newsOf = async (device: string) =>
    (await client.query<{ news: number; push_token: string | null }>('SELECT news, push_token FROM devices WHERE id = $1', [device])).rows[0]!;

  const write = (change: Partial<DeviceWrite> = {}): DeviceWrite => ({
    pushToken: null,
    pushTokenHash: null,
    news: NONE,
    notificationsEnabled: true,
    versionCode: 1,
    locale: 'fa',
    ...change,
  });

  it('starts at none, takes the three ways and nothing else', async () => {
    const user = await person();
    const { device } = await phone(user);
    expect((await newsOf(device)).news).toBe(NONE);
    await expect(client.query('UPDATE devices SET news = 3 WHERE id = $1', [device])).rejects.toMatchObject({ code: '23514' });
    await expect(client.query('UPDATE devices SET news = -1 WHERE id = $1', [device])).rejects.toMatchObject({ code: '23514' });
  });

  it('is written with the registration, only when it changed', async () => {
    const user = await person();
    const { device } = await phone(user);
    expect(await writeDevice(pool, user, device, write({ news: CHECKS }))).toEqual({ found: true, written: true });
    expect(await writeDevice(pool, user, device, write({ news: CHECKS }))).toEqual({ found: true, written: false });
    expect(await writeDevice(pool, user, device, write({ news: LIVE }))).toEqual({ found: true, written: true });
    expect((await newsOf(device)).news).toBe(LIVE);
    expect(await writeDevice(pool, user, device, write())).toEqual({ found: true, written: true });
    expect((await newsOf(device)).news).toBe(NONE);
  });

  it('is not left behind on an account whose phone is somebody else’s now, nor on a phone signed out from another one', async () => {
    const [first, second] = [await person(), await person()];
    const before = await phone(first, { token: 'same-phone', news: CHECKS });
    const after = await phone(second);
    expect(await releasePushToken(pool, after.device, sha256('same-phone'))).toEqual([before.device]);
    expect(await newsOf(before.device)).toEqual({ news: NONE, push_token: null });

    const lost = await phone(second, { token: 'lost', news: LIVE });
    await endOwnSession(pool, second, lost.session, 4);
    expect(await newsOf(lost.device)).toEqual({ news: NONE, push_token: null });
  });

  it('makes a phone without a token one a push goes to, with its way; never one that may not show it or is signed out', async () => {
    const user = await person();
    const fcm = await phone(user, { token: 'a' });
    const both = await phone(user, { token: 'b', news: CHECKS });
    const own = await phone(user, { news: LIVE });
    await phone(user);
    await phone(user, { news: CHECKS, quiet: true });
    await phone(user, { news: CHECKS, signedOut: true });
    const { result, tally } = await statementCounter.measure(() => pushTargetsOf(pool, user));
    expect(tally.statements).toBe(1);
    expect(result?.devices).toEqual([
      { id: fcm.device, token: 'a', locale: 'fa', news: NONE },
      { id: both.device, token: 'b', locale: 'fa', news: CHECKS },
      { id: own.device, token: null, locale: 'fa', news: LIVE },
    ]);
  });

  it('lets a campaign reach a phone that asks for its news, and counts it as reachable', async () => {
    const [byToken, byAsking, unreachable] = [await person(), await person(), await person()];
    const one = await phone(byToken, { token: 'c' });
    const two = await phone(byAsking, { news: CHECKS });
    await phone(unreachable);
    const segment = { store: 2, countries: null, genders: null, plans: null, inactiveMin: null, inactiveMax: null, cities: null };
    const walk = await campaignChunk(pool, segment, '0', 100);
    expect(walk.rows.map((r) => [r.u, r.d])).toEqual([
      [byToken, true],
      [byAsking, true],
      [unreachable, false],
    ]);
    expect(await campaignEstimate(pool, segment, 20_000)).toMatchObject({ exact: true, matched: 3, reachable: 2, fa: 2 });
    // Too many to count one by one: the sample goes by the same rule.
    expect(await campaignEstimate(pool, segment, 0)).toMatchObject({ exact: false });
    const targets = await campaignTargets(pool, [byToken, byAsking, unreachable], 2, false, null);
    expect(targets.map((t) => t.d)).toEqual([
      [{ id: one.device, token: 'c', locale: 'fa', news: NONE }],
      [{ id: two.device, token: null, locale: 'fa', news: CHECKS }],
      [],
    ]);
  });

  it('counts the phones per way: signed in, with notifications on', async () => {
    const user = await person();
    await phone(user, { token: 'd' });
    await phone(user, { token: 'e', news: CHECKS });
    await phone(user, { news: CHECKS });
    await phone(user, { news: LIVE });
    await phone(user);
    await phone(user, { news: LIVE, quiet: true });
    await phone(user, { token: 'f', news: LIVE, signedOut: true });
    const { result, tally } = await statementCounter.measure(() => phoneWays(pool));
    expect(tally.statements).toBe(1);
    expect(result).toEqual({ token: 2, checks: 2, live: 1, both: 1, neither: 1 });
  });

  it('is on, every fifteen minutes and with the quiet connection, until the panel says otherwise', async () => {
    const { rows } = await client.query<{ value: unknown }>(`SELECT value FROM app_config WHERE key = 'news.settings'`);
    expect(rows).toEqual([{ value: { enabled: true, check_minutes: 15, live: true } }]);
  });
});
