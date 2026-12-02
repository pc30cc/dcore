import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { deletePhoto } from '@app/db';
import {
  S3Storage,
  authorizationHeader,
  ftpVariantPath,
  newStorageWalkId,
  openObject,
  photoVariantKey,
  sealedObjectAad,
  storageJobIds,
  storageMarkKey,
  type S3Credentials,
  type StorageWalkData,
} from '@app/shared/server';
import { DelayedError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import {
  addFtpMember,
  addMember,
  applied,
  bench,
  copy,
  deletes,
  editMember,
  fakeJob,
  person,
  photo,
  queued,
  runTest,
  stateOf,
  targets,
  turnOn,
  type Bench,
} from './support.js';

/**
 * The storage integration suite (REQUIRE_STORAGE_INTEGRATION=1): the pool
 * against a real MinIO and, when one is given, a real pure-ftpd, both on
 * 127.0.0.1 (`infra/dev/stores.sh up` starts them, `env` prints what this
 * reads). Without the flag the suite is skipped; with it, missing TEST_S3_*
 * variables fail it and missing TEST_FTP_* variables skip the FTP cases.
 *
 * MinIO: a plain bucket passes the Test (versioning 200 without `Status`,
 * object lock 404), a key without the two bucket-level read actions reads
 * `versioning_unknown` with its hint and never `auth` (V36), a bucket with
 * versioning on is refused and a DELETE there leaves a version a plain HEAD
 * misses (D14), object lock is refused, a sync walk and proven deletes, an
 * encrypted copy round trip, and the same buckets under another host name
 * found by the marks and the probe (D4), and the same MinIO behind a local
 * stand-in for a CDN that forwards a signed HEAD of an image name as a GET
 * (the Test's `images` step reads `request_altered` at once), behind one that
 * caches image answers and serves them after the DELETE (`request_altered`
 * by the plain twin), and behind one that alters only the first such HEAD and
 * caches (the front seen live). pure-ftpd: a self-signed certificate
 * refused unless pinned, then the Test over MLSD, a sealed copy, a proven
 * delete, a listing cut at the server's limit never taken as complete, other
 * credentials reaching another home (V26) and an empty walk.
 */

const REQUIRED = process.env['REQUIRE_STORAGE_INTEGRATION'] === '1';
const S3_URL = process.env['TEST_S3_URL'] ?? '';
const S3_KEY = process.env['TEST_S3_ACCESS_KEY_ID'] ?? '';
const S3_SECRET = process.env['TEST_S3_SECRET_ACCESS_KEY'] ?? '';
if (REQUIRED && (!S3_URL || !S3_KEY || !S3_SECRET)) {
  throw new Error('REQUIRE_STORAGE_INTEGRATION=1 but TEST_S3_URL, TEST_S3_ACCESS_KEY_ID or TEST_S3_SECRET_ACCESS_KEY is not set');
}
const FTP_PORT = Number(process.env['TEST_FTP_PORT'] ?? '0');
const FTP_USER = process.env['TEST_FTP_USER'] ?? '';
const FTP_PASSWORD = process.env['TEST_FTP_PASSWORD'] ?? '';
const FTP_OTHER_USER = process.env['TEST_FTP_OTHER_USER'] ?? '';
const FTP_OTHER_PASSWORD = process.env['TEST_FTP_OTHER_PASSWORD'] ?? '';
const FTP_HOME = process.env['TEST_FTP_HOME'] ?? '';
const FTP_OTHER_HOME = process.env['TEST_FTP_OTHER_HOME'] ?? '';
const FTP_LIST_LIMIT = Number(process.env['TEST_FTP_LIST_LIMIT'] ?? '0');
const FTP_CERT_SHA256 = process.env['TEST_FTP_CERT_SHA256'] ?? '';
const hasFtp = FTP_PORT > 0 && FTP_USER !== '' && FTP_PASSWORD !== '' && FTP_HOME !== '' && FTP_CERT_SHA256 !== '';

const enabled = REQUIRED && hasDatabase && hasRedis;
const DAY_MS = 86_400_000;
const SIZES = [320, 640, 1080] as const;

function amzStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Raw signed requests to the MinIO under test: what the suite sets up and reads behind the pool's back. */
class Minio {
  readonly base: URL;

  constructor(
    url: string,
    readonly credentials: S3Credentials,
  ) {
    this.base = new URL(url);
  }

  async send(
    method: string,
    path: string,
    options: { query?: string; body?: string | Uint8Array; headers?: Record<string, string>; service?: 's3' | 'sts' } = {},
  ): Promise<{ status: number; body: Buffer }> {
    const url = new URL(path, this.base);
    if (options.query) url.search = options.query;
    const body = typeof options.body === 'string' ? Buffer.from(options.body) : Buffer.from(options.body ?? new Uint8Array());
    const date = new Date();
    const payloadHash = createHash('sha256').update(body).digest('hex');
    const headers: Record<string, string> = { ...(options.headers ?? {}), 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzStamp(date) };
    if (this.credentials.sessionToken) headers['x-amz-security-token'] = this.credentials.sessionToken;
    const authorization = authorizationHeader({ method, url, headers, payloadHash, date, region: 'us-east-1', service: options.service ?? 's3', credentials: this.credentials });
    const response = await fetch(url, {
      method,
      headers: { ...headers, authorization },
      ...(method === 'GET' || method === 'HEAD' ? {} : { body }),
      redirect: 'manual',
    });
    return { status: response.status, body: method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer()) };
  }

  async createBucket(name: string, options: { lock?: boolean } = {}): Promise<void> {
    const { status, body } = await this.send('PUT', `/${name}`, options.lock ? { headers: { 'x-amz-bucket-object-lock-enabled': 'true' } } : {});
    if (status !== 200) throw new Error(`bucket not created: ${status} ${body.toString().slice(0, 200)}`);
  }

  async versioningOn(name: string): Promise<void> {
    const xml = '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>';
    const { status } = await this.send('PUT', `/${name}`, { query: 'versioning', body: xml, headers: { 'content-type': 'application/xml' } });
    if (status !== 200) throw new Error(`versioning not set: ${status}`);
  }

  async head(bucket: string, key: string): Promise<number> {
    return (await this.send('HEAD', `/${bucket}/${key}`)).status;
  }

  async get(bucket: string, key: string): Promise<Buffer | null> {
    const { status, body } = await this.send('GET', `/${bucket}/${key}`);
    return status === 200 ? body : null;
  }

  async keys(bucket: string, prefix: string): Promise<string[]> {
    const { body } = await this.send('GET', `/${bucket}`, { query: `list-type=2&prefix=${encodeURIComponent(prefix)}` });
    return [...body.toString().matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!).sort();
  }

  /** Every version and delete marker of a bucket (or under a prefix). */
  async versions(bucket: string, prefix = ''): Promise<{ key: string; versionId: string; marker: boolean }[]> {
    const { body } = await this.send('GET', `/${bucket}`, { query: prefix ? `versions&prefix=${encodeURIComponent(prefix)}` : 'versions' });
    const out: { key: string; versionId: string; marker: boolean }[] = [];
    for (const m of body.toString().matchAll(/<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)) {
      const key = /<Key>([^<]+)<\/Key>/.exec(m[2]!)?.[1];
      const versionId = /<VersionId>([^<]+)<\/VersionId>/.exec(m[2]!)?.[1];
      if (key && versionId) out.push({ key, versionId, marker: m[1] === 'DeleteMarker' });
    }
    return out;
  }

  /** Removes a bucket with every version in it (cleanup; nothing in it is locked under retention). */
  async remove(bucket: string): Promise<void> {
    for (const v of await this.versions(bucket)) await this.send('DELETE', `/${bucket}/${v.key}`, { query: `versionId=${encodeURIComponent(v.versionId)}` });
    await this.send('DELETE', `/${bucket}`);
  }

  /** Temporary credentials of the root user narrowed by a session policy (STS AssumeRole). */
  async assumeRole(actions: readonly string[]): Promise<S3Credentials> {
    const policy = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: ['arn:aws:s3:::*'] }] });
    const form = new URLSearchParams({ Action: 'AssumeRole', Version: '2011-06-15', DurationSeconds: '900', Policy: policy }).toString();
    const { status, body } = await this.send('POST', '/', { body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' }, service: 'sts' });
    const text = body.toString();
    const field = (name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(text)?.[1];
    const accessKeyId = field('AccessKeyId');
    const secretAccessKey = field('SecretAccessKey');
    const sessionToken = field('SessionToken');
    if (status !== 200 || !accessKeyId || !secretAccessKey || !sessionToken) throw new Error(`AssumeRole refused: ${status}`);
    return { accessKeyId, secretAccessKey, sessionToken };
  }
}

describe.skipIf(!enabled)('real stores: MinIO and pure-ftpd on this machine (REQUIRE_STORAGE_INTEGRATION=1)', () => {
  let b: Bench;
  let minio: Minio;
  const run = randomBytes(3).toString('hex');
  const buckets: string[] = [];
  const s3Port = Number(new URL(S3_URL || 'http://127.0.0.1:1').port);
  /** Ports of local stand-ins in front of the MinIO the guard also admits. */
  const frontPorts = new Set<number>();

  beforeAll(async () => {
    minio = new Minio(S3_URL, { accessKeyId: S3_KEY, secretAccessKey: S3_SECRET });
    b = await bench({ local: { admit: (address, port) => address === '127.0.0.1' && (port === s3Port || frontPorts.has(port) || (hasFtp && port === FTP_PORT)) } });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    for (const bucket of buckets) await minio.remove(bucket).catch(() => undefined);
    await b?.close();
  }, 120_000);

  /** A fresh pair of buckets (private, media) on the MinIO. */
  async function pair(name: string, options: { lock?: boolean } = {}): Promise<[string, string]> {
    const names: [string, string] = [`st-${run}-${name}-priv`, `st-${run}-${name}-med`];
    for (const bucket of names) {
      await minio.createBucket(bucket, options);
      buckets.push(bucket);
    }
    return names;
  }

  /** A MinIO member written as the API writes it, reached through the outbound guard. */
  async function s3Member(names: [string, string], input: { endpoint?: string; encrypt?: boolean } = {}) {
    const added = await addMember(b, {
      type: 'minio',
      endpoint: input.endpoint ?? S3_URL,
      buckets: names,
      secrets: { accessKeyId: S3_KEY, secretAccessKey: S3_SECRET },
      real: true,
      ...(input.encrypt !== undefined ? { encrypt: input.encrypt } : {}),
    });
    await b.pool.refresh(true);
    return added.id;
  }

  async function on(id: number): Promise<void> {
    const test = await runTest(b, id);
    if (!test.ok) throw new Error(`the Test failed: ${JSON.stringify(test.steps)}`);
    await turnOn(b, id);
    await b.pool.refresh(true);
  }

  const step = (result: Awaited<ReturnType<typeof runTest>>, name: string) => result.steps?.find((s) => s.step === name);

  async function walk(memberId: number, mode: StorageWalkData['mode'], maxRuns = 10) {
    const walkId = newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode, reason: 'tick', run: 0 };
    let last: WalkResult | null = null;
    for (let i = 0; i < maxRuns; i += 1) {
      const job = fakeJob('walk', data);
      try {
        last = await walkJob(job, b.context);
      } catch (error) {
        if (error instanceof DelayedError) return { last, delayed: true };
        throw error;
      }
      if (last.outcome !== 'ran' || last.done) return { last, delayed: false };
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, Number(data['run']) + 1));
      if (!next) throw new Error('the next run was not queued');
      if (next.delayMs > 60_000) return { last, delayed: false };
      data = next.data;
    }
    return { last, delayed: false };
  }

  // ─── MinIO ───────────────────────────────────────────────────────────────

  it('a plain bucket passes the Test: versioning 200 without Status and object lock 404 read as off, the mark in both buckets (V36, D26)', async () => {
    const names = await pair('plain');
    const versioning = await minio.send('GET', `/${names[1]}`, { query: 'versioning' });
    expect(versioning.status).toBe(200);
    expect(versioning.body.toString()).not.toContain('<Status>');
    const lock = await minio.send('GET', `/${names[1]}`, { query: 'object-lock' });
    expect(lock.status).toBe(404);
    expect(lock.body.toString()).toContain('ObjectLockConfigurationNotFoundError');

    const id = await s3Member(names);
    const result = await runTest(b, id);
    expect(result.ok).toBe(true);
    expect(step(result, 'versioning')).toMatchObject({ ok: true });
    expect(step(result, 'objectLock')).toMatchObject({ ok: true });
    // The copy's own calls on a photo-named probe: MinIO reached directly answers them like any other.
    expect(step(result, 'images')).toMatchObject({ ok: true });
    const state = await stateOf(b, id);
    expect(state['bucket_verdict']).toMatchObject({ verdict: 'off', hint: null });
    const mark = storageMarkKey(b.pool.view()!.deploymentId, state['mark'] as string);
    for (const bucket of names) expect(await minio.head(bucket, mark)).toBe(200);
    // The Test's probes are gone from both buckets.
    for (const bucket of names) expect(await minio.keys(bucket, 'st-probe/')).toEqual([]);
  });

  it('a key without the two bucket-level read actions reads versioning_unknown with its hint, never auth, and its breaker stays closed (V36)', async () => {
    const names = await pair('narrow');
    const narrow = await minio.assumeRole(['s3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:ListBucket']);
    // The narrowed key is refused the bucket-level reads and allowed the object calls.
    expect((await new Minio(S3_URL, narrow).send('GET', `/${names[1]}`, { query: 'versioning' })).status).toBe(403);
    const id = (await addMember(b, { type: 'minio', endpoint: S3_URL, buckets: names, real: true })).id;
    b.injected.set(id, new S3Storage({ endpoint: S3_URL, region: 'us-east-1', credentials: narrow, pathStyle: true, timeoutMs: 10_000 }));
    await b.pool.refresh(true);
    const result = await runTest(b, id);
    expect(result.ok).toBe(false);
    expect(step(result, 'versioning')).toMatchObject({ ok: false, code: 'versioning_unknown' });
    expect(result.steps!.filter((s) => s.code === 'auth' || s.code === 'rate_or_auth')).toEqual([]);
    for (const name of ['marks', 'places', 'write', 'read', 'list', 'delete', 'gone', 'images']) expect(step(result, name)).toMatchObject({ ok: true });
    expect((await stateOf(b, id))['bucket_verdict']).toMatchObject({ verdict: 'versioning_unknown', hint: 'bucket_read_actions' });
    expect(await b.pool.lanes.breaker.read(id)).toMatchObject({ state: 'closed', fails: 0, raFails: 0 });
  });

  /**
   * A stand-in for a CDN in front of the MinIO: it forwards every request unchanged (the Host header too, which the
   * signature covers) except a HEAD of a name ending `.webp`, sent on as a GET with the HEAD's signature, as a CDN
   * that caches image files does (`alter`: every such HEAD, the first one only, or none). MinIO refuses those (403
   * SignatureDoesNotMatch). With `cache`, a 200 answer to a GET of an image name is kept and every later HEAD or GET
   * of that path is answered from it without asking MinIO, after a DELETE too (a cache honouring the copy's
   * `immutable` header).
   */
  async function imageCdn(options: { alter?: 'every' | 'first' | 'none'; cache?: boolean } = {}): Promise<{ url: string; altered: { status: number }[]; hits: number[]; close: () => Promise<void> }> {
    const origin = new URL(S3_URL);
    const alter = options.alter ?? 'every';
    const altered: { status: number }[] = [];
    const hits: number[] = [];
    const cached = new Map<string, { headers: Record<string, string | string[] | undefined>; body: Buffer }>();
    let alterable = alter !== 'none';
    const server: Server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0]!;
      const imageName = path.endsWith('.webp');
      const hit = options.cache && imageName && (req.method === 'HEAD' || req.method === 'GET') ? cached.get(path) : undefined;
      if (hit) {
        hits.push(1);
        req.resume();
        res.writeHead(200, hit.headers);
        res.end(req.method === 'HEAD' ? undefined : hit.body);
        return;
      }
      const image = req.method === 'HEAD' && imageName && alterable;
      if (image && alter === 'first') alterable = false;
      const upstream = httpRequest(
        { host: '127.0.0.1', port: Number(origin.port), method: image ? 'GET' : req.method, path: req.url, headers: req.headers },
        (answer) => {
          if (image) altered.push({ status: answer.statusCode ?? 0 });
          if (options.cache && imageName && req.method === 'GET' && answer.statusCode === 200) {
            const chunks: Buffer[] = [];
            answer.on('data', (chunk: Buffer) => chunks.push(chunk));
            answer.on('end', () => {
              const body = Buffer.concat(chunks);
              cached.set(path, { headers: answer.headers, body });
              res.writeHead(200, answer.headers);
              res.end(body);
            });
            return;
          }
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    });
    const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
    frontPorts.add(port);
    const url = new URL(S3_URL);
    url.port = String(port);
    return {
      url: url.toString().replace(/\/$/, ''),
      altered,
      hits,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  it('the same MinIO behind a CDN that turns a signed HEAD of an image name into a GET fails the Test with request_altered while every plain step passes', async () => {
    const cdn = await imageCdn();
    try {
      const names = await pair('cdn');
      const id = await s3Member(names, { endpoint: cdn.url });
      const result = await runTest(b, id);
      expect(result.ok).toBe(false);
      expect(step(result, 'images')).toMatchObject({ ok: false, code: 'request_altered' });
      for (const name of ['marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone']) expect(step(result, name), name).toMatchObject({ ok: true });
      // The stand-in did turn the copy's first call (a HEAD of a missing photo-named key) into a GET MinIO refused;
      // a plain name's HEAD answered 404, so that one refusal decided it (no repeat); its 403 is no rate limit.
      expect(cdn.altered).toEqual([{ status: 403 }]);
      expect((await stateOf(b, id))['tested_version']).toBeNull();
      expect((await stateOf(b, id))['last_test']).not.toHaveProperty('rateCodes');
      for (const bucket of names) expect((await minio.keys(bucket, 'st-probe/')).filter((key) => key.endsWith('.webp'))).toEqual([]);
    } finally {
      await cdn.close();
    }
  });

  it('the same MinIO behind a CDN that caches image answers fails the Test with request_altered: the deleted probe still answers while its plain twin is gone', async () => {
    const cdn = await imageCdn({ alter: 'none', cache: true });
    try {
      const names = await pair('cache');
      const id = await s3Member(names, { endpoint: cdn.url });
      const result = await runTest(b, id);
      expect(result.ok).toBe(false);
      expect(step(result, 'images')).toMatchObject({ ok: false, code: 'request_altered' });
      for (const name of ['marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone']) expect(step(result, name), name).toMatchObject({ ok: true });
      expect(cdn.altered).toEqual([]);
      // The answers after the DELETE came from the stand-in's copy; MinIO itself holds neither the probe nor its twin.
      expect(cdn.hits.length).toBeGreaterThanOrEqual(2);
      for (const bucket of names) expect(await minio.keys(bucket, 'st-probe/')).toEqual([]);
      expect((await stateOf(b, id))['tested_version']).toBeNull();
      expect((await stateOf(b, id))['last_test']).not.toHaveProperty('rateCodes');
    } finally {
      await cdn.close();
    }
  });

  it('the same MinIO behind the front seen live (only the first image HEAD altered, image answers cached) fails the Test with request_altered and keeps no rate code', async () => {
    const cdn = await imageCdn({ alter: 'first', cache: true });
    try {
      const names = await pair('live');
      const id = await s3Member(names, { endpoint: cdn.url });
      const result = await runTest(b, id);
      expect(step(result, 'images')).toMatchObject({ ok: false, code: 'request_altered' });
      expect(cdn.altered).toEqual([{ status: 403 }]);
      expect((await stateOf(b, id))['last_test']).not.toHaveProperty('rateCodes');
      // The failing Test left the store's breaker as it was.
      expect(await b.pool.lanes.breaker.read(id)).toMatchObject({ state: 'closed', fails: 0 });
    } finally {
      await cdn.close();
    }
  });

  it('a bucket with versioning on is refused (versioning_on), and a DELETE there leaves a version a plain HEAD misses (D14)', async () => {
    const names = await pair('versioned');
    await minio.versioningOn(names[1]);
    const id = await s3Member(names);
    const result = await runTest(b, id);
    expect(result.ok).toBe(false);
    expect(step(result, 'versioning')).toMatchObject({ ok: false, code: 'versioning_on' });
    expect((await stateOf(b, id))['bucket_verdict']).toMatchObject({ verdict: 'versioning_on' });

    // Why it is refused: after a DELETE the HEAD answers 404, yet the bytes are still there as a version.
    const key = photoVariantKey('210000000000000000', 1, 1080);
    expect((await minio.send('PUT', `/${names[1]}/${key}`, { body: 'kept bytes', headers: { 'content-type': 'image/webp' } })).status).toBe(200);
    expect((await minio.send('DELETE', `/${names[1]}/${key}`)).status).toBe(204);
    expect(await minio.head(names[1], key)).toBe(404);
    const versions = await minio.versions(names[1], key);
    expect(versions.filter((v) => !v.marker)).toHaveLength(1);
    expect(versions.filter((v) => v.marker)).toHaveLength(1);
  });

  it('keeps every delete target open once a mirror\'s bucket turns versioning on and its verdict is read again (D14)', async () => {
    const names = await pair('flipped');
    const id = await s3Member(names);
    await on(id);
    const user = await person(b);
    const p = await photo(b, user);
    expect(await copy(b, id, p)).toEqual({ outcome: 'copied' });
    await minio.versioningOn(names[1]);
    // A day later the verdict is stale and read again before the deletes.
    await b.redis.set(b.keys.storageVerdict(id), JSON.stringify({ at: Date.now() - 2 * DAY_MS, verdict: 'off' }));
    await deletePhoto(b.pg, user, p, 0);
    expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 0, failed: 1 });
    expect(await targets(b, p)).toContain(id);
    const { rows } = await b.db.admin.query<{ last_error: number }>(`SELECT last_error FROM storage_delete_targets WHERE member_id = $1 AND photo_id = $2`, [id, p]);
    expect(rows[0]!.last_error).toBe(9);
    for (const size of SIZES) expect(await minio.head(names[1], photoVariantKey(p, 1, size))).toBe(200);
  });

  it('a bucket with object lock is refused (object_lock_on)', async () => {
    const names = await pair('locked', { lock: true });
    const id = await s3Member(names);
    const result = await runTest(b, id);
    expect(result.ok).toBe(false);
    expect(step(result, 'objectLock')).toMatchObject({ ok: false, code: 'object_lock_on' });
  });

  it('a sync walk copies every size to the MinIO and a delete closes only by its proof: HEAD 404 with the mark answering (D9, D14)', async () => {
    const names = await pair('walk');
    const id = await s3Member(names);
    await on(id);
    const user = await person(b);
    const [kept, removed] = [await photo(b, user), await photo(b, user)];
    await applied(b);
    const walked = await walk(id, 'sync');
    expect(walked.last).toMatchObject({ outcome: 'ran', done: true, failed: 0 });
    for (const p of [kept, removed]) {
      for (const size of SIZES) expect((await minio.get(names[1], photoVariantKey(p, 1, size)))?.toString()).toBe(`v1-${size}-${p}`);
    }
    expect((await stateOf(b, id))['synced_at']).not.toBeNull();

    await deletePhoto(b.pg, user, removed, 0);
    expect(await targets(b, removed)).toContain(id);
    expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 1, failed: 0 });
    expect(await targets(b, removed)).not.toContain(id);
    for (const size of SIZES) expect(await minio.head(names[1], photoVariantKey(removed, 1, size))).toBe(404);
    for (const size of SIZES) expect(await minio.head(names[1], photoVariantKey(kept, 1, size))).toBe(200);
  });

  it('an encrypted copy is sealed (33 bytes more, the largest size only) and opens only under its own name', async () => {
    const names = await pair('sealed');
    const id = await s3Member(names, { encrypt: true });
    await on(id);
    const user = await person(b);
    const p = await photo(b, user);
    expect(await copy(b, id, p)).toEqual({ outcome: 'copied' });
    expect(await minio.keys(names[1], `p/${p}/`)).toEqual([photoVariantKey(p, 1, 1080)]);
    const sealed = (await minio.get(names[1], photoVariantKey(p, 1, 1080)))!;
    const plain = Buffer.from(`v1-1080-${p}`);
    expect(sealed.length).toBe(plain.length + 33);
    expect(sealed.includes(plain)).toBe(false);
    const view = b.pool.view()!;
    const member = view.members.get(id)!;
    expect(Buffer.from(openObject(member.dataKey!, sealedObjectAad(view.deploymentId, id, photoVariantKey(p, 1, 1080)), sealed))).toEqual(plain);
    expect(() => openObject(member.dataKey!, sealedObjectAad(view.deploymentId, id, photoVariantKey(p, 1, 640)), sealed)).toThrow();
  });

  it('the same buckets under another host name (127.0.0.1 and localhost) are found by the marks and the probe (D4)', async () => {
    const names = await pair('alias');
    const first = await s3Member(names);
    expect((await runTest(b, first)).ok).toBe(true);
    const alias = await s3Member(names, { endpoint: S3_URL.replace('127.0.0.1', 'localhost') });
    const result = await runTest(b, alias);
    expect(result.ok).toBe(false);
    expect(step(result, 'marks')).toMatchObject({ ok: false, code: 'location_taken' });
    expect(step(result, 'places')).toMatchObject({ ok: false, code: 'location_taken' });
    // The alias wrote no mark of its own.
    expect(await minio.keys(names[0], 'st-id/')).toHaveLength(1);
  });

  // ─── pure-ftpd ───────────────────────────────────────────────────────────

  describe.skipIf(!hasFtp)('pure-ftpd', () => {
    // Each member's folder is named for this run, so a run never meets an earlier run's marks.
    const folderOf = (id: number) => `st-${run}-${id}`;
    const disk = (id: number, rel = '') => join(FTP_HOME, folderOf(id), rel);
    const pinned = { tls: 'pin', certSha256: FTP_CERT_SHA256 };

    afterAll(() => {
      for (const home of [FTP_HOME, FTP_OTHER_HOME]) {
        if (!home || !existsSync(home)) continue;
        for (const name of readdirSync(home)) if (name.startsWith(`st-${run}-`)) rmSync(join(home, name), { recursive: true, force: true });
      }
    });

    async function ftpMember(settings: Record<string, unknown> = pinned) {
      const { rows } = await b.db.admin.query<{ next: number }>(`SELECT coalesce(max(id), 0) + 1 AS next FROM storage_members`);
      const added = await addFtpMember(b, { port: FTP_PORT, folder: `/${folderOf(rows[0]!.next)}`, username: FTP_USER, password: FTP_PASSWORD, settings });
      await b.pool.refresh(true);
      return added.id;
    }

    it('refuses its self-signed certificate unless pinned; pinned, the Test passes over MLSD and leaves only the mark (D12, D26)', async () => {
      const unpinned = await ftpMember({});
      const refused = await runTest(b, unpinned);
      expect(refused.ok).toBe(false);
      expect(step(refused, 'tls')).toMatchObject({ ok: false, code: 'cert_untrusted' });
      expect(step(refused, 'login')).toBeUndefined();

      const id = await ftpMember();
      const result = await runTest(b, id);
      expect(result.ok).toBe(true);
      const state = await stateOf(b, id);
      expect(state['last_test']).toMatchObject({ ok: true, listMode: 'mlsd', dedicated: true });
      expect(String(state['cert_pem'])).toContain('BEGIN CERTIFICATE');
      const mark = storageMarkKey(b.pool.view()!.deploymentId, state['mark'] as string);
      expect(existsSync(disk(id, mark))).toBe(true);
      // The mark, and the empty working folder copies write through.
      expect(readdirSync(disk(id)).sort()).toEqual(['st-id', 'tmp']);
      expect(readdirSync(disk(id, 'st-id'))).toHaveLength(1);
      expect(readdirSync(disk(id, 'tmp'))).toEqual([]);
    });

    it('copies sealed and of the largest size only, deletes by its proof, and never takes a listing cut at the server\'s limit as complete (O12, D14)', async () => {
      const id = await ftpMember();
      await on(id);
      const user = await person(b);
      const [p, crowded] = [await photo(b, user), await photo(b, user)];
      for (const photoId of [p, crowded]) expect(await copy(b, id, photoId)).toEqual({ outcome: 'copied' });
      const sealed = readFileSync(disk(id, ftpVariantPath(p, 1, 1080)));
      const plain = Buffer.from(`v1-1080-${p}`);
      expect(sealed.length).toBe(plain.length + 33);
      const view = b.pool.view()!;
      expect(Buffer.from(openObject(view.members.get(id)!.dataKey!, sealedObjectAad(view.deploymentId, id, photoVariantKey(p, 1, 1080)), sealed))).toEqual(plain);
      expect(readdirSync(disk(id, 'tmp'))).toEqual([]);

      await deletePhoto(b.pg, user, p, 0);
      expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 1, failed: 0 });
      expect(existsSync(disk(id, ftpVariantPath(p, 1, 1080)))).toBe(false);

      // The other photo's folder holds more entries than the server lists: its 226 says the output was truncated.
      if (FTP_LIST_LIMIT > 0) {
        const fillers = disk(id, ftpVariantPath(crowded, 1, 1080).replace(/\/[^/]+$/, ''));
        mkdirSync(fillers, { recursive: true });
        for (let i = 0; i <= FTP_LIST_LIMIT; i += 1) writeFileSync(join(fillers, `f${String(i).padStart(5, '0')}.dat`), '');
        await deletePhoto(b.pg, user, crowded, 0);
        expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 0, failed: 1 });
        expect(await targets(b, crowded)).toContain(id);
        const { rows } = await b.db.admin.query<{ last_error: number }>(`SELECT last_error FROM storage_delete_targets WHERE member_id = $1 AND photo_id = $2`, [id, crowded]);
        expect(rows[0]!.last_error).toBe(1);
        expect(existsSync(disk(id, ftpVariantPath(crowded, 1, 1080)))).toBe(false);
        for (const name of readdirSync(fillers)) if (name.endsWith('.dat')) rmSync(join(fillers, name));
        expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 1, failed: 0 });
        expect(await targets(b, crowded)).not.toContain(id);
      }
    });

    it('other credentials reaching another home: Needs a Test, the Test finds no mark, every target stays open (V26)', async () => {
      if (!FTP_OTHER_USER) return;
      const id = await ftpMember();
      await on(id);
      const user = await person(b);
      const p = await photo(b, user);
      await copy(b, id, p);
      await deletePhoto(b.pg, user, p, 0);
      await editMember(b, id, { secrets: { username: FTP_OTHER_USER, password: FTP_OTHER_PASSWORD } });
      await b.pool.refresh(true);
      expect(await deletes(b, id)).toEqual({ outcome: 'skipped', reason: 'needs_test' });
      const result = await runTest(b, id);
      expect(step(result, 'marks')).toMatchObject({ ok: false, code: 'mark_missing' });
      expect(await targets(b, p)).toContain(id);
      expect(existsSync(disk(id, ftpVariantPath(p, 1, 1080)))).toBe(true);
    });

    it('an empty walk deletes every copy by its proof, our folders, the mark last, then removes the member (D18)', async () => {
      const id = await ftpMember();
      await on(id);
      const user = await person(b);
      for (const p of [await photo(b, user), await photo(b, user)]) await copy(b, id, p);
      await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [id]);
      await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
      await b.pool.refresh(true);
      const walked = await walk(id, 'empty');
      expect(walked.last).toMatchObject({ outcome: 'ran', done: true });
      expect(readdirSync(disk(id))).toEqual([]);
      const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [id]);
      expect(rows[0]!.status).toBe(4);
    });
  });
});
