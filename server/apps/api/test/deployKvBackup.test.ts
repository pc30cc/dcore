import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKeys, kvCopyOf } from '@app/shared/server';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEPLOY, composeEnv } from './deploySupport.js';

/**
 * kv-core's off-site copy (deploy/valkey/kv-backup.sh, kv-backup in the kv-core image): a snapshot of a real
 * redis-server of the test's own (valkey-cli is redis-cli under that name), encrypted with the real gpg, uploaded to a
 * node fake of the S3 calls (each request's AWS Signature V4 checked as S3 does) and pruned at 7 days by the off-site
 * prune's rules. Each run leaves its outcome in the hash <prefix>ops:kvbackup.
 */

const KV_BACKUP = join(DEPLOY, 'valkey/kv-backup.sh');
const KEY_ID = 'AKIDTESTKVCOPY01';
const SECRET = 'kv-copy-secret-not-real-0123456789abcdef';
const REGION = 'eu-test-1';
const DAY = 86_400_000;

const has = (command: string) => spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim();
const REDIS_SERVER = has('valkey-server') || has('redis-server');
const REDIS_CLI = has('valkey-cli') || has('redis-cli');
const READY = REDIS_SERVER !== '' && REDIS_CLI !== '' && has('gpg') !== '' && has('curl') !== '' && has('gpgconf') !== '';

interface Seen {
  method: string;
  path: string;
  query: string;
  /** The region of the request's signature scope. */
  region: string;
  signed: boolean;
  leaked: boolean;
  body: Buffer;
}

const awsEncode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();

/** A request's header-based SigV4, as S3 checks it, for KEY_ID / SECRET in REGION. */
function signatureValid(req: IncomingMessage): boolean {
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([a-z0-9;-]+), ?Signature=([0-9a-f]{64})$/.exec(req.headers['authorization'] ?? '');
  if (!match) return false;
  const [, keyId, date, region, signedHeaders, signature] = match as unknown as [string, string, string, string, string, string];
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  const payload = String(req.headers['x-amz-content-sha256'] ?? '');
  if (keyId !== KEY_ID || region !== REGION || !amzDate.startsWith(date) || payload === '') return false;
  const raw = req.url ?? '/';
  const at = raw.indexOf('?');
  const query = at < 0 ? '' : raw.slice(at + 1);
  const canonicalQuery = query === ''
    ? ''
    : query
        .split('&')
        .map((part) => {
          const eq = part.indexOf('=');
          return [awsEncode(decodeURIComponent(eq < 0 ? part : part.slice(0, eq))), awsEncode(eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1)))] as const;
        })
        .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
        .map(([name, value]) => `${name}=${value}`)
        .join('&');
  const names = signedHeaders.split(';');
  if (!names.includes('host') || !names.includes('x-amz-date')) return false;
  const headers = names.map((name) => `${name}:${String(req.headers[name] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = [req.method, at < 0 ? raw : raw.slice(0, at), canonicalQuery, headers, signedHeaders, payload].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, `${date}/${region}/s3/aws4_request`, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${SECRET}`, date), region), 's3'), 'aws4_request');
  return hmac(key, toSign).toString('hex') === signature;
}

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
const errorXml = (code: string) => xml(`<Error><Code>${code}</Code><Message>fake</Message></Error>`);

describe.skipIf(!READY)('kv-backup (a real redis-server, a fake S3)', () => {
  let work: string;
  let bin: string;
  let home: string;
  let temp: string;
  let s3: Server;
  let s3Port: number;
  let kv: ChildProcess;
  let kvPort: number;
  let redis: Redis;
  let seen: Seen[];
  let objects: Map<string, { modified: Date; body: Buffer }>;
  let versioning: string;
  let failPut: boolean;
  let runs = 0;
  /** Made here, for this instance and these copies only. */
  const kvPassword = randomBytes(18).toString('hex');
  const passphrase = randomBytes(18).toString('base64url');
  const PREFIX = 'kvt:';
  const RECORD = createKeys(PREFIX).opsKvBackup();

  const handle = (req: IncomingMessage, body: Buffer): { status: number; body: string } => {
    const raw = req.url ?? '/';
    const at = raw.indexOf('?');
    const path = at < 0 ? raw : raw.slice(0, at);
    const params = new URLSearchParams(at < 0 ? '' : raw.slice(at + 1));
    const leaked = [raw, ...Object.values(req.headers).map(String), body.toString('latin1')].some((text) => text.includes(SECRET) || text.includes(passphrase));
    const signed = signatureValid(req);
    const region = /Credential=[^/]+\/\d{8}\/([^/]+)\//.exec(req.headers['authorization'] ?? '')?.[1] ?? '';
    seen.push({ method: req.method ?? '', path, query: at < 0 ? '' : raw.slice(at + 1), region, signed, leaked, body });
    if (!signed) return { status: 403, body: errorXml('SignatureDoesNotMatch') };
    const [, bucket, ...rest] = path.split('/');
    if (bucket !== 'bucket') return { status: 404, body: errorXml('NoSuchBucket') };
    const key = rest.map(decodeURIComponent).join('/');
    if (key === '' && req.method === 'GET' && params.has('versioning')) {
      return { status: 200, body: xml(`<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${versioning === '' ? '' : `<Status>${versioning}</Status>`}</VersioningConfiguration>`) };
    }
    if (key === '' && req.method === 'GET' && params.has('object-lock')) return { status: 404, body: errorXml('ObjectLockConfigurationNotFoundError') };
    if (key === '' && req.method === 'GET' && params.get('list-type') === '2') {
      const prefix = params.get('prefix') ?? '';
      const contents = [...objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((k) => `<Contents><Key>${k}</Key><LastModified>${objects.get(k)!.modified.toISOString()}</LastModified><Size>1</Size></Contents>`)
        .join('');
      return { status: 200, body: xml(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>bucket</Name><Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`) };
    }
    if (key !== '' && req.method === 'DELETE') {
      objects.delete(key);
      return { status: 204, body: '' };
    }
    if (key !== '' && req.method === 'PUT') {
      if (failPut) return { status: 500, body: errorXml('InternalError') };
      objects.set(key, { modified: new Date(), body });
      return { status: 200, body: '' };
    }
    return { status: 400, body: errorXml('InvalidRequest') };
  };

  const freePort = () =>
    new Promise<number>((resolve, reject) => {
      const probe = createNetServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'kv-backup-'));
    bin = join(work, 'bin');
    home = join(work, 'home');
    temp = join(work, 'tmp');
    mkdirSync(bin);
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(temp);
    mkdirSync(join(work, 'kv'));
    // The image's client is valkey-cli; redis-cli takes the same arguments.
    symlinkSync(REDIS_CLI, join(bin, 'valkey-cli'));
    s3 = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const answer = handle(req, Buffer.concat(chunks));
        res.writeHead(answer.status, { 'content-type': 'application/xml' });
        res.end(answer.body);
      });
    });
    await new Promise<void>((resolve) => s3.listen(0, '127.0.0.1', resolve));
    s3Port = (s3.address() as AddressInfo).port;
    kvPort = await freePort();
    // The password through the configuration on stdin, not the command line.
    kv = spawn(REDIS_SERVER, ['-'], { stdio: ['pipe', 'ignore', 'ignore'] });
    kv.stdin!.end(`port ${kvPort}\nbind 127.0.0.1\ndir ${join(work, 'kv')}\nsave ""\nappendonly no\nrequirepass ${kvPassword}\n`);
    for (let i = 0; ; i++) {
      const ping = spawnSync(REDIS_CLI, ['-h', '127.0.0.1', '-p', String(kvPort), 'ping'], { encoding: 'utf8', env: { REDISCLI_AUTH: kvPassword } });
      if (ping.stdout.trim() === 'PONG') break;
      expect(i, 'the test instance did not start').toBeLessThan(100);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    redis = new Redis({ host: '127.0.0.1', port: kvPort, password: kvPassword, maxRetriesPerRequest: 1 });
  }, 30_000);

  afterAll(async () => {
    redis?.disconnect();
    kv?.kill('SIGTERM');
    if (s3) await new Promise<void>((resolve) => s3.close(() => resolve()));
    if (home) spawnSync('gpgconf', ['--homedir', join(home, '.gnupg'), '--kill', 'gpg-agent']);
    if (work) rmSync(work, { recursive: true, force: true });
  });

  beforeEach(async () => {
    seen = [];
    versioning = '';
    failPut = false;
    objects = new Map();
    await redis.del(RECORD);
  });

  /** kv-core's keep file plus the test's switches: the S3 fake is http, the instance on its own port, its own temp folder. */
  const keepDir = (): string => {
    const dir = join(work, `keep-${++runs}`);
    mkdirSync(dir);
    const names = readFileSync(join(DEPLOY, 'env/kv-core.keep'), 'utf8');
    writeFileSync(join(dir, 'service.keep'), `${names}\nBACKUP_ALLOW_HTTP\nKV_PORT\nTMPDIR\nENV_SCRUB_DIR\n`);
    writeFileSync(join(dir, 'image.keep'), '');
    return dir;
  };

  interface Run {
    status: number | null;
    stdout: string;
    stderr: string;
  }

  /** Starts a run (its own process group); `done` is its end. */
  const launch = (env: Record<string, string | undefined> = {}): { child: ChildProcess; done: Promise<Run> } => {
    const merged: Record<string, string> = {
      PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      HOME: home,
      TMPDIR: temp,
      ENV_SCRUB_DIR: keepDir(),
      KV_PORT: String(kvPort),
      KV_PASSWORD: kvPassword,
      KV_ROLE: 'core',
      REDIS_KEY_PREFIX: PREFIX,
      BACKUP_PASSPHRASE: passphrase,
      BACKUP_ALLOW_HTTP: '1',
      KV_BACKUP_S3_URL: `http://127.0.0.1:${s3Port}/bucket/kv-core`,
      // pg-backup's keys, which kv-backup falls back to; pg-backup's URL, which it never uses.
      BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
      BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
      BACKUP_S3_REGION: REGION,
      BACKUP_S3_URL: `http://127.0.0.1:${s3Port}/bucket/database`,
      // Dropped by the scrub.
      DATA_KEYS: '{"1":"data-key-not-real"}',
    };
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete merged[name];
      else merged[name] = value;
    }
    const child = spawn('bash', [KV_BACKUP], { env: merged, detached: true });
    const done = new Promise<Run>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    return { child, done };
  };
  const backup = (env: Record<string, string | undefined> = {}): Promise<Run> => launch(env).done;

  /** What every run leaves: nothing in its temporary folder, no secret sent or printed, every request signed. */
  const clean = (run: Run) => {
    expect(readdirSync(temp)).toEqual([]);
    expect(seen.every((s) => s.signed && !s.leaked)).toBe(true);
    for (const text of [SECRET, passphrase, kvPassword]) expect(run.stdout + run.stderr).not.toContain(text);
  };
  const record = async () => ({ fields: await redis.hgetall(RECORD), ttl: await redis.ttl(RECORD) });

  it('snapshots the instance, encrypts it and uploads kv_core-<stamp>.dump.gpg; nothing kept here; records done, when and the size', async () => {
    const marker = `probe:${randomBytes(6).toString('hex')}`;
    await redis.set(marker, 'kept in the copy');
    const before = Date.now();
    const run = await backup();
    expect(run.status, run.stderr).toBe(0);
    clean(run);
    const puts = seen.filter((s) => s.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]!.path).toMatch(/^\/bucket\/kv-core\/kv_core-\d{8}T\d{6}Z\.dump\.gpg$/);
    // No key pair of its own: pg-backup's, with pg-backup's region, for every request.
    expect(new Set(seen.map((s) => s.region))).toEqual(new Set([REGION]));
    const name = puts[0]!.path.slice('/bucket/kv-core/'.length);
    expect(run.stdout).toContain(`kv-backup: uploaded ${name}`);
    // pg-backup's own place is never touched.
    expect(seen.every((s) => !s.path.startsWith('/bucket/database') && !s.query.includes('prefix=database'))).toBe(true);
    // Encrypted: no RDB magic, no key name in the bytes; the passphrase opens it into the instance's snapshot.
    const body = objects.get(`kv-core/${name}`)!.body;
    expect(body.subarray(0, 5).toString('latin1')).not.toBe('REDIS');
    expect(body.includes(Buffer.from(marker))).toBe(false);
    const sealed = join(work, 'sealed.gpg');
    const pass = join(work, 'pass');
    writeFileSync(sealed, body);
    writeFileSync(pass, passphrase, { mode: 0o600 });
    const opened = spawnSync('gpg', ['--batch', '--quiet', '--no-tty', '--pinentry-mode', 'loopback', '--no-symkey-cache', '--passphrase-file', pass, '--decrypt', sealed], { env: { PATH: process.env['PATH'] ?? '', HOME: home } });
    rmSync(pass);
    rmSync(sealed);
    expect(opened.status, opened.stderr.toString()).toBe(0);
    expect(opened.stdout.subarray(0, 5).toString('latin1')).toBe('REDIS');
    expect(opened.stdout.includes(Buffer.from(marker))).toBe(true);
    // The record: no TTL, the size of what was uploaded; read the way the API and the alerts read it.
    const { fields, ttl } = await record();
    expect(ttl).toBe(-1);
    expect(Object.keys(fields).sort()).toEqual(['at', 'outcome', 'size']);
    expect(fields['outcome']).toBe('done');
    expect(Number(fields['size'])).toBe(body.length);
    expect(Number(fields['at'])).toBeGreaterThanOrEqual(before);
    expect(Number(fields['at'])).toBeLessThanOrEqual(Date.now());
    expect(kvCopyOf(fields)).toEqual({ outcome: 'done', atMs: Number(fields['at']), sizeBytes: body.length });
    await redis.del(marker);
  }, 60_000);

  it('removes its own copies older than 7 days after the upload, never another shape, another prefix or the new one', async () => {
    const old = new Date(Date.now() - 8 * DAY);
    const recent = new Date(Date.now() - 6 * DAY);
    for (const [key, modified] of [
      ['kv-core/kv_core-20261101T034100Z.dump.gpg', old],
      ['kv-core/kv_core-20261209T034100Z.dump.gpg', recent],
      ['kv-core/app-20261101T031700Z.dump.gpg', old],
      ['kv-core/kv_core-notes.txt', old],
      ['database/kv_core-20261101T034100Z.dump.gpg', old],
    ] as const) {
      objects.set(key, { modified, body: Buffer.from('x') });
    }
    const run = await backup();
    expect(run.status, run.stderr).toBe(0);
    clean(run);
    expect(seen.filter((s) => s.method === 'DELETE').map((s) => s.path)).toEqual(['/bucket/kv-core/kv_core-20261101T034100Z.dump.gpg']);
    expect(run.stdout).toContain('kv-backup: off-site: removed 1 copies older than 7 days');
    expect([...objects.keys()].filter((key) => key.startsWith('kv-core/kv_core-2026120') || key.startsWith('kv-core/kv_core-2026110'))).toEqual(['kv-core/kv_core-20261209T034100Z.dump.gpg']);
    expect((await record()).fields['outcome']).toBe('done');
  }, 60_000);

  it('its own key pair, whole, wins over pg-backup\'s, with its own region (us-east-1 when it names none, never pg-backup\'s)', async () => {
    // The fake bucket, as S3, answers only requests signed for its own region (REGION).
    const others = { BACKUP_S3_ACCESS_KEY_ID: 'AKIDOTHERNOTUSED', BACKUP_S3_SECRET_ACCESS_KEY: 'other-secret-not-used-0123456789', BACKUP_S3_REGION: 'other-1' };
    const run = await backup({ KV_BACKUP_S3_ACCESS_KEY_ID: KEY_ID, KV_BACKUP_S3_SECRET_ACCESS_KEY: SECRET, KV_BACKUP_S3_REGION: REGION, ...others });
    expect(run.status, run.stderr).toBe(0);
    clean(run);
    expect(seen.filter((s) => s.method === 'PUT')).toHaveLength(1);
    expect(new Set(seen.map((s) => s.region))).toEqual(new Set([REGION]));
    // Its own pair without its own region: us-east-1, not pg-backup's region (here the bucket's), so the bucket refuses it.
    seen = [];
    const plain = await backup({ KV_BACKUP_S3_ACCESS_KEY_ID: KEY_ID, KV_BACKUP_S3_SECRET_ACCESS_KEY: SECRET, BACKUP_S3_REGION: REGION });
    expect(plain.status).not.toBe(0);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen.map((s) => s.region))).toEqual(new Set(['us-east-1']));
    expect(readdirSync(temp)).toEqual([]);
    expect((await record()).fields['outcome']).toBe('upload_failed');
  }, 60_000);

  it('half of its own pair, or its own region without its keys: refused as off-site settings (64), before any snapshot', async () => {
    const fullSyncs = async () => Number(/^sync_full:(\d+)/m.exec(await redis.info('stats'))?.[1] ?? NaN);
    const before = await fullSyncs();
    const message =
      'kv-backup: KV_BACKUP_S3_ACCESS_KEY_ID, KV_BACKUP_S3_SECRET_ACCESS_KEY and KV_BACKUP_S3_REGION are its own key pair: set both keys, or none of the three to use BACKUP_S3_*\n' +
      'kv-backup: nothing written: the off-site settings above cannot be used\n';
    for (const half of [{ KV_BACKUP_S3_ACCESS_KEY_ID: KEY_ID }, { KV_BACKUP_S3_SECRET_ACCESS_KEY: SECRET }, { KV_BACKUP_S3_REGION: REGION }]) {
      await redis.del(RECORD);
      const run = await backup(half);
      expect(run.status, Object.keys(half)[0]).toBe(64);
      expect(run.stdout).toBe('');
      expect(run.stderr).toBe(message);
      expect(seen).toEqual([]);
      clean(run);
      expect((await record()).fields).toEqual({ outcome: 'offsite_settings', at: expect.any(String) as string });
    }
    // No snapshot was taken (valkey-cli --rdb is a full sync).
    expect(await fullSyncs()).toBe(before);
  }, 60_000);

  it.skipIf(has('flock') === '')(
    'one run at a time: a second one exits 75 and records nothing; a stopped run\'s kv-backup.XXXXXX folder goes with the next run; gpg sees no secret in its environment',
    async () => {
      // gpg stands still: it notes its environment and the temporary folder, then becomes a sleep.
      const shim = join(work, 'shim-hold');
      mkdirSync(shim, { recursive: true });
      writeFileSync(join(shim, 'gpg'), `#!/bin/sh\nenv > '${shim}/gpg.env'\nls -1 '${temp}' > '${shim}/tmp.ls.part' && mv '${shim}/tmp.ls.part' '${shim}/tmp.ls'\nexec sleep 300\n`, { mode: 0o755 });
      const first = launch({ PATH: `${shim}:${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}` });
      try {
        for (let i = 0; i < 200 && !existsSync(join(shim, 'tmp.ls')); i++) await new Promise((resolve) => setTimeout(resolve, 100));
        const folders = readFileSync(join(shim, 'tmp.ls'), 'utf8').trim().split('\n');
        expect(folders).toHaveLength(1);
        expect(folders[0]).toMatch(/^kv-backup\.[A-Za-z0-9]{6}$/);
        const env = readFileSync(join(shim, 'gpg.env'), 'utf8');
        expect(env).not.toMatch(/^(BACKUP_PASSPHRASE|BACKUP_S3_\w+|KV_BACKUP_S3_\w+)=/m);
        for (const text of [SECRET, passphrase]) expect(env).not.toContain(text);
        const second = await backup();
        expect(second).toEqual({ status: 75, stdout: '', stderr: 'kv-backup: another copy is running\n' });
        expect((await record()).fields).toEqual({});
        expect(readdirSync(temp)).toEqual(folders);
      } finally {
        // Stopped hard, as a killed container exec: no record, its folder left behind.
        process.kill(-first.child.pid!, 'SIGKILL');
        await first.done;
      }
      expect(readdirSync(temp)).toHaveLength(1);
      expect((await record()).fields).toEqual({});
      // Of the same pattern only: another name and a link stay.
      const outside = join(work, 'outside');
      mkdirSync(join(temp, 'kv-backup.keep'));
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, 'file'), 'x');
      symlinkSync(outside, join(temp, 'kv-backup.link01'));
      seen = [];
      const next = await backup();
      expect(next.status, next.stderr).toBe(0);
      expect(readdirSync(temp).sort()).toEqual(['kv-backup.keep', 'kv-backup.link01']);
      expect(readdirSync(outside)).toEqual(['file']);
      rmSync(join(temp, 'kv-backup.keep'), { recursive: true });
      rmSync(join(temp, 'kv-backup.link01'));
      clean(next);
      expect((await record()).fields['outcome']).toBe('done');
    },
    60_000,
  );

  it('not set up (no KV_BACKUP_S3_URL): writes and sends nothing, says so and records not_set_up', async () => {
    const run = await backup({ KV_BACKUP_S3_URL: '' });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('kv-backup: KV_BACKUP_S3_URL is not set: nothing written or uploaded\n');
    expect(run.stderr).toBe('');
    expect(seen).toEqual([]);
    clean(run);
    const { fields, ttl } = await record();
    expect(ttl).toBe(-1);
    expect(Object.keys(fields).sort()).toEqual(['at', 'outcome']);
    expect(kvCopyOf(fields)).toMatchObject({ outcome: 'not_set_up', sizeBytes: null });
  }, 30_000);

  it('a failed upload: upload_failed, its size, nothing kept here', async () => {
    failPut = true;
    const run = await backup();
    expect(run.status).not.toBe(0);
    clean(run);
    expect(seen.filter((s) => s.method === 'DELETE')).toEqual([]);
    const { fields } = await record();
    expect(fields['outcome']).toBe('upload_failed');
    expect(Number(fields['size'])).toBeGreaterThan(0);
  }, 60_000);

  it('a bucket that keeps versions: uploaded, nothing pruned, offsite_kept with the prune\'s 75', async () => {
    versioning = 'Enabled';
    objects.set('kv-core/kv_core-20261101T034100Z.dump.gpg', { modified: new Date(Date.now() - 8 * DAY), body: Buffer.from('x') });
    const kept = await backup();
    expect(kept.status).toBe(75);
    expect(kept.stderr).toContain('kv-backup: off-site bucket keeps versions or locks objects');
    expect(kept.stderr).not.toContain('pg-backup');
    expect(seen.filter((s) => s.method === 'PUT')).toHaveLength(1);
    expect(seen.filter((s) => s.method === 'DELETE')).toEqual([]);
    clean(kept);
    expect((await record()).fields).toMatchObject({ outcome: 'offsite_kept', size: expect.stringMatching(/^[1-9][0-9]*$/) as string });
  }, 60_000);

  it('off-site settings the prune refuses: nothing written or sent, offsite_settings; a short passphrase: not_written', async () => {
    // An http:// URL without the tests' switch, as on a stack.
    const refused = await backup({ BACKUP_ALLOW_HTTP: undefined });
    expect(refused.status).toBe(64);
    expect(refused.stderr).toBe('kv-backup: KV_BACKUP_S3_URL must be an https:// URL\nkv-backup: nothing written: the off-site settings above cannot be used\n');
    expect(seen).toEqual([]);
    clean(refused);
    expect((await record()).fields).toEqual({ outcome: 'offsite_settings', at: expect.any(String) as string });
    const short = await backup({ BACKUP_PASSPHRASE: 'short' });
    expect(short.status).toBe(64);
    expect(short.stderr).toBe('kv-backup: BACKUP_PASSPHRASE must be set (at least 20 characters)\n');
    expect(seen).toEqual([]);
    expect((await record()).fields).toEqual({ outcome: 'not_written', at: expect.any(String) as string });
  }, 60_000);

  it('an instance it cannot reach: not recorded, its own failure kept', async () => {
    const run = await backup({ KV_PASSWORD: 'wrong-password-not-real-0' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('kv-backup: the snapshot failed');
    expect(run.stderr.trimEnd().split('\n').at(-1)).toBe('kv-backup: run not recorded');
    expect(seen.filter((s) => s.method === 'PUT')).toEqual([]);
    clean(run);
    expect((await record()).fields).toEqual({});
  }, 60_000);
});

describe('kv-backup in the stack', () => {
  it('kv-core\'s server starts without the off-site copy\'s settings; kv-backup, through docker exec and the scrub, still gets them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kv-start-'));
    try {
      writeFileSync(join(dir, 'valkey-server'), `#!/bin/sh\nenv > '${dir}/server.env'\n`, { mode: 0o755 });
      const run = spawnSync('sh', [join(DEPLOY, 'valkey/start.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
          KV_ROLE: 'core',
          KV_PASSWORD: randomBytes(12).toString('hex'),
          KV_CONFIG_DIR: join(DEPLOY, 'valkey'),
          KV_CONFIG_OUT: join(dir, 'valkey.conf'),
          REDIS_KEY_PREFIX: 'app:',
          BACKUP_PASSPHRASE: randomBytes(18).toString('base64url'),
          BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
          BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
          BACKUP_S3_REGION: REGION,
          KV_BACKUP_S3_URL: 'https://storage.invalid/bucket/kv-core',
          KV_BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
          KV_BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
          KV_BACKUP_S3_REGION: REGION,
        },
      });
      expect(run.status, run.stderr).toBe(0);
      const env = readFileSync(join(dir, 'server.env'), 'utf8');
      expect(env).not.toMatch(/^(BACKUP_PASSPHRASE|BACKUP_S3_\w+|KV_BACKUP_S3_\w+)=/m);
      expect(env).not.toContain(SECRET);
      expect(env).toMatch(/^KV_ROLE=core$/m);
      expect(env).toMatch(/^REDIS_KEY_PREFIX=app:$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // docker exec hands kv-backup the container's configured environment; its scrub keeps these names.
    const keep = readFileSync(join(DEPLOY, 'env/kv-core.keep'), 'utf8').split('\n');
    expect(keep).toEqual(
      expect.arrayContaining([
        'BACKUP_PASSPHRASE',
        'BACKUP_S3_ACCESS_KEY_ID',
        'BACKUP_S3_SECRET_ACCESS_KEY',
        'BACKUP_S3_REGION',
        'KV_BACKUP_S3_URL',
        'KV_BACKUP_S3_ACCESS_KEY_ID',
        'KV_BACKUP_S3_SECRET_ACCESS_KEY',
        'KV_BACKUP_S3_REGION',
      ]),
    );
  });

  it('gives up an upload that stalls (under 1 KiB/s for 2 minutes) or runs past an hour', () => {
    expect(readFileSync(KV_BACKUP, 'utf8')).toContain('--connect-timeout 20 --speed-limit 1024 --speed-time 120 --max-time 3600 \\\n');
  });

  const stages = readFileSync(join(DEPLOY, 'docker/valkey.Dockerfile'), 'utf8').replace(/\\\n/g, ' ').split(/^FROM /m);
  const stage = (name: string) => stages.find((text) => new RegExp(`^base AS ${name}\\s`).test(text)) ?? '';

  it('only the kv-core target ships kv-backup, its prune and the tools they use', () => {
    expect(stage('kv-core')).toContain('COPY --chmod=0755 deploy/valkey/kv-backup.sh /usr/local/bin/kv-backup');
    expect(stage('kv-core')).toContain('COPY --chmod=0755 deploy/postgres/backup-prune.sh /usr/local/bin/kv-backup-prune');
    expect(stage('kv-core')).toMatch(/^RUN apk add --no-cache bash curl gnupg$/m);
    for (const other of ['kv-cache', 'kv-rt']) {
      expect(stage(other), other).not.toBe('');
      expect(stage(other), other).not.toMatch(/kv-backup|gnupg|curl/);
    }
    const ignore = readFileSync(join(DEPLOY, 'docker/valkey.Dockerfile.dockerignore'), 'utf8').split('\n');
    expect(ignore).toEqual(expect.arrayContaining(['!deploy/valkey', '!deploy/postgres/backup-prune.sh']));
  });

  it('kv-core gets the passphrase, its own off-site settings with pg-backup\'s keys as fallback, never pg-backup\'s URL', () => {
    const env = composeEnv('kv-core');
    expect(env['BACKUP_PASSPHRASE']).toBe('${SERVICE_PASSWORD_64_BACKUP}');
    expect(composeEnv('postgres')['BACKUP_PASSPHRASE']).toBe(env['BACKUP_PASSPHRASE']);
    expect(env['KV_BACKUP_S3_URL']).toBe('${KV_BACKUP_S3_URL:-}');
    expect(env['BACKUP_S3_ACCESS_KEY_ID']).toBe(composeEnv('postgres')['BACKUP_S3_ACCESS_KEY_ID']);
    expect(env['BACKUP_S3_SECRET_ACCESS_KEY']).toBe(composeEnv('postgres')['BACKUP_S3_SECRET_ACCESS_KEY']);
    expect(env).not.toHaveProperty('BACKUP_S3_URL');
    expect(env['REDIS_KEY_PREFIX']).toBe(composeEnv('api')['REDIS_KEY_PREFIX']);
    for (const other of ['kv-cache', 'kv-rt']) expect(Object.keys(composeEnv(other)).filter((name) => name.includes('BACKUP')), other).toEqual([]);
  });
});
