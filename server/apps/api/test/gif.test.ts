import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  adminEvidenceSchema,
  adminProviderSchema,
  adminSystemHealthSchema,
  configSchema,
  conversationsPageSchema,
  gifPageSchema,
  messagesPageSchema,
  sentMessageSchema,
  type Message,
} from '@app/shared';
import { DataSealer, FakeRealtimePublisher } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { eventsOf, matchOf, startChatPipeline, until, type ChatPipeline } from './chatSupport.js';
import { seedEvidenceReport } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * GIF search end to end (services/gif, routes/gifs): the config document's
 * `gif` (the switch and an applied provider), `GET /v1/gifs` (trending and
 * search, the answer cache, cursors, bounds, the per-person limit, the
 * day's provider calls and cap, provider failures, a query never logged or
 * kept), `GET /gif/:id/:variant` (listed ids only, the adapter's hosts
 * only, the size cap, the CDN headers), a GIF send (`gif_unknown`, the
 * stored `<id> <w>x<h>`, `media` built on read everywhere), the panel's
 * provider and switch, the health page's count and a report's evidence,
 * and the plan's `chat_gifs` switch on the search and the send. Provider
 * and file requests go to an injected fetch.
 */

const MEDIA = 'https://cdn.example.com';
const API_HOSTS = new Set(['api.klipy.com', 'api.giphy.com', 'tenor.googleapis.com']);
const FILE_MAX = 64 * 1024;
const KLIPY_FIRST = 'kl:3780239867459457';
const KLIPY_ANIM = 'https://static.klipy.com/ii/4e7bea9f/5c/3f/sm/ZnDJV0bi.webp';
const KLIPY_STILL = 'https://static.klipy.com/ii/4e7bea9f/5c/3f/sm/ZnDJV0bi.jpg';
const SECRET_QUERY = 'zebraquokka';
const KLIPY_KEY = 'klipy-key-12345678';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./gifFixtures/${name}`, import.meta.url), 'utf8'));
const fieldOf = (res: LightMyRequestResponse) => res.json<{ errors?: { pointer: string; code: string }[] }>().errors?.[0];
const sha12 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
const webp = (size = 64) => {
  const bytes = Buffer.alloc(size, 0);
  bytes.write('RIFF', 0, 'latin1');
  bytes.write('WEBPVP8 ', 8, 'latin1');
  return bytes;
};

type Answer = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

describe.skipIf(!hasInfrastructure)('GIF search (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let superadmin: AdminSession;
  let moderator: AdminSession;
  let pipeline: ChatPipeline;
  const realtime = new FakeRealtimePublisher();
  const providerCalls: URL[] = [];
  const fileCalls: URL[] = [];
  const files = new Map<string, () => Response>();
  let provider: Answer = () => new Response(JSON.stringify(fixture('klipy-search.json')), { status: 200, headers: { 'content-type': 'application/json' } });

  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (API_HOSTS.has(url.hostname)) {
      providerCalls.push(url);
      return provider(url, init);
    }
    fileCalls.push(url);
    const file = files.get(url.toString());
    return file ? file() : new Response('missing', { status: 404 });
  }) as typeof fetch;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { realtime, jobs: new MemoryJobProducer(), gif: { fetch: fakeFetch, searchTimeoutMs: 200, mediaTimeoutMs: 500, mediaMaxBytes: FILE_MAX } });
    superadmin = await adminAs(h, 'superadmin');
    moderator = await adminAs(h, 'moderator');
    pipeline = await startChatPipeline(h, realtime, { claimIdleMs: 3_000 });
  }, 120_000);

  afterAll(async () => {
    await pipeline?.stop();
    await h?.close();
    await db?.drop();
  });

  // ─── Helpers ────────────────────────────────────────────────────────────

  async function providerVersion(): Promise<string> {
    const res = await admin(h, '/v1/admin/providers', undefined, { token: superadmin.accessToken });
    return res.json<{ items: { kind: string; version: string }[] }>().items.find((item) => item.kind === 'gif')!.version;
  }

  /** Saves the panel's GIF provider and waits until this process applied it. */
  async function useProvider(settings: Record<string, unknown>, options: { enabled?: boolean; apiKey?: string } = {}): Promise<LightMyRequestResponse> {
    const enabled = options.enabled ?? true;
    const res = await admin(
      h,
      '/v1/admin/providers/gif',
      { kind: 'gif', baseVersion: await providerVersion(), enabled, settings, ...(options.apiKey === undefined ? {} : { secrets: { apiKey: options.apiKey } }) },
      { token: superadmin.accessToken, method: 'PUT' },
    );
    if (res.statusCode === 200) {
      // The reload follows the announcement; with the same adapter already applied only the key's fingerprint tells them apart.
      const keyApplied = (fp: string | null | undefined): boolean => options.apiKey === undefined || fp === sha12(options.apiKey);
      await until(() => {
        const current = h.app.providers.current();
        return enabled
          ? current.sources.gif === 'panel' && current.configs.gif?.adapter === settings['adapter'] && keyApplied(current.fingerprints.gif)
          : current.sources.gif === 'off';
      }, 5_000);
    }
    return res;
  }

  async function setSwitch(value: { enabled: boolean; dailySearchCap: number }): Promise<LightMyRequestResponse> {
    const read = await admin(h, '/v1/admin/config?keys=chat.gif', undefined, { token: superadmin.accessToken });
    const baseVersion = read.json<{ items: { version: string }[] }>().items[0]!.version;
    const res = await admin(h, '/v1/admin/config/chat.gif', { value, baseVersion }, { token: superadmin.accessToken, method: 'PUT' });
    if (res.statusCode === 200) {
      await until(() => {
        const now = h.app.cfg.peek()?.app['chat.gif'];
        return now?.enabled === value.enabled && now.dailySearchCap === value.dailySearchCap;
      }, 5_000);
    }
    return res;
  }

  async function configGif() {
    const res = await call(h, '/v1/config?store=bazaar&locale=en');
    expect(res.statusCode).toBe(200);
    return configSchema.parse(res.json()).gif;
  }

  const gifs = (user: SeededUser, query = '') => call(h, `/v1/gifs${query}`, { token: user.token });

  async function on(): Promise<void> {
    provider = () => new Response(JSON.stringify(fixture('klipy-search.json')), { status: 200, headers: { 'content-type': 'application/json' } });
    const current = h.app.providers.current();
    if (current.sources.gif !== 'panel' || current.configs.gif?.adapter !== 'klipy' || current.fingerprints.gif !== sha12(KLIPY_KEY)) {
      expect((await useProvider({ adapter: 'klipy', rating: 'g', locale: null }, { apiKey: KLIPY_KEY })).statusCode).toBe(200);
    }
    const now = h.app.cfg.peek()!.app['chat.gif'];
    if (!now.enabled || now.dailySearchCap !== 20_000) expect((await setSwitch({ enabled: true, dailySearchCap: 20_000 })).statusCode).toBe(200);
  }

  async function dropAnswers(): Promise<void> {
    const keys = await h.redis.keys(`${h.prefix}gif:a:*`);
    if (keys.length > 0) await h.redis.del(...keys);
  }

  const day = () => new Date().toISOString().slice(0, 10);
  const callsToday = async () => Number((await h.redis.get(`${h.prefix}gif:calls:${day()}`)) ?? 0);

  // ─── The panel and the config document ─────────────────────────────────

  describe('the panel and the config document', () => {
    it('ships off; `gif.enabled` needs the switch and an applied provider, and carries its line', async () => {
      expect(h.app.cfg.peek()!.app['chat.gif']).toEqual({ enabled: false, dailySearchCap: 20_000 });
      expect(await configGif()).toEqual({ enabled: false });
      expect((await setSwitch({ enabled: true, dailySearchCap: 20_000 })).statusCode).toBe(200);
      // The switch alone: no provider yet.
      expect(await configGif()).toEqual({ enabled: false });
      expect((await useProvider({ adapter: 'klipy' }, { apiKey: KLIPY_KEY })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: true, attribution: 'Powered by KLIPY' });
      expect((await useProvider({ adapter: 'giphy', rating: 'pg' })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: true, attribution: 'Powered by GIPHY' });
      expect((await useProvider({ adapter: 'tenor', locale: 'en_US' })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: true, attribution: 'Via Tenor' });
      // The provider turned off, then the switch off: no GIFs.
      expect((await useProvider({ adapter: 'tenor' }, { enabled: false })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: false });
      expect((await useProvider({ adapter: 'klipy' })).statusCode).toBe(200);
      expect((await setSwitch({ enabled: false, dailySearchCap: 20_000 })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: false });
    });

    it('keeps the key write-only: a fingerprint in the answer and the audit row, never the key in a body or a log', async () => {
      const key = `gif-secret-${randomUUID()}`;
      const res = await useProvider({ adapter: 'klipy', rating: 'g', locale: 'tr' }, { apiKey: key });
      expect(res.statusCode, res.body).toBe(200);
      const view = adminProviderSchema.parse(res.json());
      expect(view).toMatchObject({ kind: 'gif', source: 'panel', env: { known: true, set: false } });
      expect(view.panel).toMatchObject({ enabled: true, settings: { adapter: 'klipy', rating: 'g', locale: 'tr' }, secrets: { apiKey: { set: true, fingerprint: sha12(key), unreadable: false } } });
      expect(res.body).not.toContain(key);
      const audit = await lastAudit(db, { action: 'config.update' });
      expect(audit?.detail).toMatchObject({ key: 'providers.gif', after: { secrets: { apiKey: sha12(key) } } });
      expect(JSON.stringify(audit)).not.toContain(key);
      expect(h.logs.join('\n')).not.toContain(key);
      expect(h.app.providers.current().fingerprints.gif).toBe(sha12(key));
      // An adapter that is not one, a key that is too short.
      const other = await useProvider({ adapter: 'other' });
      expect(other.statusCode).toBe(400);
      expect(fieldOf(other)).toMatchObject({ pointer: '/settings/adapter' });
      const short = await useProvider({ adapter: 'giphy' }, { apiKey: 'short' });
      expect(short.statusCode).toBe(400);
      expect(fieldOf(short)).toMatchObject({ pointer: '/secrets/apiKey' });
      expect(h.app.providers.current().configs.gif?.adapter).toBe('klipy');
    });

    it('turns GIFs off when the stored key cannot be opened (PROVIDER_KEYS changed)', async () => {
      const foreign = new DataSealer(new Map([[1, randomBytes(32)]]), 1);
      const value = { v: 1, enabled: true, settings: { adapter: 'klipy', rating: 'g' }, secrets: foreign.seal(JSON.stringify({ apiKey: 'foreign-key-12345678' }), 'providers.gif.secrets').toString('base64') };
      await db.sql.query(`UPDATE app_config SET value = $1::jsonb WHERE key = 'providers.gif'`, [JSON.stringify(value)]);
      const version = await h.redis.incr(`${h.prefix}cfg:v`);
      await h.redis.publish(`${h.prefix}cfg:changed`, String(version));
      await until(() => h.app.providers.current().sources.gif === 'unreadable', 5_000);
      await until(() => h.app.cfg.peek()?.version === version, 5_000);
      expect((await setSwitch({ enabled: true, dailySearchCap: 20_000 })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: false });
      const user = await seedUser(h);
      const res = await gifs(user);
      expect(res.statusCode).toBe(503);
      expect(json(res)['code']).toBe('gif_unavailable');
      expect((await useProvider({ adapter: 'klipy' }, { apiKey: KLIPY_KEY })).statusCode).toBe(200);
      expect(await configGif()).toEqual({ enabled: true, attribution: 'Powered by KLIPY' });
    });

    it('bounds the daily cap and audits the switch', async () => {
      for (const dailySearchCap of [-1, 1_000_001]) {
        const refused = await setSwitch({ enabled: true, dailySearchCap });
        expect(refused.statusCode, String(dailySearchCap)).toBe(422);
        expect(fieldOf(refused)).toMatchObject({ pointer: '/value/dailySearchCap', code: 'out_of_range' });
      }
      expect((await setSwitch({ enabled: true, dailySearchCap: 500 })).statusCode).toBe(200);
      expect((await lastAudit(db, { action: 'config.update' }))?.detail).toMatchObject({ key: 'chat.gif' });
      expect((await setSwitch({ enabled: true, dailySearchCap: 20_000 })).statusCode).toBe(200);
    });
  });

  // ─── Search ─────────────────────────────────────────────────────────────

  describe('GET /v1/gifs', () => {
    it('answers 503 gif_unavailable while the switch is off', async () => {
      await on();
      await setSwitch({ enabled: false, dailySearchCap: 20_000 });
      const user = await seedUser(h);
      const res = await gifs(user);
      expect(res.statusCode).toBe(503);
      expect(json(res)['code']).toBe('gif_unavailable');
      await on();
    });

    it('serves trending from the provider once, then from the cache; no statement; media on the media host; every item remembered', async () => {
      await on();
      await dropAnswers();
      const user = await seedUser(h);
      const before = providerCalls.length;
      const callsBefore = await callsToday();
      const first = await gifs(user);
      expect(first.statusCode, first.body).toBe(200);
      expect(statements(first)).toBe(0);
      const page = gifPageSchema.parse(first.json());
      expect(page.items.map((i) => i.id)).toEqual([KLIPY_FIRST, 'kl:3780239867459458']);
      expect(page.items[0]).toEqual({ id: KLIPY_FIRST, w: 220, h: 124, still: `${MEDIA}/gif/${KLIPY_FIRST}/still`, anim: `${MEDIA}/gif/${KLIPY_FIRST}/anim` });
      expect(page.nextCursor).toBeDefined();
      expect(providerCalls.length).toBe(before + 1);
      const asked = providerCalls.at(-1)!;
      expect(asked.pathname).toBe('/api/v1/klipy-key-12345678/gifs/trending');
      expect(asked.searchParams.get('per_page')).toBe('24');
      expect(await callsToday()).toBe(callsBefore + 1);
      const meta = JSON.parse((await h.redis.get(`${h.prefix}gifm:${KLIPY_FIRST}`))!) as Record<string, unknown>;
      expect(meta).toEqual({ w: 220, h: 124, s: KLIPY_STILL, a: KLIPY_ANIM });
      const ttl = await h.redis.ttl(`${h.prefix}gifm:${KLIPY_FIRST}`);
      expect(ttl).toBeGreaterThan(29 * 86_400);
      // Trending is kept 10 minutes; the same ask is answered without the provider.
      const answers = await h.redis.keys(`${h.prefix}gif:a:*`);
      expect(answers).toHaveLength(1);
      expect(await h.redis.ttl(answers[0]!)).toBeLessThanOrEqual(600);
      const again = await gifs(user);
      expect(again.statusCode).toBe(200);
      expect(gifPageSchema.parse(again.json())).toEqual(page);
      expect(providerCalls.length).toBe(before + 1);
      expect(await callsToday()).toBe(callsBefore + 1);
    });

    it('searches with the query lower-cased, keeps the answer an hour, and passes the cursor through', async () => {
      await on();
      await dropAnswers();
      const user = await seedUser(h);
      const before = providerCalls.length;
      const res = await gifs(user, '?q=%20Happy%20Dance%20&limit=10');
      expect(res.statusCode, res.body).toBe(200);
      const asked = providerCalls.at(-1)!;
      expect(asked.pathname).toBe('/api/v1/klipy-key-12345678/gifs/search');
      expect(asked.searchParams.get('q')).toBe('happy dance');
      expect(asked.searchParams.get('per_page')).toBe('10');
      const answers = await h.redis.keys(`${h.prefix}gif:a:*`);
      expect(await h.redis.ttl(answers[0]!)).toBeGreaterThan(3_000);
      // Another spelling of the same query is the same answer.
      expect((await gifs(user, '?q=happy%20DANCE&limit=10')).statusCode).toBe(200);
      expect(providerCalls.length).toBe(before + 1);
      // The next page: the provider's own position.
      const cursor = gifPageSchema.parse(res.json()).nextCursor!;
      const next = await gifs(user, `?q=happy%20dance&limit=10&cursor=${cursor}`);
      expect(next.statusCode).toBe(200);
      expect(providerCalls.at(-1)!.searchParams.get('page')).toBe('2');
      // A cursor that is not one is refused; one of another provider ends that list.
      expect((await gifs(user, '?cursor=bm90LWEtY3Vyc29y')).statusCode).toBe(400);
      const foreign = Buffer.from(JSON.stringify(['gp', '24'])).toString('base64url');
      const ended = await gifs(user, `?cursor=${foreign}`);
      expect(ended.statusCode).toBe(200);
      expect(gifPageSchema.parse(ended.json())).toEqual({ items: [] });
    });

    it('holds the query to 1-50 characters and the limit to 1-30', async () => {
      await on();
      const user = await seedUser(h);
      for (const query of ['?q=', '?q=%20%20', `?q=${'a'.repeat(51)}`, '?limit=0', '?limit=31', '?limit=x']) {
        const res = await gifs(user, query);
        expect(res.statusCode, query).toBe(400);
      }
      for (const query of [`?q=${'a'.repeat(50)}`, '?limit=1', '?limit=30']) {
        const res = await gifs(user, query);
        expect(res.statusCode, `${query} ${res.body}`).toBe(200);
      }
      expect((await call(h, '/v1/gifs')).statusCode).toBe(401);
    });

    it('allows 30 searches a minute per person', async () => {
      await on();
      const user = await seedUser(h);
      for (let i = 0; i < 30; i += 1) expect((await gifs(user)).statusCode).toBe(200);
      const over = await gifs(user);
      expect(over.statusCode).toBe(429);
      expect(json(over)['code']).toBe('rate_limited');
      // Someone else is not held by it.
      expect((await gifs(await seedUser(h))).statusCode).toBe(200);
    });

    it('past the day\'s cap serves cached answers only; any other ask is 503', async () => {
      await on();
      await dropAnswers();
      const user = await seedUser(h);
      expect((await gifs(user, '?q=cached')).statusCode).toBe(200);
      const used = await callsToday();
      await setSwitch({ enabled: true, dailySearchCap: used });
      const before = providerCalls.length;
      expect((await gifs(user, '?q=cached')).statusCode).toBe(200);
      const refused = await gifs(user, '?q=fresh');
      expect(refused.statusCode).toBe(503);
      expect(json(refused)['code']).toBe('gif_unavailable');
      expect(providerCalls.length).toBe(before);
      expect(await callsToday()).toBe(used);
      // The health page shows the day's count and the cap.
      const health = await admin(h, '/v1/admin/system/health', undefined, { token: superadmin.accessToken });
      expect(health.statusCode).toBe(200);
      expect(adminSystemHealthSchema.parse(health.json()).gif).toEqual({ day: day(), calls: used, cap: used, enabled: true });
      await setSwitch({ enabled: true, dailySearchCap: 20_000 });
    });

    it('answers 503 when the provider fails or takes too long, and caches nothing', async () => {
      await on();
      await dropAnswers();
      const user = await seedUser(h);
      provider = () => new Response(JSON.stringify({ error: 'down' }), { status: 502 });
      const failed = await gifs(user, '?q=failing');
      expect(failed.statusCode).toBe(503);
      expect(json(failed)['code']).toBe('gif_unavailable');
      provider = (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
        });
      const started = Date.now();
      const slow = await gifs(user, '?q=slow');
      expect(slow.statusCode).toBe(503);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(await h.redis.keys(`${h.prefix}gif:a:*`)).toEqual([]);
      expect(h.logs.some((line) => line.includes('gif: the provider did not answer') && line.includes('"reason":"timeout"'))).toBe(true);
      await on();
    });

    it('never logs or keeps the query: only the provider sees it', async () => {
      await on();
      await dropAnswers();
      const user = await seedUser(h);
      expect((await gifs(user, `?q=${SECRET_QUERY}`)).statusCode).toBe(200);
      expect(providerCalls.at(-1)!.searchParams.get('q')).toBe(SECRET_QUERY);
      expect((await gifs(user, `?q=${SECRET_QUERY}${'x'.repeat(50)}`)).statusCode).toBe(400);
      provider = () => new Response('{}', { status: 500 });
      expect((await gifs(user, `?q=${SECRET_QUERY}2`)).statusCode).toBe(503);
      await on();
      expect(h.logs.join('\n')).not.toContain(SECRET_QUERY);
      const keys = await h.redis.keys(`${h.prefix}*`);
      expect(keys.filter((k) => k.includes(SECRET_QUERY))).toEqual([]);
      for (const key of await h.redis.keys(`${h.prefix}gif:*`)) {
        if ((await h.redis.type(key)) === 'string') expect(await h.redis.get(key)).not.toContain(SECRET_QUERY);
      }
    });
  });

  // ─── Files ──────────────────────────────────────────────────────────────

  describe('GET /gif/:id/:variant', () => {
    const fileOf = (url: string) => call(h, url.replace(MEDIA, ''), { client: 'cdn/1' });

    it('streams a listed GIF from the adapter\'s host with the CDN headers; no session, no cookie, no statement', async () => {
      await on();
      await gifs(await seedUser(h));
      const body = webp(2_048);
      files.set(KLIPY_ANIM, () => new Response(body, { status: 200, headers: { 'content-type': 'image/webp', 'content-length': String(body.length), 'set-cookie': 'upstream=1' } }));
      files.set(KLIPY_STILL, () => new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
      const res = await h.app.inject({ method: 'GET', url: `/gif/${KLIPY_FIRST}/anim` });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.rawPayload.equals(body)).toBe(true);
      expect(res.headers['content-type']).toBe('image/webp');
      expect(res.headers['cache-control']).toBe('public, max-age=2592000, immutable');
      expect(res.headers['content-length']).toBe(String(body.length));
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(statements(res)).toBe(0);
      expect(fileCalls.at(-1)!.toString()).toBe(KLIPY_ANIM);
      const still = await fileOf(`${MEDIA}/gif/${KLIPY_FIRST}/still`);
      expect(still.statusCode).toBe(200);
      expect(still.headers['content-type']).toBe('image/jpeg');
      expect(fileCalls.at(-1)!.toString()).toBe(KLIPY_STILL);
    });

    it('answers 404 for an id no answer listed, and 400 for one that is not an id or a variant', async () => {
      const before = fileCalls.length;
      const unknown = await h.app.inject({ method: 'GET', url: '/gif/kl:neverListed/anim' });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.headers['cache-control']).toBe('no-store');
      expect((await h.app.inject({ method: 'GET', url: '/gif/zz:neverListed/anim' })).statusCode).toBe(404);
      expect((await h.app.inject({ method: 'GET', url: '/gif/not-an-id/anim' })).statusCode).toBe(400);
      expect((await h.app.inject({ method: 'GET', url: `/gif/${KLIPY_FIRST}/full` })).statusCode).toBe(400);
      expect(fileCalls.length).toBe(before);
    });

    it('fetches only from the adapter\'s own hosts: a remembered URL elsewhere is refused, a redirect elsewhere too', async () => {
      const before = fileCalls.length;
      await h.app.cache.set(`${h.prefix}gifm:kl:elsewhere1`, JSON.stringify({ w: 10, h: 10, s: 'https://evil.example/s.jpg', a: 'https://evil.example/a.webp' }), 'EX', 600);
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:elsewhere1/anim' })).statusCode).toBe(404);
      // A KLIPY id whose file is on GIPHY's host is not KLIPY's either.
      await h.app.cache.set(`${h.prefix}gifm:kl:crossed1`, JSON.stringify({ w: 10, h: 10, s: 'https://media.giphy.com/s.gif', a: 'https://media.giphy.com/a.gif' }), 'EX', 600);
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:crossed1/anim' })).statusCode).toBe(404);
      expect(fileCalls.length).toBe(before);
      const hop = 'https://static.klipy.com/redirect/a.webp';
      await h.app.cache.set(`${h.prefix}gifm:kl:redirect1`, JSON.stringify({ w: 10, h: 10, s: hop, a: hop }), 'EX', 600);
      files.set(hop, () => new Response(null, { status: 302, headers: { location: 'https://evil.example/a.webp' } }));
      const away = await h.app.inject({ method: 'GET', url: '/gif/kl:redirect1/anim' });
      expect(away.statusCode).toBe(503);
      expect(json(away)['code']).toBe('gif_unavailable');
      expect(fileCalls.map((u) => u.hostname)).not.toContain('evil.example');
      // A redirect on the same host is followed.
      files.set(hop, () => new Response(null, { status: 302, headers: { location: '/ii/moved/a.webp' } }));
      files.set('https://static.klipy.com/ii/moved/a.webp', () => new Response(webp(), { status: 200, headers: { 'content-type': 'image/webp' } }));
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:redirect1/anim' })).statusCode).toBe(200);
    });

    it('refuses a file over the size cap or that is not a picture', async () => {
      const big = 'https://static.klipy.com/big/a.webp';
      await h.app.cache.set(`${h.prefix}gifm:kl:big1`, JSON.stringify({ w: 10, h: 10, s: big, a: big }), 'EX', 600);
      files.set(big, () => new Response(webp(FILE_MAX + 1), { status: 200, headers: { 'content-type': 'image/webp', 'content-length': String(FILE_MAX + 1) } }));
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:big1/anim' })).statusCode).toBe(503);
      files.set(big, () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:big1/anim' })).statusCode).toBe(503);
      files.set(big, () => new Response('gone', { status: 404 }));
      expect((await h.app.inject({ method: 'GET', url: '/gif/kl:big1/anim' })).statusCode).toBe(503);
    });
  });

  // ─── Sending ────────────────────────────────────────────────────────────

  describe('sending a GIF', () => {
    function send(user: SeededUser, conversationId: string, body: Record<string, unknown>) {
      return call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: randomUUID(), ...body } });
    }

    it('refuses an id no answer listed with 422 gif_unknown', async () => {
      const a = await seedUser(h, { name: 'Gif A' });
      const b = await seedUser(h, { name: 'Gif B' });
      const m = await matchOf(h, a.id, b.id);
      for (const body of ['kl:neverListed', 'kl:has/slash', 'tenor:12345']) {
        const res = await send(a, m.id, { kind: 'gif', body });
        expect(res.statusCode, body).toBe(422);
        expect(json(res)['code']).toBe('gif_unknown');
      }
    });

    it('stores `<id> <w>x<h>` and draws `media` on read: the echo, the peer\'s copy, the page and the list', async () => {
      await on();
      await gifs(await seedUser(h));
      const a = await seedUser(h, { name: 'Gif C' });
      const b = await seedUser(h, { name: 'Gif D' });
      const m = await matchOf(h, a.id, b.id);
      const expected: Partial<Message> = { kind: 'gif', body: KLIPY_FIRST, media: { url: `${MEDIA}/gif/${KLIPY_FIRST}/anim`, mime: 'image/webp', w: 220, h: 124 } };
      const sent = await send(a, m.id, { kind: 'gif', body: KLIPY_FIRST });
      expect(sent.statusCode, sent.body).toBe(201);
      const message = sentMessageSchema.parse(sent.json()).message;
      expect(message).toMatchObject(expected);
      const copy = eventsOf(realtime, b.publicUid, 'message').find((e) => e.id === message.id);
      expect(copy?.d).toMatchObject(expected);
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM messages WHERE id = $1`, [message.id])).n) === 1);
      expect(await row<{ kind: number; body: string }>(db, `SELECT kind, body FROM messages WHERE id = $1`, [message.id])).toEqual({ kind: 4, body: `${KLIPY_FIRST} 220x124` });
      const history = await call(h, `/v1/conversations/${m.id}/messages`, { token: b.token });
      expect(history.statusCode).toBe(200);
      expect(messagesPageSchema.parse(history.json()).items.find((i) => i.id === message.id)).toMatchObject(expected);
      const list = await call(h, '/v1/conversations', { token: b.token });
      expect(conversationsPageSchema.parse(list.json()).items.find((c) => c.id === m.id)?.lastMessage).toMatchObject(expected);
      // A retry with the same client id gets the same drawing back.
      const clientId = randomUUID();
      const once = await send(a, m.id, { clientId, kind: 'gif', body: KLIPY_FIRST });
      const twice = await send(a, m.id, { clientId, kind: 'gif', body: KLIPY_FIRST });
      expect(twice.statusCode).toBe(200);
      expect(sentMessageSchema.parse(twice.json()).message).toEqual(sentMessageSchema.parse(once.json()).message);
    });

    it('holds the search and the send to the plan: no read while every plan allows GIFs, 403 before the provider on a plan without them', async () => {
      await on();
      const planGifs = async (plan: string, allowed: boolean) => {
        const res = await admin(h, `/v1/admin/plans/${plan}`, { features: { chat_gifs: allowed } }, { token: superadmin.accessToken, method: 'PATCH' });
        expect(res.statusCode, res.body).toBe(200);
        await until(() => h.app.cfg.peek()?.plans.find((p) => p.key === plan)?.features['chat_gifs'] === allowed, 5_000);
      };
      const a = await seedUser(h, { name: 'Gif G' });
      const b = await seedUser(h, { name: 'Gif H' });
      const m = await matchOf(h, a.id, b.id);
      const listed = await gifs(a);
      expect(listed.statusCode).toBe(200);
      expect(statements(listed)).toBe(0);
      // A first message warms the conversation's state and the push's sender name; then a GIF costs no statement.
      expect((await send(a, m.id, { kind: 'text', body: 'hello' })).statusCode).toBe(201);
      const clientId = randomUUID();
      const first = await send(a, m.id, { clientId, kind: 'gif', body: KLIPY_FIRST });
      expect(first.statusCode, first.body).toBe(201);
      expect(statements(first)).toBe(0);
      const entitlements = await call(h, '/v1/me/entitlements', { token: a.token });
      expect(entitlements.json<{ chatMedia: unknown }>().chatMedia).toEqual({ photos: false, voice: false, gifs: true });
      try {
        // Another plan without GIFs: the caller's own plan still has them.
        await planGifs('plus', false);
        expect((await gifs(a)).statusCode).toBe(200);
        expect((await send(a, m.id, { kind: 'gif', body: KLIPY_FIRST })).statusCode).toBe(201);

        // The caller's plan without GIFs: refused before any answer is read or the provider is asked.
        await planGifs('free', false);
        await dropAnswers();
        const asked = providerCalls.length;
        for (const query of ['', '?q=cats']) {
          const refused = await gifs(a, query);
          expect(refused.statusCode, query).toBe(403);
          expect(problemExt('chat_media_not_allowed', refused.json())).toMatchObject({ kind: 'gif', reason: 'plan' });
        }
        expect(providerCalls.length).toBe(asked);
        const sent = await send(a, m.id, { kind: 'gif', body: KLIPY_FIRST });
        expect(sent.statusCode).toBe(403);
        expect(problemExt('chat_media_not_allowed', sent.json())).toMatchObject({ kind: 'gif', reason: 'plan' });
        // A retry of a GIF sent while allowed gets that message back; text still goes.
        const retry = await send(a, m.id, { clientId, kind: 'gif', body: KLIPY_FIRST });
        expect(retry.statusCode).toBe(200);
        expect(sentMessageSchema.parse(retry.json()).message.id).toBe(sentMessageSchema.parse(first.json()).message.id);
        expect((await send(a, m.id, { kind: 'text', body: 'hi' })).statusCode).toBe(201);
        // Someone outside the conversation gets 404, as ever.
        const stranger = await seedUser(h, { name: 'Gif I' });
        expect((await send(stranger, m.id, { kind: 'gif', body: KLIPY_FIRST })).statusCode).toBe(404);
        // GIFs off for everyone answer 503 first.
        await setSwitch({ enabled: false, dailySearchCap: 20_000 });
        expect(json(await gifs(a))['code']).toBe('gif_unavailable');
        await on();
        // The saved plan applies at once: the entitlements' ETag moved and they say so.
        const now = await call(h, '/v1/me/entitlements', { token: a.token, headers: { 'if-none-match': String(entitlements.headers['etag']) } });
        expect(now.statusCode).toBe(200);
        expect(now.json<{ chatMedia: unknown }>().chatMedia).toEqual({ photos: false, voice: false, gifs: false });
      } finally {
        await planGifs('free', true);
        await planGifs('plus', true);
      }
      expect((await gifs(a)).statusCode).toBe(200);
    });

    it('shows a GIF in a report\'s evidence by its id, through the media route', async () => {
      const reported = await seedUser(h, { name: 'Gif E' });
      const reporter = await seedUser(h, { name: 'Gif F' });
      const matchId = (await matchOf(h, reported.id, reporter.id)).id;
      const filingId = h.app.ids.nextId();
      const nowMs = Date.now();
      const reportId = await seedEvidenceReport(h, {
        targetId: reported.id,
        reporterId: reporter.id,
        matchId,
        context: 2,
        reason: 2,
        evidence: {
          v: 1,
          items: [{ reportId: filingId, atMs: nowMs - 60_000, context: 2, reason: 2, conversationId: matchId, messageIds: ['2001'] }],
          chat: [{ filingId, conversationId: matchId, takenAtMs: nowMs - 30_000, messages: [{ id: '2001', senderId: reported.id, kind: 4, flags: 0, body: `${KLIPY_FIRST} 220x124`, atMs: nowMs - 120_000 }] }],
        },
      });
      const res = await admin(h, `/v1/admin/reports/${reportId}/evidence`, {}, { token: moderator.accessToken, method: 'POST' });
      expect(res.statusCode, res.body).toBe(200);
      const message = adminEvidenceSchema.parse(res.json()).chat[0]!.messages[0]!;
      expect(message).toMatchObject({ kind: 'gif', body: KLIPY_FIRST, gif: { id: KLIPY_FIRST, url: `${MEDIA}/gif/${KLIPY_FIRST}/anim`, width: 220, height: 124 } });
    });
  });
});
