import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storageLocationSchemas } from '../../../src/index.js';
import {
  FakeObjectStorage,
  OutboundGuard,
  ProviderError,
  S3MemberDriver,
  StorageGrammarError,
  StorageLocationError,
  breakerOutcomeOf,
  classifyS3Error,
  createS3MemberDriver,
  storageDriverLane,
  memberBucketVerdict,
  type ObjectStorage,
  type StorageCallOutcome,
  type StorageDriverLane,
} from '../../../src/server/index.js';

const dep = 'a'.repeat(32);
const ownMark = `st-id/${dep}.${'b'.repeat(32)}`;
const id = '1287390234923410099';

const failure = (status: number, code: string | null) => new ProviderError('s3', `X ${status} ${code ?? ''}`, { status, code, retryable: false });

function recordingLane(): StorageDriverLane & { before: number; outcomes: StorageCallOutcome[] } {
  const lane = {
    before: 0,
    outcomes: [] as StorageCallOutcome[],
    async beforeCall() {
      lane.before += 1;
    },
    afterCall(outcome: StorageCallOutcome) {
      lane.outcomes.push(outcome);
    },
  };
  return lane;
}

describe('S3 error classes', () => {
  it.each<[string, number, string | null, string, string]>([
    ['generic', 403, 'AccessDenied', 'auth', 'auth'],
    ['arvan', 403, 'AccessDenied', 'rate_or_auth', 'rate_or_auth'],
    ['generic', 403, null, 'auth', 'auth'],
    ['arvan', 403, null, 'rate_or_auth', 'rate_or_auth'],
    ['arvan', 403, 'SignatureDoesNotMatch', 'auth', 'auth'],
    ['r2', 403, 'InvalidAccessKeyId', 'auth', 'auth'],
    ['minio', 404, 'NoSuchBucket', 'bucket_missing', 'bucket_missing'],
    ['minio', 403, 'RequestTimeTooSkewed', 'clock_skew', 'other'],
    ['r2', 503, 'SlowDown', 'throttle', 'throttle'],
    ['r2', 429, null, 'throttle', 'throttle'],
    ['r2', 503, null, 'throttle', 'throttle'],
    ['r2', 0, 'timeout', 'connection', 'connection'],
    ['r2', 0, 'tls', 'connection', 'connection'],
    ['r2', 0, 'address_refused', 'connection', 'connection'],
    ['r2', 301, 'redirect_refused', 'redirect_refused', 'connection'],
    ['r2', 200, 'too_large', 'too_large', 'other'],
    ['r2', 500, 'InternalError', 'other', 'other'],
  ])('%s %i %s is %s (breaker: %s)', (type, status, code, cls, outcome) => {
    const classed = classifyS3Error(type as 'r2', failure(status, code));
    expect(classed.cls).toBe(cls);
    expect(breakerOutcomeOf(classed.cls)).toBe(outcome);
  });

  it('never tells the breaker about a run that ended its own call', () => {
    expect(classifyS3Error('r2', failure(0, 'aborted')).cls).toBe('aborted');
    expect(breakerOutcomeOf('aborted')).toBeNull();
    expect(classifyS3Error('r2', new Error('x')).cls).toBe('other');
  });
});

describe('the S3 member driver', () => {
  const fake = new FakeObjectStorage();
  const driver = (lane = recordingLane(), primary = false, storage: ObjectStorage = fake) => ({
    lane,
    driver: new S3MemberDriver({ memberId: 3, type: 'minio', storage, buckets: { private: 'priv-bucket', media: 'media-bucket' }, primary, ownMark, timeoutMs: 1_000, lane }),
  });

  it('reads, writes and lists through its buckets, with a rate token and an outcome per call', async () => {
    const { driver: d, lane } = driver();
    await d.put('media', `p/${id}/1/1080.webp`, new Uint8Array(7), { contentType: 'image/webp' });
    expect(await d.head('media', `p/${id}/1/1080.webp`)).toEqual({ size: 7 });
    expect(await d.head('private', `p/${id}/1/1080.webp`)).toBeNull();
    expect((await d.get('media', `p/${id}/1/1080.webp`, { maxBytes: 100 }))?.length).toBe(7);
    expect(fake.keys('media-bucket')).toEqual([`p/${id}/1/1080.webp`]);
    for (let i = 2; i <= 4; i += 1) await d.put('media', `p/${id}/${i}/1080.webp`, new Uint8Array(1), { contentType: 'image/webp' });
    expect(lane.before).toBe(7);
    expect(lane.outcomes.every((o) => o.cls === 'ok' && o.memberId === 3)).toBe(true);
    const page = await d.list('media', 'p/', null);
    expect(page.items).toHaveLength(4);
    expect(page.next).toBeNull();
    expect(page.complete).toBe(true);
    await expect(d.head('folder', 'x')).rejects.toThrow(TypeError);
  });

  it('pages a listing by the last key', async () => {
    const paged: ObjectStorage = Object.assign(Object.create(fake) as ObjectStorage, {
      listObjects: (bucket: string, options: { startAfter?: string }) => fake.listObjects(bucket, { ...options, maxKeys: 2 }),
    });
    const { driver: d } = driver(recordingLane(), false, paged);
    const first = await d.list('media', 'p/', null);
    expect(first.next).toBe(`p/${id}/2/1080.webp`);
    const second = await d.list('media', 'p/', first.next);
    expect(second.items.map((i) => i.name)).toEqual([`p/${id}/3/1080.webp`, `p/${id}/4/1080.webp`]);
  });

  it('refuses a delete outside the grammar before any call', async () => {
    const { driver: d, lane } = driver();
    await fake.putObject('media-bucket', 'exports/1.zip', new Uint8Array(1), { contentType: 'application/zip' });
    for (const name of ['exports/1.zip', `u/${id}`, 'p/', `st-id/${dep}.${'c'.repeat(32)}`]) {
      await expect(d.delete('media', name)).rejects.toBeInstanceOf(StorageGrammarError);
    }
    expect(lane.before).toBe(0);
    expect(fake.keys('media-bucket')).toContain('exports/1.zip');
    await d.delete('media', `p/${id}/4/1080.webp`);
    await d.delete('media', ownMark);
    expect(lane.before).toBe(2);
    // Only the primary deletes uploads.
    await fake.putObject('priv-bucket', `u/${id}`, new Uint8Array(1), { contentType: 'image/jpeg' });
    const { driver: primary } = driver(recordingLane(), true);
    await primary.delete('private', `u/${id}`);
    expect(fake.keys('priv-bucket')).toEqual([]);
  });

  it('lists the marks of both buckets and counts the other names there', async () => {
    await fake.putObject('priv-bucket', ownMark, new Uint8Array(1), { contentType: 'application/json' });
    await fake.putObject('media-bucket', ownMark, new Uint8Array(1), { contentType: 'application/json' });
    await fake.putObject('media-bucket', `st-id/${'c'.repeat(32)}.${'d'.repeat(32)}`, new Uint8Array(1), { contentType: 'application/json' });
    await fake.putObject('media-bucket', 'st-id/readme.txt', new Uint8Array(1), { contentType: 'text/plain' });
    const { driver: d } = driver();
    const marks = await d.marks();
    expect(marks.others).toBe(1);
    expect(marks.marks).toEqual([
      { bucket: 'private', deploymentId: dep, mark: 'b'.repeat(32) },
      { bucket: 'media', deploymentId: dep, mark: 'b'.repeat(32) },
      { bucket: 'media', deploymentId: 'c'.repeat(32), mark: 'd'.repeat(32) },
    ]);
  });

  it('reads versioning and object lock of both buckets, and never calls AccessDenied there an auth failure', async () => {
    const { driver: d } = driver();
    expect(memberBucketVerdict('minio', await d.bucketStates()).verdict).toBe('off');
    fake.versioning.set('media-bucket', 'Enabled');
    expect(memberBucketVerdict('minio', await d.bucketStates()).verdict).toBe('versioning_on');
    fake.versioning.delete('media-bucket');
    const denying: ObjectStorage = Object.assign(Object.create(fake) as ObjectStorage, {
      getBucketVersioning: async () => Promise.reject(failure(403, 'AccessDenied')),
    });
    const lane = recordingLane();
    const { driver: denied } = driver(lane, false, denying);
    const states = await denied.bucketStates();
    expect(memberBucketVerdict('minio', states)).toMatchObject({ verdict: 'versioning_unknown', hint: 'bucket_read_actions' });
    expect(lane.outcomes.map((o) => o.cls)).not.toContain('auth');
    expect(lane.outcomes.filter((o) => o.op === 'bucket')).toHaveLength(4);
  });

  it('reports a failed call to the lane and still throws it', async () => {
    const broken: ObjectStorage = Object.assign(Object.create(fake) as ObjectStorage, { headObject: async () => Promise.reject(failure(403, 'AccessDenied')) });
    const lane = recordingLane();
    const { driver: d } = driver(lane, false, broken);
    await expect(d.head('media', 'p/1/1/320.webp')).rejects.toBeInstanceOf(ProviderError);
    expect(lane.outcomes[0]).toMatchObject({ op: 'head', cls: 'auth', code: 'AccessDenied', status: 403 });
    // A lane that cannot record never changes the provider's answer.
    const flaky: StorageDriverLane = { beforeCall: async () => undefined, afterCall: () => Promise.reject(new Error('valkey away')) };
    const quiet = new S3MemberDriver({ memberId: 3, type: 'minio', storage: fake, buckets: { private: 'priv-bucket', media: 'media-bucket' }, primary: false, ownMark, timeoutMs: 1_000, lane: flaky });
    await quiet.put('media', `p/${id}/9/1080.webp`, new Uint8Array(1), { contentType: 'image/webp' });
  });
});

describe('the driver lane', () => {
  it('takes a rate token before each call and reports every outcome to the share, the breaker and the Test', async () => {
    const taken: [number, number][] = [];
    const reports: [number, string, string | null][] = [];
    const durations: number[] = [];
    const seen: string[] = [];
    const lane = storageDriverLane({
      rps: 25,
      rate: { take: async (memberId, rate) => void taken.push([memberId, rate]) },
      breaker: { report: async (memberId, outcome, code) => reports.push([memberId, outcome, code]) },
      slowShare: { record: (_memberId, ms) => durations.push(ms) },
      onOutcome: (outcome) => seen.push(`${outcome.op}:${outcome.cls}:${outcome.code ?? ''}`),
    });
    const fake = new FakeObjectStorage();
    const denying: ObjectStorage = Object.assign(Object.create(fake) as ObjectStorage, { getObject: async () => Promise.reject(failure(403, 'AccessDenied')) });
    const d = new S3MemberDriver({ memberId: 8, type: 'arvan', storage: denying, buckets: { private: 'priv-bucket', media: 'media-bucket' }, primary: false, ownMark, timeoutMs: 1_000, lane });
    await d.put('media', `p/${id}/1/1080.webp`, new Uint8Array(1), { contentType: 'application/octet-stream' });
    await expect(d.get('media', `p/${id}/1/1080.webp`, { maxBytes: 10 })).rejects.toBeInstanceOf(ProviderError);
    const aborted: ObjectStorage = Object.assign(Object.create(fake) as ObjectStorage, { headObject: async () => Promise.reject(failure(0, 'aborted')) });
    const d2 = new S3MemberDriver({ memberId: 8, type: 'arvan', storage: aborted, buckets: { private: 'priv-bucket', media: 'media-bucket' }, primary: false, ownMark, timeoutMs: 1_000, lane });
    await expect(d2.head('media', `p/${id}/1/1080.webp`)).rejects.toBeInstanceOf(ProviderError);
    expect(taken).toEqual([[8, 25], [8, 25], [8, 25]]);
    expect(durations).toHaveLength(3);
    expect(seen).toEqual(['put:ok:', 'get:rate_or_auth:AccessDenied', 'head:aborted:aborted']);
    // The run's own abort never reaches the breaker.
    expect(reports).toEqual([[8, 'ok', null], [8, 'rate_or_auth', 'AccessDenied']]);
  });
});

describe('panel S3 members over the outbound guard', () => {
  let server: Server;
  let port = 0;
  const requests: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url} ${req.headers['host']}`);
      if (req.url?.includes('/7/')) {
        res.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-length': '3', 'content-type': 'image/webp' });
      res.end(req.method === 'HEAD' ? undefined : 'abc');
    });
    port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const location = () => storageLocationSchemas.generic.parse({ endpoint: `http://storage.example.com:${port}/tenant`, privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
  const settings = { pathStyle: true, timeoutMs: 2_000 };
  const secrets = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret-example' };

  it('refuse plain http unless the deployment allows it', () => {
    const guard = new OutboundGuard();
    expect(() => createS3MemberDriver({ memberId: 4, type: 'generic', location: location(), settings, secrets, guard, ownMark })).toThrow(StorageLocationError);
  });

  it('reach the member only at a checked address, under its own name', async () => {
    const guard = new OutboundGuard({ allowInsecure: true, rule: (address, p) => address === '127.0.0.1' && p === port, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    const d = createS3MemberDriver({ memberId: 4, type: 'generic', location: location(), settings, secrets, guard, ownMark });
    expect(await d.head('media', `p/${id}/1/1080.webp`)).toEqual({ size: 3 });
    expect(requests).toEqual([`HEAD /tenant/media-bucket/p/${id}/1/1080.webp storage.example.com:${port}`]);
    // A redirect is a configuration error, never followed and never retried.
    const redirected = await d.head('media', `p/${id}/7/1080.webp`).catch((e: unknown) => e);
    expect(redirected).toMatchObject({ code: 'redirect_refused', retryable: false });
    requests.length = 1;
    await d.close();
    const refusing = new OutboundGuard({ allowInsecure: true, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    const blocked = createS3MemberDriver({ memberId: 4, type: 'generic', location: location(), settings, secrets, guard: refusing, ownMark });
    const error = await blocked.head('media', `p/${id}/1/1080.webp`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('address_refused');
    expect(requests).toHaveLength(1);
    await blocked.close();
  });

  it('class a member that accepts and never answers as a connection timeout, heard by the breaker (review r1 #3, #15)', async () => {
    const held: Socket[] = [];
    const silent = createServer(() => undefined);
    silent.on('connection', (socket) => held.push(socket));
    const silentPort = await new Promise<number>((resolve) => silent.listen(0, '127.0.0.1', () => resolve((silent.address() as AddressInfo).port)));
    try {
      const reports: [number, string, string | null][] = [];
      const seen: string[] = [];
      const lane = storageDriverLane({
        rps: 25,
        rate: { take: async () => undefined },
        breaker: { report: async (memberId, outcome, code) => void reports.push([memberId, outcome, code]) },
        slowShare: { record: () => undefined },
        onOutcome: (outcome) => seen.push(`${outcome.cls}:${outcome.code ?? ''}`),
      });
      const guard = new OutboundGuard({ allowInsecure: true, rule: (address, p) => address === '127.0.0.1' && p === silentPort, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
      const silentLocation = storageLocationSchemas.generic.parse({ endpoint: `http://storage.example.com:${silentPort}/tenant`, privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
      const d = createS3MemberDriver({ memberId: 6, type: 'generic', location: silentLocation, settings: { pathStyle: true, timeoutMs: 1_000 }, secrets, guard, ownMark, lane });
      // The run goes on (its signal never ends): only the member's own timeout ends the call.
      const run = new AbortController();
      const started = Date.now();
      const error = await d.head('media', `p/${id}/1/1080.webp`, { signal: run.signal }).catch((e: unknown) => e);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe('timeout');
      expect(seen).toEqual(['connection:timeout']);
      expect(reports).toEqual([[6, 'connection', 'timeout']]);
      // The run's own end is still the run's abort, never a member failure.
      const ending = new AbortController();
      setTimeout(() => ending.abort(), 100);
      const aborted = await d.head('media', `p/${id}/2/1080.webp`, { signal: ending.signal }).catch((e: unknown) => e);
      expect((aborted as ProviderError).code).toBe('aborted');
      expect(reports).toHaveLength(1);
      await d.close();
    } finally {
      for (const socket of held) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it('derive R2 and ArvanCloud endpoints from their fields', () => {
    const guard = new OutboundGuard();
    const r2 = storageLocationSchemas.r2.parse({ accountId: '0123456789abcdef0123456789abcdef', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
    expect(() => createS3MemberDriver({ memberId: 5, type: 'r2', location: r2, settings, secrets, guard, ownMark })).not.toThrow();
  });
});
