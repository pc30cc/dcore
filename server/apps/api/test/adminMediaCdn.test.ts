import { mediaCdnCheckResultSchema, mediaCdnViewSchema, type MediaCdnView } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cdnSeenIn } from '../src/services/mediaCdn.js';
import { migratedDatabase, rows, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The CDN in front of the media host (`/v1/admin/providers/cdn`): taken into
 * use only when it hands over a file by its signed link and refuses the same
 * file without one; the app's links then name it, the panel's stay direct.
 */

const KEY = 'media-cdn-test-signing-key';
const DIRECT = 'https://media.test.invalid';
const CDN = 'https://pictures.example.com';
const PATH = '/v1/admin/providers/cdn';

it('knows a provider by the marks of its answers', () => {
  const seen = (headers: Record<string, string>) => cdnSeenIn(new Headers(headers));
  expect(seen({ server: 'BunnyCDN-DE1-1049' })).toBe('bunny');
  expect(seen({ server: 'cloudflare', 'cf-ray': '8f' })).toBe('cloudflare');
  expect(seen({ server: 'ArvanCloud' })).toBe('arvan');
  expect(seen({ server: 'nginx' })).toBeNull();
});

describe.skipIf(!hasInfrastructure)('admin: the CDN of pictures, voices and videos', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let other: AdminSession;
  const storage = new FakeObjectStorage();
  const media = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: new CdnUrlSigner({ baseUrl: DIRECT, signingKey: KEY, scheme: 'hmac' }) };
  /** How the CDN behaves; `null`: as it should. */
  let fault: 'down' | 'no-query' | 'ignores-query' | 'rewrites' | null = null;
  const asked: string[] = [];
  let purgedWith: string | null = null;
  const cdn = (async (input: string | URL | Request, init?: RequestInit) => {
    const link = input instanceof Request ? input.url : input.toString();
    asked.push(link);
    if (link.startsWith('https://api.bunny.net/')) {
      purgedWith = new Headers(init?.headers).get('AccessKey');
      return new Response('', { status: purgedWith === 'bunny-account-key' ? 200 : 401 });
    }
    if (fault === 'down') throw new TypeError('fetch failed');
    const url = new URL(link);
    const held = storage.objects.get(`media${url.pathname}`);
    const signed = fault !== 'no-query' && url.origin === CDN && CdnUrlSigner.verifyHmac(link, KEY);
    if (!held || (!signed && fault !== 'ignores-query')) return new Response('no', { status: 403 });
    return new Response(fault === 'rewrites' ? 'smaller' : Buffer.from(held.body), { status: 200, headers: { server: 'BunnyCDN-DE1-1' } });
  }) as typeof fetch;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { media, mediaCdn: { fetch: cdn } });
    owner = await adminAs(h, 'superadmin');
    other = await adminAs(h, 'admin');
  }, 120_000);
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => {
    fault = null;
    asked.length = 0;
  });

  const view = async (): Promise<MediaCdnView> => mediaCdnViewSchema.parse((await admin(h, PATH, undefined, { token: owner.accessToken })).json());
  const put = async (body: Record<string, unknown>) => admin(h, PATH, { baseVersion: (await view()).version, ...body }, { token: owner.accessToken, method: 'PUT' });
  const shown = () => new URL(h.app.mediaCdn.media!.urls!.url('p/1.webp')).origin;
  const own = () => new URL(h.app.media!.urls!.url('p/1.webp')).origin;

  it('is off at first, and only the owner sees it', async () => {
    expect(await view()).toMatchObject({ provider: 'off', origin: null, source: DIRECT });
    expect((await admin(h, PATH, undefined, { token: other.accessToken })).statusCode).toBe(403);
    expect(shown()).toBe(DIRECT);
  });

  it('turns on once the test passed: the app gets its links there, the panel keeps the direct ones', async () => {
    const saved = await put({ provider: 'bunny', origin: 'pictures.example.com' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ provider: 'bunny', origin: CDN });
    expect(saved.json<MediaCdnView>().version).toBe((await view()).version);
    // Twice by its link, once with a wrong signature, once with none; the test file is gone.
    expect(asked).toHaveLength(4);
    expect(storage.objects.size).toBe(0);
    expect(shown()).toBe(CDN);
    expect(own()).toBe(DIRECT);
    expect(CdnUrlSigner.verifyHmac(h.app.mediaCdn.media!.urls!.url('p/1.webp'), KEY)).toBe(true);
    expect(await lastAudit(db, { action: 'config.update' })).toMatchObject({ detail: { key: 'providers.cdn', after: { provider: 'bunny', origin: CDN } } });
    // The stored value is what another process loads.
    await h.app.cfg.reload();
    expect(shown()).toBe(CDN);

    const off = await put({ provider: 'off', origin: CDN });
    expect(off.json()).toMatchObject({ provider: 'off', origin: CDN });
    expect(shown()).toBe(DIRECT);
  });

  it('empties the CDN of deleted files with the service’s key, which is tried, sealed and never answered', async () => {
    const wrong = await put({ provider: 'bunny', origin: CDN, purgeKey: 'another-account-key' });
    expect(wrong.json()).toMatchObject({ reason: 'cdn_failed', problem: 'purge' });
    const saved = await put({ provider: 'bunny', origin: CDN, purgeKey: 'bunny-account-key' });
    expect(saved.json()).toMatchObject({ purges: true });
    expect(saved.body + JSON.stringify(await lastAudit(db, { action: 'config.update' })) + JSON.stringify(await rows(db, `SELECT value FROM app_config`))).not.toContain('bunny-account-key');
    expect(h.app.mediaHomes!.purges).toMatchObject([{ provider: 'bunny', key: 'bunny-account-key' }]);
    // Kept while the service stays the same, gone with another one.
    expect((await put({ provider: 'bunny', origin: CDN })).json()).toMatchObject({ purges: true });
    expect((await put({ provider: 'arvan', origin: CDN })).json()).toMatchObject({ purges: false });
    expect((await put({ provider: 'cloudflare', origin: CDN, purgeKey: 'bunny-account-key' })).statusCode).toBe(422);
    expect((await put({ provider: 'off', origin: CDN })).json()).toMatchObject({ provider: 'off' });
  });

  it.each([
    ['down', 'unreachable'],
    ['no-query', 'refused'],
    ['ignores-query', 'open'],
    ['rewrites', 'changed'],
  ] as const)('is not taken into use when it is %s', async (how, problem) => {
    fault = how;
    const refused = await put({ provider: 'bunny', origin: CDN });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ reason: 'cdn_failed', problem });
    const check = await admin(h, `${PATH}/check`, { provider: 'bunny', origin: CDN }, { token: owner.accessToken, method: 'POST' });
    expect(mediaCdnCheckResultSchema.parse(check.json()).problem).toBe(problem);
    expect(shown()).toBe(DIRECT);
    expect(storage.objects.size).toBe(0);
  });

  it('refuses an address that is not a public https one, and a change made on an old reading', async () => {
    for (const origin of ['', 'http://pictures.example.com', 'https://10.0.0.1', 'localhost', `${CDN}/folder`]) {
      const res = await put({ provider: 'arvan', origin });
      expect(res.statusCode, origin).toBe(422);
      expect(res.json<{ errors: { pointer: string }[] }>().errors[0]!.pointer).toBe('/origin');
    }
    expect(asked).toHaveLength(0);
    const stale = await admin(h, PATH, { baseVersion: 'A'.repeat(22), provider: 'off', origin: null }, { token: owner.accessToken, method: 'PUT' });
    expect(stale.json()).toMatchObject({ reason: 'settings_changed' });
  });

  it('a new database keeps photos and voice messages for the paid plans', async () => {
    const said = await rows<{ key: string; feature: string; value: boolean }>(db, `SELECT p.key, f.feature, f.value FROM plan_features f JOIN plans p ON p.id = f.plan_id WHERE f.feature LIKE 'chat!_%' ESCAPE '!' ORDER BY 1, 2`);
    expect(said).toEqual([
      { key: 'free', feature: 'chat_photos', value: false },
      { key: 'free', feature: 'chat_voice', value: false },
    ]);
  });
});
