import { mediaHomesViewSchema, type MediaHomesView } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, mediaBackupKeys, mediaHomeKeys, newMediaHomeJob } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migratedDatabase, rows, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The stores of pictures, voices and videos (`/v1/admin/providers/media`) and
 * the files the media host asks the API for (`/media-pool`): a store is taken
 * only once it passed its test, becomes the main one only once it holds
 * everything, and its keys never come back.
 */

const PATH = '/v1/admin/providers/media';
const KEY = 'media-homes-test-signing-key';
const DIRECT = 'https://media.test.invalid';
const ZONE_KEY = 'token-key-of-the-pull-zone';
const PLACE = { region: 'de', mediaBucket: 'shown-zone', privateBucket: 'chats-zone', pullUrl: null as string | null };
const SECRETS = { mediaPassword: 'shown-password', privatePassword: 'chats-password' };

describe.skipIf(!hasInfrastructure)('admin: where pictures, voices and videos are kept', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let other: AdminSession;
  const own = new FakeObjectStorage();
  const media = { storage: own, privateBucket: 'uploads', mediaBucket: 'media', urls: new CdnUrlSigner({ baseUrl: DIRECT, signingKey: KEY, scheme: 'hmac' }) };
  /** What Bunny holds, `zone/key`. */
  const files = new Map<string, { body: Uint8Array; type: string }>();
  let fault: 'down' | 'open' | 'forgets' | null = null;
  const bunny = (async (input: string | URL | Request, init?: RequestInit) => {
    if (fault === 'down') throw new TypeError('fetch failed');
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const headers = new Headers(init?.headers);
    if (url.hostname === 'x.b-cdn.net') {
      const file = files.get(`shown-zone${url.pathname}`);
      const signer = new CdnUrlSigner({ baseUrl: url.origin, signingKey: ZONE_KEY, scheme: 'bunny' });
      const allowed = fault === 'open' || signer.url(url.pathname.slice(1)) === url.toString();
      return allowed && file ? new Response(Buffer.from(file.body)) : new Response('', { status: 403 });
    }
    const path = url.pathname.slice(1);
    if (headers.get('AccessKey') !== (path.startsWith('shown-zone/') ? 'shown-password' : 'chats-password')) return new Response('{}', { status: 401 });
    if (init?.method === 'PUT') {
      files.set(path, { body: fault === 'forgets' ? new Uint8Array(1) : new Uint8Array(init.body as Uint8Array), type: headers.get('override-content-type')! });
      return new Response('{}', { status: 201 });
    }
    if (init?.method === 'DELETE') return new Response('{}', { status: files.delete(path) ? 200 : 404 });
    if (path.endsWith('/')) {
      const list = [...files].filter(([key]) => key.startsWith(path) && !key.slice(path.length).includes('/'));
      return Response.json(list.map(([key, file]) => ({ ObjectName: key.slice(path.length), IsDirectory: false, Length: file.body.length, ContentType: file.type })));
    }
    const file = files.get(path);
    if (!file) return new Response('{}', { status: 404 });
    const range = /^bytes=(\d+)-/.exec(headers.get('range') ?? '');
    return range
      ? new Response(Buffer.from(file.body.slice(Number(range[1]))), { status: 206, headers: { 'content-type': file.type, 'content-range': `bytes ${range[1]}-/${file.body.length}` } })
      : new Response(Buffer.from(file.body), { headers: { 'content-type': file.type, 'content-length': String(file.body.length) } });
  }) as typeof fetch;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { media, mediaHomes: { fetch: bunny } });
    owner = await adminAs(h, 'superadmin');
    other = await adminAs(h, 'admin');
  }, 120_000);
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => void (fault = null));

  const view = async (): Promise<MediaHomesView> => mediaHomesViewSchema.parse((await admin(h, PATH, undefined, { token: owner.accessToken })).json());
  const home = async (vendor: string) => (await view()).homes.find((one) => one.vendor === vendor)!;
  const put = async (body: object, vendor = 'bunny') => admin(h, `${PATH}/${vendor}`, { baseVersion: (await view()).version, ...body }, { token: owner.accessToken, method: 'PUT' });
  const act = async (vendor: string, action: string) => admin(h, `${PATH}/${vendor}/state`, { baseVersion: (await view()).version, action }, { token: owner.accessToken, method: 'POST' });

  it('starts with our own store alone, for the owner only', async () => {
    const at = await view();
    expect(at).toMatchObject({ main: 'server', available: true });
    expect(at.homes.map((one) => one.state)).toEqual(['main', 'none', 'none', 'none', 'none', 'none']);
    expect((await admin(h, PATH, undefined, { token: other.accessToken })).statusCode).toBe(403);
  });

  it('says where our own store is, and has the worker back it up or bring the lost files back', async () => {
    expect(await view()).toMatchObject({
      own: { servedFrom: DIRECT, mediaBucket: 'media', privateBucket: 'uploads', path: null },
      backup: { asked: null, running: null, last: null, error: null, path: null, keepDays: 14 },
    });
    const ask = (body: object, session = owner) => admin(h, `${PATH}/backup`, body, { token: session.accessToken, method: 'POST' });
    expect((await ask({ action: 'restore' }, other)).statusCode).toBe(403);
    expect((await ask({ action: 'delete' })).statusCode).toBe(400);
    const asked = await ask({ action: 'restore' });
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json()).toMatchObject({ backup: { asked: 'restore' } });
    expect(await lastAudit(db, { action: 'media.restore' })).toBeTruthy();
    const names = mediaBackupKeys(h.app.keys);
    const last = { at: 1_767_350_000_000, stored: 9, storedBytes: 90, files: 8, bytes: 80, missing: 0 };
    await h.app.redis.del(names.asked());
    await h.app.redis.set(names.state(), JSON.stringify({ paths: { backup: '/b', store: '/s' }, running: null, last, restored: null, triedAt: 1, error: null }));
    expect(await view()).toMatchObject({ own: { path: '/s' }, backup: { path: '/b', asked: null, last } });
  });

  it('refuses what is missing, wrong, or does not pass, and changes nothing', async () => {
    const pointer = async (body: object) => {
      const answer = await put(body);
      expect(answer.statusCode, answer.body).toBe(422);
      return answer.json<{ errors: { pointer: string; code: string }[] }>().errors[0];
    };
    expect(await pointer({ location: { ...PLACE, mediaBucket: '' }, secrets: SECRETS })).toMatchObject({ pointer: '/location/mediaBucket', code: 'empty' });
    expect(await pointer({ location: { ...PLACE, privateBucket: PLACE.mediaBucket }, secrets: SECRETS })).toMatchObject({ pointer: '/location/privateBucket' });
    expect(await pointer({ location: PLACE, secrets: { mediaPassword: 'a' } })).toMatchObject({ pointer: '/secrets/privatePassword', code: 'empty' });
    expect(await pointer({ location: { ...PLACE, pullUrl: 'x.b-cdn.net' }, secrets: SECRETS })).toMatchObject({ pointer: '/secrets/tokenKey', code: 'empty' });
    const problem = async (body: object) => (await put(body)).json<{ reason: string; problem: string }>();
    expect(await problem({ location: PLACE, secrets: { ...SECRETS, privatePassword: 'wrong' } })).toMatchObject({ reason: 'media_failed', problem: 'keys' });
    fault = 'down';
    expect(await problem({ location: PLACE, secrets: SECRETS })).toMatchObject({ problem: 'unreachable' });
    fault = 'forgets';
    expect(await problem({ location: PLACE, secrets: SECRETS })).toMatchObject({ problem: 'changed' });
    fault = 'open';
    expect(await problem({ location: { ...PLACE, pullUrl: 'x.b-cdn.net' }, secrets: { ...SECRETS, tokenKey: ZONE_KEY } })).toMatchObject({ problem: 'open' });
    fault = null;
    expect(await problem({ location: { ...PLACE, pullUrl: 'x.b-cdn.net' }, secrets: { ...SECRETS, tokenKey: `${ZONE_KEY}-other` } })).toMatchObject({ problem: 'link' });
    expect(files.size).toBe(0);
    expect((await home('bunny')).state).toBe('none');
  });

  it('keeps the keys sealed and never answers them; a blank one stays, but only for the same host', async () => {
    const saved = await put({ location: { ...PLACE, pullUrl: 'x.b-cdn.net' }, secrets: { ...SECRETS, tokenKey: ZONE_KEY } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await home('bunny')).toMatchObject({ state: 'saved', location: { ...PLACE, pullUrl: 'https://x.b-cdn.net' }, set: ['mediaPassword', 'privatePassword', 'tokenKey'], ready: false });
    const stored = JSON.stringify(await rows(db, `SELECT value FROM app_config WHERE key = 'providers.media'`));
    const audit = JSON.stringify(await lastAudit(db, { action: 'config.update' }));
    for (const secret of [...Object.values(SECRETS), ZONE_KEY]) for (const text of [saved.body, stored, audit]) expect(text).not.toContain(secret);
    expect((await put({ location: PLACE, secrets: {} })).statusCode).toBe(200);
    expect((await put({ location: { ...PLACE, region: 'ny' }, secrets: {} })).statusCode).toBe(422);
    const checked = await admin(h, `${PATH}/bunny/check`, {}, { token: owner.accessToken, method: 'POST' });
    expect(checked.json()).toMatchObject({ problem: null });
  });

  it('becomes the main store only once it holds everything; files then go and come from there', async () => {
    expect((await act('bunny', 'main')).json()).toMatchObject({ reason: 'media_not_ready' });
    expect((await act('bunny', 'copy')).statusCode).toBe(200);
    expect(await home('bunny')).toMatchObject({ state: 'copy', ready: false, job: { kind: 'fill', done: false } });
    await h.app.media!.storage.putObject('media', 'p/1/1/320.webp', new Uint8Array([1]), { contentType: 'image/webp' });
    expect((await home('bunny')).owed).toBe(1);
    expect((await act('bunny', 'main')).json()).toMatchObject({ reason: 'media_not_ready' });

    // What the worker does.
    const names = mediaHomeKeys(h.app.keys);
    files.set('shown-zone/p/1/1/320.webp', { body: new Uint8Array([1]), type: 'image/webp' });
    await h.app.redis.del(names.owed('bunny'));
    await h.app.redis.set(names.job('bunny'), JSON.stringify(newMediaHomeJob('fill', 'server', true)));
    expect((await home('bunny')).ready).toBe(true);
    const promoted = await act('bunny', 'main');
    expect(promoted.statusCode, promoted.body).toBe(200);
    expect(promoted.json()).toMatchObject({ main: 'bunny' });
    expect(await home('server')).toMatchObject({ state: 'copy', ready: true });

    await h.app.media!.storage.putObject('media', 'p/2/1/320.webp', new TextEncoder().encode('0123456789'), { contentType: 'image/webp' });
    expect(files.has('shown-zone/p/2/1/320.webp')).toBe(true);
    expect((await put({ location: { ...PLACE, mediaBucket: 'another-zone' }, secrets: SECRETS })).json()).toMatchObject({ reason: expect.stringMatching(/media_/) as string });
    expect((await act('bunny', 'stop')).json()).toMatchObject({ reason: 'media_in_use' });
  });

  it('hands out a file the media host misses, by its signed link only', async () => {
    const link = new URL(media.urls.url('p/2/1/320.webp'));
    const ask = (path: string, headers: Record<string, string> = {}) => h.app.inject({ method: 'GET', url: `/media-pool${path}`, headers });
    const whole = await ask(link.pathname + link.search);
    expect(whole.statusCode, whole.body).toBe(200);
    expect(whole.headers).toMatchObject({ 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' });
    expect(whole.body).toBe('0123456789');
    const part = await ask(link.pathname + link.search, { range: 'bytes=4-' });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('456789');
    expect((await ask(link.pathname)).statusCode).toBe(404);
    expect((await ask(`/p/3/1/320.webp${link.search}`)).statusCode).toBe(404);

    files.set('chats-zone/m/1/2', { body: new TextEncoder().encode('voice'), type: 'audio/ogg' });
    const sent = new URL((await h.app.media!.storage.presignGet({ bucket: 'uploads', key: 'm/1/2', expiresInSeconds: 60 })).url);
    const heard = await ask(sent.pathname + sent.search);
    expect(heard.body).toBe('voice');
    expect(heard.headers['cache-control']).toBe('private, no-store');
    // A report's evidence is not reached this way, whatever the signature.
    const evidence = new URL(media.urls.privateUrl('e/1/a', new Date(Date.now() + 60_000)));
    expect((await ask(evidence.pathname + evidence.search)).statusCode).toBe(404);
  });

  it('the apps’ links go straight to its pull zone, the panel’s stay', async () => {
    const shown = () => new URL(h.app.mediaCdn.media!.urls!.url('p/1.webp'));
    expect(shown().origin).toBe(DIRECT);
    expect((await put({ location: { ...PLACE, pullUrl: 'x.b-cdn.net' }, secrets: { tokenKey: ZONE_KEY } })).statusCode).toBe(200);
    expect(shown().origin).toBe('https://x.b-cdn.net');
    expect(shown().searchParams.has('token')).toBe(true);
    expect(new URL(h.app.media!.urls!.url('p/1.webp')).origin).toBe(DIRECT);
  });

  it('a delete leaves everywhere, and the way back to our own store is one step', async () => {
    await h.app.media!.storage.deleteObject('media', 'p/2/1/320.webp');
    expect(files.has('shown-zone/p/2/1/320.webp')).toBe(false);
    expect(own.objects.has('media/p/2/1/320.webp')).toBe(false);
    expect((await act('server', 'main')).json()).toMatchObject({ main: 'server' });
    expect(await home('bunny')).toMatchObject({ state: 'copy' });
    expect((await act('bunny', 'forget')).json()).toMatchObject({ reason: 'media_in_use' });
    expect((await act('bunny', 'stop')).statusCode).toBe(200);
    expect(await home('bunny')).toMatchObject({ state: 'leaving' });
    expect((await act('bunny', 'forget')).statusCode).toBe(200);
    expect((await home('bunny')).state).toBe('none');
  });
});
