import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FakeObjectStorage,
  ProviderError,
  S3Storage,
  S3_LIMITS,
  authorizationHeader,
  fetchWithTimeout,
  parseBucketVersioning,
  parseListObjects,
  parseObjectLock,
  type Fetch,
} from '../../src/server/index.js';

const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

async function caught(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProviderError) return error;
    throw error;
  }
  throw new Error('expected a ProviderError');
}

const listing = (body: string, extra = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>media</Name>${extra}${body}</ListBucketResult>`;

describe('ListObjectsV2 answers', () => {
  it('read keys (url-decoded when asked) and sizes, in order, with the truncation flag', () => {
    const body = listing(
      '<Contents><Key>p%2F1287390234923410099%2F1%2F320.webp</Key><LastModified>2026-11-30T00:00:00.000Z</LastModified><Size>31337</Size></Contents>' +
        '<Contents><Key>st-id/a+b%2Bc</Key><Size>8</Size></Contents>',
      '<EncodingType>url</EncodingType><IsTruncated>true</IsTruncated><KeyCount>2</KeyCount>',
    );
    expect(parseListObjects(body)).toEqual({
      items: [
        { key: 'p/1287390234923410099/1/320.webp', size: 31_337 },
        { key: 'st-id/a b+c', size: 8 },
      ],
      truncated: true,
    });
    // A store that ignores encoding-type answers raw keys; XML entities are read.
    expect(parseListObjects(listing('<Contents><Key>a&amp;b</Key><Size>1</Size></Contents><IsTruncated>false</IsTruncated>'))).toEqual({ items: [{ key: 'a&b', size: 1 }], truncated: false });
    expect(parseListObjects(listing(''))).toEqual({ items: [], truncated: false });
  });

  it('refuse a body that is not a listing', () => {
    for (const body of ['<Error><Code>AccessDenied</Code></Error>', '<html>proxy page</html>', listing('<Contents><Key>a</Key></Contents>'), listing('<Contents><Key>%E0%A4%A</Key><Size>1</Size></Contents>', '<EncodingType>url</EncodingType>'), '']) {
      expect(() => parseListObjects(body)).toThrow(ProviderError);
    }
  });

  it('read versioning and object lock answers', () => {
    expect(parseBucketVersioning('<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"/>')).toBeNull();
    expect(parseBucketVersioning('<?xml version="1.0"?><VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>')).toBe('Enabled');
    expect(parseBucketVersioning('<VersioningConfiguration><Status>Suspended</Status><MfaDelete>Disabled</MfaDelete></VersioningConfiguration>')).toBe('Suspended');
    expect(() => parseBucketVersioning('<VersioningConfiguration><Status>Weird</Status></VersioningConfiguration>')).toThrow(ProviderError);
    expect(() => parseBucketVersioning('<Error/>')).toThrow(ProviderError);
    expect(parseObjectLock('<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>')).toEqual({ enabled: true });
    expect(() => parseObjectLock('<ObjectLockConfiguration/>')).toThrow(ProviderError);
  });
});

describe('bucket-level requests', () => {
  const date = new Date('2013-05-24T00:00:00Z');

  it('sign as the AWS documentation examples do (a listing and a bare sub-resource)', () => {
    // The worked examples of AWS's Signature Version 4 documentation (examplebucket, us-east-1).
    const s3 = new S3Storage({ endpoint: 'https://s3.amazonaws.com', region: 'us-east-1', credentials, pathStyle: false, now: () => date });
    const sign = (url: URL) =>
      authorizationHeader({ method: 'GET', url, headers: { 'x-amz-content-sha256': EMPTY, 'x-amz-date': '20130524T000000Z' }, payloadHash: EMPTY, date, region: 'us-east-1', service: 's3', credentials });
    const list = s3.bucketUrl('examplebucket', [['max-keys', '2'], ['prefix', 'J']]);
    expect(list.toString()).toBe('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J');
    expect(sign(list)).toMatch(/Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
    const lifecycle = s3.bucketUrl('examplebucket', [['lifecycle', null]]);
    expect(lifecycle.toString()).toBe('https://examplebucket.s3.amazonaws.com/?lifecycle');
    expect(sign(lifecycle)).toMatch(/Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/);
  });

  it('list a page with the query it was asked, on the internal endpoint, path style', async () => {
    const seen: string[] = [];
    const s3 = new S3Storage({
      endpoint: 'https://storage.example.com',
      internalEndpoint: 'http://minio:9000/prefix',
      region: 'us-east-1',
      credentials,
      fetch: async (url) => {
        seen.push(String(url));
        return new Response(listing('<Contents><Key>p/1/1/320.webp</Key><Size>5</Size></Contents><IsTruncated>false</IsTruncated>', '<EncodingType>url</EncodingType>'));
      },
    });
    const page = await s3.listObjects('media', { prefix: 'p/', startAfter: 'p/0/1/320.webp', maxKeys: 500 });
    expect(page.items).toEqual([{ key: 'p/1/1/320.webp', size: 5 }]);
    expect(seen[0]).toBe('http://minio:9000/prefix/media?list-type=2&encoding-type=url&max-keys=500&prefix=p%2F&start-after=p%2F0%2F1%2F320.webp');
    await expect(s3.listObjects('media', { maxKeys: 1_001 })).rejects.toThrow(RangeError);
    await expect(s3.listObjects('media', { prefix: 'a b' })).rejects.toThrow(TypeError);
    await expect(s3.listObjects('media', { startAfter: '../x' })).rejects.toThrow(TypeError);
  });

  it('keep a host that already names the bucket in virtual-host style', () => {
    const s3 = new S3Storage({ endpoint: 'https://media-bucket.storage.example.com', region: 'auto', credentials, pathStyle: false });
    expect(s3.objectUrl('media-bucket', 'p/1/1/320.webp').toString()).toBe('https://media-bucket.storage.example.com/p/1/1/320.webp');
    expect(s3.objectUrl('other-bucket', 'p/1/1/320.webp').toString()).toBe('https://other-bucket.media-bucket.storage.example.com/p/1/1/320.webp');
    expect(s3.bucketUrl('media-bucket', [['versioning', null]]).toString()).toBe('https://media-bucket.storage.example.com/?versioning');
  });

  it('refuse folder-like keys for every operation', async () => {
    const s3 = new S3Storage({ endpoint: 'https://storage.example.com', region: 'auto', credentials, fetch: async () => new Response(null) });
    for (const key of ['p/1/', 'p/', '/p/1', 'p//1', 'p/./1']) {
      await expect(s3.headObject('media', key)).rejects.toThrow(TypeError);
      await expect(s3.deleteObject('media', key)).rejects.toThrow(TypeError);
      await expect(s3.putObject('media', key, new Uint8Array(1), { contentType: 'image/webp' })).rejects.toThrow(TypeError);
    }
  });
});

describe('caps, codes and signals', () => {
  const servers: Server[] = [];
  let base = '';
  let redirectTargetHits = 0;
  let targetPort = 0;
  let streamFinished: boolean | null = null;
  const rangesSeen: string[] = [];

  beforeAll(async () => {
    const target = createServer((_req, res) => {
      redirectTargetHits += 1;
      res.end('moved here');
    });
    servers.push(target);
    targetPort = await listen(target);
    const main = createServer((req, res) => {
      const path = req.url ?? '';
      if (path.startsWith('/media/redirect')) {
        res.writeHead(301, { location: `http://127.0.0.1:${targetPort}/media/redirect` });
        res.end();
      } else if (path.startsWith('/media/announced')) {
        res.writeHead(200, { 'content-length': '100000' });
        res.end(Buffer.alloc(100_000));
      } else if (path.startsWith('/media/streamed')) {
        res.writeHead(200); // chunked, no length announced
        let sent = 0;
        res.on('close', () => {
          streamFinished = res.writableFinished;
        });
        const push = () => {
          while (sent < 64_000_000) {
            sent += 16_384;
            if (!res.write(Buffer.alloc(16_384))) {
              res.once('drain', push);
              return;
            }
          }
          res.end();
        };
        res.on('error', () => undefined);
        push();
      } else if (path.startsWith('/media?versioning')) {
        res.writeHead(200);
        res.end(`<VersioningConfiguration>${' '.repeat(70_000)}</VersioningConfiguration>`);
      } else if (path.startsWith('/media/denied')) {
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end(
          '<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message><Key>p/1287390234923410099/1/320.webp</Key>' +
            '<BucketName>media</BucketName><AWSAccessKeyId>AKIAIOSFODNN7EXAMPLE</AWSAccessKeyId><CanonicalRequest>GET /media/p/1287390234923410099/1/320.webp</CanonicalRequest></Error>',
        );
      } else if (path.startsWith('/media/ranged')) {
        // A store that honours the range, one that ignores it, and an empty object.
        rangesSeen.push(req.headers['range'] ?? '');
        if (path.startsWith('/media/ranged-ignored')) {
          res.writeHead(200, { 'content-length': '5000' });
          res.end(Buffer.alloc(5_000, 4));
        } else if (path.startsWith('/media/ranged-empty')) {
          res.writeHead(416);
          res.end('<Error><Code>InvalidRange</Code></Error>');
        } else {
          res.writeHead(206, { 'content-range': 'bytes 0-63/5000', 'content-length': '64' });
          res.end(Buffer.alloc(64, 5));
        }
      } else if (path.startsWith('/media/hang')) {
        // Never answers.
      } else {
        res.end('ok');
      }
    });
    servers.push(main);
    base = `http://127.0.0.1:${await listen(main)}`;
  });

  afterAll(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  const client = (fetch?: Fetch) => new S3Storage({ endpoint: base, region: 'auto', credentials, ...(fetch ? { fetch } : {}), timeoutMs: 5_000 });

  it('never follow a redirect, so its target is never contacted (the deployment store included)', async () => {
    const error = await caught(client().headObject('media', 'redirect'));
    expect(error.code).toBe('redirect_refused');
    expect(error.retryable).toBe(false);
    expect((await caught(client().getObject('media', 'redirect'))).code).toBe('redirect_refused');
    expect((await caught(client().putObject('media', 'redirect', new Uint8Array(3), { contentType: 'image/webp' }))).code).toBe('redirect_refused');
    expect(redirectTargetHits).toBe(0);
  });

  it('read only the first bytes when asked, whether or not the store honours the range', async () => {
    rangesSeen.length = 0;
    expect(await client().getObject('media', 'ranged', { firstBytes: 64 })).toEqual(new Uint8Array(64).fill(5));
    expect(await client().getObject('media', 'ranged-ignored', { firstBytes: 64 })).toEqual(new Uint8Array(64).fill(4));
    expect(await client().getObject('media', 'ranged-empty', { firstBytes: 64 })).toEqual(new Uint8Array());
    expect(rangesSeen).toEqual(['bytes=0-63', 'bytes=0-63', 'bytes=0-63']);
    await expect(client().getObject('media', 'ranged', { firstBytes: 0 })).rejects.toThrow(RangeError);
    await expect(client().getObject('media', 'ranged', { firstBytes: 4_096 })).rejects.toThrow(RangeError);
  });

  it('refuse a content-length over the cap, and stop a longer body without reading it all', async () => {
    const announced = await caught(client().getObject('media', 'announced', { maxBytes: 1_000 }));
    expect(announced.code).toBe('too_large');
    expect(announced.retryable).toBe(false);
    const streamed = await caught(client().getObject('media', 'streamed', { maxBytes: 64 * 1_024 }));
    expect(streamed.code).toBe('too_large');
    // The reader gave up: the 64 MB answer was cut off long before its end.
    for (let i = 0; i < 50 && streamFinished === null; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(streamFinished).toBe(false);
    expect((await client().getObject('media', 'small', { maxBytes: 2 }))?.length).toBe(2);
    await expect(client().getObject('media', 'small', { maxBytes: -1 })).rejects.toThrow(RangeError);
  });

  it('refuse a bucket-level answer over 64 KB', async () => {
    expect(S3_LIMITS.bucketBytes).toBe(65_536);
    expect((await caught(client().getBucketVersioning('media'))).code).toBe('too_large');
  });

  it('read an error code from at most 2 KB of the body, and never put the body in the error', async () => {
    let pulled = 0;
    const huge: Fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 512;
            controller.enqueue(new TextEncoder().encode(pulled === 512 ? `<Error><Code>SlowDown</Code>${' '.repeat(480)}` : ' '.repeat(512)));
            if (pulled > 1_000_000) controller.close();
          },
        }),
        { status: 503 },
      );
    const error = await caught(client(huge).getObject('media', 'p/1/1/320.webp'));
    expect(error.code).toBe('SlowDown');
    expect(error.retryable).toBe(true);
    // The reader stops at 2 KB; the stream may have pulled a few chunks ahead, never the megabyte.
    expect(pulled).toBeLessThanOrEqual(S3_LIMITS.errorBytes + 4 * 512);
    const denied = await caught(client().getObject('media', 'denied'));
    expect(denied.message).toBe('s3: GET 403 AccessDenied');
    expect(denied.code).toBe('AccessDenied');
    expect(denied.status).toBe(403);
    const text = [denied.message, String(denied), JSON.stringify(denied), denied.stack ?? ''].join('\n');
    for (const secret of ['p/1287390234923410099', '<BucketName>', 'AKIAIOSFODNN7EXAMPLE', 'CanonicalRequest', '127.0.0.1']) expect(text).not.toContain(secret);
    expect((await caught(client().headObject('media', 'denied'))).message).toBe('s3: HEAD 403');
  });

  it('name no host when a store cannot be reached', async () => {
    const spare = createServer();
    const port = await listen(spare);
    await new Promise<void>((resolve) => spare.close(() => resolve()));
    const closed = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, region: 'auto', credentials, timeoutMs: 2_000 });
    const error = await caught(closed.headObject('secret-bucket', 'p/1287390234923410099/1/320.webp'));
    expect(error.code).toBe('refused');
    expect(error.retryable).toBe(true);
    expect(error.cause).toBeUndefined();
    expect(`${error.message}${error.stack ?? ''}`).not.toMatch(/127\.0\.0\.1|secret-bucket|1287390234923410099/);
  });

  it('end a request in flight when the caller aborts', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const started = Date.now();
    const error = await caught(client().getObject('media', 'hang', { signal: controller.signal }));
    expect(error.code).toBe('aborted');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('keep the timeout alongside a caller signal', async () => {
    const quick = new S3Storage({ endpoint: base, region: 'auto', credentials, timeoutMs: 100 });
    const error = await caught(quick.headObject('media', 'hang', { signal: new AbortController().signal }));
    expect(error.code).toBe('timeout');
    let received: AbortSignal | undefined;
    await fetchWithTimeout(
      async (_url, init) => {
        received = init?.signal ?? undefined;
        return new Response(null);
      },
      'https://storage.example.com',
      { signal: new AbortController().signal },
      1_000,
    );
    expect(received).toBeDefined();
    expect(received!.aborted).toBe(false);
  });

  it('send no metadata with a copy', async () => {
    const seen: Record<string, string>[] = [];
    await client(async (_url, init) => {
      seen.push(init?.headers as Record<string, string>);
      return new Response(null);
    }).putObject('media', 'p/1/1/320.webp', new Uint8Array(4), { contentType: 'image/webp', cacheControl: 'public, max-age=60' });
    expect(Object.keys(seen[0]!).filter((name) => name.startsWith('x-amz-meta'))).toEqual([]);
    expect(seen[0]!['cache-control']).toBe('public, max-age=60');
  });
});

describe('the fake store', () => {
  it('lists pages after a key, and answers versioning, object lock and the read cap', async () => {
    const fake = new FakeObjectStorage();
    for (const key of ['p/1/1/320.webp', 'p/1/1/640.webp', 'p/2/1/320.webp', 'u/3', 'st-id/x']) await fake.putObject('media', key, new Uint8Array(key.length), { contentType: 'image/webp' });
    const first = await fake.listObjects('media', { prefix: 'p/', maxKeys: 2 });
    expect(first).toEqual({ items: [{ key: 'p/1/1/320.webp', size: 14 }, { key: 'p/1/1/640.webp', size: 14 }], truncated: true });
    expect(await fake.listObjects('media', { prefix: 'p/', startAfter: 'p/1/1/640.webp' })).toEqual({ items: [{ key: 'p/2/1/320.webp', size: 14 }], truncated: false });
    expect(await fake.getBucketVersioning('media')).toBeNull();
    fake.versioning.set('media', 'Suspended');
    expect(await fake.getBucketVersioning('media')).toBe('Suspended');
    expect((await caught(fake.getObjectLockConfiguration('media'))).code).toBe('ObjectLockConfigurationNotFoundError');
    fake.objectLock.set('media', true);
    expect(await fake.getObjectLockConfiguration('media')).toEqual({ enabled: true });
    expect((await caught(fake.getObject('media', 'p/1/1/320.webp', { maxBytes: 4 }))).code).toBe('too_large');
  });
});
