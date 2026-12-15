import { randomBytes } from 'node:crypto';
import { createPool, expiredMediaChunk, instrumentPool, statementCounter, type Pool, type Queryable } from '@app/db';
import { FakeObjectStorage, FakeRealtimePublisher, IdGenerator, createKeys, createPublicIds, type MediaStore } from '@app/shared/server';
import { DelayedError } from 'bullmq';
import type { Redis } from 'ioredis';
import pino, { type Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  loadConfig,
  PARTITIONS_CONTINUE_MS,
  PartitionsMediaError,
  partitionsJob,
  RETENTION_CHUNK,
  settleDroppedMedia,
  sweepExpiringMedia,
  type ContinuableJob,
  type JobContext,
} from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * Chat retention in the partitions job, on the real migrations as the
 * worker's role (app_rw and app_maint): an expired month's image and voice
 * files deleted before the month is dropped, a held match's kept (and the
 * month with it) until the hold is released, then deleted (before the drop,
 * or after it when the hold went between the walk and the drop), a stopped
 * walk resumed from kv-core, a walk past its time budget carried on by the
 * same job a minute later (each such run recorded for the jobs page), a
 * store failure that keeps the month, the calls older than the messages'
 * retention (but a held conversation's, a member's hold included), a hold
 * placed after the walk deleted its match's files and a retention
 * lengthened after a month was walked (both logged as errors), held files
 * whose state was lost, and a run without a media store.
 */

/** A store whose deletes can be made to fail, and that counts them. */
class FlakyStorage extends FakeObjectStorage {
  failing = false;
  deletes = 0;
  override async deleteObject(bucket: string, key: string): Promise<void> {
    this.deletes += 1;
    if (this.failing) throw new Error('storage unavailable');
    await super.deleteObject(bucket, key);
  }
}

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

function nodesOf(plan: PlanNode): PlanNode[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodesOf)];
}

describe.skipIf(!hasDatabase || !hasRedis)('chat retention before a messages partition goes (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginRole>>;
  let pool: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  const storage = new FlakyStorage();
  const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const bytes = new Uint8Array([1, 2, 3]);

  beforeAll(async () => {
    await ensureGroupRoles();
    worker = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pool = instrumentPool(createPool({ connectionString: db.urlFor(worker.name, worker.password), applicationName: 'retention-test', max: 3 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const env = baseEnv();
    const services: WorkerServices = {
      pg: pool,
      cache: redis,
      ids,
      keys,
      publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
      realtime: new FakeRealtimePublisher(),
      media,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'retention-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services };
  }, 90_000);

  afterAll(async () => {
    await ids?.stop();
    await pool?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await worker?.drop();
  });

  async function freshLease(): Promise<void> {
    await redis.del(keys.jobLease('maint-partitions'));
  }

  async function person(): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1991-02-03', 1, 'IR', 30)`, [id]);
    return id;
  }

  async function match(): Promise<{ id: string; lo: string; hi: string }> {
    const [a, b] = [await person(), await person()];
    const [lo, hi] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO matches (id, user_lo, user_hi, source, flags) VALUES ($1, $2, $3, 1, 3)`, [id, lo, hi]);
    return { id, lo, hi };
  }

  /** An expired messages month `monthsAgo` back, made as the maintenance makes them, with its id bounds. */
  async function expiredMonth(monthsAgo: number): Promise<{ name: string; lo: bigint; hi: bigint }> {
    const { rows } = await db.admin.query<{ name: string }>(`SELECT partition_create('messages', now() - make_interval(months => $1)) AS name`, [monthsAgo]);
    const name = rows[0]!.name;
    const bounds = await db.admin.query<{ lo: string; hi: string }>(
      `SELECT (regexp_match(pg_get_expr(c.relpartbound, c.oid), 'FROM \\(''?(-?[0-9]+)''?\\)'))[1] AS lo,
              (regexp_match(pg_get_expr(c.relpartbound, c.oid), 'TO \\(''?(-?[0-9]+)''?\\)'))[1] AS hi
         FROM pg_class c WHERE c.relname = $1`,
      [name],
    );
    return { name, lo: BigInt(bounds.rows[0]!.lo), hi: BigInt(bounds.rows[0]!.hi) };
  }

  async function partitionExists(name: string): Promise<boolean> {
    const { rows } = await db.admin.query<{ n: string | null }>(`SELECT to_regclass(format('part.%I', $1::text))::text AS n`, [name]);
    return rows[0]!.n !== null;
  }

  /** Message rows (kind 2 image, 3 voice, 1 text) with a file each for the media kinds; returns the files' keys. */
  async function seed(matchId: string, sender: string, rows: { id: bigint; kind: 1 | 2 | 3 }[]): Promise<string[]> {
    const refs = rows.map((row) => (row.kind === 1 ? null : ids.nextId()));
    await db.admin.query(
      `INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body)
       SELECT $1, r.id, $2, r.ref, r.kind, 0, CASE WHEN r.kind = 1 THEN 'hello' END
         FROM unnest($3::bigint[], $4::bigint[], $5::smallint[]) AS r(id, ref, kind)`,
      [matchId, sender, rows.map((r) => r.id.toString()), refs, rows.map((r) => r.kind)],
    );
    const made = refs.filter((ref): ref is string => ref !== null).map((ref) => `m/${matchId}/${ref}`);
    for (const key of made) await storage.putObject('uploads', key, bytes, { contentType: 'image/jpeg' });
    return made;
  }

  async function call(matchId: string, caller: string, callee: string, id: bigint): Promise<string> {
    await db.admin.query(
      `INSERT INTO calls (id, match_id, caller_id, callee_id, ended_at, kind, outcome, ended_by, end_reason) VALUES ($1, $2, $3, $4, id_time($1) + interval '1 minute', 1, 4, 3, 4)`,
      [id.toString(), matchId, caller, callee],
    );
    return id.toString();
  }

  const exists = (key: string) => storage.objects.has(`uploads/${key}`);

  async function callIds(): Promise<string[]> {
    const { rows } = await db.admin.query<{ id: string }>(`SELECT id::text AS id FROM calls ORDER BY id`);
    return rows.map((r) => r.id);
  }

  it('deletes an expired month’s image and voice files before the month goes, keeps a held match’s and the month until the hold is released, and deletes old calls but a held match’s', async () => {
    const open = await match();
    const held = await match();
    const month = await expiredMonth(13);
    const openFiles = await seed(open.id, open.lo, [
      { id: month.lo + 10n, kind: 2 },
      { id: month.lo + 20n, kind: 3 },
      { id: month.lo + 30n, kind: 1 },
    ]);
    const heldFiles = await seed(held.id, held.hi, [{ id: month.lo + 40n, kind: 2 }]);
    // A recent photo: its month is not expired.
    const recentFiles = await seed(open.id, open.hi, [{ id: BigInt(ids.nextId()), kind: 2 }]);
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [hold, held.id]);
    const oldOpenCall = await call(open.id, open.lo, open.hi, month.lo + 50n);
    const oldHeldCall = await call(held.id, held.lo, held.hi, month.lo + 60n);
    const recentCall = await call(open.id, open.lo, open.hi, BigInt(ids.nextId()));

    await freshLease();
    const first = await partitionsJob(context);
    expect(first).toMatchObject({ leased: true, mediaObjects: 2, callsDeleted: 1, held: 1 });
    expect(first.parents['messages']!.filter((a) => a.action === 'drop_held').map((a) => a.partition)).toEqual([month.name]);
    expect(openFiles.map(exists)).toEqual([false, false]);
    expect(heldFiles.map(exists)).toEqual([true]);
    expect(recentFiles.map(exists)).toEqual([true]);
    expect(await partitionExists(month.name)).toBe(true);
    expect(JSON.parse((await redis.hget(keys.retentionMedia(), month.name))!)).toEqual({ after: (month.lo + 40n).toString(), done: true, held: [held.id] });
    // The held file is recorded (ids only), for the drop.
    expect(await redis.smembers(keys.retentionMediaHeld(month.name))).toEqual([heldFiles[0]!.slice(2).replace('/', ':')]);
    expect(await callIds()).toEqual([oldHeldCall, recentCall].sort());
    expect(await callIds()).not.toContain(oldOpenCall);

    // Released: the held match's files go, then the month, and the old call.
    await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]);
    await freshLease();
    const second = await partitionsJob(context);
    expect(second).toMatchObject({ mediaObjects: 1, callsDeleted: 1, held: 0 });
    expect(second.parents['messages']!.filter((a) => a.action === 'dropped').map((a) => a.partition)).toEqual([month.name]);
    expect(heldFiles.map(exists)).toEqual([false]);
    expect(recentFiles.map(exists)).toEqual([true]);
    expect(await partitionExists(month.name)).toBe(false);
    expect(await redis.hget(keys.retentionMedia(), month.name)).toBeNull();
    expect(await redis.exists(keys.retentionMediaHeld(month.name))).toBe(0);
    expect(await callIds()).toEqual([recentCall]);
  });

  /** The job's context, whose first `partition_drop_expired('messages')` runs `hook` just before it. */
  function beforeMessagesDrop(hook: () => Promise<void>): JobContext {
    let pending: (() => Promise<void>) | null = hook;
    const hooked = new Proxy(pool, {
      get(target, prop) {
        if (prop === 'query') {
          return async (config: { text: string; values?: unknown[] }) => {
            if (pending && typeof config === 'object' && config.text.includes('partition_drop_expired') && config.values?.[0] === 'messages') {
              const run = pending;
              pending = null;
              await run();
            }
            return (target.query as (c: unknown) => Promise<unknown>)(config);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    return { ...context, services: { ...context.services, pg: hooked } };
  }

  it('deletes a held match’s files after the drop when the hold is released between the walk and the drop', async () => {
    const held = await match();
    const month = await expiredMonth(17);
    const heldFiles = await seed(held.id, held.lo, [
      { id: month.lo + 3n, kind: 2 },
      { id: month.lo + 4n, kind: 3 },
    ]);
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [hold, held.id]);

    // While the hold stands: the files and the month are kept.
    await freshLease();
    expect((await partitionsJob(context)).parents['messages']!.filter((a) => a.action === 'drop_held').map((a) => a.partition)).toEqual([month.name]);
    expect(heldFiles.map(exists)).toEqual([true, true]);

    // Released after this run looked at its holds, just before the drop: the month goes, then its held files.
    await freshLease();
    const run = await partitionsJob(beforeMessagesDrop(async () => void (await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]))));
    expect(run.parents['messages']!.filter((a) => a.action === 'dropped').map((a) => a.partition)).toEqual([month.name]);
    expect(run.mediaObjects).toBe(2);
    expect(heldFiles.map(exists)).toEqual([false, false]);
    expect(await redis.exists(keys.retentionMediaHeld(month.name))).toBe(0);
    expect(await redis.hget(keys.retentionMedia(), month.name)).toBeNull();
  });

  it('keeps the files a resumed walk saw held while the hold stands, and deletes them after the drop once it is released; a store failure then keeps them for the next run', async () => {
    const held = await match();
    const other = await match();
    const month = await expiredMonth(18);
    // The held match's files are in the first chunk; the walk stops after it.
    const heldFiles = await seed(held.id, held.hi, [
      { id: month.lo + 1n, kind: 2 },
      { id: month.lo + 2n, kind: 3 },
    ]);
    const rows = Array.from({ length: RETENTION_CHUNK + 10 }, (_, i): { id: bigint; kind: 2 | 3 } => ({ id: month.lo + 100n + BigInt(i), kind: 2 }));
    const otherFiles = await seed(other.id, other.lo, rows);
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [hold, held.id]);

    const stopped = await sweepExpiringMedia(context, { key: keys.jobLease('not-held'), holder: 'nobody', ttlMs: 60_000 });
    expect(stopped).toMatchObject({ ready: false, more: false });
    expect(await redis.scard(keys.retentionMediaHeld(month.name))).toBe(2);

    // Resumed while the hold stands: the walk ends, the month is held, its files kept.
    await freshLease();
    const resumed = await partitionsJob(context);
    expect(resumed.parents['messages']!.filter((a) => a.action === 'drop_held').map((a) => a.partition)).toEqual([month.name]);
    expect(heldFiles.map(exists)).toEqual([true, true]);
    expect(otherFiles.filter(exists)).toEqual([]);

    // Released just before the drop, while the store fails: the month goes, its held files and their record stay.
    await freshLease();
    storage.failing = true;
    try {
      await expect(
        partitionsJob(beforeMessagesDrop(async () => void (await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold])))),
      ).rejects.toBeInstanceOf(PartitionsMediaError);
    } finally {
      storage.failing = false;
    }
    expect(await partitionExists(month.name)).toBe(false);
    expect(heldFiles.map(exists)).toEqual([true, true]);
    expect(await redis.scard(keys.retentionMediaHeld(month.name))).toBe(2);
    expect(JSON.parse((await redis.hget(keys.retentionMedia(), month.name))!)).toMatchObject({ done: true, dropped: true });

    // The next run deletes them.
    await freshLease();
    expect(await partitionsJob(context)).toMatchObject({ mediaObjects: 2 });
    expect(heldFiles.map(exists)).toEqual([false, false]);
    expect(await redis.exists(keys.retentionMediaHeld(month.name))).toBe(0);
    expect(await redis.hget(keys.retentionMedia(), month.name)).toBeNull();
  });

  it('carries a walk past its time budget on in the same job a minute later, and drops the month only in the run that finishes', async () => {
    const m = await match();
    const month = await expiredMonth(19);
    const rows = Array.from({ length: 2 * RETENTION_CHUNK + 5 }, (_, i): { id: bigint; kind: 2 | 3 } => ({ id: month.lo + 10n + BigInt(i), kind: 3 }));
    const files = await seed(m.id, m.lo, rows);
    const delayedTo: number[] = [];
    // A scheduler's occurrence, as the run recorder keeps them.
    const job: ContinuableJob = {
      id: 'repeat:partitions:1',
      name: 'partitions',
      queueName: 'maint',
      repeatJobKey: 'repeat:partitions',
      attemptsMade: 0,
      opts: { attempts: 8 },
      processedOn: Date.now(),
      async moveToDelayed(timestamp: number, token?: string) {
        expect(token).toBe('partitions-token');
        delayedTo.push(timestamp);
      },
    };
    const withToken: JobContext = { ...context, token: 'partitions-token' };
    await redis.del(keys.opsRuns());

    // A budget of nothing: one chunk a run.
    for (let run = 1; run <= 2; run += 1) {
      await freshLease();
      const before = Date.now();
      await expect(partitionsJob(withToken, job, { mediaBudgetMs: 0 })).rejects.toBeInstanceOf(DelayedError);
      expect(delayedTo).toHaveLength(run);
      expect(delayedTo[run - 1]).toBeGreaterThanOrEqual(before + PARTITIONS_CONTINUE_MS);
      // The place is saved, the month kept, and the lease given back for the continuation.
      expect(JSON.parse((await redis.hget(keys.retentionMedia(), month.name))!)).toMatchObject({ after: rows[run * RETENTION_CHUNK - 1]!.id.toString(), done: false });
      expect(await partitionExists(month.name)).toBe(true);
      expect(files.filter(exists)).toHaveLength(files.length - run * RETENTION_CHUNK);
      expect(await redis.get(keys.jobLease('maint-partitions'))).toBeNull();
      // The run is on the jobs page like a finished one.
      const recorded = JSON.parse((await redis.hget(keys.opsRuns(), 'maint/partitions'))!) as { ok: boolean; atMs: number; summary: Record<string, unknown> };
      expect(recorded).toMatchObject({ ok: true, attempt: 1, summary: { leased: true, mediaObjects: RETENTION_CHUNK, mediaMore: true } });
      expect(recorded.atMs).toBeGreaterThanOrEqual(before);
    }
    // The continuation takes the lease again by itself; this run finishes the walk and drops the month.
    const last = await partitionsJob(withToken, job, { mediaBudgetMs: 0 });
    expect(last).toMatchObject({ leased: true, mediaObjects: 5, mediaMore: false });
    expect(delayedTo).toHaveLength(2);
    expect(files.filter(exists)).toEqual([]);
    expect(await partitionExists(month.name)).toBe(false);
  });

  it('resumes a stopped walk where it was, in chunks of 1,000 rows, and drops the month only once every file is gone', async () => {
    const m = await match();
    const month = await expiredMonth(14);
    const rows = Array.from({ length: 2 * RETENTION_CHUNK + 500 }, (_, i): { id: bigint; kind: 2 | 3 } => ({ id: month.lo + 1_000n + BigInt(i), kind: i % 2 === 0 ? 2 : 3 }));
    const files = await seed(m.id, m.lo, rows);

    // A run that loses its lease after the first chunk stops there and keeps the month.
    storage.deletes = 0;
    const stopped = await sweepExpiringMedia(context, { key: keys.jobLease('not-held'), holder: 'nobody', ttlMs: 60_000 });
    expect(stopped).toMatchObject({ ready: false, objects: RETENTION_CHUNK });
    expect(storage.deletes).toBe(RETENTION_CHUNK);
    expect(files.filter(exists)).toHaveLength(RETENTION_CHUNK + 500);
    expect(JSON.parse((await redis.hget(keys.retentionMedia(), month.name))!)).toEqual({ after: rows[RETENTION_CHUNK - 1]!.id.toString(), done: false, held: [] });
    expect(await partitionExists(month.name)).toBe(true);

    // The next run starts after the last row walked: no file is deleted twice.
    storage.deletes = 0;
    await freshLease();
    const { result, tally } = await statementCounter.measure(() => partitionsJob(context));
    expect(result).toMatchObject({ mediaObjects: RETENTION_CHUNK + 500, held: 0 });
    expect(storage.deletes).toBe(RETENTION_CHUNK + 500);
    expect(files.filter(exists)).toEqual([]);
    expect(await partitionExists(month.name)).toBe(false);
    expect(await redis.hget(keys.retentionMedia(), month.name)).toBeNull();
    // Two chunks for the rest (each statement's first line), the expiring partitions read before and after the walk,
    // and before each drop (the month, then the call that finds nothing more to drop).
    expect(tally.texts.filter((t) => t.includes('WITH chunk AS'))).toHaveLength(2);
    expect(tally.texts.filter((t) => t.startsWith('SELECT p.name, p.lo::text AS lo'))).toHaveLength(4);
  });

  it('keeps the month and fails the run for a retry when the store fails, the other parents maintained all the same', async () => {
    const m = await match();
    const month = await expiredMonth(15);
    const files = await seed(m.id, m.hi, [
      { id: month.lo + 5n, kind: 2 },
      { id: month.lo + 6n, kind: 3 },
    ]);
    const { rows } = await db.admin.query<{ name: string }>(`SELECT partition_create('likes', now() - interval '60 days') AS name`);
    const likesExpired = rows[0]!.name;

    storage.failing = true;
    await freshLease();
    await expect(partitionsJob(context)).rejects.toBeInstanceOf(PartitionsMediaError);
    expect(await partitionExists(month.name)).toBe(true);
    expect(files.map(exists)).toEqual([true, true]);
    const likes = await db.admin.query(`SELECT 1 FROM pg_class WHERE relname = $1`, [likesExpired]);
    expect(likes.rowCount).toBe(0);

    storage.failing = false;
    await freshLease();
    const retried = await partitionsJob(context);
    expect(retried).toMatchObject({ mediaObjects: 2 });
    expect(files.map(exists)).toEqual([false, false]);
    expect(await partitionExists(month.name)).toBe(false);
  });

  it('costs one read when no month is expiring, and reads a month through its media index', async () => {
    await freshLease();
    const { result, tally } = await statementCounter.measure(() => sweepExpiringMedia(context, { key: keys.jobLease('maint-partitions'), holder: 'x', ttlMs: 1 }));
    expect(result).toEqual({ ready: true, partitions: 0, objects: 0, more: false, walked: new Set() });
    expect(tally.statements).toBe(1);

    const month = await expiredMonth(16);
    await seed((await match()).id, (await person()), [{ id: month.lo + 1n, kind: 2 }]);
    await db.admin.query('ANALYZE messages');
    const client = await db.admin.connect();
    try {
      await client.query('SET enable_seqscan = off');
      let plan: PlanNode | null = null;
      const explaining = {
        async query(config: { text: string; values?: unknown[] }) {
          const res = await client.query({ text: `EXPLAIN (FORMAT JSON) ${config.text}`, values: config.values ?? [] });
          plan = (res.rows[0] as { 'QUERY PLAN': { Plan: PlanNode }[] })['QUERY PLAN'][0]!.Plan;
          return { ...res, rows: [{ last: null, rows: 0, objects: [], held: [], held_objects: [] }], rowCount: 1 };
        },
      } as unknown as Queryable;
      await expiredMediaChunk(explaining, { lo: month.lo.toString(), hi: month.hi.toString(), after: null, limit: RETENTION_CHUNK });
      const onMessages = nodesOf(plan!).filter((n) => n['Relation Name']?.startsWith('messages_p'));
      expect(onMessages.map((n) => n['Relation Name'])).toEqual([month.name]);
      expect(onMessages.map((n) => n['Node Type'])).toEqual(['Index Only Scan']);
      expect(onMessages[0]!['Index Name']).not.toMatch(/pkey/);
    } finally {
      await client.query('RESET enable_seqscan').catch(() => undefined);
      client.release();
    }
    // The month goes with its file.
    await freshLease();
    await partitionsJob(context);
    expect(await partitionExists(month.name)).toBe(false);
  });
  /** A logger that keeps its lines; `errors()` the error ones. */
  function capture(): { log: Logger; errors: () => { msg: string; [key: string]: unknown }[] } {
    const lines: { level: number; msg: string; [key: string]: unknown }[] = [];
    const log = pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as { level: number; msg: string }) }) as Logger;
    return { log, errors: () => lines.filter((l) => l.level === 50) };
  }

  const notHeld = () => ({ key: keys.jobLease('not-held'), holder: 'nobody', ttlMs: 60_000 });
  const actionsOf = (run: Awaited<ReturnType<typeof partitionsJob>>, action: string) =>
    run.parents['messages']!.filter((a) => a.action === action).map((a) => a.partition);

  it('keeps an old call while a hold names either member of its conversation, and deletes it once released', async () => {
    const m = await match();
    const month = await expiredMonth(22);
    const old = await call(m.id, m.lo, m.hi, month.lo + 7n);
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [hold, m.hi]);
    await freshLease();
    expect(await partitionsJob(context)).toMatchObject({ callsDeleted: 0 });
    expect(await callIds()).toContain(old);
    await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]);
    await freshLease();
    expect(await partitionsJob(context)).toMatchObject({ callsDeleted: 1 });
    expect(await callIds()).not.toContain(old);
  });

  it('logs a match held after the walk deleted its files, every run while its month is kept, and drops the month once released', async () => {
    const late = await match();
    const other = await match();
    const month = await expiredMonth(23);
    const lateFiles = await seed(late.id, late.lo, [
      { id: month.lo + 1n, kind: 2 },
      { id: month.lo + 2n, kind: 3 },
    ]);
    const rows = Array.from({ length: RETENTION_CHUNK + 5 }, (_, i): { id: bigint; kind: 2 | 3 } => ({ id: month.lo + 100n + BigInt(i), kind: 2 }));
    const otherFiles = await seed(other.id, other.lo, rows);
    // The first chunk (the match's files in it) is walked, then the walk stops.
    expect(await sweepExpiringMedia(context, notHeld())).toMatchObject({ ready: false });
    expect(lateFiles.map(exists)).toEqual([false, false]);
    // Held now: its rows stay with the month, its files are gone.
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [hold, late.id]);
    for (let run = 1; run <= 2; run += 1) {
      const watched = capture();
      await freshLease();
      const result = await partitionsJob({ ...context, log: watched.log });
      expect(actionsOf(result, 'drop_held')).toEqual([month.name]);
      const lines = watched.errors().filter((l) => l.msg.includes('held after the walk'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ partitions: [{ partition: month.name, matchIds: [late.id] }], matches: 1 });
      expect(JSON.stringify(lines[0])).not.toContain('m/');
    }
    expect(otherFiles.filter(exists)).toEqual([]);
    expect(await partitionExists(month.name)).toBe(true);

    await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]);
    const released = capture();
    await freshLease();
    expect(actionsOf(await partitionsJob({ ...context, log: released.log }), 'dropped')).toEqual([month.name]);
    expect(released.errors()).toEqual([]);
  });

  it('keeps a month walked before the retention was lengthened, logs it every run, and carries the walk on once it expires again', async () => {
    const { rows: before } = await db.admin.query<{ retention: string }>(`SELECT retention::text AS retention FROM partitioned_tables WHERE parent = 'messages'`);
    const m = await match();
    const month = await expiredMonth(24);
    const rows = Array.from({ length: RETENTION_CHUNK + 5 }, (_, i): { id: bigint; kind: 2 | 3 } => ({ id: month.lo + 10n + BigInt(i), kind: 3 }));
    const files = await seed(m.id, m.lo, rows);
    expect(await sweepExpiringMedia(context, notHeld())).toMatchObject({ ready: false, objects: RETENTION_CHUNK });

    await db.admin.query(`UPDATE partitioned_tables SET retention = interval '3 years' WHERE parent = 'messages'`);
    try {
      for (let run = 1; run <= 2; run += 1) {
        const watched = capture();
        await freshLease();
        const result = await partitionsJob({ ...context, log: watched.log });
        expect(actionsOf(result, 'dropped')).toEqual([]);
        expect(await partitionExists(month.name)).toBe(true);
        // Not walked further: it does not expire.
        expect(files.filter(exists)).toHaveLength(5);
        const lines = watched.errors().filter((l) => l.msg.includes('no longer expire'));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ partitions: [month.name] });
      }
    } finally {
      await db.admin.query(`UPDATE partitioned_tables SET retention = $1::interval WHERE parent = 'messages'`, [before[0]!.retention]);
    }
    const watched = capture();
    await freshLease();
    expect(actionsOf(await partitionsJob({ ...context, log: watched.log }), 'dropped')).toEqual([month.name]);
    expect(files.filter(exists)).toEqual([]);
    expect(watched.errors()).toEqual([]);
  });

  it('drops no month when the retention was shortened between the walk and the drop, and walks and drops the newly due one in the next run', async () => {
    const { rows: before } = await db.admin.query<{ retention: string }>(`SELECT retention::text AS retention FROM partitioned_tables WHERE parent = 'messages'`);
    const m = await match();
    const old = await expiredMonth(30);
    const recent = await expiredMonth(8);
    const oldFiles = await seed(m.id, m.lo, [{ id: old.lo + 1n, kind: 2 }]);
    const recentFiles = await seed(m.id, m.hi, [{ id: recent.lo + 1n, kind: 3 }]);
    // Shortened after the walk read the expiring months, just before the first drop (or its check).
    let pending = true;
    const shortened = new Proxy(pool, {
      get(target, prop) {
        if (prop === 'query') {
          return async (config: { text: string; values?: unknown[] }) => {
            const text = typeof config === 'object' ? config.text : '';
            const guard = text.includes('pg_inherits') && config.values?.[1] === 0;
            if (pending && config.values?.[0] === 'messages' && (guard || text.includes('partition_drop_expired'))) {
              pending = false;
              await db.admin.query(`UPDATE partitioned_tables SET retention = interval '6 months' WHERE parent = 'messages'`);
            }
            return (target.query as (c: unknown) => Promise<unknown>)(config);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    try {
      const lines: { level: number; msg: string; [key: string]: unknown }[] = [];
      const log = pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as { level: number; msg: string }) }) as Logger;
      await freshLease();
      const run = await partitionsJob({ ...context, log, services: { ...context.services, pg: shortened } });
      expect(pending).toBe(false);
      expect(actionsOf(run, 'dropped')).toEqual([]);
      expect(await partitionExists(old.name)).toBe(true);
      expect(await partitionExists(recent.name)).toBe(true);
      // The walked month's file is gone; the newly due month was never walked, so its file and rows stay.
      expect(oldFiles.map(exists)).toEqual([false]);
      expect(recentFiles.map(exists)).toEqual([true]);
      const warned = lines.filter((l) => l.level === 40 && l.msg.includes('became due after the media walk'));
      expect(warned).toHaveLength(1);
      expect(warned[0]!['partitions']).toContain(recent.name);
      expect(warned[0]!['partitions']).not.toContain(old.name);

      // The next run walks the newly due month, then drops both.
      await freshLease();
      const next = await partitionsJob(context);
      expect(actionsOf(next, 'dropped')).toEqual(expect.arrayContaining([old.name, recent.name]));
      expect(recentFiles.map(exists)).toEqual([false]);
      expect(await partitionExists(old.name)).toBe(false);
      expect(await partitionExists(recent.name)).toBe(false);
    } finally {
      await db.admin.query(`UPDATE partitioned_tables SET retention = $1::interval WHERE parent = 'messages'`, [before[0]!.retention]);
    }
  });

  it('deletes the held files of a dropped month whose state was lost (its set found by SCAN), and leaves the set of a month still there', async () => {
    const held = await match();
    const month = await expiredMonth(25);
    const heldFiles = await seed(held.id, held.lo, [{ id: month.lo + 3n, kind: 2 }]);
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [hold, held.id]);
    await freshLease();
    expect(actionsOf(await partitionsJob(context), 'drop_held')).toEqual([month.name]);
    expect(await redis.scard(keys.retentionMediaHeld(month.name))).toBe(1);
    // A set of a month that is still there, its state lost as well.
    const { rows } = await db.admin.query<{ name: string }>(`SELECT partition_create('messages', now()) AS name`);
    const current = rows[0]!.name;
    const keptRef = ids.nextId();
    await storage.putObject('uploads', `m/${held.id}/${keptRef}`, bytes, { contentType: 'image/jpeg' });
    await redis.sadd(keys.retentionMediaHeld(current), `${held.id}:${keptRef}`);
    try {
      // Released, and the state lost, just before the drop.
      await freshLease();
      const run = await partitionsJob(
        beforeMessagesDrop(async () => {
          await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]);
          await redis.del(keys.retentionMedia());
        }),
      );
      expect(actionsOf(run, 'dropped')).toEqual([month.name]);
      expect(run.mediaObjects).toBe(1);
      expect(heldFiles.map(exists)).toEqual([false]);
      expect(await redis.exists(keys.retentionMediaHeld(month.name))).toBe(0);
      expect(await redis.hget(keys.retentionMedia(), month.name)).toBeNull();
      expect(exists(`m/${held.id}/${keptRef}`)).toBe(true);
      expect(await redis.scard(keys.retentionMediaHeld(current))).toBe(1);

      // A set whose month is gone, never in the state: only a run that looks for sets (SCAN) finds it.
      const ghost = 'messages_p20000101';
      const ghostRef = ids.nextId();
      await storage.putObject('uploads', `m/${held.id}/${ghostRef}`, bytes, { contentType: 'image/jpeg' });
      await redis.sadd(keys.retentionMediaHeld(ghost), `${held.id}:${ghostRef}`);
      expect(await settleDroppedMedia(context, [])).toBe(0);
      expect(exists(`m/${held.id}/${ghostRef}`)).toBe(true);
      expect(await settleDroppedMedia(context, [], { scan: true })).toBe(1);
      expect(exists(`m/${held.id}/${ghostRef}`)).toBe(false);
      expect(await redis.exists(keys.retentionMediaHeld(ghost))).toBe(0);
      expect(await redis.hget(keys.retentionMedia(), ghost)).toBeNull();
      expect(await redis.scard(keys.retentionMediaHeld(current))).toBe(1);
    } finally {
      await redis.del(keys.retentionMediaHeld(current));
    }
  });

  it('logs an error every run without a media store, and still drops the months', async () => {
    const m = await match();
    const month = await expiredMonth(26);
    const files = await seed(m.id, m.lo, [{ id: month.lo + 1n, kind: 2 }]);
    const watched = capture();
    const noStore: JobContext = { ...context, log: watched.log, services: { ...context.services, media: null } };
    await freshLease();
    expect(actionsOf(await partitionsJob(noStore), 'dropped')).toEqual([month.name]);
    expect(watched.errors().filter((l) => l.msg.includes('media store missing'))).toHaveLength(1);
    // Nothing could delete its file.
    expect(files.map(exists)).toEqual([true]);
  });
});
