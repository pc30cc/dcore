import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STORAGE_BACKUP_MAX_BYTES, STORAGE_BACKUP_PART_BYTES } from '@app/shared';
import { BACKUP_READ_BYTES, ProviderError, newStorageWalkId, storageJobIds, type StorageCallOutcome, type StorageWalkData } from '@app/shared/server';
import { DelayedError } from 'bullmq';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUPS_LEASE_MARGIN_MS,
  BACKUPS_LEASE_MS,
  BACKUP_RETRY_FIRST_MS,
  BACKUP_RETRY_MOST_MS,
  backupRetryMs,
  backupsJob,
  localBackupFiles,
  type BackupsResult,
  type ScheduleOnce,
} from '../../src/storage/backups.js';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import type { JobContext } from '../../src/queues/types.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { hasOpenssl, makeTestCerts, type TestCerts } from './certs.js';
import { FakeFtpServer } from './fakeFtp.js';
import { ENDPOINT, FTP_HOST, addFtpMember, addMember, bench, fakeJob, mirror, queued, runTest, turnOff, turnOn, type Bench } from './support.js';

/**
 * `storage.backups`: the database backup files of the read-only folder copied to the pool members marked for them
 * (S3 in one streamed PUT or a multipart upload, FTP through a temporary name and a rename), proven whole by their
 * size before their row is written, pruned with their proof once older than the keep days, and deleted with the
 * member's photos by an empty walk. Also: the leftovers of interrupted copies cleared at each run's start, a
 * member's wait after a failed copy, the pending names that find an upload on a store listing no folder prefix, the
 * member read again before each file and its row written while it is on or off, the lease (lost, or failing past its
 * margin, not on a passing error), a file that cannot be read (`local_read`), each member's work in its own try, and
 * a member reached over the worker's own guarded fetch. Every store is a fake or a scripted server on 127.0.0.1; no
 * test reaches a host.
 */

const DAY_MS = 86_400_000;
const ROOT = '/srv';
const KEEP_DAYS = 14;

/** A backup file name of the form pg-backup writes, stamped `agoMs` before now (to the second). */
function fileName(agoMs: number, db = 'app'): string {
  const iso = new Date(Date.now() - agoMs).toISOString();
  return `${db}-${iso.slice(0, 10).replaceAll('-', '')}T${iso.slice(11, 19).replaceAll(':', '')}Z.dump.gpg`;
}

/** A scripted S3 store on 127.0.0.1 (path style): objects by path, every request seen, no upload in progress. */
interface ScriptedS3 {
  server: Server;
  port: number;
  objects: Map<string, Buffer>;
  requests: string[];
}

async function scriptedS3(): Promise<ScriptedS3> {
  const objects = new Map<string, Buffer>();
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = decodeURIComponent(url.pathname);
      requests.push(`${req.method} ${path}${url.searchParams.has('uploads') ? '?uploads' : ''}`);
      if (req.method === 'GET' && url.searchParams.has('uploads')) {
        res.end('<?xml version="1.0"?><ListMultipartUploadsResult><EncodingType>url</EncodingType><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>');
        return;
      }
      if (req.method === 'PUT' && url.search === '') {
        objects.set(path, Buffer.concat(chunks));
        res.setHeader('etag', '"x"');
        res.end();
        return;
      }
      const body = objects.get(path);
      if (req.method === 'HEAD' && body) {
        res.setHeader('content-length', String(body.length));
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port, objects, requests };
}

describe.skipIf(!hasDatabase || !hasRedis || !hasOpenssl)('database backup copies to pool members', () => {
  let b: Bench;
  let certs: TestCerts;
  let dir: string;
  let ctx: JobContext;
  let s3: ScriptedS3;
  /** The addresses and ports the worker's guard admitted for the scripted store. */
  const admitted: string[] = [];
  const lines: string[] = [];
  const servers: FakeFtpServer[] = [];

  beforeAll(async () => {
    certs = makeTestCerts();
    s3 = await scriptedS3();
    const log = pino({ level: 'debug' }, { write: (line: string) => void lines.push(line) });
    const admit = (address: string, port: number): boolean => {
      if (address !== '127.0.0.1' || port !== s3.port) return false;
      admitted.push(`${address}:${port}`);
      return true;
    };
    b = await bench({ ftpVerifyCa: [certs.ca.cert], log, local: { admit } });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'st-backups-'));
    ctx = { ...b.context, config: { ...b.context.config, backups: { dir, keepDays: KEEP_DAYS } } };
  });

  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
    for (const s of servers.splice(0)) {
      b.ftpPorts.delete(s.port);
      await s.close();
    }
    // Every member of a test is turned off and unmarked, so the next test copies only to its own.
    await b.db.admin.query(`UPDATE storage_members SET backups = false, status = CASE WHEN status = 2 AND id <> 0 THEN 1 ELSE status END`);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.redis.del(b.keys.jobLease('storage-backups'));
    await b.pool.refresh(true);
  });

  afterAll(async () => {
    await b?.close();
    await new Promise<void>((resolve) => (s3 ? s3.server.close(() => resolve()) : resolve()));
  });

  /** A backup file in the folder (random bytes of `size`), stamped `agoMs` ago. */
  function backup(agoMs: number, size: number, name = fileName(agoMs)): { file: string; bytes: Buffer } {
    const bytes = randomBytes(size);
    writeFileSync(join(dir, name), bytes);
    return { file: name, bytes };
  }

  async function mark(memberId: number, on = true): Promise<void> {
    await b.db.admin.query(`UPDATE storage_members SET backups = $2 WHERE id = $1`, [memberId, on]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
  }

  async function rows(memberId: number): Promise<{ file: string; size_bytes: string }[]> {
    return (await b.db.admin.query<{ file: string; size_bytes: string }>(`SELECT file, size_bytes::text FROM storage_backup_copies WHERE member_id = $1 ORDER BY file`, [memberId])).rows;
  }

  async function run(now?: () => number, schedule?: ScheduleOnce): Promise<BackupsResult> {
    return backupsJob(fakeJob('backups', {}) as never, ctx, now, schedule);
  }

  /** The run's lease renewals: `during` runs while the first one waits, before its answer comes back. */
  function firstRenewalWaits(during: () => Promise<void> | void): { renewals: () => number; restore: () => void } {
    const leaseKey = b.keys.jobLease('storage-backups');
    const real = ctx.redis.eval.bind(ctx.redis) as (...args: unknown[]) => Promise<unknown>;
    let renewals = 0;
    const spy = vi.spyOn(ctx.redis, 'eval').mockImplementation(async (...args: unknown[]) => {
      if (args[2] === leaseKey && String(args[0]).includes('PEXPIRE')) {
        renewals += 1;
        if (renewals === 1) await during();
      }
      return real(...args);
    });
    return { renewals: () => renewals, restore: () => spy.mockRestore() };
  }

  /** A one-shot timer the test fires by hand: the delays asked, and which of them are still armed. */
  function manualTimers(): { schedule: ScheduleOnce; delays: number[]; armed: () => number[]; fireLatest: () => void } {
    const timers: { ms: number; fire: () => void; on: boolean }[] = [];
    const schedule: ScheduleOnce = (ms, fire) => {
      const t = { ms, fire, on: true };
      timers.push(t);
      return () => void (t.on = false);
    };
    return {
      schedule,
      get delays() {
        return timers.map((t) => t.ms);
      },
      armed: () => timers.filter((t) => t.on).map((t) => t.ms),
      fireLatest: () => {
        const t = [...timers].reverse().find((x) => x.on);
        if (t) {
          t.on = false;
          t.fire();
        }
      },
    };
  }

  /** A member's pending copy names. */
  async function pending(memberId: number): Promise<string[]> {
    return (await b.redis.smembers(b.keys.storageBackupPending(memberId))).sort();
  }

  /** Renewals of the run's lease fail with a Valkey error (the first `times` of them; every one by default). */
  function renewalsFail(times = Number.POSITIVE_INFINITY): { failed: () => number; restore: () => void } {
    const leaseKey = b.keys.jobLease('storage-backups');
    const real = ctx.redis.eval.bind(ctx.redis) as (...args: unknown[]) => Promise<unknown>;
    let failed = 0;
    const spy = vi.spyOn(ctx.redis, 'eval').mockImplementation((...args: unknown[]) => {
      if (args[2] === leaseKey && String(args[0]).includes('PEXPIRE') && failed < times) {
        failed += 1;
        return Promise.reject(new Error('Connection is closed.'));
      }
      return real(...args);
    });
    return { failed: () => failed, restore: () => spy.mockRestore() };
  }

  async function attempt(memberId: number): Promise<Record<string, string>> {
    return b.redis.hgetall(b.keys.storageBackupAttempt(memberId));
  }

  const deployment = () => b.pool.view()!.deploymentId;

  /** The member's wait after a failed copy is over (as if its time had passed). */
  async function waitOver(memberId: number): Promise<void> {
    await b.redis.hset(b.keys.storageBackupAttempt(memberId), 'until', String(Date.now() - 1));
  }

  /** Turns a member off, then empties it with its walk (run after run) until it is removed; the last run's result. */
  async function emptyAndRemove(memberId: number): Promise<WalkResult | null> {
    await turnOff(b, memberId, { now: true });
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [memberId]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
    const walkId = newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode: 'empty' satisfies StorageWalkData['mode'], reason: 'remove', run: 0 };
    let last: WalkResult | null = null;
    for (let i = 0; i < 10; i += 1) {
      try {
        last = await walkJob(fakeJob('walk', data), b.context);
      } catch (error) {
        if (error instanceof DelayedError) break;
        throw error;
      }
      if (last.outcome !== 'ran' || last.done) break;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, Number(data['run']) + 1));
      if (!next) break;
      data = next.data;
    }
    return last;
  }

  /** An FTP member on its own scripted server that passed its Test, is on and is marked. */
  async function ftpMember(): Promise<{ s: FakeFtpServer; id: number; folder: string }> {
    const s = new FakeFtpServer({ tls: { key: certs.leaf.key, cert: certs.leaf.cert }, users: { mirror: { password: 'mirror-pass', root: ROOT } } });
    await s.start();
    b.ftpPorts.add(s.port);
    servers.push(s);
    const added = await addFtpMember(b, { port: s.port });
    await b.pool.refresh(true);
    expect((await runTest(b, added.id)).ok).toBe(true);
    await turnOn(b, added.id);
    await mark(added.id);
    return { s, id: added.id, folder: `${ROOT}/backup${added.id}` };
  }

  it('reads only whole files of the final form, younger than the keep days, oldest first', async () => {
    const newer = backup(DAY_MS, 10);
    const older = backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10, `${fileName(3 * DAY_MS)}.partial`);
    backup(DAY_MS, 10, `${fileName(4 * DAY_MS)}.part`);
    backup(DAY_MS, 10, `.part-${fileName(5 * DAY_MS)}`);
    backup(DAY_MS, 10, 'notes.txt');
    backup(DAY_MS, 10, fileName(15 * DAY_MS));
    const found = await localBackupFiles(dir, Date.now() - KEEP_DAYS * DAY_MS);
    expect(found.map((f) => f.file)).toEqual([older.file, newer.file]);
    expect(await localBackupFiles(join(dir, 'missing'), 0)).toEqual([]);
  });

  it('copies a small file to a marked S3 member in one streamed PUT, proves its size, then writes its row', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(2 * DAY_MS, 3_000);
    const c = backup(DAY_MS, 1_000);
    backup(DAY_MS, 10, `${fileName(3 * 3_600_000)}.partial`);
    const result = await run();
    expect(result).toMatchObject({ outcome: 'done', copied: 2, failed: 0 });
    const key = (file: string) => `db/${deployment()}/${file}`;
    expect(m.store.keys(`priv${m.id}`, 'db/')).toEqual([key(a.file), key(c.file)]);
    expect(Buffer.from((await m.store.inner.getObject(`priv${m.id}`, key(a.file)))!)).toEqual(a.bytes);
    expect(m.store.keys(`med${m.id}`, 'db/')).toEqual([]);
    expect(m.store.calls['multipart'] ?? 0).toBe(0);
    expect(await rows(m.id)).toEqual([
      { file: a.file, size_bytes: '3000' },
      { file: c.file, size_bytes: '1000' },
    ]);
    expect(await attempt(m.id)).toMatchObject({ ok: '1', code: '' });
    // The deployment store never takes them.
    expect(b.primary.keys('uploads', 'db/')).toEqual([]);
    // A second run has nothing to copy.
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
  });

  it('sends a file of 16 MiB or more as a multipart upload in 16 MiB parts, read 64 KiB at a time', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const big = backup(DAY_MS, STORAGE_BACKUP_PART_BYTES + 1_000);
    m.store.largestChunk = 0;
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(m.store.partSizes).toEqual([STORAGE_BACKUP_PART_BYTES, 1_000]);
    expect(m.store.largestChunk).toBeGreaterThan(0);
    expect(m.store.largestChunk).toBeLessThanOrEqual(BACKUP_READ_BYTES);
    const stored = await m.store.inner.getObject(`priv${m.id}`, `db/${deployment()}/${big.file}`, { maxBytes: 64 * 1024 * 1024 });
    expect(createHash('sha256').update(stored!).digest('hex')).toBe(createHash('sha256').update(big.bytes).digest('hex'));
    expect(m.store.inner.uploads.size).toBe(0);
    expect(await rows(m.id)).toEqual([{ file: big.file, size_bytes: String(STORAGE_BACKUP_PART_BYTES + 1_000) }]);
  });

  it('aborts a multipart upload on a failed part, records the failure with its code, and copies at the next run', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const big = backup(DAY_MS, STORAGE_BACKUP_PART_BYTES + 10);
    m.store.failing = { code: 'AccessDenied', status: 403 };
    m.store.failOn = new Set(['part']);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    expect(m.store.aborted).toBe(1);
    expect(m.store.inner.uploads.size).toBe(0);
    expect(m.store.keys(`priv${m.id}`, 'db/')).toEqual([]);
    expect(await rows(m.id)).toEqual([]);
    const first = await attempt(m.id);
    expect(first).toMatchObject({ ok: '0', code: 'auth', fails: '1' });
    // It waits 2 minutes before its next attempt.
    expect(Number(first['until']) - Number(first['at'])).toBe(BACKUP_RETRY_FIRST_MS);
    const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    expect(await b.redis.hget(b.keys.storageCounters(m.id, day), 'lastErr')).toBe('auth');
    await b.redis.del(b.keys.storageBreaker(m.id));
    // Within its wait: no attempt at all.
    const sent = m.store.calls['multipart'] ?? 0;
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    expect(m.store.calls['multipart'] ?? 0).toBe(sent);
    // Failing again once it is over: twice as long.
    await waitOver(m.id);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    const second = await attempt(m.id);
    expect(second).toMatchObject({ fails: '2' });
    expect(Number(second['until']) - Number(second['at'])).toBe(2 * BACKUP_RETRY_FIRST_MS);
    m.store.failing = null;
    m.store.failOn = null;
    await b.redis.del(b.keys.storageBreaker(m.id));
    await waitOver(m.id);
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(await rows(m.id)).toEqual([{ file: big.file, size_bytes: String(STORAGE_BACKUP_PART_BYTES + 10) }]);
    const after = await attempt(m.id);
    expect(after).toMatchObject({ ok: '1', fails: '0' });
    expect(after['until']).toBeUndefined();
  });

  it('doubles a member\'s wait with each failure in a row, up to 6 hours', () => {
    expect([1, 2, 3, 4].map(backupRetryMs)).toEqual([2, 4, 8, 16].map((m) => m * 60_000));
    expect(backupRetryMs(8)).toBe(256 * 60_000);
    expect(backupRetryMs(9)).toBe(BACKUP_RETRY_MOST_MS);
    expect(backupRetryMs(500)).toBe(6 * 3_600_000);
  });

  it('aborts at the next run\'s start the multipart upload a failed abort left behind, the member\'s wait or not (a store listing folder prefixes)', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const big = backup(DAY_MS, STORAGE_BACKUP_PART_BYTES + 10);
    const bucket = `priv${m.id}`;
    const ours = `db/${deployment()}/${big.file}`;
    // Another deployment's upload in the same bucket is never touched.
    const theirs = await m.store.inner.createMultipartUpload(bucket, `db/${'c'.repeat(32)}/${big.file}`, { contentType: 'application/octet-stream' });
    // Its second part is refused, and so is the abort: the first part stays on the store.
    let parts = 0;
    m.store.beforeCall = (op) => {
      if (op === 'part' && ++parts === 2) throw new ProviderError('s3', 'PART 403 AccessDenied', { status: 403, retryable: false, code: 'AccessDenied' });
    };
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['abort']);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    m.store.beforeCall = null;
    expect(m.store.aborted).toBe(1);
    const left = () => [...m.store.inner.uploads.values()].filter((u) => u.key === ours);
    expect(left()).toHaveLength(1);
    expect(left()[0]!.parts.size).toBe(1);
    // Its name stays pending.
    expect(await pending(m.id)).toEqual([ours]);
    m.store.failing = null;
    m.store.failOn = null;
    await b.redis.del(b.keys.storageBreaker(m.id));
    // The member still waits after its failure; the run's start aborts what was left all the same, and the name goes.
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    expect(left()).toEqual([]);
    expect([...m.store.inner.uploads.keys()]).toEqual([theirs]);
    expect(await pending(m.id)).toEqual([]);
    await waitOver(m.id);
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect([...m.store.inner.uploads.keys()]).toEqual([theirs]);
    expect(await pending(m.id)).toEqual([]);
  });

  it('finds by its pending name the upload a failed abort left on a store that lists nothing for a folder prefix, aborts it at the next run and takes the name out', async () => {
    const m = await mirror(b);
    m.store.inner.uploadListing = 'exact';
    await mark(m.id);
    const big = backup(DAY_MS, STORAGE_BACKUP_PART_BYTES + 10);
    const bucket = `priv${m.id}`;
    const ours = `db/${deployment()}/${big.file}`;
    let parts = 0;
    m.store.beforeCall = (op) => {
      if (op === 'part' && ++parts === 2) throw new ProviderError('s3', 'PART 403 AccessDenied', { status: 403, retryable: false, code: 'AccessDenied' });
    };
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['abort']);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    m.store.beforeCall = null;
    m.store.failing = null;
    m.store.failOn = null;
    await b.redis.del(b.keys.storageBreaker(m.id));
    const left = () => [...m.store.inner.uploads.values()].filter((u) => u.key === ours);
    expect(left()).toHaveLength(1);
    expect(await pending(m.id)).toEqual([ours]);
    // This store shows no upload under the folder prefix; only the exact name, or no prefix, lists it.
    expect((await m.store.inner.listMultipartUploads(bucket, { prefix: `db/${deployment()}/` })).uploads).toEqual([]);
    expect((await m.store.inner.listMultipartUploads(bucket, { prefix: ours })).uploads).toHaveLength(1);
    const lists = m.store.calls['uploads'] ?? 0;
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    expect(left()).toEqual([]);
    expect(await pending(m.id)).toEqual([]);
    // The folder prefix, the name, and the name once more after its abort.
    expect((m.store.calls['uploads'] ?? 0) - lists).toBe(3);
    await waitOver(m.id);
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(await pending(m.id)).toEqual([]);
    expect(m.store.inner.uploads.size).toBe(0);
  });

  it('copies nothing to a member whose pending name cannot be recorded, without its fault, and copies at the next run', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(DAY_MS, 10);
    // Valkey refuses the add (the key holds another type): the set cannot be read either.
    await b.redis.set(b.keys.storageBackupPending(m.id), 'x');
    const sent = { put: m.store.calls['put'] ?? 0, multipart: m.store.calls['multipart'] ?? 0 };
    lines.length = 0;
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    expect(m.store.calls['put'] ?? 0).toBe(sent.put);
    expect(m.store.calls['multipart'] ?? 0).toBe(sent.multipart);
    expect(await rows(m.id)).toEqual([]);
    expect(await attempt(m.id)).toEqual({});
    expect(await b.pool.lanes.breaker.read(m.id)).toMatchObject({ state: 'closed', fails: 0 });
    const said = lines.join('\n');
    expect(said).toContain(`"memberId":${m.id},"msg":"storage: the pending database backup copy names cannot be read`);
    expect(said).toContain(`"memberId":${m.id},"msg":"storage: a database backup copy could not be recorded as pending`);
    await b.redis.del(b.keys.storageBackupPending(m.id));
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(await rows(m.id)).toEqual([{ file: a.file, size_bytes: '10' }]);
    expect(await pending(m.id)).toEqual([]);
  });

  it('fails every marked member\'s attempt when the folder cannot be listed, naming no path, and copies once it can', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(DAY_MS, 500);
    const notFolder = join(dir, 'not-a-folder');
    writeFileSync(notFolder, 'x');
    const before = lines.length;
    const unreadable = await backupsJob(fakeJob('backups', {}) as never, { ...ctx, config: { ...ctx.config, backups: { dir: notFolder, keepDays: KEEP_DAYS } } });
    expect(unreadable).toMatchObject({ outcome: 'done', copied: 0, failed: 1 });
    expect(await attempt(m.id)).toMatchObject({ ok: '0', code: 'other' });
    expect(await rows(m.id)).toEqual([]);
    const said = lines.slice(before).join('\n');
    expect(said).toContain('ENOTDIR');
    expect(said).not.toContain(dir);
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect((await rows(m.id)).map((r) => r.file)).toEqual([a.file]);
  });

  it('writes no row while the copy does not answer the file\'s size', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(DAY_MS, 500);
    m.store.ghosts.add(`priv${m.id}/db/${deployment()}/${a.file}`);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    expect(await rows(m.id)).toEqual([]);
    expect(await attempt(m.id)).toMatchObject({ ok: '0', code: 'not_proven' });
  });

  it('skips a file above 50 GiB with too_large, never reading it, and copies the others', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const huge = fileName(2 * DAY_MS);
    writeFileSync(join(dir, huge), '');
    truncateSync(join(dir, huge), STORAGE_BACKUP_MAX_BYTES + 1);
    const small = backup(DAY_MS, 100);
    expect(await run()).toMatchObject({ copied: 1, failed: 1 });
    expect(await rows(m.id)).toEqual([{ file: small.file, size_bytes: '100' }]);
    expect(lines.some((line) => line.includes('"code":"too_large"'))).toBe(true);
    // Recorded once: a later run passes it by without a word, and the member does not wait for it.
    lines.length = 0;
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    expect(lines.some((line) => line.includes('too_large'))).toBe(false);
    expect((await attempt(m.id))['until']).toBeUndefined();
    // A newer file above the limit is recorded once in its turn.
    const huger = fileName(DAY_MS / 2);
    writeFileSync(join(dir, huger), '');
    truncateSync(join(dir, huger), STORAGE_BACKUP_MAX_BYTES + 2);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    expect(await attempt(m.id)).toMatchObject({ ok: '0', code: 'too_large' });
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
  });

  it('copies to a member only while it is marked and on; turned off or unmarked, its old copies stay and are still pruned with their proof', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const old = backup((KEEP_DAYS - 1) * DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 1 });
    // Unmarked: a new file does not go there; the old copy stays while it is younger than the keep days.
    await mark(m.id, false);
    backup(DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 0, pruned: 0 });
    expect((await rows(m.id)).map((r) => r.file)).toEqual([old.file]);
    // Its stamp passes the keep days (the file aged on the server too): deleted, proven gone, its row removed.
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: 1 } } };
    await turnOff(b, m.id, { now: true });
    await b.pool.refresh(true);
    // (The earlier tests' members, off now, have their aged copies pruned in the same run.)
    expect(await run()).toMatchObject({ copied: 0, pruneFailed: 0 });
    expect(m.store.keys(`priv${m.id}`, 'db/')).toEqual([]);
    expect(await rows(m.id)).toEqual([]);
  });

  it('keeps the row of a copy whose delete is not proven, and tries again at the next run', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const old = backup(3 * DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 1 });
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: 2 } } };
    const key = `priv${m.id}/db/${deployment()}/${old.file}`;
    m.store.sticky.add(key);
    expect(await run()).toMatchObject({ pruned: 0, pruneFailed: 1 });
    expect((await rows(m.id)).map((r) => r.file)).toEqual([old.file]);
    m.store.sticky.delete(key);
    expect(await run()).toMatchObject({ pruned: 1, pruneFailed: 0 });
    expect(await rows(m.id)).toEqual([]);
  });

  it('runs once at a time across the workers (its lease)', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(DAY_MS, 10);
    await b.redis.set(b.keys.jobLease('storage-backups'), 'another-worker', 'PX', 60_000);
    expect(await run()).toEqual({ outcome: 'skipped', leased: false });
    expect(await rows(m.id)).toEqual([]);
    await b.redis.del(b.keys.jobLease('storage-backups'));
    expect(await run()).toMatchObject({ outcome: 'done', copied: 1 });
    expect(await b.redis.exists(b.keys.jobLease('storage-backups'))).toBe(0);
  });

  it('empties a member\'s backup copies with its photos, by their proof, before the member is removed', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 1 });
    // A copy of the same deployment the table no longer names (a row lost) goes too, and so does an upload in progress.
    await m.store.inner.putObject(`priv${m.id}`, `db/${deployment()}/${fileName(5 * DAY_MS)}`, Buffer.from('x'), { contentType: 'application/octet-stream' });
    await m.store.inner.createMultipartUpload(`priv${m.id}`, `db/${deployment()}/${fileName(6 * DAY_MS)}`, { contentType: 'application/octet-stream' });
    expect(await emptyAndRemove(m.id)).toMatchObject({ outcome: 'ran', done: true });
    expect(m.store.keys(`priv${m.id}`)).toEqual([]);
    expect(m.store.inner.uploads.size).toBe(0);
    expect(await rows(m.id)).toEqual([]);
  });

  it('aborts, before it calls the folder empty, an upload found only by its pending name, and deletes the pending set with the member', async () => {
    const m = await mirror(b);
    m.store.inner.uploadListing = 'exact';
    await mark(m.id);
    backup(DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 1 });
    // An upload left in progress and named in the pending set, as a copy whose abort failed leaves it.
    const name = `db/${deployment()}/${fileName(2 * DAY_MS)}`;
    await m.store.inner.createMultipartUpload(`priv${m.id}`, name, { contentType: 'application/octet-stream' });
    await b.redis.sadd(b.keys.storageBackupPending(m.id), name);
    let copiesAtAbort = -1;
    m.store.beforeCall = (op) => {
      if (op === 'abort' && copiesAtAbort < 0) copiesAtAbort = m.store.keys(`priv${m.id}`, 'db/').length;
    };
    expect(await emptyAndRemove(m.id)).toMatchObject({ outcome: 'ran', done: true });
    m.store.beforeCall = null;
    // Aborted while the copy was still there: before the folder was emptied.
    expect(copiesAtAbort).toBe(1);
    expect(m.store.inner.uploads.size).toBe(0);
    expect(m.store.keys(`priv${m.id}`)).toEqual([]);
    expect(await rows(m.id)).toEqual([]);
    expect(await b.redis.exists(b.keys.storageBackupPending(m.id))).toBe(0);
  });

  it('keeps the empty walk back while a pending name\'s upload cannot be aborted', async () => {
    const m = await mirror(b);
    m.store.inner.uploadListing = 'exact';
    const name = `db/${deployment()}/${fileName(2 * DAY_MS)}`;
    await m.store.inner.createMultipartUpload(`priv${m.id}`, name, { contentType: 'application/octet-stream' });
    await b.redis.sadd(b.keys.storageBackupPending(m.id), name);
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['abort']);
    const result = await emptyAndRemove(m.id);
    m.store.failing = null;
    m.store.failOn = null;
    expect(result).toMatchObject({ outcome: 'ran', done: false });
    expect(m.store.inner.uploads.size).toBe(1);
    expect(await pending(m.id)).toEqual([name]);
    expect((await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id])).rows[0]!.status).toBe(3);
    await b.db.admin.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [m.id]);
    await b.redis.del(b.keys.storageBackupPending(m.id), b.keys.storageBreaker(m.id));
  });

  it('empties an FTP member\'s backup copies and every temporary name, however young, before it is removed', async () => {
    const { s, id, folder } = await ftpMember();
    backup(DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 1 });
    const temp = `${folder}/db/.part-${fileName(2 * DAY_MS)}`;
    s.put(temp, 'x');
    expect(await emptyAndRemove(id)).toMatchObject({ outcome: 'ran', done: true });
    expect(s.under(`${folder}/db`)).toEqual([]);
    expect(await rows(id)).toEqual([]);
  });

  it('copies to an FTP member through db/.part-<file>, its SIZE and a rename to db/<file>, and prunes with SIZE 550', async () => {
    const { s, id, folder } = await ftpMember();
    const added = { id };
    const a = backup(3 * DAY_MS, 70_000);
    s.stats.commands.length = 0;
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(s.files.get(`${folder}/db/${a.file}`)).toEqual(a.bytes);
    expect(s.has(`${folder}/db/.part-${a.file}`)).toBe(false);
    // The commands name the member's folder as its user sees it (the server's root apart).
    const seen = `/backup${added.id}`;
    const commands = s.stats.commands.filter((c) => /^(STOR|SIZE|RNFR|RNTO) /.test(c));
    expect(commands.slice(0, 5)).toEqual([`STOR ${seen}/db/.part-${a.file}`, `SIZE ${seen}/db/.part-${a.file}`, `SIZE ${seen}/db/${a.file}`, `RNFR ${seen}/db/.part-${a.file}`, `RNTO ${seen}/db/${a.file}`]);
    expect(await rows(added.id)).toEqual([{ file: a.file, size_bytes: '70000' }]);

    // A STOR whose size does not answer leaves no temporary file and no row.
    const c = backup(DAY_MS, 10);
    s.sizeHidden.add(`${folder}/db`);
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    expect(s.has(`${folder}/db/.part-${c.file}`)).toBe(false);
    expect(s.has(`${folder}/db/${c.file}`)).toBe(false);
    expect((await rows(added.id)).map((r) => r.file)).toEqual([a.file]);
    s.sizeHidden.delete(`${folder}/db`);
    await b.redis.del(b.keys.storageBreaker(added.id));

    // Aged past the keep days: DELE, then SIZE 550 proves it gone.
    rmSync(join(dir, c.file));
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: 2 } } };
    expect(await run()).toMatchObject({ pruned: 1, pruneFailed: 0 });
    expect(s.has(`${folder}/db/${a.file}`)).toBe(false);
    expect(await rows(added.id)).toEqual([]);
  });

  it('names no host, key, secret or file in its log lines and records no place in Valkey but the pending copy names', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(DAY_MS, 10);
    m.store.failing = { code: 'AccessDenied', status: 403 };
    m.store.failOn = new Set(['put']);
    lines.length = 0;
    await run();
    m.store.failing = null;
    m.store.failOn = null;
    const text = lines.join('\n');
    expect(text).toContain('a database backup copy failed');
    for (const secret of [new URL(ENDPOINT).hostname, FTP_HOST, a.file, deployment(), 'mirror-pass', dir]) expect(text).not.toContain(secret);
    expect(Object.keys(await attempt(m.id)).sort()).toEqual(['at', 'code', 'fails', 'ok', 'until']);
    // The pending set holds the copy's object name only: no host, bucket, endpoint or secret.
    const names = await pending(m.id);
    expect(names).toEqual([`db/${deployment()}/${a.file}`]);
    for (const secret of [new URL(ENDPOINT).hostname, FTP_HOST, `priv${m.id}`, 'mirror-pass', dir]) expect(names.join('\n')).not.toContain(secret);
    await b.redis.del(b.keys.storageBreaker(m.id));
  });

  it('deletes on an FTP member the temporary names last written more than 6 hours ago, with their proof, and keeps younger ones', async () => {
    const { s, id, folder } = await ftpMember();
    const staleName = `.part-${fileName(2 * DAY_MS)}`;
    const stale = `${folder}/db/${staleName}`;
    const young = `${folder}/db/.part-${fileName(DAY_MS)}`;
    const other = `${folder}/db/.part-notes`;
    s.put(stale, 'x', Date.now() - 7 * 3_600_000);
    s.put(young, 'x', Date.now() - 3_600_000);
    s.put(other, 'x', Date.now() - 7 * 3_600_000);
    s.stats.commands.length = 0;
    expect(await run()).toMatchObject({ outcome: 'done', copied: 0, failed: 0 });
    expect(s.has(stale)).toBe(false);
    expect(s.has(young)).toBe(true);
    expect(s.has(other)).toBe(true);
    // Found by a listing that shows dot names, aged by MDTM, deleted and proven gone.
    const seen = `/backup${id}/db`;
    expect(s.stats.commands).toEqual(expect.arrayContaining([`LIST -a ${seen}`, `DELE ${seen}/${staleName}`]));
    expect(s.stats.commands.filter((c) => c.startsWith('DELE '))).toHaveLength(1);
    // A server without MDTM: nothing can be aged, nothing is deleted.
    s.mdtm = false;
    s.put(stale, 'x', Date.now() - 7 * 3_600_000);
    expect(await run()).toMatchObject({ outcome: 'done' });
    expect(s.has(stale)).toBe(true);
  });

  it('stops at once when its lease is lost: no row for the file in flight, no further file, the other worker\'s lease left alone', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10);
    const leaseKey = b.keys.jobLease('storage-backups');
    let puts = 0;
    m.store.beforeCall = async (op) => {
      if (op !== 'put') return;
      puts += 1;
      await b.redis.set(leaseKey, 'another-worker', 'PX', 60_000);
    };
    const result = await run();
    m.store.beforeCall = null;
    expect(result).toMatchObject({ outcome: 'done', copied: 0, failed: 0, leaseLost: true });
    expect(puts).toBe(1);
    expect(await rows(m.id)).toEqual([]);
    expect(await attempt(m.id)).toEqual({});
    expect(await b.redis.get(leaseKey)).toBe('another-worker');
  });

  it('writes the row of the file in flight when its member is unmarked or turned off meanwhile (then pruned by age), none while emptying, and starts no further file', async () => {
    const first = backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10);
    let puts = 0;
    // Unmarked in the database while its first file is sent (the pool's view still says marked).
    const unmarked = await mirror(b);
    await mark(unmarked.id);
    unmarked.store.beforeCall = async (op) => {
      if (op !== 'put') return;
      puts += 1;
      await b.db.admin.query(`UPDATE storage_members SET backups = false WHERE id = $1`, [unmarked.id]);
    };
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    unmarked.store.beforeCall = null;
    expect(puts).toBe(1);
    expect((await rows(unmarked.id)).map((r) => r.file)).toEqual([first.file]);
    // Its stamp passes the keep days: deleted with its proof, its row gone, as any copy of a member on or off.
    await mark(unmarked.id, false);
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: 1 } } };
    expect(await run()).toMatchObject({ copied: 0 });
    expect(await rows(unmarked.id)).toEqual([]);
    expect(unmarked.store.keys(`priv${unmarked.id}`, 'db/')).toEqual([]);
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: KEEP_DAYS } } };
    // Turned off, and the pool's view read again, while its first file is sent: its row, no further file.
    const off = await mirror(b);
    await mark(off.id);
    puts = 0;
    off.store.beforeCall = async (op) => {
      if (op !== 'put') return;
      puts += 1;
      await turnOff(b, off.id, { now: true });
      await b.pool.refresh(true);
    };
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    off.store.beforeCall = null;
    expect(puts).toBe(1);
    expect((await rows(off.id)).map((r) => r.file)).toEqual([first.file]);
    expect(await attempt(off.id)).toMatchObject({ ok: '1' });
    // Emptying while its first file is sent: no row (the empty walk takes what is there), no further file.
    const emptying = await mirror(b);
    await mark(emptying.id);
    puts = 0;
    emptying.store.beforeCall = async (op) => {
      if (op !== 'put') return;
      puts += 1;
      await b.db.admin.query(`UPDATE storage_members SET status = 3 WHERE id = $1`, [emptying.id]);
    };
    expect(await run()).toMatchObject({ copied: 0, failed: 0 });
    emptying.store.beforeCall = null;
    expect(puts).toBe(1);
    expect(await rows(emptying.id)).toEqual([]);
    expect(await attempt(emptying.id)).toEqual({});
    await b.db.admin.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [emptying.id]);
  });

  it('goes on through a passing Valkey error at a lease renewal', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10);
    const failing = renewalsFail(1);
    let result: BackupsResult;
    try {
      result = await run();
    } finally {
      failing.restore();
    }
    expect(failing.failed()).toBe(1);
    expect(result).toMatchObject({ outcome: 'done', copied: 2, failed: 0 });
    expect(result.leaseLost).toBeUndefined();
    expect(await rows(m.id)).toHaveLength(2);
  });

  it('stops once renewals have failed since the last good one for the lease\'s length less 30 seconds, and not before', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const first = backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10);
    let clock = Date.now();
    let puts = 0;
    m.store.beforeCall = (op) => {
      if (op !== 'put') return;
      puts += 1;
      // The first upload takes just under the margin since the lease was taken, the second passes it.
      clock += puts === 1 ? BACKUPS_LEASE_MS - BACKUPS_LEASE_MARGIN_MS - 1 : 1_000;
    };
    const failing = renewalsFail();
    let result: BackupsResult;
    try {
      result = await run(() => clock);
    } finally {
      failing.restore();
      m.store.beforeCall = null;
    }
    // Before the first file and its row, before the second file (all within the margin), before its row (past it).
    expect(failing.failed()).toBe(4);
    expect(result).toMatchObject({ outcome: 'done', copied: 1, failed: 0, leaseLost: true });
    expect(puts).toBe(2);
    expect((await rows(m.id)).map((r) => r.file)).toEqual([first.file]);
  });

  it('stops at the lease\'s length less its margin when a renewal waits that long without an answer, sending nothing more', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(DAY_MS, 10);
    const timers = manualTimers();
    let puts = 0;
    m.store.beforeCall = (op) => {
      if (op === 'put') puts += 1;
    };
    // The renewal before the first file waits (a kv client queueing while it reconnects) until the lease's time ran out.
    const waiting = firstRenewalWaits(() => timers.fireLatest());
    let result: BackupsResult;
    try {
      result = await run(undefined, timers.schedule);
    } finally {
      waiting.restore();
      m.store.beforeCall = null;
    }
    expect(timers.delays[0]).toBe(BACKUPS_LEASE_MS - BACKUPS_LEASE_MARGIN_MS);
    expect(result).toMatchObject({ outcome: 'done', copied: 0, failed: 0, leaseLost: true });
    expect(puts).toBe(0);
    expect(await rows(m.id)).toEqual([]);
    expect(await pending(m.id)).toEqual([]);
    // Not the store's fault: no attempt recorded, so no wait before its next run.
    expect(await attempt(m.id)).toEqual({});
    expect(timers.armed()).toEqual([]);
  });

  it('re-arms the lease\'s timer on each good renewal and cancels it at the run\'s end', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(2 * DAY_MS, 10);
    backup(DAY_MS, 10);
    const timers = manualTimers();
    const result = await run(undefined, timers.schedule);
    expect(result).toMatchObject({ outcome: 'done', copied: 2, failed: 0 });
    expect(result.leaseLost).toBeUndefined();
    // The lease's own, then one per good renewal (before each file and before each row).
    expect(timers.delays).toHaveLength(1 + 4);
    for (const ms of timers.delays) {
      expect(ms).toBeLessThanOrEqual(BACKUPS_LEASE_MS - BACKUPS_LEASE_MARGIN_MS);
      expect(ms).toBeGreaterThan(BACKUPS_LEASE_MS - BACKUPS_LEASE_MARGIN_MS - 10_000);
    }
    expect(timers.armed()).toEqual([]);
  });

  it('reads the member again after the lease\'s renewal: a store emptied while it waited gets no upload', async () => {
    const m = await mirror(b);
    await mark(m.id);
    backup(DAY_MS, 10);
    let puts = 0;
    m.store.beforeCall = (op) => {
      if (op === 'put') puts += 1;
    };
    const waiting = firstRenewalWaits(async () => {
      await turnOff(b, m.id, { now: true });
      await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [m.id]);
      await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
      await b.pool.refresh(true);
    });
    let result: BackupsResult;
    try {
      result = await run();
    } finally {
      waiting.restore();
      m.store.beforeCall = null;
    }
    expect(waiting.renewals()).toBeGreaterThanOrEqual(1);
    expect(result).toMatchObject({ outcome: 'done', copied: 0, failed: 0 });
    expect(puts).toBe(0);
    expect(await rows(m.id)).toEqual([]);
    expect(await pending(m.id)).toEqual([]);
    await b.db.admin.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [m.id]);
  });

  it('prunes the other members when one member\'s prune fails (each member\'s work in its own try)', async () => {
    const ftp = await ftpMember();
    const m = await mirror(b);
    await mark(m.id);
    const old = backup(3 * DAY_MS, 10);
    expect(await run()).toMatchObject({ copied: 2, failed: 0 });
    ctx = { ...ctx, config: { ...ctx.config, backups: { dir, keepDays: 2 } } };
    // The FTP member's server is gone: its leftovers step and its prune fail; the S3 member's prune goes on.
    await ftp.s.close();
    lines.length = 0;
    // (Earlier tests' members, off now, have their aged copies pruned in the same run: only the FTP member fails.)
    const result = await run();
    expect(result).toMatchObject({ outcome: 'done', pruneFailed: 1 });
    expect(result.pruned).toBeGreaterThanOrEqual(1);
    expect(await rows(m.id)).toEqual([]);
    expect(m.store.keys(`priv${m.id}`, 'db/')).toEqual([]);
    expect((await rows(ftp.id)).map((r) => r.file)).toEqual([old.file]);
    const said = lines.join('\n');
    expect(said).toContain(`"memberId":${ftp.id},"step":"prune"`);
    expect(said).toContain(`"memberId":${ftp.id},"step":"leftovers"`);
  });

  it('records a file that cannot be read as local_read: no wait, nothing of the member\'s hears it, and copies it once it reads', async () => {
    const m = await mirror(b);
    await mark(m.id);
    const a = backup(DAY_MS, 5_000);
    const outcomes: StorageCallOutcome[] = [];
    const stop = b.pool.lanes.listen(m.id, (o) => void outcomes.push(o));
    // The file is shortened while the store reads it.
    m.store.beforeCall = (op) => {
      if (op === 'put') truncateSync(join(dir, a.file), 100);
    };
    lines.length = 0;
    expect(await run()).toMatchObject({ copied: 0, failed: 1 });
    m.store.beforeCall = null;
    stop();
    const record = await attempt(m.id);
    expect(record).toMatchObject({ ok: '0', code: 'local_read' });
    expect(record['until']).toBeUndefined();
    expect(record['fails'] ?? '0').toBe('0');
    expect(outcomes.filter((o) => o.op === 'put')).toEqual([]);
    expect(await b.pool.lanes.breaker.read(m.id)).toMatchObject({ state: 'closed', fails: 0 });
    expect(await b.redis.hget(b.keys.storageHealth(m.id), 'failAt')).toBeNull();
    const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    expect(await b.redis.hget(b.keys.storageCounters(m.id, day), 'lastErr')).toBeNull();
    const said = lines.join('\n');
    expect(said).toContain('"code":"local_read"');
    expect(said).toContain('"errno":"ESHORT"');
    expect(said).not.toContain(dir);
    expect(await rows(m.id)).toEqual([]);
    // Whole again: copied at the next run, without a wait.
    writeFileSync(join(dir, a.file), a.bytes);
    expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    expect(await rows(m.id)).toEqual([{ file: a.file, size_bytes: '5000' }]);
  });

  it('copies to a member reached over the worker\'s own guarded fetch, never the global fetch', async () => {
    const { id } = await addMember(b, { endpoint: `http://127.0.0.1:${s3.port}`, real: true });
    await b.pool.refresh(true);
    const version = b.pool.view()!.members.get(id)!.settingsVersion;
    await b.db.admin.query(`UPDATE storage_member_state SET mark = $2, tested_version = $3, mark_seen_version = $3 WHERE member_id = $1`, [id, randomBytes(16).toString('hex'), version]);
    await turnOn(b, id);
    await mark(id);
    const a = backup(DAY_MS, 3_000);
    const global = vi.fn(() => Promise.reject(new Error('the global fetch was used')));
    vi.stubGlobal('fetch', global);
    admitted.length = 0;
    s3.requests.length = 0;
    try {
      expect(await run()).toMatchObject({ copied: 1, failed: 0 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(global).not.toHaveBeenCalled();
    // Every connection went through the guard's own check of the address and port.
    expect(admitted.length).toBeGreaterThan(0);
    const key = `/priv${id}/db/${deployment()}/${a.file}`;
    expect(s3.requests).toEqual([`GET /priv${id}?uploads`, `PUT ${key}`, `HEAD ${key}`]);
    expect(s3.objects.get(key)).toEqual(a.bytes);
    expect(await rows(id)).toEqual([{ file: a.file, size_bytes: '3000' }]);
  });
});
