import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type Pool } from '@app/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEPLOY, composeEnv, composeServices } from './deploySupport.js';

/**
 * The off-site copies of the database backups are pruned at the age the local
 * ones are (deploy/postgres/backup-prune.sh, run by pg-backup after a
 * successful upload): the admin panel tells an owner who abandons a store that
 * its copies are unreadable once the backups older than BACKUP_KEEP_DAYS are
 * gone. A bucket that keeps versions or locks objects would keep each deleted
 * copy, so nothing is deleted there and the run fails with 75.
 *
 * The bucket is a node fake of the S3 calls the script makes (ListObjectsV2,
 * versioning, object lock, DELETE, PUT) that checks every request's AWS
 * Signature V4 as S3 does.
 *
 * Each pg-backup run leaves one backup_runs row (migration 0061) through one
 * psql statement in its EXIT trap. A psql stand-in keeps what each call was
 * given; on the TEST_DATABASE_URL server it hands the statement to the real
 * psql, against a database holding the migration's table.
 */

const PRUNE = join(DEPLOY, 'postgres/backup-prune.sh');
const MIGRATIONS = fileURLToPath(new URL('../../../packages/db/migrations', import.meta.url));
const TEST_DATABASE_URL = process.env['TEST_DATABASE_URL'];
const BACKUP = join(DEPLOY, 'postgres/backup.sh');
const KEY_ID = 'AKIDTESTPRUNE01';
const SECRET = 'prune-secret-not-real-0123456789abcdef';
const REGION = 'us-east-1';
const DAY = 86_400_000;

interface Seen {
  method: string;
  path: string;
  query: string;
  signed: boolean;
  /** The secret appeared somewhere in the request line, a header or the body. */
  leaked: boolean;
}

/** An S3 error, a Status / ObjectLockEnabled value, or a raw 200 body (a store that ignores the subresource). */
type BucketAnswer = { status: number; code: string } | { raw: string } | string;

interface FakeState {
  objects: Map<string, Date>;
  versioning: BucketAnswer;
  objectLock: BucketAnswer;
  pageSize: number;
  failListPage?: number;
  failDelete?: string;
  failPut?: boolean;
  /** A virtual-hosted endpoint: the bucket is in the host name, so the whole path is an object key. */
  virtualHost?: boolean;
}

let server: Server;
let port: number;
let state: FakeState;
let seen: Seen[];
let work: string;

/** S3's URI encoding of one query name or value (RFC 3986 unreserved kept, uppercase hex). */
function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** Checks a request's Authorization header the way S3 does (header-based SigV4). */
function signatureValid(req: IncomingMessage): boolean {
  const auth = req.headers['authorization'] ?? '';
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([a-z0-9;-]+), ?Signature=([0-9a-f]{64})$/.exec(auth);
  if (!match) return false;
  const [, keyId, date, region, signedHeaders, signature] = match as unknown as [string, string, string, string, string, string];
  if (keyId !== KEY_ID || region !== REGION) return false;
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  const payload = String(req.headers['x-amz-content-sha256'] ?? '');
  if (!amzDate.startsWith(date) || payload === '') return false;
  const raw = req.url ?? '/';
  const at = raw.indexOf('?');
  const path = at < 0 ? raw : raw.slice(0, at);
  const query = at < 0 ? '' : raw.slice(at + 1);
  const canonicalQuery = query === ''
    ? ''
    : query
        .split('&')
        .map((part) => {
          const eq = part.indexOf('=');
          const name = decodeURIComponent(eq < 0 ? part : part.slice(0, eq));
          const value = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1));
          return [awsEncode(name), awsEncode(value)] as const;
        })
        .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
        .map(([name, value]) => `${name}=${value}`)
        .join('&');
  const names = signedHeaders.split(';');
  if (!names.includes('host') || !names.includes('x-amz-date')) return false;
  const headers = names.map((name) => `${name}:${String(req.headers[name] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = [req.method, path, canonicalQuery, headers, signedHeaders, payload].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, `${date}/${region}/s3/aws4_request`, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${SECRET}`, date), region), 's3'), 'aws4_request');
  return hmac(key, toSign).toString('hex') === signature;
}

function xml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

function errorXml(code: string): string {
  return xml(`<Error><Code>${code}</Code><Message>fake</Message></Error>`);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A continuation token with characters that need escaping in XML and encoding in a query. */
function tokenFor(index: number): string {
  return `t+${index}/x=y&z`;
}

function handle(req: IncomingMessage, body: Buffer): { status: number; body: string } {
  const raw = req.url ?? '/';
  const at = raw.indexOf('?');
  const path = at < 0 ? raw : raw.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : raw.slice(at + 1));
  const leaked = [raw, ...Object.values(req.headers).map(String), body.toString('utf8')].some((text) => text.includes(SECRET));
  const signed = signatureValid(req);
  seen.push({ method: req.method ?? '', path, query: at < 0 ? '' : raw.slice(at + 1), signed, leaked });
  if (!signed) return { status: 403, body: errorXml('SignatureDoesNotMatch') };
  if (state.virtualHost) {
    // As S3 reads https://<bucket>.<endpoint>/<path>: any query on a non-empty path is an object request.
    const objectKey = decodeURIComponent(path.slice(1));
    if (objectKey === '') return { status: 400, body: errorXml('InvalidRequest') };
    if (req.method === 'PUT') {
      state.objects.set(objectKey, new Date());
      return { status: 200, body: '' };
    }
    if (req.method === 'GET') return state.objects.has(objectKey) ? { status: 200, body: 'object bytes' } : { status: 404, body: errorXml('NoSuchKey') };
    return { status: 400, body: errorXml('InvalidRequest') };
  }
  const [, bucket, ...rest] = path.split('/');
  if (bucket !== 'bucket') return { status: 404, body: errorXml('NoSuchBucket') };
  const key = rest.join('/');
  if (key === '' && req.method === 'GET' && params.has('versioning')) {
    if (typeof state.versioning !== 'string' && 'raw' in state.versioning) return { status: 200, body: state.versioning.raw };
    if (typeof state.versioning !== 'string') return { status: state.versioning.status, body: errorXml(state.versioning.code) };
    const status = state.versioning === '' ? '' : `<Status>${state.versioning}</Status>`;
    return { status: 200, body: xml(`<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${status}</VersioningConfiguration>`) };
  }
  if (key === '' && req.method === 'GET' && params.has('object-lock')) {
    if (typeof state.objectLock !== 'string' && 'raw' in state.objectLock) return { status: 200, body: state.objectLock.raw };
    if (typeof state.objectLock !== 'string') return { status: state.objectLock.status, body: errorXml(state.objectLock.code) };
    return { status: 200, body: xml(`<ObjectLockConfiguration><ObjectLockEnabled>${state.objectLock}</ObjectLockEnabled></ObjectLockConfiguration>`) };
  }
  if (key === '' && req.method === 'GET' && params.get('list-type') === '2') {
    const prefix = params.get('prefix') ?? '';
    const token = params.get('continuation-token');
    const keys = [...state.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    let start = 0;
    if (token !== null) {
      start = Number(/^t\+(\d+)\/x=y&z$/.exec(token)?.[1] ?? NaN);
      if (!Number.isInteger(start)) return { status: 400, body: errorXml('InvalidArgument') };
    }
    const page = Math.floor(start / state.pageSize) + 1;
    if (state.failListPage === page) return { status: 500, body: errorXml('InternalError') };
    const slice = keys.slice(start, start + state.pageSize);
    const truncated = start + state.pageSize < keys.length;
    const contents = slice
      .map((k) => `<Contents><Key>${escapeXml(k)}</Key><LastModified>${state.objects.get(k)!.toISOString()}</LastModified><ETag>&quot;x&quot;</ETag><Size>1</Size><StorageClass>STANDARD</StorageClass></Contents>`)
      .join('');
    const next = truncated ? `<NextContinuationToken>${escapeXml(tokenFor(start + state.pageSize))}</NextContinuationToken>` : '';
    return {
      status: 200,
      body: xml(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>bucket</Name><Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${slice.length}</KeyCount><MaxKeys>${state.pageSize}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${contents}${next}</ListBucketResult>`),
    };
  }
  if (key !== '' && req.method === 'DELETE') {
    if (state.failDelete === key) return { status: 500, body: errorXml('InternalError') };
    state.objects.delete(key);
    return { status: 204, body: '' };
  }
  if (key !== '' && req.method === 'PUT') {
    if (state.failPut) return { status: 500, body: errorXml('InternalError') };
    state.objects.set(key, new Date());
    return { status: 200, body: '' };
  }
  return { status: 400, body: errorXml('InvalidRequest') };
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'backup-prune-'));
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const answer = handle(req, Buffer.concat(chunks));
      res.writeHead(answer.status, { 'content-type': 'application/xml' });
      res.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(work, { recursive: true, force: true });
});

const NOW = Date.now();
const OLD = 'backups/app-20261001T031700Z.dump.gpg';
const FRESH = 'backups/app-20261128T031700Z.dump.gpg';
const UPLOADED = 'app-20261202T031700Z.dump.gpg';

beforeEach(() => {
  seen = [];
  state = {
    versioning: '',
    objectLock: { status: 404, code: 'ObjectLockConfigurationNotFoundError' },
    pageSize: 2,
    objects: new Map([
      [OLD, new Date(NOW - 40 * DAY)],
      [FRESH, new Date(NOW - 2 * DAY)],
      // The object just uploaded is never removed, even when it looks old.
      [`backups/${UPLOADED}`, new Date(NOW - 30 * DAY)],
      // Keys of another shape under the listed prefix.
      ['backups/app-notes.txt', new Date(NOW - 40 * DAY)],
      ['backups/app-20261001T031700Z.dump', new Date(NOW - 40 * DAY)],
      ['backups/app-x/app-20261001T031700Z.dump.gpg', new Date(NOW - 40 * DAY)],
      // Outside the listed prefix.
      ['backups/other-20261001T031700Z.dump.gpg', new Date(NOW - 40 * DAY)],
      ['elsewhere/app-20261001T031700Z.dump.gpg', new Date(NOW - 40 * DAY)],
    ]),
  };
});

let runs = 0;

/**
 * The keep file of the postgres service (its compose names), as the image has
 * it, plus the test's own BACKUP_ALLOW_HTTP (unless `stack`: then the switch is
 * scrubbed away, as on a deployed stack), BACKUP_DIR and ENV_SCRUB_DIR (the
 * prune passes through the scrub again after pg-backup): the scripts pass
 * through the scrub first, which drops every other variable.
 */
function keepDir(stack = false): string {
  const dir = join(work, `keep-${++runs}`);
  mkdirSync(dir);
  const names = readFileSync(join(DEPLOY, 'env/postgres.keep'), 'utf8');
  writeFileSync(join(dir, 'service.keep'), `${names}\n${stack ? '' : 'BACKUP_ALLOW_HTTP\n'}BACKUP_DIR\nENV_SCRUB_DIR\n`);
  writeFileSync(join(dir, 'image.keep'), '');
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(script: string, args: string[], env: Record<string, string | undefined>, stack = false): Promise<Run> {
  const merged: Record<string, string> = {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    ENV_SCRUB_DIR: keepDir(stack),
    BACKUP_S3_URL: `http://127.0.0.1:${port}/bucket/backups`,
    BACKUP_ALLOW_HTTP: '1',
    BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
    BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
    BACKUP_S3_REGION: REGION,
    BACKUP_KEEP_DAYS: '14',
    DATA_KEYS: '{"1":"data-key-not-real"}',
  };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete merged[name];
    else merged[name] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, ...args], { env: merged });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const deletes = (): string[] => seen.filter((s) => s.method === 'DELETE').map((s) => s.path);
const lists = (): Seen[] => seen.filter((s) => s.method === 'GET' && s.query.includes('list-type=2'));

function noSecretAnywhere(result: Run): void {
  expect(seen.every((s) => !s.leaked)).toBe(true);
  expect(result.stdout + result.stderr).not.toContain(SECRET);
}

describe('pg-backup-prune (off-site copies)', () => {
  it('deletes only this database\'s dumps older than BACKUP_KEEP_DAYS, never the new one or another shape, over every page', async () => {
    const result = await run(PRUNE, [UPLOADED], {});
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(deletes()).toEqual([`/bucket/${OLD}`]);
    expect(state.objects.has(OLD)).toBe(false);
    expect(state.objects.has(FRESH)).toBe(true);
    expect(state.objects.has(`backups/${UPLOADED}`)).toBe(true);
    // Five keys under backups/app- at two a page: three listings, the later ones with the continuation token.
    expect(lists()).toHaveLength(3);
    expect(lists()[1]!.query).toContain(`continuation-token=${awsEncode(tokenFor(2))}`);
    expect(lists().every((s) => s.query.includes(`prefix=${awsEncode('backups/app-')}`))).toBe(true);
    // Versioning and object lock read before anything is listed or deleted.
    expect(seen.slice(0, 2).map((s) => s.query)).toEqual(['versioning=', 'object-lock=']);
    expect(seen.every((s) => s.signed)).toBe(true);
    noSecretAnywhere(result);
    expect(result.stdout).toContain(`removed off-site ${OLD}`);
  });

  it.each([
    ['versioning Suspended', { versioning: 'Suspended' }],
    ['versioning Enabled', { versioning: 'Enabled' }],
    ['object lock Enabled', { objectLock: 'Enabled' }],
  ] as const)('refuses a bucket with %s: nothing deleted, exit 75', async (_, change) => {
    Object.assign(state, change);
    const result = await run(PRUNE, [UPLOADED], {});
    expect(result.status).toBe(75);
    expect(deletes()).toEqual([]);
    expect(lists()).toEqual([]);
    expect(result.stderr).toContain('pg-backup: off-site bucket keeps versions or locks objects');
    expect(result.stderr).toContain('copies are not pruned');
    expect(state.objects.has(OLD)).toBe(true);
    noSecretAnywhere(result);
  });

  it('refuses when the versioning cannot be read (exit 75), and reads a provider without the feature as off', async () => {
    state.versioning = { status: 403, code: 'AccessDenied' };
    const denied = await run(PRUNE, [UPLOADED], {});
    expect(denied.status).toBe(75);
    expect(denied.stderr).toContain('GetBucketVersioning');
    // A key that may not list answers 403 for a missing object too, so the URL's shape is named as well.
    expect(denied.stderr).toContain('BACKUP_S3_URL must be path style, https://<endpoint>/<bucket>/<prefix>');
    expect(deletes()).toEqual([]);

    seen = [];
    state.versioning = { status: 501, code: 'NotImplemented' };
    state.objectLock = { status: 501, code: 'NotImplemented' };
    const unsupported = await run(PRUNE, [UPLOADED], {});
    expect(unsupported.status).toBe(0);
    expect(deletes()).toEqual([`/bucket/${OLD}`]);
  });

  it.each([
    ['versioning answered with a page', { versioning: { raw: '<!DOCTYPE html><html><body>store</body></html>' } }],
    ['versioning answered with a bucket listing', { versioning: { raw: '<?xml version="1.0"?><ListBucketResult><Contents><Key>backups/app-20201001T031700Z.dump.gpg</Key></Contents></ListBucketResult>' } }],
    ['versioning answered with an empty body', { versioning: { raw: '' } }],
    ['object lock answered with a page', { objectLock: { raw: '<html><body>store</body></html>' } }],
    ['both answered with a page', { versioning: { raw: '<html></html>' }, objectLock: { raw: '<html></html>' } }],
  ] as const)('a 200 that is not the S3 document asked for cannot be read (%s): nothing listed or deleted, exit 75', async (_, change) => {
    Object.assign(state, change);
    const result = await run(PRUNE, [UPLOADED], {});
    expect(result.status).toBe(75);
    expect(result.stderr).toContain('could not read the off-site bucket\'s versioning or object lock');
    expect(result.stderr).toMatch(/HTTP 200, not an? (VersioningConfiguration|ObjectLockConfiguration)/);
    expect(lists()).toEqual([]);
    expect(deletes()).toEqual([]);
    expect(state.objects.has(OLD)).toBe(true);
  });

  it('reads S3\'s own answers: a self-closing VersioningConfiguration (never enabled) and a lock configuration without ObjectLockEnabled are off', async () => {
    state.versioning = { raw: '<?xml version="1.0" encoding="UTF-8"?>\n<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"/>' };
    state.objectLock = { raw: '<?xml version="1.0" encoding="UTF-8"?><ObjectLockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></ObjectLockConfiguration>' };
    const result = await run(PRUNE, [UPLOADED], {});
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(deletes()).toEqual([`/bucket/${OLD}`]);
  });

  it('a failed listing deletes nothing (exit 1); a failed delete still tries the others (exit 1)', async () => {
    state.failListPage = 2;
    const listing = await run(PRUNE, [UPLOADED], {});
    expect(listing.status).toBe(1);
    expect(listing.stderr).toContain('could not list the off-site copies');
    expect(deletes()).toEqual([]);

    seen = [];
    delete state.failListPage;
    const second = 'backups/app-20261002T031700Z.dump.gpg';
    state.objects.set(second, new Date(NOW - 39 * DAY));
    state.failDelete = OLD;
    const deleting = await run(PRUNE, [UPLOADED], {});
    expect(deleting.status).toBe(1);
    expect(deletes()).toEqual([`/bucket/${OLD}`, `/bucket/${second}`]);
    expect(state.objects.has(second)).toBe(false);
  });

  it('keeps everything younger than the figure, and works without a prefix', async () => {
    const longer = await run(PRUNE, [UPLOADED], { BACKUP_KEEP_DAYS: '50' });
    expect(longer.status).toBe(0);
    expect(deletes()).toEqual([]);

    seen = [];
    state.objects = new Map([
      ['app-20261001T031700Z.dump.gpg', new Date(NOW - 40 * DAY)],
      ['app-20261128T031700Z.dump.gpg', new Date(NOW - 2 * DAY)],
    ]);
    const bare = await run(PRUNE, ['app-20261202T031700Z.dump.gpg'], { BACKUP_S3_URL: `http://127.0.0.1:${port}/bucket` });
    expect(bare.status).toBe(0);
    expect(deletes()).toEqual(['/bucket/app-20261001T031700Z.dump.gpg']);
  });

  it.each([
    ['http without the test switch', { BACKUP_ALLOW_HTTP: undefined }],
    ['BACKUP_KEEP_DAYS=0', { BACKUP_KEEP_DAYS: '0' }],
    ['BACKUP_KEEP_DAYS=3651', { BACKUP_KEEP_DAYS: '3651' }],
    ['BACKUP_KEEP_DAYS not a number', { BACKUP_KEEP_DAYS: '14d' }],
    ['no bucket in the URL', { BACKUP_S3_URL: `http://127.0.0.1:${port}/` }],
    ['credentials in the URL', { BACKUP_S3_URL: `http://user:pw@127.0.0.1:${port}/bucket/backups` }],
    ['a prefix with a dot part', { BACKUP_S3_URL: `http://127.0.0.1:${port}/bucket/a/../b` }],
    ['no secret key', { BACKUP_S3_SECRET_ACCESS_KEY: undefined }],
  ] as const)('stops before any request on %s (exit 64)', async (_, env) => {
    const result = await run(PRUNE, [UPLOADED], env);
    expect(result.status).toBe(64);
    expect(result.stderr).toMatch(/^pg-backup: /);
    expect(seen).toEqual([]);
  });

  it('needs the name of the new object', async () => {
    expect((await run(PRUNE, [], {})).status).toBe(64);
    expect((await run(PRUNE, ['-x'], {})).status).toBe(64);
    expect(seen).toEqual([]);
  });

  it('a virtual-hosted URL is refused with 64 naming the setting: the versioning read was answered for an object; nothing listed or deleted', async () => {
    state.virtualHost = true;
    for (const url of [`http://127.0.0.1:${port}/backups`, `http://127.0.0.1:${port}/backups/app`]) {
      seen = [];
      const result = await run(PRUNE, [UPLOADED], { BACKUP_S3_URL: url });
      expect(result.status, url).toBe(64);
      expect(result.stderr, url).toContain('pg-backup: BACKUP_S3_URL must be path style, https://<endpoint>/<bucket>/<prefix>');
      expect(result.stderr, url).toContain('NoSuchKey');
      expect(result.stderr, url).not.toContain('GetBucketVersioning');
      expect(seen.map((s) => `${s.method} ${s.path}?${s.query}`), url).toEqual(['GET /backups?versioning=']);
      noSecretAnywhere(result);
    }
    expect(state.objects.has(OLD)).toBe(true);
  });

  it('--check reads the settings, then the bucket\'s versioning once: exit 0 on a bucket; 64 with no request on settings it cannot use', async () => {
    const good = await run(PRUNE, ['--check'], {});
    expect(good.stderr).toBe('');
    expect(good.status).toBe(0);
    expect(seen.map((s) => `${s.method} ${s.path}?${s.query}`)).toEqual(['GET /bucket?versioning=']);
    expect(seen.every((s) => s.signed)).toBe(true);
    seen = [];
    const bad = await run(PRUNE, ['--check'], { BACKUP_S3_URL: `http://127.0.0.1:${port}/` });
    expect(bad.status).toBe(64);
    expect(bad.stderr).toContain('names no bucket');
    expect(seen).toEqual([]);
  });

  it.each([
    ['a virtual-hosted URL (NoSuchKey)', { virtualHost: true }, 'backups', 'NoSuchKey'],
    ['a virtual-hosted URL whose first part names an object (HTTP 200, object bytes)', { virtualHost: true }, 'backups', 'HTTP 200 and no S3 bucket document'],
    ['a page in place of the bucket (HTTP 200)', { versioning: { raw: '<!DOCTYPE html><html><body>store</body></html>' } }, 'bucket', 'HTTP 200 and no S3 bucket document'],
  ] as const)('--check refuses a URL that is not path style (%s) with 64 naming the setting', async (label, change, first, message) => {
    Object.assign(state, change);
    if (label.includes('object bytes')) state.objects.set('backups', new Date(NOW));
    const result = await run(PRUNE, ['--check'], { BACKUP_S3_URL: `http://127.0.0.1:${port}/${first}/db` });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain(`pg-backup: BACKUP_S3_URL must be path style, https://<endpoint>/<bucket>/<prefix>: the endpoint answered a read of bucket "${first}"`);
    expect(result.stderr).toContain(message);
    expect(seen.map((s) => `${s.method} ${s.path}?${s.query}`)).toEqual([`GET /${first}?versioning=`]);
    noSecretAnywhere(result);
  });

  it.each([
    ['a bucket listing (a store that ignores the subresource)', { versioning: { raw: '<?xml version="1.0"?><ListBucketResult><Name>bucket</Name></ListBucketResult>' } }],
    ['NotImplemented', { versioning: { status: 501, code: 'NotImplemented' } }],
    ['AccessDenied', { versioning: { status: 403, code: 'AccessDenied' } }],
    ['versioning Enabled', { versioning: 'Enabled' }],
  ] as const)('--check leaves every other answer to the prune (%s): exit 0', async (_, change) => {
    Object.assign(state, change);
    const result = await run(PRUNE, ['--check'], {});
    expect(result.status).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it('--check passes when the endpoint does not answer: the upload reports that', async () => {
    const result = await run(PRUNE, ['--check'], { BACKUP_S3_URL: 'http://127.0.0.1:1/bucket/backups' });
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('must be path style');
  });

  it('BACKUP_ALLOW_HTTP cannot reach it on a stack: it is not a postgres service variable, so the scrub removes it', async () => {
    expect(readFileSync(join(DEPLOY, 'env/postgres.keep'), 'utf8')).not.toMatch(/^BACKUP_ALLOW_HTTP$/m);
    const result = await run(PRUNE, [UPLOADED], { BACKUP_ALLOW_HTTP: '1' }, true);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('BACKUP_S3_URL must be an https:// URL');
    expect(seen).toEqual([]);
  });
});

interface Stubs {
  bin: string;
  dir: string;
  /** chgrp, chmod and mv as they were called, one line each, in order (chgrp records only: the group exists in the image). */
  permLog: string;
  /** Where the stub pg_dump writes the environment it ran with. */
  envOut: string;
  /** The psql stand-in's files: one record per call, and its switches (psql.status, psql.forward). */
  base: string;
}

interface StubOptions {
  /** pg_dump exits with this status, writing nothing. */
  dumpFails?: number;
  /** find does its work, then exits 1 (the removal of the old local copies fails). */
  findFails?: boolean;
  /** chgrp exits 1 (no group dbbackup). */
  chgrpFails?: boolean;
}

/** The system's own copy of a command (the stubs call it after they wrote their line). */
function systemCommand(name: string): string {
  return [`/usr/bin/${name}`, `/bin/${name}`].find((path) => existsSync(path))!;
}

/** chgrp, chmod and mv stand-ins in `bin` that write each call to `log`: chmod and mv then run, chgrp only answers. */
function permissionStubs(bin: string, log: string, chgrpFails = false): void {
  writeFileSync(join(bin, 'chgrp'), `#!/bin/sh\nprintf '%s\\n' "chgrp $*" >> '${log}'\nexit ${chgrpFails ? 1 : 0}\n`);
  for (const name of ['chmod', 'mv']) writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${log}'\nexec '${systemCommand(name)}' "$@"\n`);
  for (const name of ['chgrp', 'chmod', 'mv']) chmodSync(join(bin, name), 0o755);
}

/**
 * pg_dump and gpg stand-ins (a few bytes of "dump", passed through to the
 * --output file), and psql's: each call writes a record of its environment's
 * PGOPTIONS and PGCONNECT_TIMEOUT and its arguments; with psql.status it
 * fails as a database without the table answers, with psql.forward (the real
 * psql, a database URL) it runs the statement there.
 */
function stubs(options: StubOptions = {}): Stubs {
  const base = join(work, `backup-${++runs}`);
  const bin = join(base, 'bin');
  const dir = join(base, 'backups');
  mkdirSync(bin, { recursive: true });
  mkdirSync(dir);
  mkdirSync(join(base, 'psql'));
  const envOut = join(base, 'pg_dump.env');
  writeFileSync(
    join(bin, 'pg_dump'),
    options.dumpFails === undefined ? `#!/bin/sh\nenv > '${envOut}'\nprintf 'dump'\n` : `#!/bin/sh\nexit ${options.dumpFails}\n`,
  );
  writeFileSync(
    join(bin, 'gpg'),
    '#!/bin/sh\nout=\nwhile [ "$#" -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done\ncat > "$out"\n',
  );
  writeFileSync(
    join(bin, 'psql'),
    [
      '#!/usr/bin/env bash',
      `base='${base}'`,
      `printf '%s\\0' "PGOPTIONS=\${PGOPTIONS-}" "PGCONNECT_TIMEOUT=\${PGCONNECT_TIMEOUT-}" "$@" > "$base/psql/$(date +%s%N)-$$"`,
      'if [ -f "$base/psql.forward" ]; then',
      '  { read -r real; read -r url; } < "$base/psql.forward"',
      '  sql=; prev=',
      '  for a in "$@"; do [ "$prev" = --command ] && sql=$a; prev=$a; done',
      '  exec "$real" --no-psqlrc --quiet --no-password --set ON_ERROR_STOP=1 --dbname "$url" --command "$sql"',
      'fi',
      'if [ -f "$base/psql.status" ]; then',
      `  echo 'ERROR:  relation "public.backup_runs" does not exist' >&2`,
      '  exit "$(cat "$base/psql.status")"',
      'fi',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'pg_dump'), 0o755);
  chmodSync(join(bin, 'gpg'), 0o755);
  chmodSync(join(bin, 'psql'), 0o755);
  if (options.findFails) {
    const find = ['/usr/bin/find', '/bin/find'].find((path) => existsSync(path))!;
    writeFileSync(join(bin, 'find'), `#!/bin/sh\n'${find}' "$@"\nexit 1\n`);
    chmodSync(join(bin, 'find'), 0o755);
  }
  const permLog = join(base, 'perm.log');
  permissionStubs(bin, permLog, options.chgrpFails);
  return { bin, dir, envOut, base, permLog };
}

interface PsqlCall {
  pgoptions: string;
  connectTimeout: string;
  args: string[];
  /** The --command statement. */
  statement: string;
}

/** What psql was given, one entry per call, in order. */
function psqlCalls(s: Stubs): PsqlCall[] {
  return readdirSync(join(s.base, 'psql'))
    .sort()
    .map((name) => {
      const parts = readFileSync(join(s.base, 'psql', name), 'utf8').split('\0').slice(0, -1);
      const args = parts.slice(2);
      return {
        pgoptions: parts[0]!.slice('PGOPTIONS='.length),
        connectTimeout: parts[1]!.slice('PGCONNECT_TIMEOUT='.length),
        args,
        statement: args[args.indexOf('--command') + 1] ?? '',
      };
    });
}

interface Recorded {
  startedAt: number;
  outcome: number;
  sizeBytes: number | null;
  offsite: number;
  keepDays: number | null;
}

/** The row a record statement inserts (its literals: numbers or NULL). */
function recordOf(statement: string): Recorded {
  const values = /VALUES \(to_timestamp\(([0-9]+)\), ([0-9]), ([0-9]+|NULL), ([0-9]), ([0-9]+|NULL)\)$/.exec(statement.trim());
  expect(values, statement).not.toBeNull();
  const [, started, outcome, size, offsite, keep] = values as unknown as [string, string, string, string, string, string];
  return {
    startedAt: Number(started) * 1000,
    outcome: Number(outcome),
    sizeBytes: size === 'NULL' ? null : Number(size),
    offsite: Number(offsite),
    keepDays: keep === 'NULL' ? null : Number(keep),
  };
}

function backupEnv(s: Stubs): Record<string, string> {
  return {
    PATH: `${s.bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
    BACKUP_DIR: s.dir,
    BACKUP_PASSPHRASE: 'backup-passphrase-not-real-0123456789',
    PROVIDER_KEYS: '{"1":"provider-key-not-real"}',
    SERVICE_PASSWORD_PGOWNER: 'generated-not-real-0123456789',
  };
}

/** A local copy `days` old. */
function localCopy(s: Stubs, name: string, days: number): string {
  const file = join(s.dir, name);
  writeFileSync(file, 'old');
  const at = (NOW - days * DAY) / 1000;
  utimesSync(file, at, at);
  return file;
}

describe('pg-backup', () => {
  beforeEach(() => {
    // The fixture's "just uploaded" name is not this run's upload.
    state.objects.delete(`backups/${UPLOADED}`);
  });

  it('uploads, then prunes the off-site copies and the local ones at the same age, with a scrubbed environment', async () => {
    const s = stubs();
    const oldLocal = localCopy(s, 'app-20261001T031700Z.dump.gpg', 15);
    const freshLocal = localCopy(s, 'app-20261128T031700Z.dump.gpg', 13);
    const result = await run(BACKUP, [], backupEnv(s));
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const put = seen.filter((x) => x.method === 'PUT');
    expect(put).toHaveLength(1);
    expect(put[0]!.path).toMatch(/^\/bucket\/backups\/app-\d{8}T\d{6}Z\.dump\.gpg$/);
    // The settings' one read came first; the prune ran after the upload, in the same run, and spared the new copy.
    expect(seen[0]!.query).toBe('versioning=');
    expect(seen.indexOf(put[0]!)).toBe(1);
    expect(deletes()).toEqual([`/bucket/${OLD}`]);
    expect(state.objects.has(put[0]!.path.replace('/bucket/', ''))).toBe(true);
    expect(seen.every((x) => x.signed)).toBe(true);
    noSecretAnywhere(result);
    // Local: older than 14 days removed, younger kept, the new one written.
    expect(existsSync(oldLocal)).toBe(false);
    expect(existsSync(freshLocal)).toBe(true);
    expect(readdirSync(s.dir).filter((f) => f.endsWith('.dump.gpg'))).toHaveLength(2);
    // pg-backup ran through the scrub: only the postgres service's names reached pg_dump, and the passphrase, once
    // read, no longer exported (gpg gets it through a descriptor); the off-site settings stay for the prune.
    const env = readFileSync(s.envOut, 'utf8');
    expect(env).toMatch(/^BACKUP_S3_URL=/m);
    expect(env).not.toMatch(/^BACKUP_PASSPHRASE=/m);
    expect(env).not.toContain('backup-passphrase-not-real');
    expect(env).not.toMatch(/^(DATA_KEYS|PROVIDER_KEYS|SERVICE_PASSWORD_PGOWNER)=/m);
  });

  it('writes the file under its .part name and renames it once the encryption ended; a failed encryption leaves no file of the final form', async () => {
    const s = stubs();
    // gpg lists the folder after it wrote its output: only the temporary name is there while it runs.
    writeFileSync(join(s.bin, 'gpg'), `#!/bin/sh\nout=\nwhile [ "$#" -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done\ncat > "$out"\nls -1 '${s.dir}' > '${s.base}/gpg.ls'\n`);
    const finalForm = /^app-\d{8}T\d{6}Z\.dump\.gpg$/;
    const done = await run(BACKUP, [], { ...backupEnv(s), BACKUP_S3_URL: undefined });
    expect(done.status, done.stderr).toBe(0);
    const during = readFileSync(join(s.base, 'gpg.ls'), 'utf8').trim().split('\n');
    expect(during).toHaveLength(1);
    expect(during[0]).toMatch(/^app-\d{8}T\d{6}Z\.dump\.gpg\.part$/);
    expect(readdirSync(s.dir)).toEqual([during[0]!.slice(0, -'.part'.length)]);
    expect(readFileSync(join(s.dir, readdirSync(s.dir)[0]!), 'utf8')).toBe('dump');

    const failed = stubs();
    writeFileSync(join(failed.bin, 'gpg'), '#!/bin/sh\nout=\nwhile [ "$#" -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done\nprintf half > "$out"\nexit 2\n');
    const broken = await run(BACKUP, [], { ...backupEnv(failed), BACKUP_S3_URL: undefined });
    expect(broken.status).not.toBe(0);
    expect(readdirSync(failed.dir).filter((name) => finalForm.test(name))).toEqual([]);
    // The temporary file left by a run that stopped goes after 6 hours (as an older run's .partial).
    const old = localCopy(failed, `${readdirSync(failed.dir)[0]}`, 1);
    const older = localCopy(failed, 'app-20261001T031700Z.dump.gpg.partial', 1);
    writeFileSync(join(failed.bin, 'gpg'), '#!/bin/sh\nout=\nwhile [ "$#" -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done\ncat > "$out"\n');
    const next = await run(BACKUP, [], { ...backupEnv(failed), BACKUP_S3_URL: undefined });
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(older)).toBe(false);
  });

  it('gives the file the group dbbackup and the mode 0640 before the rename, whoever runs it; a failure keeps the backup', async () => {
    const s = stubs();
    const done = await run(BACKUP, [], { ...backupEnv(s), BACKUP_S3_URL: undefined });
    expect(done.status, done.stderr).toBe(0);
    const [name] = readdirSync(s.dir);
    const file = join(s.dir, name!);
    expect(readFileSync(s.permLog, 'utf8').trim().split('\n')).toEqual([`chgrp dbbackup ${file}.part`, `chmod 0640 ${file}.part`, `mv ${file}.part ${file}`]);
    expect(statSync(file).mode & 0o7777).toBe(0o640);
    // Without the group: the backup is still written (under umask 077) and the run says why the pool cannot copy it.
    const lone = stubs({ chgrpFails: true });
    const kept = await run(BACKUP, [], { ...backupEnv(lone), BACKUP_S3_URL: undefined });
    expect(kept.status).toBe(0);
    expect(kept.stderr).toContain('could not be set to dbbackup');
    const [keptName] = readdirSync(lone.dir);
    expect(keptName).toMatch(/^app-\d{8}T\d{6}Z\.dump\.gpg$/);
    expect(statSync(join(lone.dir, keptName!)).mode & 0o7777).toBe(0o600);
  });

  it('prunes nothing off-site when the upload fails', async () => {
    const s = stubs();
    state.failPut = true;
    const result = await run(BACKUP, [], backupEnv(s));
    expect(result.status).not.toBe(0);
    expect(seen.map((x) => `${x.method} ${x.query}`)).toEqual(['GET versioning=', 'PUT ']);
    expect(state.objects.has(OLD)).toBe(true);
  });

  it('fails with 75 on a versioned bucket after the upload, and still prunes the local copies', async () => {
    const s = stubs();
    const oldLocal = localCopy(s, 'app-20261001T031700Z.dump.gpg', 20);
    state.versioning = 'Enabled';
    const result = await run(BACKUP, [], backupEnv(s));
    expect(result.status).toBe(75);
    expect(seen.filter((x) => x.method === 'PUT')).toHaveLength(1);
    expect(deletes()).toEqual([]);
    expect(existsSync(oldLocal)).toBe(false);
  });

  it.each([
    ['an http:// URL on a stack (the test switch scrubbed away)', { BACKUP_ALLOW_HTTP: '1' }, true, 'BACKUP_S3_URL must be an https:// URL'],
    ['a URL without a bucket', { BACKUP_S3_URL: 'https://127.0.0.1:1/' }, false, 'names no bucket'],
    ['no secret key', { BACKUP_S3_SECRET_ACCESS_KEY: undefined }, false, 'BACKUP_S3_SECRET_ACCESS_KEY are required'],
  ] as const)('refuses off-site settings it cannot use (%s) before anything is uploaded: local copy written, old local copies removed, exit 64', async (_, env, stack, message) => {
    const s = stubs();
    const oldLocal = localCopy(s, 'app-20261001T031700Z.dump.gpg', 20);
    const result = await run(BACKUP, [], { ...backupEnv(s), ...env }, stack);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain('pg-backup: not uploaded off-site');
    expect(seen).toEqual([]);
    expect(existsSync(oldLocal)).toBe(false);
    expect(readdirSync(s.dir).filter((f) => f.endsWith('.dump.gpg'))).toHaveLength(1);
    // The refusal names the setting, then the run says nothing went off-site.
    expect(result.stderr.indexOf(message)).toBeLessThan(result.stderr.indexOf('not uploaded off-site'));
    noSecretAnywhere(result);
  });

  it('refuses a virtual-hosted URL before anything is uploaded: one read, no PUT, local copy written, old local copies removed, exit 64', async () => {
    const s = stubs();
    const oldLocal = localCopy(s, 'app-20261001T031700Z.dump.gpg', 20);
    state.virtualHost = true;
    const objects = state.objects.size;
    const result = await run(BACKUP, [], { ...backupEnv(s), BACKUP_S3_URL: `http://127.0.0.1:${port}/backups` });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('BACKUP_S3_URL must be path style');
    expect(result.stderr.indexOf('must be path style')).toBeLessThan(result.stderr.indexOf('pg-backup: not uploaded off-site'));
    expect(seen.map((x) => `${x.method} ${x.path}?${x.query}`)).toEqual(['GET /backups?versioning=']);
    expect(state.objects.size).toBe(objects);
    expect(existsSync(oldLocal)).toBe(false);
    expect(readdirSync(s.dir).filter((f) => f.endsWith('.dump.gpg'))).toHaveLength(1);
    noSecretAnywhere(result);
  });

  it('touches no bucket without BACKUP_S3_URL', async () => {
    const s = stubs();
    const result = await run(BACKUP, [], { ...backupEnv(s), BACKUP_S3_URL: undefined });
    expect(result.status).toBe(0);
    expect(seen).toEqual([]);
  });
});

const SIZE = 'dump'.length;

describe('pg-backup records each run', () => {
  beforeEach(() => {
    state.objects.delete(`backups/${UPLOADED}`);
  });

  /** One row per outcome: where the run stopped, its exit status unchanged. */
  it.each([
    ['done: written, uploaded and pruned', {}, {}, (): void => undefined, 0, { outcome: 0, sizeBytes: SIZE, offsite: 1, keepDays: 14 }],
    ['done without BACKUP_S3_URL, with its own keep figure', { BACKUP_S3_URL: undefined, BACKUP_KEEP_DAYS: '30' }, {}, (): void => undefined, 0, { outcome: 0, sizeBytes: SIZE, offsite: 0, keepDays: 30 }],
    ['no backup written: the dump failed', {}, { dumpFails: 3 }, (): void => undefined, 3, { outcome: 1, sizeBytes: null, offsite: 2, keepDays: 14 }],
    ['no backup written: the dump failed, no BACKUP_S3_URL', { BACKUP_S3_URL: undefined }, { dumpFails: 3 }, (): void => undefined, 3, { outcome: 1, sizeBytes: null, offsite: 0, keepDays: 14 }],
    ['no backup written: the passphrase refused', { BACKUP_PASSPHRASE: 'too-short' }, {}, (): void => undefined, 64, { outcome: 1, sizeBytes: null, offsite: 2, keepDays: null }],
    ['no backup written: the keep figure refused', { BACKUP_KEEP_DAYS: '0' }, {}, (): void => undefined, 64, { outcome: 1, sizeBytes: null, offsite: 2, keepDays: null }],
    ['written, the upload failed', {}, {}, (): void => void (state.failPut = true), 22, { outcome: 2, sizeBytes: SIZE, offsite: 2, keepDays: 14 }],
    ['written, the off-site settings cannot be used (64)', { BACKUP_S3_SECRET_ACCESS_KEY: undefined }, {}, (): void => undefined, 64, { outcome: 3, sizeBytes: SIZE, offsite: 2, keepDays: 14 }],
    ['written and uploaded, nothing pruned: the bucket keeps versions (75)', {}, {}, (): void => void (state.versioning = 'Enabled'), 75, { outcome: 4, sizeBytes: SIZE, offsite: 1, keepDays: 14 }],
    ['written and uploaded, the prune failed otherwise', {}, {}, (): void => void (state.failListPage = 1), 1, { outcome: 5, sizeBytes: SIZE, offsite: 1, keepDays: 14 }],
    ['written, the old local copies could not be removed', { BACKUP_S3_URL: undefined }, { findFails: true }, (): void => undefined, 1, { outcome: 5, sizeBytes: SIZE, offsite: 0, keepDays: 14 }],
  ] as const)('%s', async (_, env, options, arrange, status, expected) => {
    const s = stubs(options);
    arrange();
    const before = Date.now();
    const result = await run(BACKUP, [], { ...backupEnv(s), ...env });
    expect(result.status, result.stderr).toBe(status);
    expect(result.stderr).not.toContain('run not recorded');
    const calls = psqlCalls(s);
    expect(calls).toHaveLength(1);
    const record = recordOf(calls[0]!.statement);
    expect(record).toEqual({ ...expected, startedAt: expect.any(Number) as number });
    expect(record.startedAt).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(record.startedAt).toBeLessThanOrEqual(Date.now());
  });

  it('records with one statement over the socket as POSTGRES_USER, under a 5 s statement timeout, naming no file, URL, key or host', async () => {
    const s = stubs();
    const result = await run(BACKUP, [], backupEnv(s));
    expect(result.status).toBe(0);
    const [call] = psqlCalls(s);
    expect(call!.pgoptions).toBe('-c statement_timeout=5s');
    expect(call!.connectTimeout).toBe('5');
    const option = (name: string) => call!.args[call!.args.indexOf(name) + 1];
    expect(option('--host')).toBe('/var/run/postgresql');
    expect(option('--username')).toBe('postgres');
    expect(option('--dbname')).toBe('app');
    expect(call!.args).toEqual(expect.arrayContaining(['--no-psqlrc', '--no-password']));
    // One statement: the row, and the rows older than 90 days deleted with it.
    const statement = call!.statement.replace(/\s+/g, ' ').trim();
    expect(statement).toMatch(/^WITH gone AS \(DELETE FROM public\.backup_runs WHERE finished_at < now\(\) - interval '90 days'\) INSERT INTO public\.backup_runs \(started_at, outcome, size_bytes, offsite, keep_days\) VALUES \(/);
    expect(statement).not.toContain(';');
    for (const word of ['127.0.0.1', 'bucket', 'backups', '.dump.gpg', KEY_ID, SECRET, REGION, 'backup-passphrase', s.dir]) {
      expect(statement).not.toContain(word);
    }

    // Another superuser and database name: the record follows them.
    const other = stubs();
    const named = await run(BACKUP, [], { ...backupEnv(other), BACKUP_S3_URL: undefined, POSTGRES_USER: 'pgsuper', PG_DATABASE: 'main' });
    expect(named.status).toBe(0);
    const [again] = psqlCalls(other);
    expect(again!.args[again!.args.indexOf('--username') + 1]).toBe('pgsuper');
    expect(again!.args[again!.args.indexOf('--dbname') + 1]).toBe('main');
  });

  it('a record that fails keeps the run\'s exit status and output, and says so last', async () => {
    const s = stubs();
    writeFileSync(join(s.base, 'psql.status'), '1');
    const result = await run(BACKUP, [], backupEnv(s));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^pg-backup: wrote .*\npg-backup: uploaded to /);
    expect(result.stderr.trimEnd().split('\n').at(-1)).toBe('pg-backup: run not recorded');
    expect(deletes()).toEqual([`/bucket/${OLD}`]);

    seen = [];
    state.versioning = 'Enabled';
    const kept = stubs();
    writeFileSync(join(kept.base, 'psql.status'), '2');
    const failing = await run(BACKUP, [], backupEnv(kept));
    expect(failing.status).toBe(75);
    expect(failing.stderr).toContain('off-site bucket keeps versions or locks objects');
    expect(failing.stderr.trimEnd().split('\n').at(-1)).toBe('pg-backup: run not recorded');

    const refused = stubs();
    writeFileSync(join(refused.base, 'psql.status'), '1');
    const short = await run(BACKUP, [], { ...backupEnv(refused), BACKUP_PASSPHRASE: 'short' });
    expect(short.status).toBe(64);
    expect(short.stderr).toContain('BACKUP_PASSPHRASE must be set');
    expect(short.stderr.trimEnd().split('\n').at(-1)).toBe('pg-backup: run not recorded');
  });
});

/** The real psql, when this machine has one. */
const REAL_PSQL = ((): string | null => {
  const found = spawnSync('sh', ['-c', 'command -v psql'], { encoding: 'utf8' });
  return found.status === 0 && found.stdout.trim() !== '' ? found.stdout.trim() : null;
})();

describe.skipIf(!TEST_DATABASE_URL || !REAL_PSQL)('pg-backup records each run (a real database)', () => {
  let name: string;
  let url: string;
  let pool: Pool;

  const onServer = async (statement: string) => {
    const admin = createPool({ connectionString: TEST_DATABASE_URL ?? '', applicationName: 'backup-test-admin', max: 1 });
    try {
      await admin.query(statement);
    } finally {
      await admin.end();
    }
  };

  beforeAll(async () => {
    name = `t_backup_${randomBytes(5).toString('hex')}`;
    await onServer(`CREATE DATABASE ${name}`);
    const at = new URL(TEST_DATABASE_URL!);
    at.pathname = `/${name}`;
    url = at.toString();
    pool = createPool({ connectionString: url, applicationName: 'backup-test', max: 2 });
    // The migration as it is written (it stands alone).
    await pool.query(readFileSync(join(MIGRATIONS, '0061_backup_runs.sql'), 'utf8'));
  });

  afterAll(async () => {
    await pool?.end();
    if (name) await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  beforeEach(async () => {
    state.objects.delete(`backups/${UPLOADED}`);
    await pool.query('DELETE FROM backup_runs');
  });

  /** Stubs whose psql runs the statement in the test database. */
  const forwarded = () => {
    const s = stubs();
    writeFileSync(join(s.base, 'psql.forward'), `${REAL_PSQL}\n${url}\n`);
    return s;
  };

  interface Row {
    outcome: number;
    size_bytes: string | null;
    offsite: number;
    keep_days: number | null;
    started_ms: string;
    finished_ms: string;
  }
  const stored = async () =>
    (
      await pool.query<Row>(
        `SELECT outcome, size_bytes::text, offsite, keep_days,
                floor(extract(epoch FROM started_at) * 1000)::bigint::text AS started_ms,
                floor(extract(epoch FROM finished_at) * 1000)::bigint::text AS finished_ms
           FROM backup_runs ORDER BY id`,
      )
    ).rows;

  it('inserts the row, and a refused run\'s with its NULLs', async () => {
    const before = Date.now();
    const done = await run(BACKUP, [], backupEnv(forwarded()));
    expect(done.status, done.stderr).toBe(0);
    expect(done.stderr).toBe('');
    const refused = await run(BACKUP, [], { ...backupEnv(forwarded()), BACKUP_PASSPHRASE: 'short' });
    expect(refused.status).toBe(64);
    expect(refused.stderr).not.toContain('run not recorded');
    const rows = await stored();
    expect(rows.map((row) => ({ outcome: row.outcome, size_bytes: row.size_bytes, offsite: row.offsite, keep_days: row.keep_days }))).toEqual([
      { outcome: 0, size_bytes: String(SIZE), offsite: 1, keep_days: 14 },
      { outcome: 1, size_bytes: null, offsite: 2, keep_days: null },
    ]);
    for (const row of rows) {
      expect(Number(row.started_ms)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
      expect(Number(row.started_ms)).toBeLessThanOrEqual(Number(row.finished_ms));
      expect(Number(row.finished_ms)).toBeLessThanOrEqual(Date.now());
    }
  });

  it('deletes the rows older than 90 days with the next record', async () => {
    await pool.query(
      `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days) VALUES
         (now() - interval '91 days', now() - interval '91 days', 0, 10, 1, 14),
         (now() - interval '89 days', now() - interval '89 days', 2, 10, 2, 14)`,
    );
    const result = await run(BACKUP, [], { ...backupEnv(forwarded()), BACKUP_S3_URL: undefined });
    expect(result.status, result.stderr).toBe(0);
    expect((await stored()).map((row) => [row.outcome, row.offsite])).toEqual([
      [2, 2],
      [0, 0],
    ]);
  });

  it('a database without the table: not recorded, the run\'s status kept', async () => {
    await pool.query('ALTER TABLE backup_runs RENAME TO backup_runs_away');
    try {
      const result = await run(BACKUP, [], backupEnv(forwarded()));
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('backup_runs');
      expect(result.stderr.trimEnd().split('\n').at(-1)).toBe('pg-backup: run not recorded');
    } finally {
      await pool.query('ALTER TABLE backup_runs_away RENAME TO backup_runs');
    }
    expect(await stored()).toEqual([]);
  });

  it('gives up after 5 s when the table is locked: not recorded, the run\'s status kept', async () => {
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE backup_runs IN ACCESS EXCLUSIVE MODE');
      const started = Date.now();
      const result = await run(BACKUP, [], { ...backupEnv(forwarded()), BACKUP_S3_URL: undefined });
      const took = Date.now() - started;
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('statement timeout');
      expect(result.stderr.trimEnd().split('\n').at(-1)).toBe('pg-backup: run not recorded');
      expect(took).toBeGreaterThanOrEqual(4_500);
      expect(took).toBeLessThan(15_000);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await stored()).toEqual([]);
  }, 30_000);
});

describe('one keep figure', () => {
  it('postgres, the api and the worker render BACKUP_KEEP_DAYS from the same variable with the owner\'s 14 days as default', () => {
    expect(composeEnv('postgres')['BACKUP_KEEP_DAYS']).toBe('${BACKUP_KEEP_DAYS:-14}');
    expect(composeEnv('api')['BACKUP_KEEP_DAYS']).toBe('${BACKUP_KEEP_DAYS:-14}');
    expect(composeEnv('worker')['BACKUP_KEEP_DAYS']).toBe('${BACKUP_KEEP_DAYS:-14}');
    expect(readFileSync(join(DEPLOY, 'coolify/.env.example'), 'utf8')).toMatch(/^BACKUP_KEEP_DAYS=14$/m);
  });

  it('the worker reads pg-backup\'s volume, read only, where postgres writes it; no other service mounts it', () => {
    const services = composeServices();
    expect(services['postgres']?.volumes).toContain('pg-backups:/backups');
    expect(services['worker']?.volumes).toEqual(['pg-backups:/backups:ro', 'media-backups:/media-backups']);
    const others = Object.entries(services).filter(([name, service]) => !['postgres', 'worker'].includes(name) && (service.volumes ?? []).some((v) => /^(?:pg|media)-backups:/.test(v)));
    expect(others.map(([name]) => name)).toEqual([]);
    expect(readFileSync(join(DEPLOY, 'env/worker.keep'), 'utf8')).toMatch(/^BACKUP_KEEP_DAYS$/m);
  });

  it('pg-backup keeps no symmetric key in a gpg-agent and gives up a stalled upload (under 1 KiB/s for 2 minutes)', () => {
    const script = readFileSync(join(DEPLOY, 'postgres/backup.sh'), 'utf8');
    expect(script).toContain('gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --no-symkey-cache --passphrase-fd 3');
    expect(script).toContain('--speed-limit 1024 --speed-time 120 \\\n        --upload-file "$file" "$target"');
  });

  it('the postgres image ships the prune next to pg-backup', () => {
    const dockerfile = readFileSync(join(DEPLOY, 'docker/postgres.Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY --chmod=0755 deploy/postgres/backup-prune.sh /usr/local/bin/pg-backup-prune');
  });

  it('both images have the group dbbackup with the same gid: postgres and node are its members, /backups is postgres:dbbackup 2750', () => {
    const flat = (file: string) => readFileSync(join(DEPLOY, 'docker', file), 'utf8').replace(/\\\n/g, ' ');
    const postgres = flat('postgres.Dockerfile');
    const node = flat('node.Dockerfile');
    const pgGid = /groupadd --gid (\d+) dbbackup/.exec(postgres)?.[1];
    // The worker stage only: the api and the migrations never read the volume.
    const workerStage = node.slice(node.indexOf('AS worker'), node.indexOf('AS migrate'));
    const nodeGid = /addgroup -g (\d+) dbbackup/.exec(workerStage)?.[1];
    expect(pgGid).toBe('2468');
    expect(nodeGid).toBe(pgGid);
    expect(node.slice(0, node.indexOf('AS worker'))).not.toContain('dbbackup');
    expect(node.slice(node.indexOf('AS migrate'))).not.toContain('dbbackup');
    expect(postgres).toMatch(/usermod -aG dbbackup postgres/);
    expect(workerStage).toMatch(/addgroup node dbbackup/);
    expect(postgres).toMatch(/install -d -o postgres -g dbbackup -m 2750 \/backups/);
    expect(postgres).not.toMatch(/install -d -o postgres -g postgres -m 0700 \/backups/);
  });
});

describe('pg-start', () => {
  it('gives an existing backups folder and its finished files to the group dbbackup (2750, 0640), and starts the server whatever happens, without the backups\' secrets', async () => {
    const base = mkdtempSync(join(work, 'start-'));
    const bin = join(base, 'bin');
    const dir = join(base, 'backups');
    mkdirSync(bin);
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o700);
    const finished = ['app-20261212T031700Z.dump.gpg', 'app-20261213T031700Z.dump.gpg'];
    for (const name of [...finished, 'app-20261214T031700Z.dump.gpg.part']) {
      writeFileSync(join(dir, name), 'x', { mode: 0o600 });
      chmodSync(join(dir, name), 0o600);
    }
    const started = join(base, 'started');
    // The image's entrypoint and pg_isready stand-ins: the server "runs" (noting its environment) and stops at once.
    writeFileSync(join(bin, 'docker-entrypoint.sh'), `#!/bin/sh\nprintf '%s' "$*" > '${started}'\nenv > '${started}.env'\n`);
    writeFileSync(join(bin, 'pg_isready'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, 'docker-entrypoint.sh'), 0o755);
    chmodSync(join(bin, 'pg_isready'), 0o755);
    const log = join(base, 'perm.log');
    permissionStubs(bin, log);
    const start = join(DEPLOY, 'postgres/start.sh');
    // The backups' passphrase and the off-site settings, which the server never gets (pg-backup and pg-restore-drill,
    // run with docker exec, have them from the container's configuration).
    const secrets = {
      BACKUP_PASSPHRASE: 'backup-passphrase-not-real-0123456789',
      BACKUP_S3_URL: 'https://storage.invalid/bucket/backups',
      BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
      BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
      BACKUP_S3_REGION: REGION,
      KV_BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
    };
    const env = { PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`, BACKUP_DIR: dir, BACKUP_KEEP_DAYS: '14', ...secrets };
    const result = spawnSync('bash', [start, 'postgres'], { env, encoding: 'utf8', timeout: 20_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(started, 'utf8')).toBe('postgres');
    const serverEnv = readFileSync(`${started}.env`, 'utf8');
    expect(serverEnv).not.toMatch(/^(BACKUP_PASSPHRASE|BACKUP_S3_\w+|KV_BACKUP_S3_\w+)=/m);
    for (const value of Object.values(secrets)) expect(serverEnv).not.toContain(value);
    expect(serverEnv).toMatch(/^BACKUP_KEEP_DAYS=14$/m);
    const keep = readFileSync(join(DEPLOY, 'env/postgres.keep'), 'utf8').split('\n');
    expect(keep).toEqual(expect.arrayContaining(['BACKUP_PASSPHRASE', 'BACKUP_S3_URL', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_S3_REGION']));
    expect(statSync(dir).mode & 0o7777).toBe(0o2750);
    for (const name of finished) expect(statSync(join(dir, name)).mode & 0o7777, name).toBe(0o640);
    // A file still being written is left alone.
    expect(statSync(join(dir, 'app-20261214T031700Z.dump.gpg.part')).mode & 0o7777).toBe(0o600);
    const calls = readFileSync(log, 'utf8');
    expect(calls).toContain(`chgrp dbbackup ${dir}\n`);
    expect(calls).toMatch(new RegExp(`chgrp dbbackup (${dir}/app-2026121[23]T031700Z\\.dump\\.gpg ?){2}`));
    expect(calls).not.toContain('.part');
    // Without the group: said, and the server starts all the same.
    rmSync(started);
    permissionStubs(bin, log, true);
    const failed = spawnSync('bash', [start, 'postgres'], { env, encoding: 'utf8', timeout: 20_000 });
    expect(failed.status).toBe(0);
    expect(failed.stderr).toContain('could not be given to the group dbbackup');
    expect(readFileSync(started, 'utf8')).toBe('postgres');
    // No folder (a first start before the volume exists): nothing is done.
    rmSync(dir, { recursive: true });
    rmSync(log);
    rmSync(started);
    const none = spawnSync('bash', [start, 'postgres'], { env, encoding: 'utf8', timeout: 20_000 });
    expect(none.status).toBe(0);
    expect(existsSync(log)).toBe(false);
  });
});
