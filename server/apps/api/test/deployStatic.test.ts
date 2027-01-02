import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request, type Server } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEPLOY } from './deploySupport.js';

/**
 * The static sites (admin panel, website) and the media origin as their
 * images serve them, run on a real nginx with the repository's configs:
 * every HTML response (pages, the SPA's index, nginx's own error pages, the
 * redirects) says `no-transform` in a single Cache-Control, so a proxy or
 * CDN in front injects no script and rewrites no markup, while assets and
 * JSON keep their caching. Needs nginx; REQUIRE_INTEGRATION=1 turns its
 * absence into a failure.
 */

const has = (command: string) => spawnSync('sh', ['-c', `command -v ${command}`]).status === 0;
const available = has('nginx');
if (!available && process.env['REQUIRE_INTEGRATION'] === '1') throw new Error('REQUIRE_INTEGRATION=1 but nginx is missing');

function replaceAll(text: string, pairs: [string, string][]): string {
  let out = text;
  for (const [from, to] of pairs) {
    if (!out.includes(from)) throw new Error(`"${from}" is not in the config any more: update this test`);
    out = out.split(from).join(to);
  }
  return out;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface Answer {
  status: number;
  type: string;
  cacheControl: string[];
  headers: string[];
  etag: string;
}

function fetchOnce(port: number, path: string, method: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port, path, method, headers: { accept: 'text/html', ...headers } }, (res) => {
      answered = true;
      const raw = res.rawHeaders;
      const names: string[] = [];
      const cacheControl: string[] = [];
      for (let i = 0; i < raw.length; i += 2) {
        names.push(raw[i]!.toLowerCase());
        if (raw[i]!.toLowerCase() === 'cache-control') cacheControl.push(raw[i + 1]!);
      }
      const answer = { status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), cacheControl, headers: names, etag: String(res.headers.etag ?? '') };
      // The headers are the answer: nginx closes after refusing a declared body it never read, which can cut the rest.
      res.on('error', () => resolve(answer));
      res.on('end', () => resolve(answer));
      res.resume();
    });
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end();
  });
}

/** One request; a connection reset before any answer (nginx closing on a declared body) is tried again, twice at most. */
async function fetchRaw(port: number, path: string, method = 'GET', headers: Record<string, string> = {}): Promise<Answer> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchOnce(port, path, method, headers);
    } catch (error) {
      if (attempt >= 2 || (error as NodeJS.ErrnoException).code !== 'ECONNRESET') throw error;
    }
  }
}

async function listening(port: number): Promise<boolean> {
  for (let i = 0; i < 50; i += 1) {
    try {
      await fetchRaw(port, '/healthz');
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return false;
}

const NO_TRANSFORM = /(^|,\s*)no-transform(\s*,|$)/;

const OBJECT = 'jpg';
const OBJECT_TAG = '"v1"';

/**
 * Stands in for the object store behind the media origin: while `up`, it
 * answers as S3 does (the object, a part of it, not modified, its XML refusal
 * of a range past the end); otherwise it drops the connection (nginx's 502).
 */
function objectStore(state: { up: boolean }): Server {
  return createHttpServer((req, res) => {
    if (!state.up) {
      req.socket.destroy();
      return;
    }
    if (/\/(away|gone)\//.test(req.url ?? '')) {
      res.writeHead(404, { 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>');
      return;
    }
    const headers = { 'cache-control': 'no-cache', etag: OBJECT_TAG, 'accept-ranges': 'bytes', 'x-amz-request-id': 'r' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (req.headers['if-none-match'] === OBJECT_TAG) {
      res.writeHead(304, headers).end();
    } else if (range && Number(range[1]) >= OBJECT.length) {
      res.writeHead(416, { ...headers, 'content-type': 'application/xml' }).end('<Error><Code>InvalidRange</Code></Error>');
    } else if (range) {
      const start = Number(range[1]);
      const end = Math.min(OBJECT.length - 1, range[2] ? Number(range[2]) : OBJECT.length - 1);
      res.writeHead(206, { ...headers, 'content-type': 'image/jpeg', 'content-range': `bytes ${start}-${end}/${OBJECT.length}` }).end(OBJECT.slice(start, end + 1));
    } else {
      res.writeHead(200, { ...headers, 'content-type': 'image/jpeg' }).end(OBJECT);
    }
  });
}

/**
 * Stands in for the API's GIF route behind the media origin: `kl:down` drops
 * the connection (nginx's 502), `kl:gone` is not found, any other id answers
 * a small WebP with the API's caching and the forwarding headers it saw.
 */
function gifApi(): Server {
  return createHttpServer((req, res) => {
    if (req.url?.startsWith('/media-pool/')) {
      if (req.url.includes('/away/')) {
        res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'x', 'x-seen-path': req.url, 'x-seen-range': String(req.headers.range ?? '') }).end('away');
      } else {
        res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{}');
      }
      return;
    }
    if (req.url?.startsWith('/gif/kl:down/')) {
      req.socket.destroy();
      return;
    }
    if (req.url?.startsWith('/gif/kl:gone/')) {
      res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{}');
      return;
    }
    res
      .writeHead(200, {
        'content-type': 'image/webp',
        'cache-control': 'public, max-age=60',
        'set-cookie': 'a=b',
        'x-seen-forwarded-for': String(req.headers['x-forwarded-for'] ?? ''),
        'x-seen-cookie': String(req.headers.cookie ?? ''),
        'x-seen-path': req.url ?? '',
      })
      .end('RIFF');
  });
}

describe.skipIf(!available)('the static sites and the media origin on nginx (no-transform)', () => {
  const work = mkdtempSync(join(tmpdir(), 'static-nginx-'));
  const ports = { admin: 0, web: 0, media: 0 };
  let nginx: ChildProcess | undefined;
  const storeState = { up: false };
  const store = objectStore(storeState);
  const gif = gifApi();

  function write(path: string, text: string): void {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }

  beforeAll(async () => {
    await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', resolve));
    const storeAddress = store.address();
    const storePort = typeof storeAddress === 'object' && storeAddress ? storeAddress.port : 0;
    await new Promise<void>((resolve) => gif.listen(0, '127.0.0.1', resolve));
    const gifAddress = gif.address();
    const gifPort = typeof gifAddress === 'object' && gifAddress ? gifAddress.port : 0;
    const paths: [string, string][] = [
      ['/etc/nginx/snippets/', `${work}/snippets/`],
      ['/tmp/runtime/', `${work}/runtime/`],
    ];
    for (const name of ['headers.conf', 'admin-headers.conf', 'web-headers.conf']) {
      const text = readFileSync(join(DEPLOY, 'nginx', name), 'utf8');
      write(`snippets/${name}`, text.replaceAll('/etc/nginx/snippets/', `${work}/snippets/`).replaceAll('/tmp/runtime/', `${work}/runtime/`));
    }
    const csp = (args: string[]) => {
      const run = spawnSync(process.execPath, [join(DEPLOY, 'nginx/csp.mjs'), ...args], { encoding: 'utf8' });
      if (run.status !== 0) throw new Error(run.stderr);
      return run.stdout;
    };
    write('snippets/csp.conf', csp(['web']));
    write('admin/index.html', '<!doctype html><html><head><script>document.documentElement.dataset.t="1"</script></head><body></body></html>');
    write('admin/assets/app.js', 'export {};\n');
    write(
      'runtime/csp.conf',
      csp(['admin', join(work, 'admin/index.html')])
        .replaceAll('@API_ORIGIN@', 'https://api.example.com')
        .replaceAll('@CDN_ORIGIN@', '')
        .replaceAll('@FONT_ORIGIN@', ''),
    );
    // The build's pages of each language, and the one admin-runtime.sh copied for the deployment's default.
    write('admin/index.fa.html', '<!doctype html><html lang="fa" dir="rtl"><head></head><body>fa</body></html>');
    write('runtime/index.html', '<!doctype html><html lang="tr" dir="ltr"><head></head><body>runtime</body></html>');
    write('runtime/config.js', 'window.__APP_CONFIG__ = Object.freeze({});\n');
    write('runtime/config.json', '{}\n');
    write('web/en/index.html', '<!doctype html><title>en</title>');
    write('web/404.html', '<!doctype html><title>404</title>');
    write('web/i/index.html', '<!doctype html><title>invite</title>');
    write('web/_astro/a.css', 'body{}\n');
    write('web/media/a.png', 'png');
    write('web/.well-known/assetlinks.json', '[]\n');
    write('web/robots.txt', 'User-agent: *\n');

    // The media image's http block limits request bodies; the shared http block here does not.
    const bodyLimit = /^\s*client_max_body_size\s+([^;]+);/m.exec(readFileSync(join(DEPLOY, 'media/nginx.conf'), 'utf8'))?.[1];
    if (!bodyLimit) throw new Error('deploy/media/nginx.conf sets no client_max_body_size any more: update this test');
    /** The three sites' configurations, on the ports picked for this start. */
    const writeSites = () => {
      const admin = replaceAll(readFileSync(join(DEPLOY, 'nginx/admin.conf'), 'utf8'), [
        ['listen 8080;', `listen 127.0.0.1:${ports.admin};`],
        ['/usr/share/nginx/html', `${work}/admin`],
        ...paths,
      ]);
      const web = replaceAll(readFileSync(join(DEPLOY, 'nginx/web.conf'), 'utf8'), [
        ['listen 8080;', `listen 127.0.0.1:${ports.web};`],
        ['/usr/share/nginx/html', `${work}/web`],
        ['/etc/nginx/snippets/', `${work}/snippets/`],
      ]);
      const media = replaceAll(readFileSync(join(DEPLOY, 'media/media.conf.template'), 'utf8'), [
        ['listen 8080;', `listen 127.0.0.1:${ports.media};\n    client_max_body_size ${bodyLimit};`],
        ['@ORIGIN@', `127.0.0.1:${storePort}`],
        ['@BUCKET@', 'media'],
        ['@ORIGIN_SECRET@', 'x'.repeat(32)],
        ['@API@', `127.0.0.1:${gifPort}`],
        ['@RESOLVER@', '127.0.0.1'],
      ]);
      write('admin.conf', admin);
      write('web.conf', web);
      write('media.conf', media);
    };
    const root = typeof process.getuid === 'function' && process.getuid() === 0;
    write(
      'nginx.conf',
      [
        root ? 'user root;' : '',
        `pid ${work}/nginx.pid;`,
        `error_log ${work}/error.log notice;`,
        'events { worker_connections 64; }',
        'http {',
        `  client_body_temp_path ${work}/client_temp;`,
        `  proxy_temp_path ${work}/proxy_temp;`,
        `  fastcgi_temp_path ${work}/fastcgi_temp;`,
        `  uwsgi_temp_path ${work}/uwsgi_temp;`,
        `  scgi_temp_path ${work}/scgi_temp;`,
        '  types { text/html html; text/css css; application/javascript js; application/json json; text/plain txt; image/png png; application/xml xml; }',
        '  default_type application/octet-stream;',
        '  access_log off;',
        // Stands in for njs verify.ok: one path passes as signed, to reach the store.
        '  map $uri $media_ok { default "0"; /signed/a.jpg "1"; /signed/away/a.webp "1"; /signed/gone/a.webp "1"; /private/m/away/1 "1"; /pv/u1/1.mp4 "1"; }',
        `  include ${work}/admin.conf;`,
        `  include ${work}/web.conf;`,
        `  include ${work}/media.conf;`,
        '}',
      ].join('\n'),
    );
    /** Starts nginx and waits for its three ports; its error log when it does not come up (then it is stopped). */
    const startNginx = async (): Promise<string | null> => {
      writeFileSync(join(work, 'error.log'), '');
      const started = spawn('nginx', ['-p', work, '-e', join(work, 'error.log'), '-c', join(work, 'nginx.conf'), '-g', 'daemon off;'], { stdio: 'ignore' });
      nginx = started;
      for (const port of Object.values(ports)) {
        if (!(await listening(port))) {
          started.kill('SIGTERM');
          try {
            return readFileSync(join(work, 'error.log'), 'utf8');
          } catch {
            return '';
          }
        }
      }
      return null;
    };
    // A port freePort() found is closed again before nginx binds it, so another test file may take it meanwhile:
    // a start that fails on a port in use is tried again on fresh ports.
    for (let attempt = 1; ; attempt += 1) {
      ports.admin = await freePort();
      ports.web = await freePort();
      ports.media = await freePort();
      writeSites();
      const log = await startNginx();
      if (log === null) break;
      if (attempt >= 3 || !log.includes('Address already in use')) throw new Error(`nginx did not start: ${log}`);
    }
  }, 60_000);

  afterAll(() => {
    nginx?.kill('SIGTERM');
    store.close();
    gif.close();
    rmSync(work, { recursive: true, force: true });
  });

  const html: [keyof typeof ports, string, string, number][] = [
    ['admin', 'GET', '/', 200],
    ['admin', 'GET', '/users/abc', 200],
    ['admin', 'GET', '/index.html', 200],
    // The pages per language are copied at start, never served themselves.
    ['admin', 'GET', '/index.fa.html', 404],
    ['admin', 'GET', '/.env', 404],
    ['admin', 'POST', '/', 405],
    ['admin', 'GET', '/%', 400],
    ['admin', 'GET', '/assets/missing.js', 404],
    // A directory without an index: nginx's 403 would keep the location's year-long Cache-Control.
    ['admin', 'GET', '/assets/', 404],
    ['web', 'GET', '/en/', 200],
    ['web', 'GET', '/missing/', 404],
    ['web', 'GET', '/.git/config', 404],
    ['web', 'GET', '/_astro/missing.css', 404],
    ['web', 'GET', '/_astro/', 404],
    ['web', 'GET', '/media/', 404],
    ['web', 'GET', '/.well-known/', 404],
    ['web', 'GET', '/en', 301],
    ['web', 'POST', '/en/', 405],
    ['web', 'GET', '/%', 400],
    // Every invite link is the one invite page; anything deeper is a miss.
    ['web', 'GET', '/i/K7M2Q9TX', 200],
    ['web', 'GET', '/i/k7m2q9tx/', 200],
    ['web', 'GET', '/i/', 200],
    ['web', 'GET', '/i/K7M2Q9TX/more', 404],
    ['web', 'GET', '/i/.env', 404],
    ['web', 'POST', '/i/K7M2Q9TX', 405],
    ['media', 'GET', '/a/b.jpg', 404],
    ['media', 'POST', '/a/b.jpg', 404],
    ['media', 'GET', '/%', 400],
    // The store down: nginx's own 502 page, not cached for the location's lifetime.
    ['media', 'GET', '/signed/a.jpg', 502],
    ['media', 'GET', '/bootstrap/origins.json', 502],
    // GIFs: the API down or the id unknown, never cached; any other path under /gif/ is an unsigned miss.
    ['media', 'GET', '/gif/kl:down/anim', 502],
    ['media', 'GET', '/gif/kl:gone/still', 404],
    ['media', 'POST', '/gif/kl:abc/anim', 404],
    ['media', 'GET', '/gif/kl:abc/other', 404],
  ];

  it.each(html)('%s %s %s: HTML with a single Cache-Control that forbids transformation', async (site, method, path, status) => {
    const answer = await fetchRaw(ports[site], path, method);
    expect(answer.status).toBe(status);
    expect(answer.type).toMatch(/^text\/html/);
    expect(answer.cacheControl, JSON.stringify(answer.cacheControl)).toHaveLength(1);
    expect(answer.cacheControl[0]).toMatch(NO_TRANSFORM);
    if (site !== 'media') expect(answer.headers).toContain('x-content-type-options');
  });

  // Declared only, never sent: nginx refuses on the header, before reading a byte.
  const tooLarge = (bytes: number) => ({ 'content-length': String(bytes) });
  const changedSince = { 'if-unmodified-since': 'Thu, 01 Jan 1970 00:00:01 GMT' };
  // nginx's own error pages inside locations that cache their files (assets, run-time configuration, media).
  const errors: [keyof typeof ports, string, string, Record<string, string>, number][] = [
    ['admin', 'POST', '/assets/app.js', {}, 405],
    ['admin', 'DELETE', '/assets/app.js', {}, 405],
    ['admin', 'GET', '/assets/app.js', changedSince, 412],
    ['admin', 'GET', '/assets/app.js', tooLarge(2 * 1024 * 1024), 413],
    ['admin', 'POST', '/config.js', {}, 405],
    ['admin', 'POST', '/config.json', {}, 405],
    ['admin', 'GET', '/config.js', tooLarge(2 * 1024 * 1024), 413],
    ['web', 'POST', '/_astro/a.css', {}, 405],
    ['web', 'DELETE', '/_astro/a.css', {}, 405],
    ['web', 'GET', '/_astro/a.css', changedSince, 412],
    ['web', 'GET', '/_astro/a.css', tooLarge(2 * 1024 * 1024), 413],
    ['web', 'POST', '/media/a.png', {}, 405],
    ['web', 'POST', '/.well-known/assetlinks.json', {}, 405],
    // A page's URL: what depends on the request is not stored under it.
    ['web', 'POST', '/en/', {}, 405],
    ['web', 'GET', '/en/', changedSince, 412],
    ['web', 'GET', '/en/', tooLarge(2 * 1024 * 1024), 413],
    ['web', 'GET', '/missing/', tooLarge(2 * 1024 * 1024), 413],
    ['media', 'POST', '/a/b.jpg', tooLarge(2048), 413],
    ['media', 'GET', '/a/b.jpg', tooLarge(2048), 413],
    ['media', 'GET', '/signed/a.jpg', tooLarge(2048), 413],
    ['media', 'GET', '/bootstrap/origins.json', tooLarge(2048), 413],
  ];

  it.each(errors)('%s %s %s %j: an error page with a single Cache-Control that forbids storing and transformation', async (site, method, path, headers, status) => {
    const answer = await fetchRaw(ports[site], path, method, headers);
    expect(answer.status).toBe(status);
    expect(answer.type).toMatch(/^text\/html/);
    expect(answer.cacheControl).toEqual(['no-store, no-transform']);
    if (site !== 'media') expect(answer.headers).toContain('x-content-type-options');
  });

  it('keeps the caching of assets, run-time configuration and well-known files', async () => {
    const exact: [keyof typeof ports, string, string][] = [
      ['admin', '/assets/app.js', 'public, max-age=31536000, immutable'],
      ['admin', '/config.js', 'no-store, no-transform'],
      ['admin', '/config.json', 'no-store, no-transform'],
      ['web', '/_astro/a.css', 'public, max-age=31536000, immutable'],
      ['web', '/media/a.png', 'public, max-age=86400'],
      ['web', '/.well-known/assetlinks.json', 'public, max-age=3600'],
    ];
    for (const [site, path, value] of exact) {
      const answer = await fetchRaw(ports[site], path);
      expect(answer.status, `${site} ${path}`).toBe(200);
      expect(answer.cacheControl, `${site} ${path}`).toEqual([value]);
      const same = await fetchRaw(ports[site], path, 'GET', { 'if-none-match': answer.etag });
      expect(same.status, `${site} ${path} revalidated`).toBe(304);
      expect(same.cacheControl, `${site} ${path} revalidated`).toEqual([value]);
    }
  });

  it('serves every route of the panel the page admin-runtime.sh wrote (the default language\'s), revalidated each time', async () => {
    for (const path of ['/', '/users/abc', '/index.html', '/login']) {
      const response = await fetch(`http://127.0.0.1:${ports.admin}${path}`, { headers: { accept: 'text/html' } });
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toContain('<body>runtime</body>');
      expect(response.headers.get('cache-control'), path).toBe('no-cache, no-transform');
    }
  });

  it('caches a page, its revalidation, the 404 page and the slash redirect for 5 minutes', async () => {
    const page = await fetchRaw(ports.web, '/en/');
    expect(page.status).toBe(200);
    expect(page.cacheControl).toEqual(['public, max-age=300, no-transform']);
    const same = await fetchRaw(ports.web, '/en/', 'GET', { 'if-none-match': page.etag });
    expect(same.status).toBe(304);
    expect(same.cacheControl).toEqual(['public, max-age=300, no-transform']);
    for (const [path, status] of [
      ['/missing/', 404],
      ['/_astro/', 404],
      ['/en', 301],
      ['/i/K7M2Q9TX', 200],
    ] as const) {
      const answer = await fetchRaw(ports.web, path);
      expect(answer.status, path).toBe(status);
      expect(answer.cacheControl, path).toEqual(['public, max-age=300, no-transform']);
    }
  });

  // nginx sets a file's headers before it reads a Range, so its 416 page would carry them: every answer is the whole file.
  it.each([
    ['admin', '/', 'no-cache, no-transform'],
    ['admin', '/index.html', 'no-cache, no-transform'],
    ['admin', '/assets/app.js', 'public, max-age=31536000, immutable'],
    ['admin', '/config.js', 'no-store, no-transform'],
    ['web', '/en/', 'public, max-age=300, no-transform'],
    ['web', '/_astro/a.css', 'public, max-age=31536000, immutable'],
    ['web', '/media/a.png', 'public, max-age=86400'],
    ['web', '/.well-known/assetlinks.json', 'public, max-age=3600'],
  ] as const)('%s %s: a byte range gets the whole file with its caching', async (site, path, value) => {
    for (const range of ['bytes=999999-', 'bytes=0-0']) {
      const answer = await fetchRaw(ports[site], path, 'GET', { range });
      expect(answer.status, range).toBe(200);
      expect(answer.cacheControl, range).toEqual([value]);
      expect(answer.headers, range).not.toContain('accept-ranges');
    }
  });

  it('keeps the caching of what the store serves and caches none of its refusals', async () => {
    storeState.up = true;
    try {
      const rows: [string, Record<string, string>, number, string][] = [
        ['/signed/a.jpg', {}, 200, 'public, max-age=86400'],
        ['/signed/a.jpg', { range: 'bytes=0-0' }, 206, 'public, max-age=86400'],
        ['/signed/a.jpg', { 'if-none-match': OBJECT_TAG }, 304, 'public, max-age=86400'],
        ['/signed/a.jpg', { range: 'bytes=999999-' }, 416, 'no-store, no-transform'],
        ['/bootstrap/origins.json', {}, 200, 'public, max-age=300'],
        ['/bootstrap/origins.json', { 'if-none-match': OBJECT_TAG }, 304, 'public, max-age=300'],
        ['/bootstrap/origins.json', { range: 'bytes=999999-' }, 416, 'no-store, no-transform'],
      ];
      for (const [path, headers, status, value] of rows) {
        const answer = await fetchRaw(ports.media, path, 'GET', headers);
        const label = `${path} ${JSON.stringify(headers)}`;
        expect(answer.status, label).toBe(status);
        expect(answer.cacheControl, label).toEqual([value]);
        expect(answer.headers, label).not.toContain('x-amz-request-id');
      }
    } finally {
      storeState.up = false;
    }
  });

  it('serves a profile video in parts under a signed link (Range: 206 with its Content-Range, as players seek)', async () => {
    storeState.up = true;
    try {
      const part = await fetchRaw(ports.media, '/pv/u1/1.mp4', 'GET', { range: 'bytes=1-2' });
      expect(part.status).toBe(206);
      expect(part.headers).toContain('content-range');
      expect(part.cacheControl).toEqual(['public, max-age=86400']);
      expect((await fetchRaw(ports.media, '/pv/u1/1.mp4')).status).toBe(200);
      // Unsigned, a key is not found (the refusal reads as a miss).
      expect((await fetchRaw(ports.media, '/pv/u1/2.mp4', 'GET', { range: 'bytes=1-2' })).status).toBe(404);
    } finally {
      storeState.up = false;
    }
  });

  it('a signed file the store does not have comes from the API; what was sent in a conversation always does, uncached', async () => {
    storeState.up = true;
    try {
      const away = await fetchRaw(ports.media, '/signed/away/a.webp?exp=1&sig=s', 'GET', { range: 'bytes=1-2' });
      expect(away.status).toBe(200);
      expect(away.cacheControl).toEqual(['public, max-age=86400']);
      expect(away.headers).toContain('x-seen-path');
      const gone = await fetchRaw(ports.media, '/signed/gone/a.webp');
      expect(gone.status).toBe(404);
      expect(gone.cacheControl).toEqual(['no-store, no-transform']);
      const sent = await fetchRaw(ports.media, '/private/m/away/1?exp=1&sig=s');
      expect(sent.status).toBe(200);
      expect(sent.cacheControl).toEqual(['private, no-store, no-transform']);
      expect((await fetchRaw(ports.media, '/private/m/away/2')).status).toBe(404);
    } finally {
      storeState.up = false;
    }
  });

  it('serves a GIF from the API for good, with the edge\'s forwarding headers and without cookies', async () => {
    const answer = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: ports.media,
          path: '/gif/kl:abc-1_Z/anim',
          headers: { 'x-forwarded-for': '203.0.113.7', cookie: 'session=x', authorization: 'Bearer x' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(answer.status).toBe(200);
    expect(answer.headers['content-type']).toBe('image/webp');
    expect(answer.headers['cache-control']).toBe('public, max-age=2592000, immutable');
    expect(answer.headers['x-content-type-options']).toBe('nosniff');
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(answer.headers['x-seen-forwarded-for']).toBe('203.0.113.7');
    expect(answer.headers['x-seen-cookie']).toBe('');
    expect(answer.headers['x-seen-path']).toBe('/gif/kl:abc-1_Z/anim');
  });

  it('serves the health checks uncached', async () => {
    for (const port of Object.values(ports)) {
      const answer = await fetchRaw(port, '/healthz');
      expect(answer.status).toBe(200);
      expect(answer.cacheControl).toEqual(['no-store, no-transform']);
    }
  });
});

describe('the deployment store\'s bootstrap policy (deploy/storage/bootstrap.sh)', () => {
  it('lets the application read both buckets\' versioning and object lock answers (a delete proves nothing without them)', () => {
    const script = readFileSync(join(DEPLOY, 'storage/bootstrap.sh'), 'utf8');
    const block = /cat > "\$work\/app-policy\.json" <<JSON\n([\s\S]*?)\nJSON\n/.exec(script);
    expect(block, 'the application policy heredoc').not.toBeNull();
    const policy = JSON.parse(block![1]!) as { Statement: { Effect: string; Action: string[]; Resource: string[] }[] };
    const buckets = ['arn:aws:s3:::$S3_BUCKET_PRIVATE', 'arn:aws:s3:::$S3_BUCKET_MEDIA'];
    for (const action of ['s3:GetBucketVersioning', 's3:GetBucketObjectLockConfiguration', 's3:ListBucket']) {
      for (const bucket of buckets) {
        expect(policy.Statement.some((s) => s.Effect === 'Allow' && s.Action.includes(action) && s.Resource.includes(bucket)), `${action} on ${bucket}`).toBe(true);
      }
    }
    // Nothing that changes a bucket's settings or reads object versions.
    const all = policy.Statement.flatMap((s) => s.Action);
    expect(all.filter((a) => /^s3:(Put|Delete)Bucket|Version|Retention|LegalHold|^s3:\*$/.test(a) && !a.startsWith("s3:GetBucket"))).toEqual([]);
  });
});
