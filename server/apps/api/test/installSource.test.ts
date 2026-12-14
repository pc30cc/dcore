import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installCampaignOf, installCampaignParts, installSourceCode, installSourceOf } from '../src/auth/installSource.js';
import { GOOGLE_CLIENT, authApp, device, migratedDatabase, phone, post, row, signInWithPhone, statements, type AuthHarness, type TempDatabase } from './authSupport.js';
import { TEST_REDIS_URL, hasInfrastructure, testApp } from './support.js';

/**
 * The install source of a new account: the installer the sign-up names
 * mapped to users.install_source, its campaign tags to
 * users.install_campaign, both written by the statement that creates the
 * account (no statement added) and never changed by a later sign-in, by
 * phone or by Google.
 */

describe('the installer mapping', () => {
  it('maps every kind of installer', () => {
    expect(installSourceOf('com.android.vending')).toBe('play');
    expect(installSourceOf('com.farsitel.bazaar')).toBe('bazaar');
    for (const name of ['com.google.android.packageinstaller', 'com.android.packageinstaller', 'com.samsung.android.packageinstaller']) {
      expect(installSourceOf(name), name).toBe('direct');
    }
    for (const name of ['com.sec.android.app.samsungapps', 'com.huawei.appmarket', 'packageinstaller', 'com.android.vending.beta', 'com.farsitel.bazaar.debug', 'com.example.packageinstaller2']) {
      expect(installSourceOf(name), name).toBe('other');
    }
    for (const none of [undefined, null, '']) expect(installSourceOf(none)).toBeNull();
    expect([installSourceCode('com.android.vending'), installSourceCode('com.farsitel.bazaar'), installSourceCode('a.packageinstaller'), installSourceCode('a.b'), installSourceCode(undefined)]).toEqual([
      1,
      2,
      3,
      4,
      null,
    ]);
  });

  it('keeps the campaign as source/medium/name, an absent tag an empty part, and reads it back', () => {
    expect(installCampaignOf({ source: 'google', medium: 'cpc', name: 'spring_26' })).toBe('google/cpc/spring_26');
    expect(installCampaignOf({ source: 'site', name: 'x-1' })).toBe('site//x-1');
    expect(installCampaignOf({ medium: 'email' })).toBe('/email/');
    expect(installCampaignOf({})).toBeNull();
    expect(installCampaignOf(undefined)).toBeNull();
    const longest = installCampaignOf({ source: 'a'.repeat(40), medium: 'b'.repeat(40), name: 'c'.repeat(40) });
    expect(longest).toHaveLength(122);
    expect(installCampaignParts('google/cpc/spring_26')).toEqual({ source: 'google', medium: 'cpc', name: 'spring_26' });
    expect(installCampaignParts('site//x-1')).toEqual({ source: 'site', name: 'x-1' });
    expect(installCampaignParts(null)).toBeNull();
    expect(installCampaignParts('//')).toBeNull();
  });
});

describe('the sign-in bodies in the published document', () => {
  interface Schema {
    type?: string;
    pattern?: string;
    properties?: Record<string, Schema>;
  }
  interface Doc {
    paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: Schema }> } }>>;
  }

  it('document the installer and the campaign tags without a pattern: a value outside the rules is dropped, never refused', async () => {
    const app = await testApp();
    try {
      await app.ready();
      const doc = (await app.inject({ method: 'GET', url: '/openapi.json' })).json<Doc>();
      for (const path of ['/v1/auth/otp/verify', '/v1/auth/google']) {
        const device = doc.paths[path]?.['post']?.requestBody?.content['application/json']?.schema.properties?.['device'];
        expect(device?.type, path).toBe('object');
        const installer = device?.properties?.['installer'];
        const campaign = device?.properties?.['campaign'];
        expect(installer, path).toEqual({ type: 'string' });
        expect(campaign?.type, path).toBe('object');
        for (const tag of ['source', 'medium', 'name']) expect(campaign?.properties?.[tag], `${path} ${tag}`).toEqual({ type: 'string' });
        // The other fields keep their rules (a value outside them is refused).
        expect(device?.properties?.['locale']?.pattern, path).toBeDefined();
      }
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!hasInfrastructure)('the install source of a new account (PostgreSQL and Valkey)', () => {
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

  const userIdOf = (publicUid: string) => h.app.publicIds.user.decodeId(publicUid) ?? '';
  const stored = (userId: string) => row<{ source: number | null; campaign: string | null }>(db, 'SELECT install_source AS source, install_campaign AS campaign FROM users WHERE id = $1', [userId]);
  const withInstall = (installer: unknown, campaign?: unknown) => {
    const dev = device('fa');
    return { ...dev, device: { ...dev.device, installer, ...(campaign === undefined ? {} : { campaign }) } };
  };

  it('writes them when a phone sign-in makes the account (6 statements) and never changes them at the next (4)', async () => {
    h = await authApp(db);
    const number = phone('ir');
    const first = await signInWithPhone(h, number, withInstall('com.android.vending', { source: 'google', medium: 'cpc', name: 'spring' }));
    expect(first.statusCode).toBe(200);
    expect(statements(first)).toBe(6);
    const user = first.json<{ user: { id: string }; isNew: boolean }>();
    expect(user.isNew).toBe(true);
    expect(await stored(userIdOf(user.user.id))).toEqual({ source: 1, campaign: 'google/cpc/spring' });

    await redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(number)));
    const second = await signInWithPhone(h, number, withInstall('com.farsitel.bazaar', { source: 'other' }));
    expect(second.statusCode).toBe(200);
    expect(statements(second)).toBe(4);
    expect(second.json()).toMatchObject({ isNew: false, user: { id: user.user.id } });
    expect(await stored(userIdOf(user.user.id))).toEqual({ source: 1, campaign: 'google/cpc/spring' });
  });

  it('writes them when a Google sign-in makes the account (6 statements) and never changes them at the next (4)', async () => {
    h = await authApp(db);
    const google = async (installer: unknown, campaign?: unknown) => {
      const { nonceId, nonce } = (await post(h, '/v1/auth/google/nonce', {})).json<{ nonceId: string; nonce: string }>();
      return post(h, '/v1/auth/google', { idToken: h.google.mint({ sub: '640064006400', audience: GOOGLE_CLIENT, nonce }), nonceId, ...withInstall(installer, campaign) });
    };
    const first = await google('com.google.android.packageinstaller', { name: 'site_banner' });
    expect(first.statusCode).toBe(200);
    expect(statements(first)).toBe(6);
    const id = first.json<{ user: { id: string } }>().user.id;
    expect(await stored(userIdOf(id))).toEqual({ source: 3, campaign: '//site_banner' });

    const again = await google('com.android.vending', { source: 'google' });
    expect(again.statusCode).toBe(200);
    expect(statements(again)).toBe(4);
    expect(again.json()).toMatchObject({ isNew: false, user: { id } });
    expect(await stored(userIdOf(id))).toEqual({ source: 3, campaign: '//site_banner' });
  });

  it('writes them when a sign-in makes an account over a purged account’s identity (6 statements)', async () => {
    h = await authApp(db);
    const number = phone('ir');
    const first = await signInWithPhone(h, number, withInstall('com.farsitel.bazaar'));
    expect(first.statusCode).toBe(200);
    const oldId = userIdOf(first.json<{ user: { id: string } }>().user.id);
    expect(await stored(oldId)).toEqual({ source: 2, campaign: null });
    // A tombstone still holding the number: the next sign-up takes its identity over.
    await db.sql.query(`UPDATE users SET status = 8, deleted_at = now(), deleted_via = 1 WHERE id = $1`, [oldId]);
    await redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(number)));
    const again = await signInWithPhone(h, number, withInstall('com.android.vending', { source: 'google', medium: 'cpc', name: 'winback' }));
    expect(again.statusCode).toBe(200);
    expect(statements(again)).toBe(6);
    const result = again.json<{ isNew: boolean; user: { id: string } }>();
    expect(result.isNew).toBe(true);
    const newId = userIdOf(result.user.id);
    expect(newId).not.toBe(oldId);
    expect(await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM auth_identities WHERE user_id = $1', [newId])).toEqual({ n: 1 });
    expect(await stored(newId)).toEqual({ source: 1, campaign: 'google/cpc/winback' });
    // The tombstone's own columns are not touched.
    expect(await stored(oldId)).toEqual({ source: 2, campaign: null });
  });

  it('stores another installer as other, and nothing for an old build, an absent installer or one outside the rules', async () => {
    h = await authApp(db);
    const cases: [installer: unknown, campaign: unknown, expected: { source: number | null; campaign: string | null }][] = [
      ['com.sec.android.app.samsungapps', undefined, { source: 4, campaign: null }],
      [undefined, undefined, { source: null, campaign: null }],
      ['not a package!', { source: 'bad tag', medium: 'cpc' }, { source: null, campaign: '/cpc/' }],
      ['x'.repeat(101), 'utm_source=x', { source: null, campaign: null }],
    ];
    for (const [installer, campaign, expected] of cases) {
      const answer = await signInWithPhone(h, phone('ir'), withInstall(installer, campaign));
      expect(answer.statusCode, String(installer)).toBe(200);
      expect(statements(answer)).toBe(6);
      expect(await stored(userIdOf(answer.json<{ user: { id: string } }>().user.id)), String(installer)).toEqual(expected);
    }
    // An old build's body, without the two fields at all.
    const old = await signInWithPhone(h, phone('ir'));
    expect(old.statusCode).toBe(200);
    expect(await stored(userIdOf(old.json<{ user: { id: string } }>().user.id))).toEqual({ source: null, campaign: null });
  });
});
