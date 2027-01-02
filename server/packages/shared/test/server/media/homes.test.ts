import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeObjectStorage } from '../../../src/server/clients/s3.js';
import { BunnyStorage } from '../../../src/server/media/bunnyStorage.js';
import { CdnUrlSigner } from '../../../src/server/media/cdn.js';
import { RoutedStorage, buildMediaHome, mediaTypeOf, owedMember, parseOwed, planMediaHomes, sealMediaSecrets, type MediaHome, type OwedEntry, type OwedTo } from '../../../src/server/media/homes.js';
import { purgeFromCdn } from '../../../src/server/media/purge.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (body: Uint8Array | null) => (body ? new TextDecoder().decode(body) : null);
const WEBP = { contentType: 'image/webp' };

/** Bunny's storage API over a map: a file, a folder's listing, its password per zone. */
function bunnyApi(files: Map<string, { body: Buffer; type: string }>): Server {
  return createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '').slice(1));
    const zone = path.split('/')[0]!;
    if (req.headers.accesskey !== `${zone}-password`) return void res.writeHead(401).end('{}');
    if (req.method === 'PUT') {
      const parts: Buffer[] = [];
      req.on('data', (part: Buffer) => parts.push(part));
      req.on('end', () => {
        files.set(path, { body: Buffer.concat(parts), type: String(req.headers['override-content-type']) });
        res.writeHead(201).end('{}');
      });
      return;
    }
    if (req.method === 'DELETE') return void res.writeHead(files.delete(path) ? 200 : 404).end('{}');
    if (path.endsWith('/')) {
      const seen = new Map<string, object>();
      for (const [key, file] of files) {
        if (!key.startsWith(path)) continue;
        const [name, ...rest] = key.slice(path.length).split('/');
        const folder = rest.length > 0;
        seen.set(name!, { ObjectName: name, IsDirectory: folder, Length: folder ? 0 : file.body.length, ContentType: folder ? '' : file.type });
      }
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([...seen.values()].reverse()));
    }
    const file = files.get(path);
    if (!file) return void res.writeHead(404).end('{}');
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const body = range ? file.body.subarray(Number(range[1]), range[2] ? Number(range[2]) + 1 : undefined) : file.body;
    res.writeHead(range ? 206 : 200, { 'content-type': file.type }).end(body);
  });
}

describe('Bunny storage', () => {
  const files = new Map<string, { body: Buffer; type: string }>();
  const server = bunnyApi(files);
  let store: BunnyStorage;
  const asked: string[] = [];
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    store = new BunnyStorage({
      host: 'storage.bunnycdn.com',
      zones: { shown: 'shown-password', chats: 'wrong' },
      fetch: (input, init) => {
        asked.push(String(input));
        return fetch(String(input).replace('https://storage.bunnycdn.com', `http://127.0.0.1:${port}`), init);
      },
    });
  });
  afterAll(() => void server.close());
  beforeEach(() => {
    files.clear();
    asked.length = 0;
  });

  it('writes, reads, tells of and deletes a file', async () => {
    await store.putObject('shown', 'p/1/2/320.webp', bytes('picture'), WEBP);
    expect(asked).toEqual(['https://storage.bunnycdn.com/shown/p/1/2/320.webp']);
    expect(await store.headObject('shown', 'p/1/2/320.webp')).toEqual({ size: 7, contentType: 'image/webp' });
    expect(text(await store.getObject('shown', 'p/1/2/320.webp'))).toBe('picture');
    expect(text(await store.getObject('shown', 'p/1/2/320.webp', { firstBytes: 3 }))).toBe('pic');
    const part = await store.openObject('shown', 'p/1/2/320.webp', { range: 'bytes=3-' });
    expect(part!.status).toBe(206);
    await store.deleteObject('shown', 'p/1/2/320.webp');
    await store.deleteObject('shown', 'p/1/2/320.webp');
    expect(await store.getObject('shown', 'p/1/2/320.webp')).toBeNull();
    expect(await store.headObject('shown', 'p/1/2/320.webp')).toBeNull();
  });

  it('lists in key order, page by page, as S3 does', async () => {
    const keys = ['p/1/1/320.webp', 'p/1/1/640.webp', 'p/1-a', 'p/10/1/320.webp', 'p/2/1/320.webp', 'pv/1/1.mp4'];
    for (const key of keys) await store.putObject('shown', key, bytes(key), WEBP);
    const want = keys.filter((key) => key.startsWith('p/')).sort();
    const got: string[] = [];
    for (let after: string | undefined; ; ) {
      const page = await store.listObjects('shown', { prefix: 'p/', maxKeys: 2, startAfter: after });
      got.push(...page.items.map((item) => item.key));
      if (!page.truncated) break;
      after = got.at(-1);
    }
    expect(got).toEqual(want);
  });

  it('says a refused key as a provider error, never with the key', async () => {
    const error = await store.putObject('chats', 'm/1/2', bytes('x'), WEBP).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401 });
    expect(String(error)).not.toMatch(/wrong|m\/1/);
    await expect(store.getObject('shown', '../x')).rejects.toThrow(TypeError);
  });
});

describe('the stores together', () => {
  const buckets = { media: 'media', private: 'uploads' };
  const signer = new CdnUrlSigner({ baseUrl: 'https://media.test', signingKey: 'a-long-enough-key', scheme: 'hmac' });
  let owed: { to: OwedTo; entry: OwedEntry; delayMs: number }[];
  let own: FakeObjectStorage;
  let far: FakeObjectStorage;
  let spare: FakeObjectStorage;
  let routed: RoutedStorage;
  const home = (vendor: 'bunny' | 'r2', store: FakeObjectStorage, copy = true): MediaHome => ({ vendor, store, buckets: { media: `${vendor}-shown`, private: `${vendor}-chats` }, copy });
  beforeEach(() => {
    owed = [];
    [own, far, spare] = [new FakeObjectStorage(), new FakeObjectStorage(), new FakeObjectStorage()];
    routed = new RoutedStorage({
      server: own,
      buckets,
      signer,
      owed: {
        add: async (to, entry, delayMs) => void owed.push({ to, entry, delayMs }),
        drop: async (to, entry) => {
          owed = owed.filter((one) => one.to !== to || owedMember(one.entry) !== owedMember(entry));
        },
      },
    });
  });
  const said = () => owed.map(({ to, entry }) => `${to} ${owedMember(entry)}`).sort();

  it('alone is the deployment’s own store, and owes nothing', async () => {
    await routed.putObject('media', 'p/1/1/320.webp', bytes('a'), WEBP);
    await routed.deleteObject('media', 'p/1/1/320.webp');
    expect(own.objects.size).toBe(0);
    expect(owed).toEqual([]);
  });

  it('writes to the main store, keeps our copy or not, and owes the others', async () => {
    routed.set({ main: home('bunny', far), others: [routed.own, home('r2', spare)] });
    await routed.putObject('media', 'p/1/1/320.webp', bytes('a'), WEBP);
    expect([...far.objects.keys()]).toEqual(['bunny-shown/p/1/1/320.webp']);
    expect([...own.objects.keys()]).toEqual(['media/p/1/1/320.webp']);
    expect(said()).toEqual(['r2 c:media:p/1/1/320.webp']);

    routed.set({ main: home('bunny', far), others: [{ ...routed.own, copy: false }] });
    own.objects.set('uploads/m/1/2', { body: bytes('raw'), contentType: 'audio/ogg' });
    await routed.putObject('uploads', 'm/1/2', bytes('clean'), WEBP);
    expect(own.objects.has('uploads/m/1/2')).toBe(false);
    expect(text(await routed.getObject('uploads', 'm/1/2'))).toBe('clean');
  });

  it('leaves uploads, evidence, exports and backups on our own store', async () => {
    routed.set({ main: home('bunny', far), others: [{ ...routed.own, copy: false }] });
    for (const key of ['u/1', 'e/1/a', 'exports/1', 'db/x', 'fc/1.mp4']) await routed.putObject('uploads', key, bytes('x'), WEBP);
    expect(far.objects.size).toBe(0);
    expect(own.objects.size).toBe(5);
  });

  it('finds a file wherever it still is, and never takes a silent store for an absent file', async () => {
    routed.set({ main: home('bunny', far), others: [{ ...routed.own, copy: false }] });
    own.objects.set('media/p/1/1/320.webp', { body: bytes('old'), contentType: 'image/webp' });
    expect(text(await routed.getObject('media', 'p/1/1/320.webp'))).toBe('old');
    expect((await routed.openObject('media', 'p/1/1/320.webp'))?.status).toBe(200);
    expect(await routed.openObject('private', 'e/1/a')).toBeNull();
    far.getObject = () => Promise.reject(new Error('down'));
    expect(text(await routed.getObject('media', 'p/1/1/320.webp'))).toBe('old');
    await expect(routed.getObject('media', 'p/9/9/320.webp')).rejects.toThrow('down');
  });

  it('deletes at once here and at the main store, and owes it to every other and to the CDN', async () => {
    routed.set({ main: home('bunny', far), others: [routed.own, home('r2', spare, false)] });
    routed.purges = true;
    await routed.putObject('media', 'vp/1/2', bytes('a'), WEBP);
    await routed.deleteObject('media', 'vp/1/2');
    expect(far.objects.size + own.objects.size).toBe(0);
    expect(said()).toEqual(['bunny d:media:vp/1/2', 'cdn d:media:vp/1/2', 'r2 d:media:vp/1/2']);
    // Written again: the main store's own delete is no longer owed.
    await routed.putObject('media', 'vp/1/2', bytes('b'), WEBP);
    expect(said()).not.toContain('bunny d:media:vp/1/2');
  });

  it('lists what either holds, in order, without skipping a page', async () => {
    routed.set({ main: home('bunny', far), others: [routed.own] });
    for (const n of [1, 3, 5]) own.objects.set(`uploads/m/1/${n}`, { body: bytes('x'), contentType: 'a' });
    for (const n of [2, 3, 4, 6]) far.objects.set(`bunny-chats/m/1/${n}`, { body: bytes('x'), contentType: 'a' });
    const got: string[] = [];
    for (let after: string | undefined; ; ) {
      const page = await routed.listObjects('uploads', { prefix: 'm/', maxKeys: 2, startAfter: after });
      got.push(...page.items.map((item) => item.key));
      if (!page.truncated) break;
      after = got.at(-1);
    }
    expect(got).toEqual([1, 2, 3, 4, 5, 6].map((n) => `m/1/${n}`));
  });

  it('a conversation’s file: uploaded here, owed to the main store, read by a link of our own host', async () => {
    routed.set({ main: home('bunny', far), others: [routed.own] });
    await routed.presignPut({ bucket: 'uploads', key: 'm/1/2', contentType: 'audio/ogg', contentLength: 5, expiresInSeconds: 600 });
    expect(said()).toEqual(['bunny c:private:m/1/2']);
    expect(owed[0]!.delayMs).toBeGreaterThan(600_000);
    const { url, expiresAt } = await routed.presignGet({ bucket: 'uploads', key: 'm/1/2', expiresInSeconds: 300 });
    const link = new URL(url);
    expect(link.origin + link.pathname).toBe('https://media.test/private/m/1/2');
    expect(signer.keyOf(link.pathname, { exp: link.searchParams.get('exp')!, sig: link.searchParams.get('sig')! })).toBe('private/m/1/2');
    expect(signer.keyOf('/private/m/1/3', { exp: link.searchParams.get('exp')!, sig: link.searchParams.get('sig')! })).toBeNull();
    expect(signer.keyOf(link.pathname, { exp: link.searchParams.get('exp')!, sig: link.searchParams.get('sig')! }, new Date(expiresAt.getTime() + 1_000))).toBeNull();
  });
});

describe('the settings', () => {
  const sealer = { seal: (value: string | Uint8Array, purpose: string) => Buffer.from(`${purpose}|${String(value)}`), openText: (sealed: Uint8Array, purpose: string) => {
    const [as, value] = Buffer.from(sealed).toString().split(/\|(.*)/s);
    if (as !== purpose) throw new Error('another purpose');
    return value!;
  } };
  const own: MediaHome = { vendor: 'server', store: new FakeObjectStorage(), buckets: { media: 'media', private: 'uploads' }, copy: true };
  const keys = { mediaPassword: 'a', privatePassword: 'b', tokenKey: 'token-key-of-the-zone', apiKey: 'account' };
  const location = { region: 'de', mediaBucket: 'shown', privateBucket: 'chats', pullUrl: 'https://x.b-cdn.net' };
  const stored = (copy: boolean) => ({ location, secrets: sealMediaSecrets(sealer, 'bunny', keys), set: Object.keys(keys), copy, leaving: false });

  it('make the plan, and the main store’s own links', () => {
    const built = planMediaHomes({ main: 'bunny', keepOnServer: false, stores: { bunny: stored(true) } }, own, { sealer, fetch });
    expect(built.plan.main.vendor).toBe('bunny');
    expect(built.plan.others).toMatchObject([{ vendor: 'server', copy: false }]);
    expect(built.direct!.url('p/1.webp')).toMatch(/^https:\/\/x\.b-cdn\.net\/p\/1\.webp\?token=[\w-]{43}&expires=\d+$/);
    expect(built.directPurgeKey).toBe('account');
    expect(planMediaHomes({ main: 'server', keepOnServer: true, stores: { bunny: stored(true) } }, own, { sealer, fetch }).direct).toBeNull();
  });

  it('a main store that cannot be read is said, not passed over', () => {
    expect(() => planMediaHomes({ main: 'bunny', keepOnServer: true, stores: { bunny: stored(true) } }, own, { sealer: null, fetch })).toThrow(/main media store/);
    expect(planMediaHomes({ main: 'server', keepOnServer: true, stores: { bunny: stored(true) } }, own, { sealer: null, fetch }).unreadable).toEqual(['bunny']);
  });

  it('an S3 store is reached by https only, unless the deployment allows otherwise', () => {
    const at = { endpoint: 'http://minio.test:9000', region: 'us-east-1', mediaBucket: 'shown', privateBucket: 'chats' };
    const s3 = { accessKeyId: 'a', secretAccessKey: 'b' };
    expect(buildMediaHome('minio', at, s3, { fetch, copy: false })).toBeNull();
    expect(buildMediaHome('minio', at, s3, { fetch, copy: false, allowInsecure: true })?.vendor).toBe('minio');
  });

  it('what is owed reads back, and a file’s type is known by its bytes', () => {
    const entry: OwedEntry = { what: 'delete', place: 'private', key: 'm/1/2' };
    expect(parseOwed(owedMember(entry))).toEqual(entry);
    expect(parseOwed('x:media:p/1')).toBeNull();
    expect(mediaTypeOf('vp/1/2', 'application/octet-stream', bytes('OggS....'))).toBe('audio/ogg');
    expect(mediaTypeOf('pv/1/2.mp4', null, bytes('\0\0\0\x18ftypisom'))).toBe('video/mp4');
    expect(mediaTypeOf('p/1', 'image/webp', bytes('?'))).toBe('image/webp');
  });
});

describe('the CDNs’ caches', () => {
  const urls = new CdnUrlSigner({ baseUrl: 'https://pic.example.com', signingKey: 'a-long-enough-key', scheme: 'hmac' });
  const ask = async (provider: 'bunny' | 'cloudflare' | 'arvan', answer: Response) => {
    let seen: { url: string; init: RequestInit } | null = null;
    await purgeFromCdn({ provider, key: 'the-key', zoneId: 'z1', urls }, 'p/1/1/320.webp', async (url, init) => {
      seen = { url: String(url), init: init! };
      return answer;
    });
    return seen!;
  };

  it('are emptied of every link of the file', async () => {
    const bunny = await ask('bunny', new Response(''));
    expect(new URL(bunny.url).searchParams.get('url')).toBe('https://pic.example.com/p/1/1/320.webp*');
    expect(bunny.init.headers).toMatchObject({ AccessKey: 'the-key' });
    const cf = await ask('cloudflare', new Response('{"success":true}'));
    expect(cf.url).toBe('https://api.cloudflare.com/client/v4/zones/z1/purge_cache');
    const { files } = JSON.parse(cf.init.body as string) as { files: string[] };
    expect(new Set(files).size).toBe(3);
    expect(files[0]).toBe(urls.url('p/1/1/320.webp'));
    expect((await ask('arvan', new Response('{}'))).url).toContain('/domains/example.com/caching');
  });

  it('a refusal is an error', async () => {
    await expect(ask('cloudflare', new Response('{"success": false}'))).rejects.toThrow('refused');
    await expect(ask('bunny', new Response('', { status: 401 }))).rejects.toMatchObject({ status: 401 });
  });
});
