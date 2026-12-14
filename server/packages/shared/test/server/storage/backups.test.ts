import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_BACKUP_PART_BYTES, storageBackupState, storageBackupWorst } from '../../../src/index.js';
import {
  BACKUP_READ_BYTES,
  FakeObjectStorage,
  S3MemberDriver,
  S3Storage,
  StorageGrammarError,
  isLocalRead,
  openBackupFile,
  parseListUploads,
  storageDriverLane,
  storageMarkKey,
  streamedRange,
  streamTimeoutMs,
  type StorageCallOutcome,
  type StorageFileSource,
  type StreamCallOptions,
  type StreamedBody,
  type UploadedPart,
} from '../../../src/server/index.js';

/**
 * The database backup copies' shared parts: a file opened once and read in 64 KiB chunks by position (its size
 * checked, a read that fails is `local_read`), the S3 driver's streamed PUT and multipart upload against a scripted
 * store on this machine (what it receives, part by part, signed with each part's digest; a part sent again after a
 * retryable failure; the completion's own time limit; the upload aborted on a failure; the uploads left in progress
 * found and aborted), what the member's lane hears of it, and the card's state.
 */

const HOUR = 3_600_000;
const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const deployment = 'a'.repeat(32);
const ownMark = storageMarkKey(deployment, 'b'.repeat(32));
const file = 'app-20261214T031700Z.dump.gpg';
const KEY = `db/${deployment}/${file}`;

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

interface Seen {
  method: string;
  path: string;
  query: string;
  length: string | undefined;
  chunked: boolean;
  hash: string | undefined;
  body: Buffer;
}

describe('a backup file streamed to an S3 member', () => {
  let server: Server;
  let base: string;
  let dir: string;
  const seen: Seen[] = [];
  /** How the scripted store answers the next requests of a kind. */
  const script: {
    /** The part of this number fails `times` times (then answers), with this status and code. */
    failPart?: { number: number; times: number; status: number; code: string };
    completeError?: boolean;
    /** The completion answers after this long. */
    completeDelayMs?: number;
    /** The pages of `GET ?uploads` (keys and ids), in order; the last one is not truncated. */
    uploads?: { key: string; uploadId: string }[][];
    /** Aborts of these upload ids answer 500. */
    abortFails?: Set<string>;
    /** Uploads in progress listed as MinIO lists them (a prefix shows only the uploads of that exact key; none
     * shows all), one page; an abort that answers takes its upload out. */
    uploadsExact?: { key: string; uploadId: string }[];
  } = {};

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        const body = Buffer.concat(chunks);
        seen.push({
          method: req.method ?? '',
          path: url.pathname,
          query: url.search,
          length: req.headers['content-length'],
          chunked: req.headers['transfer-encoding'] !== undefined,
          hash: req.headers['x-amz-content-sha256'] as string | undefined,
          body,
        });
        if (req.method === 'POST' && url.searchParams.has('uploads')) {
          res.end('<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>priv</Bucket><Key>k</Key><UploadId>up.1~x</UploadId></InitiateMultipartUploadResult>');
          return;
        }
        if (req.method === 'GET' && url.searchParams.has('uploads') && script.uploadsExact) {
          const prefix = url.searchParams.get('prefix') ?? '';
          const listed = script.uploadsExact.filter((u) => prefix === '' || u.key === prefix);
          res.end(
            `<?xml version="1.0"?><ListMultipartUploadsResult><Bucket>priv</Bucket><EncodingType>url</EncodingType>${listed
              .map((u) => `<Upload><Key>${encodeURIComponent(u.key).replace(/%2F/g, '/')}</Key><UploadId>${u.uploadId}</UploadId></Upload>`)
              .join('')}<IsTruncated>false</IsTruncated></ListMultipartUploadsResult>`,
          );
          return;
        }
        if (req.method === 'GET' && url.searchParams.has('uploads')) {
          const pages = script.uploads ?? [[]];
          const at = Number(url.searchParams.get('upload-id-marker')?.slice(5) ?? '0');
          const page = pages[at] ?? [];
          const truncated = at + 1 < pages.length;
          const enc = (v: string) => encodeURIComponent(v).replace(/%2F/g, '/');
          res.end(
            `<?xml version="1.0"?><ListMultipartUploadsResult><Bucket>priv</Bucket><EncodingType>url</EncodingType>${page
              .map((u) => `<Upload><Key>${enc(u.key)}</Key><UploadId>${u.uploadId}</UploadId></Upload>`)
              .join('')}<IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextKeyMarker>k</NextKeyMarker><NextUploadIdMarker>page-${at + 1}</NextUploadIdMarker>` : ''}</ListMultipartUploadsResult>`,
          );
          return;
        }
        if (req.method === 'PUT' && url.searchParams.has('partNumber')) {
          const fail = script.failPart;
          if (fail?.number === Number(url.searchParams.get('partNumber')) && fail.times > 0) {
            fail.times -= 1;
            res.statusCode = fail.status;
            res.end(`<Error><Code>${fail.code}</Code></Error>`);
            return;
          }
          res.setHeader('etag', `"${sha(body).slice(0, 32)}"`);
          res.end();
          return;
        }
        if (req.method === 'POST' && url.searchParams.has('uploadId')) {
          const answer = () =>
            res.end(script.completeError ? '<Error><Code>InternalError</Code><Message>x</Message></Error>' : '<CompleteMultipartUploadResult><ETag>"x"</ETag></CompleteMultipartUploadResult>');
          if (script.completeDelayMs) setTimeout(answer, script.completeDelayMs);
          else answer();
          return;
        }
        if (req.method === 'DELETE' && script.abortFails?.has(url.searchParams.get('uploadId') ?? '')) {
          res.statusCode = 500;
          res.end('<Error><Code>InternalError</Code></Error>');
          return;
        }
        if (req.method === 'DELETE' && script.uploadsExact) {
          const id = url.searchParams.get('uploadId');
          script.uploadsExact = script.uploadsExact.filter((u) => u.uploadId !== id);
        }
        res.statusCode = req.method === 'DELETE' ? 204 : 200;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dir = mkdtempSync(join(tmpdir(), 'st-shared-backups-'));
  });

  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    seen.length = 0;
    for (const key of Object.keys(script) as (keyof typeof script)[]) delete script[key];
  });

  const opened: { close(): Promise<void> }[] = [];
  afterAll(async () => {
    for (const o of opened) await o.close();
  });

  function driver(primary = false, extra: { outcomes?: StorageCallOutcome[]; slow?: number[]; timeoutMs?: number; storage?: S3Storage | FakeObjectStorage } = {}): S3MemberDriver {
    const storage = extra.storage ?? new S3Storage({ endpoint: base, region: 'us-east-1', credentials, pathStyle: true, timeoutMs: 5_000 });
    const lane = storageDriverLane({
      rate: { take: async () => undefined },
      rps: 100,
      slowShare: { record: (_id, ms) => void extra.slow?.push(ms) },
      onOutcome: (outcome) => void extra.outcomes?.push(outcome),
    });
    return new S3MemberDriver({ memberId: 2, type: 'generic', storage, buckets: { private: 'priv', media: 'med' }, primary, ownMark, timeoutMs: extra.timeoutMs ?? 5_000, lane, partRetryDelaysMs: [1, 1, 1] });
  }

  function source(size: number): { bytes: Buffer; path: string } {
    const bytes = randomBytes(size);
    const path = join(dir, `f${size}-${randomBytes(4).toString('hex')}`);
    writeFileSync(path, bytes);
    return { bytes, path };
  }

  async function open(path: string, size: number) {
    const src = await openBackupFile(path, size);
    opened.push(src);
    return src;
  }

  it('opens a file once and reads it in chunks of at most 64 KiB by position, and hashes a range in one pass', async () => {
    const { bytes, path } = source(200_000);
    const src = await open(path, bytes.length);
    let largest = 0;
    let total = 0;
    for await (const chunk of src.read(0, bytes.length)) {
      largest = Math.max(largest, chunk.length);
      total += chunk.length;
    }
    expect(largest).toBe(BACKUP_READ_BYTES);
    expect(total).toBe(bytes.length);
    const range = await streamedRange(src, 1_000, 101_000);
    expect(range.size).toBe(100_000);
    expect(range.sha256).toBe(sha(bytes.subarray(1_000, 101_000)));
    expect(src.failure).toBeNull();
    expect(streamTimeoutMs(15_000, 16 * 1024 * 1024)).toBe(15_000 + 128_000);
  });

  it('answers local_read when the file is not as listed: another size, gone, shortened while open, or closed', async () => {
    const { bytes, path } = source(150_000);
    await expect(openBackupFile(path, bytes.length + 10)).rejects.toMatchObject({ code: 'local_read', errno: 'ESIZE' });
    await expect(openBackupFile(join(dir, 'gone'), 10)).rejects.toMatchObject({ code: 'local_read', errno: 'ENOENT' });
    await expect(openBackupFile(dir, 0)).rejects.toMatchObject({ code: 'local_read' });
    // Shortened after it was opened: the reads of its handle come back short.
    const src = await open(path, bytes.length);
    truncateSync(path, 70_000);
    const failed = await streamedRange(src, 0, bytes.length).catch((error: unknown) => error);
    expect(isLocalRead(failed)).toBe(true);
    expect(failed).toMatchObject({ code: 'local_read', errno: 'ESHORT' });
    expect(src.failure).toBe(failed);
    // Its message names no path.
    expect(String((failed as Error).message)).not.toContain(dir);
    // A closed one reads nothing.
    writeFileSync(path, bytes);
    const again = await open(path, bytes.length);
    await again.close();
    expect(() => again.read(0, 10)).toThrow(expect.objectContaining({ code: 'local_read', errno: 'ECLOSED' }));
  });

  it('sends a file under 16 MiB in one PUT with its length and digest, never chunked', async () => {
    const { bytes, path } = source(100_000);
    await driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' });
    expect(seen.map((r) => `${r.method} ${r.path}${r.query}`)).toEqual([`PUT /priv/${KEY}`]);
    expect(seen[0]).toMatchObject({ length: '100000', chunked: false, hash: sha(bytes) });
    expect(seen[0]!.body.equals(bytes)).toBe(true);
  });

  it('sends a larger file as a multipart upload in 16 MiB parts, each signed with its own digest, then completes it', async () => {
    const { bytes, path } = source(STORAGE_BACKUP_PART_BYTES + 5);
    await driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' });
    expect(seen.map((r) => `${r.method} ${r.query}`)).toEqual(['POST ?uploads', 'PUT ?partNumber=1&uploadId=up.1~x', 'PUT ?partNumber=2&uploadId=up.1~x', 'POST ?uploadId=up.1~x']);
    const [, one, two, complete] = seen;
    expect(one).toMatchObject({ length: String(STORAGE_BACKUP_PART_BYTES), chunked: false, hash: sha(bytes.subarray(0, STORAGE_BACKUP_PART_BYTES)) });
    expect(two).toMatchObject({ length: '5', hash: sha(bytes.subarray(STORAGE_BACKUP_PART_BYTES)) });
    expect(Buffer.concat([one!.body, two!.body]).equals(bytes)).toBe(true);
    expect(complete!.body.toString()).toBe(
      `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"${sha(one!.body).slice(0, 32)}"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"${sha(two!.body).slice(0, 32)}"</ETag></Part></CompleteMultipartUpload>`,
    );
  });

  it('aborts the upload when a part fails, and when the completion answers an error in a 200', async () => {
    const { bytes, path } = source(STORAGE_BACKUP_PART_BYTES + 5);
    script.failPart = { number: 2, times: 1, status: 403, code: 'AccessDenied' };
    await expect(driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' })).rejects.toMatchObject({ status: 403 });
    // Not retryable: sent once, then the upload is aborted.
    expect(seen.map((r) => `${r.method} ${r.query}`)).toEqual(['POST ?uploads', 'PUT ?partNumber=1&uploadId=up.1~x', 'PUT ?partNumber=2&uploadId=up.1~x', 'DELETE ?uploadId=up.1~x']);
    seen.length = 0;
    delete script.failPart;
    script.completeError = true;
    await expect(driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' })).rejects.toMatchObject({ code: 'InternalError' });
    expect(seen.map((r) => r.method)).toEqual(['POST', 'PUT', 'PUT', 'POST', 'DELETE']);
  });

  it('sends a part again after a retryable failure, three more times at most, then aborts the upload', async () => {
    const { bytes, path } = source(STORAGE_BACKUP_PART_BYTES + 5);
    const parts = () => seen.filter((r) => r.method === 'PUT').map((r) => r.query.slice(0, 13));
    script.failPart = { number: 2, times: 3, status: 503, code: 'SlowDown' };
    await driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' });
    expect(parts()).toEqual(['?partNumber=1', '?partNumber=2', '?partNumber=2', '?partNumber=2', '?partNumber=2']);
    // Each try sends the same bytes, read again from the file.
    for (const r of seen.filter((x) => x.query.startsWith('?partNumber=2'))) expect(r.body.equals(bytes.subarray(STORAGE_BACKUP_PART_BYTES))).toBe(true);
    expect(seen.at(-1)).toMatchObject({ method: 'POST', query: '?uploadId=up.1~x' });
    seen.length = 0;
    script.failPart = { number: 1, times: 4, status: 500, code: 'InternalError' };
    await expect(driver().putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' })).rejects.toMatchObject({ status: 500 });
    expect(parts()).toEqual(['?partNumber=1', '?partNumber=1', '?partNumber=1', '?partNumber=1']);
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', query: '?uploadId=up.1~x' });
  });

  it('gives the completion four times a whole part\'s time limit, and the client keeps to the time it is given', async () => {
    // What the driver hands the client: each part its own size's limit, the completion four times a whole part's.
    const limits: { op: string; timeoutMs: number | undefined }[] = [];
    const recording = new (class extends FakeObjectStorage {
      override async uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: StreamedBody, options?: StreamCallOptions) {
        limits.push({ op: 'part', timeoutMs: options?.timeoutMs });
        return super.uploadPart(bucket, key, uploadId, partNumber, body);
      }
      override async completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: readonly UploadedPart[], options?: StreamCallOptions) {
        limits.push({ op: 'complete', timeoutMs: options?.timeoutMs });
        return super.completeMultipartUpload(bucket, key, uploadId, parts);
      }
    })();
    const { bytes, path } = source(STORAGE_BACKUP_PART_BYTES + 5);
    await driver(false, { storage: recording, timeoutMs: 7_000 }).putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' });
    expect(limits).toEqual([
      { op: 'part', timeoutMs: streamTimeoutMs(7_000, STORAGE_BACKUP_PART_BYTES) },
      { op: 'part', timeoutMs: streamTimeoutMs(7_000, 5) },
      { op: 'complete', timeoutMs: 4 * streamTimeoutMs(7_000, STORAGE_BACKUP_PART_BYTES) },
    ]);
    // The client: a completion answering after 300 ms passes with a longer limit than its own 50 ms, and ends at a shorter one.
    const client = new S3Storage({ endpoint: base, region: 'us-east-1', credentials, pathStyle: true, timeoutMs: 50 });
    script.completeDelayMs = 300;
    await client.completeMultipartUpload('priv', KEY, 'up.1~x', [{ partNumber: 1, etag: '"x"' }], { timeoutMs: 5_000 });
    await expect(client.completeMultipartUpload('priv', KEY, 'up.1~x', [{ partNumber: 1, etag: '"x"' }], { timeoutMs: 100 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('reports a failed read of the local file to no lane (no breaker, health or slow share) and answers local_read', async () => {
    const { bytes, path } = source(100_000);
    const real = await open(path, bytes.length);
    // The file is shortened between the hashing pass and the request's own read of it.
    let reads = 0;
    const src: StorageFileSource = {
      size: real.size,
      get failure() {
        return real.failure;
      },
      read(start, end) {
        reads += 1;
        if (reads === 2) truncateSync(path, 1_000);
        return real.read(start, end);
      },
    };
    const outcomes: StorageCallOutcome[] = [];
    const slow: number[] = [];
    const failed = await driver(false, { outcomes, slow })
      .putFile('private', KEY, src, { contentType: 'application/octet-stream' })
      .catch((error: unknown) => error);
    expect(failed).toMatchObject({ code: 'local_read', errno: 'ESHORT' });
    expect(outcomes).toEqual([]);
    expect(slow).toEqual([]);
  });

  it('leaves streamed calls out of the slow share; other calls of the member stay in it', async () => {
    const { bytes, path } = source(100_000);
    const outcomes: StorageCallOutcome[] = [];
    const slow: number[] = [];
    const d = driver(false, { outcomes, slow });
    await d.putFile('private', KEY, await open(path, bytes.length), { contentType: 'application/octet-stream' });
    expect(outcomes).toMatchObject([{ op: 'put', cls: 'ok', streamed: true }]);
    expect(slow).toEqual([]);
    await d.head('private', KEY);
    expect(outcomes[1]).toMatchObject({ op: 'head', cls: 'ok' });
    expect(outcomes[1]!.streamed).toBeUndefined();
    expect(slow).toHaveLength(1);
  });

  it('aborts the multipart uploads left in progress under this deployment\'s backup names only, page by page', async () => {
    const other = `db/${'c'.repeat(32)}/${file}`;
    script.uploads = [
      [
        { key: KEY, uploadId: 'left.1' },
        { key: other, uploadId: 'theirs.1' },
        { key: `db/${deployment}/notes.txt`, uploadId: 'odd.1' },
      ],
      [
        { key: `db/${deployment}/app-20261213T031700Z.dump.gpg`, uploadId: 'left.2' },
        { key: 'p/1/1/320.webp', uploadId: 'photo.1' },
      ],
    ];
    script.abortFails = new Set(['left.2']);
    expect(await driver().abortBackupUploads([])).toEqual({ found: 2, failed: 1, cleared: [] });
    const lists = seen.filter((r) => r.method === 'GET');
    expect(lists).toHaveLength(2);
    expect(new URLSearchParams(lists[0]!.query).get('prefix')).toBe(`db/${deployment}/`);
    expect(new URLSearchParams(lists[1]!.query).get('upload-id-marker')).toBe('page-1');
    expect(seen.filter((r) => r.method === 'DELETE').map((r) => `${r.path}${r.query}`)).toEqual([`/priv/${KEY}?uploadId=left.1`, `/priv/db/${deployment}/app-20261213T031700Z.dump.gpg?uploadId=left.2`]);
    // The deployment store has no backup copies: nothing is listed there.
    seen.length = 0;
    expect(await driver(true).abortBackupUploads([KEY])).toEqual({ found: 0, failed: 0, cleared: [] });
    expect(seen).toEqual([]);
  });

  it('aborts by each pending name\'s exact listing what a folder listing does not show, and clears a name once none is left', async () => {
    const second = `db/${deployment}/app-20261213T031700Z.dump.gpg`;
    const third = `db/${deployment}/app-20261212T031700Z.dump.gpg`;
    script.uploadsExact = [
      { key: KEY, uploadId: 'left.1' },
      { key: second, uploadId: 'left.2' },
    ];
    script.abortFails = new Set(['left.2']);
    // A name of no backup grammar (or another deployment's) is never listed: it only leaves the set.
    const stray = `db/${'c'.repeat(32)}/${file}`;
    expect(await driver().abortBackupUploads([KEY, second, third, stray, KEY])).toEqual({ found: 2, failed: 1, cleared: [KEY, third, stray] });
    const requests = seen.map((r) => `${r.method} ${r.method === 'GET' ? new URLSearchParams(r.query).get('prefix') : `${r.path}${r.query}`}`);
    expect(requests).toEqual([
      // The folder prefix lists nothing on this store.
      `GET db/${deployment}/`,
      // The first name: found, aborted, listed again and gone.
      `GET ${KEY}`,
      `DELETE /priv/${KEY}?uploadId=left.1`,
      `GET ${KEY}`,
      // The second: its abort refused, kept.
      `GET ${second}`,
      `DELETE /priv/${second}?uploadId=left.2`,
      // The third: nothing in progress.
      `GET ${third}`,
    ]);
    expect(script.uploadsExact).toEqual([{ key: second, uploadId: 'left.2' }]);
    // The refused one again, answered now: cleared.
    script.abortFails = new Set();
    expect(await driver().abortBackupUploads([second])).toEqual({ found: 1, failed: 0, cleared: [second] });
    expect(script.uploadsExact).toEqual([]);
  });

  it('aborts under a pending name only the uploads whose key is that name, and keeps a name whose listing does not end', async () => {
    // A store that honours prefixes lists a longer key under the name too: it is not the name's, and stays.
    script.uploads = [[{ key: `${KEY}.x`, uploadId: 'longer.1' }]];
    expect(await driver().abortBackupUploads([KEY])).toEqual({ found: 0, failed: 0, cleared: [KEY] });
    expect(seen.filter((r) => r.method === 'DELETE')).toEqual([]);
    // A listing still truncated after 10 pages proves nothing: the name stays.
    seen.length = 0;
    script.uploads = Array.from({ length: 11 }, () => [{ key: `${KEY}.x`, uploadId: 'longer.1' }]);
    expect(await driver().abortBackupUploads([KEY])).toEqual({ found: 0, failed: 0, cleared: [] });
  });

  it('reads a list of uploads in progress strictly', () => {
    expect(parseListUploads('<ListMultipartUploadsResult><EncodingType>url</EncodingType><Upload><Key>db/a%20b</Key><UploadId>u1</UploadId></Upload><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>')).toEqual({
      uploads: [{ key: 'db/a b', uploadId: 'u1' }],
      next: null,
    });
    for (const bad of [
      '<ListBucketResult></ListBucketResult>',
      '<ListMultipartUploadsResult><Upload><Key>k</Key></Upload></ListMultipartUploadsResult>',
      '<ListMultipartUploadsResult><IsTruncated>true</IsTruncated></ListMultipartUploadsResult>',
      '<ListMultipartUploadsResult><EncodingType>url</EncodingType><Upload><Key>%E0%A4%A</Key><UploadId>u</UploadId></Upload></ListMultipartUploadsResult>',
    ]) {
      expect(() => parseListUploads(bad)).toThrow(expect.objectContaining({ code: 'bad_response' }));
    }
  });

  it('refuses a name outside the backup grammar, the media bucket and the deployment store before any request', async () => {
    const { bytes, path } = source(10);
    const src = await open(path, bytes.length);
    for (const [d, bucket, name] of [
      [driver(), 'private', `db/${'c'.repeat(32)}/${file}`],
      [driver(), 'private', `p/1/1/320.webp`],
      [driver(), 'media', KEY],
      [driver(true), 'private', KEY],
    ] as const) {
      await expect(d.putFile(bucket, name, src, { contentType: 'application/octet-stream' })).rejects.toBeInstanceOf(StorageGrammarError);
    }
    expect(seen).toEqual([]);
  });
});

describe('a marked store\'s backup state', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const run = (endedAgo: number, took = 10 * 60_000) => ({ startedMs: now - endedAgo - took, finishedMs: now - endedAgo });

  it('is failing after a failed attempt, whatever it holds', () => {
    expect(storageBackupState({ newestStampMs: now, lastAttempt: { ok: false }, doneRuns: [], nowMs: now })).toBe('failing');
  });

  it('is late when a done run of the last 26 hours is not there 2 hours after it ended', () => {
    const r = run(3 * HOUR);
    expect(storageBackupState({ newestStampMs: r.startedMs - 86_400_000, lastAttempt: { ok: true }, doneRuns: [r], nowMs: now })).toBe('late');
    expect(storageBackupState({ newestStampMs: null, lastAttempt: null, doneRuns: [r], nowMs: now })).toBe('late');
    // Its file is there (stamped after the run began, to the second).
    expect(storageBackupState({ newestStampMs: Math.floor(r.startedMs / 1_000) * 1_000 + 1_000, lastAttempt: { ok: true }, doneRuns: [r], nowMs: now })).toBe('ok');
    // Within the 2 hours, or older than 26 hours: not late.
    expect(storageBackupState({ newestStampMs: now - 86_400_000 * 2, lastAttempt: { ok: true }, doneRuns: [run(HOUR)], nowMs: now })).toBe('ok');
    expect(storageBackupState({ newestStampMs: now - 86_400_000 * 2, lastAttempt: { ok: true }, doneRuns: [run(27 * HOUR)], nowMs: now })).toBe('ok');
  });

  it('is none without any copy, and ok otherwise', () => {
    expect(storageBackupState({ newestStampMs: null, lastAttempt: null, doneRuns: [], nowMs: now })).toBe('none');
    expect(storageBackupState({ newestStampMs: now - HOUR, lastAttempt: { ok: true }, doneRuns: [run(HOUR)], nowMs: now })).toBe('ok');
  });

  it('sums up several stores by the worst state (failing, late, none, ok), and none at all as null', () => {
    expect(storageBackupWorst(['ok', 'none', 'late'])).toBe('late');
    expect(storageBackupWorst(['ok', 'failing', 'late'])).toBe('failing');
    expect(storageBackupWorst(['ok', 'none'])).toBe('none');
    expect(storageBackupWorst(['ok'])).toBe('ok');
    expect(storageBackupWorst([])).toBeNull();
  });
});
