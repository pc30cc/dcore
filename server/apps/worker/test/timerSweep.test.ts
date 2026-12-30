import { randomBytes } from 'node:crypto';
import {
  createPool,
  instrumentPool,
  overdueReportEvidence,
  overdueUnmatchPurges,
  overdueUnsendClears,
  purgeUnmatched,
  statementCounter,
  unsendClearsStep,
  type Pool,
  type Queryable,
} from '@app/db';
import { idFloor } from '@app/shared';
import { FakeObjectStorage, FakeRealtimePublisher, IdGenerator, chatJobIds, createKeys, createPublicIds, evidenceMediaKey, jobId, type MediaStore } from '@app/shared/server';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino, { type Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeSocialQueues,
  loadConfig,
  reportEvidenceJob,
  timerSweepJob,
  unmatchPurgeJob,
  PURGE_MEDIA_SETTLE_MS,
  TIMER_SWEEP_LIMIT,
  TIMER_SWEEP_LOOKBACK_DAYS,
  UNMATCH_EVIDENCE_RECHECK_MS,
  UNMATCH_EVIDENCE_WARN_MS,
  UNSEND_DEEP_EVERY_MS,
  type JobContext,
} from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The daily sweep of overdue timers (unmatch purge, unsend clear, chat
 * evidence copy) on the real migrations as the worker's role: three indexed
 * reads and nothing else when nothing is due, each overdue job queued again
 * under its own id (over a job that completed or failed for good too), the
 * deep unsend pass in steps across runs, a read that fails while the others
 * still run, held conversations left out of the unmatch read (newest
 * first), the unmatch purge that waits only for an open report's evidence
 * (and warns when it waits for days), evidence_at set only once a filing's
 * files are copied, and the files of a purged conversation whose delete
 * failed for good.
 */

type FakeJob<T> = Job<T> & { delayedUntil?: number };

function fakeJob<T>(name: string, data: T): FakeJob<T> {
  const job = {
    name,
    data,
    id: `${name}.test`,
    async moveToDelayed(timestamp: number) {
      job.delayedUntil = timestamp;
    },
    async updateData(next: T) {
      job.data = next;
    },
  } as unknown as FakeJob<T>;
  return job;
}

/** A store whose reads, or deletes, can be made to fail. */
class FlakyStorage extends FakeObjectStorage {
  failing = false;
  failingDeletes = false;
  /** Deletes under this key prefix fail (one conversation's files the store keeps refusing). */
  failingPrefix: string | null = null;
  override async getObject(bucket: string, key: string, options?: { maxBytes?: number }): Promise<Uint8Array | null> {
    if (this.failing) throw new Error('storage unavailable');
    return super.getObject(bucket, key, options);
  }
  override async deleteObject(bucket: string, key: string): Promise<void> {
    if (this.failingDeletes || (this.failingPrefix !== null && key.startsWith(this.failingPrefix))) throw new Error('storage unavailable');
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

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

describe.skipIf(!hasDatabase || !hasRedis)('the daily sweep of overdue timers (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginRole>>;
  let pool: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const queues: Queue[] = [];
  let seq = 0n;

  beforeAll(async () => {
    await ensureGroupRoles();
    worker = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pool = instrumentPool(createPool({ connectionString: db.urlFor(worker.name, worker.password), applicationName: 'timer-sweep-test', max: 3 }), statementCounter);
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
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'timer-sweep-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    // The months of messages sent 30 hours and 20 days ago (the previous month early in a month).
    await db.admin.query(`SELECT partition_create('messages', now() - interval '30 hours')`);
    await db.admin.query(`SELECT partition_create('messages', now() - interval '20 days')`);
  }, 90_000);

  afterAll(async () => {
    await Promise.allSettled(queues.map((q) => q.close()));
    await closeSocialQueues(redis);
    await ids?.stop();
    await pool?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await worker?.drop();
  });

  function queue(name: string): Queue {
    const q = new Queue(name, { connection: redis, prefix: context.config.queuePrefix });
    queues.push(q);
    return q;
  }

  /** An id minted `agoMs` ago (distinct within the test). */
  function idAgo(agoMs: number): string {
    seq += 1n;
    return (idFloor(Date.now() - agoMs) + seq).toString();
  }

  async function person(): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1992-03-04', 1, 'IR', 30)`, [id]);
    return id;
  }

  async function match(options: { state?: number; endedAgoMs?: number } = {}): Promise<{ id: string; lo: string; hi: string }> {
    const [a, b] = [await person(), await person()];
    const [lo, hi] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO matches (id, user_lo, user_hi, source, flags) VALUES ($1, $2, $3, 1, 3)`, [id, lo, hi]);
    if (options.state !== undefined && options.state !== 1) {
      await db.admin.query(`UPDATE matches SET state = $2, ended_by = 1, ended_at = now() - $3::bigint * interval '1 millisecond' WHERE id = $1`, [id, options.state, options.endedAgoMs ?? 0]);
    }
    return { id, lo, hi };
  }

  async function message(matchId: string, sender: string, row: { id?: string; kind?: number; ref?: string | null; flags?: number; body?: string | null } = {}): Promise<string> {
    const id = row.id ?? ids.nextId();
    const kind = row.kind ?? 1;
    const body = row.body === undefined ? (kind === 8 ? null : 'hello') : row.body;
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      matchId,
      id,
      sender,
      row.ref ?? null,
      kind,
      row.flags ?? 0,
      body,
    ]);
    return id;
  }

  interface Filing {
    agoMs: number;
    /** 2 chat (default), 1 profile. */
    context?: number;
    /** Its chat snapshot is in the evidence, with its files copied (true) or not yet. */
    copied?: boolean | 'without-files';
  }

  /**
   * A report of `reporter` about `target` in `matchId` with these filings
   * (the first one's id is the report's), evidence_at as given (default
   * NULL), open unless `resolved`.
   */
  async function report(
    matchId: string,
    reporter: string | null,
    target: string,
    filings: Filing[],
    options: { evidenceAt?: boolean; resolved?: boolean; status?: number } = {},
  ): Promise<{ reportId: string; filings: { filingId: string; atMs: number }[] }> {
    const made = filings.map((f) => ({ ...f, filingId: idAgo(f.agoMs), atMs: Date.now() - f.agoMs }));
    const items = made.map((f) => ({
      reportId: f.filingId,
      atMs: f.atMs,
      context: f.context ?? 2,
      reason: 2,
      ...((f.context ?? 2) === 2 ? { conversationId: matchId } : {}),
    }));
    const chat = made
      .filter((f) => f.copied)
      .map((f) => ({ filingId: f.filingId, conversationId: matchId, takenAtMs: f.atMs, messages: [], ...(f.copied === true ? { filesAtMs: f.atMs } : {}) }));
    const evidence = { v: 1, items, ...(chat.length > 0 ? { chat } : {}) };
    const reportId = made[0]!.filingId;
    const status = options.status ?? (options.resolved === true ? 3 : 1);
    await db.admin.query(
      `INSERT INTO reports (id, target_id, reporter_id, match_id, context, reason, evidence, evidence_at, status, resolved_at)
       VALUES ($1, $2, $3, $4, 2, 2, $5, CASE WHEN $6 THEN now() END, $7::smallint, CASE WHEN $7::smallint IN (3, 4, 5) THEN now() END)`,
      [reportId, target, reporter, matchId, JSON.stringify(evidence), options.evidenceAt === true, status],
    );
    return { reportId, filings: made.map((f) => ({ filingId: f.filingId, atMs: f.atMs })) };
  }

  /** A chat report of `reporter` about `target` in `matchId`, its one filing made `agoMs` ago, the evidence not copied. */
  async function chatReport(
    matchId: string,
    reporter: string,
    target: string,
    agoMs: number,
    copied: boolean | 'without-files' = false,
  ): Promise<{ reportId: string; filingId: string; atMs: number }> {
    const made = await report(matchId, reporter, target, [{ agoMs, copied }]);
    return { reportId: made.reportId, filingId: made.filings[0]!.filingId, atMs: made.filings[0]!.atMs };
  }

  async function evidenceAt(reportId: string): Promise<boolean> {
    return (await count(`SELECT count(*)::int AS n FROM reports WHERE id = $1 AND evidence_at IS NOT NULL`, [reportId])) === 1;
  }

  async function sweepNow(now: Date = new Date(), on: JobContext = context, options?: Parameters<typeof timerSweepJob>[2]): Promise<Awaited<ReturnType<typeof timerSweepJob>>> {
    await redis.del(keys.jobLease('maint-timer-sweep'));
    return timerSweepJob(on, now, options);
  }

  /** The deep unsend pass's record: completed `agoMs` ago (null: never), no pass in progress. */
  async function deepDoneAgo(agoMs: number | null): Promise<void> {
    await redis.del(keys.retentionUnsendDeep());
    if (agoMs !== null) await redis.hset(keys.retentionUnsendDeep(), 'doneAt', String(Date.now() - agoMs));
  }

  async function count(text: string, values: unknown[]): Promise<number> {
    const { rows } = await db.admin.query<{ n: number }>(text, values);
    return rows[0]!.n;
  }

  it('costs three indexed reads and nothing else when nothing is due', async () => {
    await deepDoneAgo(DAY_MS);
    const { result, tally } = await statementCounter.measure(() => timerSweepJob(context));
    expect(result).toEqual({ leased: true, unmatch: 0, unsend: 0, evidence: 0, evidenceRepaired: 0, unsendDeep: false, queued: 0, failedReads: 0, purgedMedia: 0 });
    expect(tally.statements).toBe(3);
    // No queue was touched.
    expect(await redis.keys(`${context.config.queuePrefix}*`)).toEqual([]);
    // Under its lease, a second trigger does nothing.
    expect((await timerSweepJob(context)).leased).toBe(false);
    // A deep pass (none completed yet) costs one step more, and records its completion.
    await deepDoneAgo(null);
    await redis.del(keys.jobLease('maint-timer-sweep'));
    const before = Date.now();
    const deep = await statementCounter.measure(() => timerSweepJob(context));
    expect(deep.result).toMatchObject({ unsendDeep: true, queued: 0 });
    expect(deep.tally.statements).toBe(4);
    const record = await redis.hgetall(keys.retentionUnsendDeep());
    expect(Number(record['doneAt'])).toBeGreaterThanOrEqual(before);
    expect(record['after']).toBeUndefined();
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('queues each overdue unmatch purge, unsend clear and evidence copy again under its own id, once', async () => {
    // Unmatch purges: overdue (8 days, messages left), one without messages (ended before purges were marked),
    // one long ago (no lower bound); not: ended 3 days ago, active, purged already.
    const overdue = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
    await message(overdue.id, overdue.lo);
    const empty = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
    const longAgo = await match({ state: 3, endedAgoMs: 40 * DAY_MS });
    await message(longAgo.id, longAgo.hi);
    const recent = await match({ state: 3, endedAgoMs: 3 * DAY_MS });
    await message(recent.id, recent.lo);
    const active = await match();
    await message(active.id, active.hi);
    const purged = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
    await db.admin.query(`UPDATE matches SET purged_at = now() - interval '1 day' WHERE id = $1`, [purged.id]);

    // Unsends: one overdue (30 h); not: a target cleared, one still inside its 24 h, a target hidden by moderation,
    // and one 20 days old (past the week the daily read looks back; the deep pass finds it).
    const u = await match();
    const target = await message(u.id, u.lo, { id: idAgo(30 * HOUR_MS + 60_000) });
    await message(u.id, u.lo, { id: idAgo(30 * HOUR_MS), kind: 8, ref: target });
    const cleared = await message(u.id, u.hi, { id: idAgo(30 * HOUR_MS + 60_000), flags: 8, body: null });
    await message(u.id, u.hi, { id: idAgo(30 * HOUR_MS), kind: 8, ref: cleared });
    const fresh = await message(u.id, u.lo, { id: idAgo(2 * HOUR_MS + 60_000) });
    await message(u.id, u.lo, { id: idAgo(2 * HOUR_MS), kind: 8, ref: fresh });
    const hidden = await message(u.id, u.hi, { id: idAgo(31 * HOUR_MS + 60_000), flags: 2 });
    await message(u.id, u.hi, { id: idAgo(31 * HOUR_MS), kind: 8, ref: hidden });
    const old = await message(u.id, u.hi, { id: idAgo(20 * DAY_MS + 60_000) });
    await message(u.id, u.hi, { id: idAgo(20 * DAY_MS), kind: 8, ref: old });

    // Evidence: a filing 2 hours old not copied; a merged report whose evidence_at is set but whose chat filing has
    // no snapshot; a snapshot whose files were never copied (its job gave up); not: one 10 minutes old, one copied
    // with its files (its evidence_at is set instead), a resolved report's.
    const r = await match();
    const due = await chatReport(r.id, r.lo, r.hi, 2 * HOUR_MS);
    const r2 = await match();
    await chatReport(r2.id, r2.lo, r2.hi, 10 * 60_000);
    const r3 = await match();
    const copied = await chatReport(r3.id, r3.lo, r3.hi, 3 * HOUR_MS, true);
    const r4 = await match();
    const merged = await report(r4.id, r4.lo, r4.hi, [{ agoMs: 5 * HOUR_MS, context: 1 }, { agoMs: 2 * HOUR_MS }], { evidenceAt: true });
    const r5 = await match();
    const resolved = await report(r5.id, r5.lo, r5.hi, [{ agoMs: 2 * HOUR_MS }], { resolved: true });
    const r6 = await match();
    const noFiles = await chatReport(r6.id, r6.lo, r6.hi, 3 * HOUR_MS, 'without-files');

    await deepDoneAgo(DAY_MS);
    const result = await sweepNow();
    expect(result).toEqual({ leased: true, unmatch: 3, unsend: 1, evidence: 3, evidenceRepaired: 1, unsendDeep: false, queued: 7, failedReads: 0, purgedMedia: 0 });
    expect(await evidenceAt(noFiles.reportId)).toBe(false);
    expect((await queue('safety').getJob(chatJobIds.reportEvidence(noFiles.filingId)))?.data).toMatchObject({ reportId: noFiles.reportId });
    expect(await evidenceAt(copied.reportId)).toBe(true);
    expect(await evidenceAt(due.reportId)).toBe(false);
    expect(await evidenceAt(resolved.reportId)).toBe(false);

    const account = queue('account');
    const purge = await account.getJob(jobId('unmatch-purge', overdue.id));
    expect(purge?.name).toBe('unmatch-purge');
    expect(purge?.data).toEqual({ matchId: overdue.id });
    expect(purge?.opts.attempts).toBe(5);
    for (const m of [empty, longAgo]) expect((await account.getJob(jobId('unmatch-purge', m.id)))?.data).toEqual({ matchId: m.id });
    for (const m of [recent, active, purged]) expect(await account.getJob(jobId('unmatch-purge', m.id))).toBeUndefined();
    const unsend = await queue('chat').getJob(chatJobIds.unsendClear(u.id, target));
    expect(unsend?.name).toBe('unsend-clear');
    expect(unsend?.data).toEqual({ matchId: u.id, targetId: target, senderId: u.lo });
    for (const t of [hidden, old]) expect(await queue('chat').getJob(chatJobIds.unsendClear(u.id, t))).toBeUndefined();
    const evidence = await queue('safety').getJob(chatJobIds.reportEvidence(due.filingId));
    expect(evidence?.name).toBe('report-evidence');
    expect(evidence?.data).toEqual({
      reportId: due.reportId,
      filingId: due.filingId,
      reporterId: r.lo,
      targetId: r.hi,
      conversationId: r.id,
      messageIds: [],
      queuedAtMs: due.atMs,
    });
    const chatFiling = merged.filings[1]!;
    expect((await queue('safety').getJob(chatJobIds.reportEvidence(chatFiling.filingId)))?.data).toMatchObject({ reportId: merged.reportId, filingId: chatFiling.filingId });
    expect(await queue('safety').getJob(chatJobIds.reportEvidence(resolved.filings[0]!.filingId))).toBeUndefined();

    // The next day's run finds the same work waiting in its queues: nothing is added twice.
    expect(await sweepNow()).toEqual({ leased: true, unmatch: 3, unsend: 1, evidence: 3, evidenceRepaired: 0, unsendDeep: false, queued: 0, failedReads: 0, purgedMedia: 0 });
    // The last deep pass completed more than 30 days ago: the unsends are read back to the retention, the old one is queued too.
    await deepDoneAgo(UNSEND_DEEP_EVERY_MS + HOUR_MS);
    expect(await sweepNow()).toMatchObject({ unsend: 2, unsendDeep: true, queued: 1 });
    expect((await queue('chat').getJob(chatJobIds.unsendClear(u.id, old)))?.data).toEqual({ matchId: u.id, targetId: old, senderId: u.hi });
    expect(Number(await redis.hget(keys.retentionUnsendDeep(), 'doneAt'))).toBeGreaterThan(Date.now() - HOUR_MS);
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('queues again a job of the same id that completed, or failed for good, while its work is still owed', async () => {
    const ran = await match({ state: 2, endedAgoMs: 9 * DAY_MS });
    await message(ran.id, ran.lo);
    const gaveUp = await match({ state: 2, endedAgoMs: 9 * DAY_MS });
    await message(gaveUp.id, gaveUp.lo);
    const account = queue('account');
    const jobIds = [ran, gaveUp].map((m) => jobId('unmatch-purge', m.id));
    // Their purges ran before (kept by retention): one completed (its conversation not marked), one failed for good.
    for (const [i, m] of [ran, gaveUp].entries()) {
      await account.add('unmatch-purge', { matchId: m.id }, { jobId: jobIds[i]!, attempts: 1, removeOnComplete: 100, removeOnFail: 100 });
    }
    const runner = new Worker('account', null, { connection: connect(), prefix: context.config.queuePrefix, autorun: false });
    try {
      for (let taken = await runner.getNextJob('requeue-test', { block: false }); taken; taken = await runner.getNextJob('requeue-test', { block: false })) {
        if (taken.id === jobIds[1]) await taken.moveToFailed(new Error('gave up'), 'requeue-test', false);
        else await taken.moveToCompleted({ outcome: 'skipped' }, 'requeue-test', false);
      }
    } finally {
      await runner.close();
    }
    expect(await (await account.getJob(jobIds[0]!))?.getState()).toBe('completed');
    expect(await (await account.getJob(jobIds[1]!))?.getState()).toBe('failed');

    await sweepNow();
    for (const [i, m] of [ran, gaveUp].entries()) {
      const job = await account.getJob(jobIds[i]!);
      expect(await job?.getState(), m.id).toBe('waiting');
      expect(job?.data).toEqual({ matchId: m.id });
      expect(job?.opts.attempts).toBe(5);
    }
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('keeps an ended conversation while a report waits for its evidence; the sweep queues the copy again, and the purge runs after it', async () => {
    const m = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
    // Sent before the report: its evidence copies them.
    await message(m.id, m.lo, { id: idAgo(3 * HOUR_MS) });
    await message(m.id, m.hi, { id: idAgo(3 * HOUR_MS) });
    const report = await chatReport(m.id, m.lo, m.hi, 2 * HOUR_MS);

    const waiting = fakeJob('unmatch-purge', { matchId: m.id });
    const before = Date.now();
    await expect(unmatchPurgeJob(waiting, context)).rejects.toBeInstanceOf(DelayedError);
    expect(waiting.delayedUntil).toBeGreaterThanOrEqual(before + UNMATCH_EVIDENCE_RECHECK_MS);
    expect(await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [m.id])).toBe(2);

    // The copy was never queued (or its job gave up): the sweep queues it again, and the purge too.
    await redis.del(keys.jobLease('maint-timer-sweep'));
    await timerSweepJob(context);
    const copy = await queue('safety').getJob(chatJobIds.reportEvidence(report.filingId));
    expect(copy).toBeDefined();
    expect(await queue('account').getJob(jobId('unmatch-purge', m.id))).toBeDefined();
    expect(await reportEvidenceJob(fakeJob('report-evidence', copy!.data), context)).toMatchObject({ outcome: 'copied', messages: 2 });
    expect(await count(`SELECT count(*)::int AS n FROM reports WHERE id = $1 AND evidence_at IS NOT NULL`, [report.reportId])).toBe(1);

    expect(await unmatchPurgeJob(fakeJob('unmatch-purge', { matchId: m.id }), context)).toEqual({ outcome: 'purged' });
    expect(await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [m.id])).toBe(0);
    // Marked: the sweep no longer reads it.
    expect(await count(`SELECT count(*)::int AS n FROM matches WHERE id = $1 AND purged_at IS NOT NULL`, [m.id])).toBe(1);
    expect(await overdueUnmatchPurges(pool, { defaultDays: 7, limit: TIMER_SWEEP_LIMIT })).not.toContain(m.id);
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('warns once a day about a purge that has waited for evidence more than three days', async () => {
    const m = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
    await message(m.id, m.lo);
    await chatReport(m.id, m.lo, m.hi, 10 * 60_000);
    const lines: { level: number; msg: string; matchId?: string }[] = [];
    const log = pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as { level: number; msg: string }) }) as Logger;
    const watched: JobContext = { ...context, log };
    const warnings = () => lines.filter((l) => l.level === 40 && l.matchId === m.id).length;
    const t0 = Date.now();

    // The first wait starts the clock, without a warning.
    const job = fakeJob<{ matchId: string; evidenceWaitSince?: number; evidenceWarnedAt?: number }>('unmatch-purge', { matchId: m.id });
    await expect(unmatchPurgeJob(job, watched, () => t0)).rejects.toBeInstanceOf(DelayedError);
    expect(job.data).toEqual({ matchId: m.id, evidenceWaitSince: t0 });
    expect(warnings()).toBe(0);
    // Past three days: one warning, then none within the day, then the next day's.
    const late = t0 + UNMATCH_EVIDENCE_WARN_MS + HOUR_MS;
    await expect(unmatchPurgeJob(job, watched, () => late)).rejects.toBeInstanceOf(DelayedError);
    expect(warnings()).toBe(1);
    expect(job.data).toEqual({ matchId: m.id, evidenceWaitSince: t0, evidenceWarnedAt: late });
    await expect(unmatchPurgeJob(job, watched, () => late + HOUR_MS)).rejects.toBeInstanceOf(DelayedError);
    expect(warnings()).toBe(1);
    await expect(unmatchPurgeJob(job, watched, () => late + DAY_MS)).rejects.toBeInstanceOf(DelayedError);
    expect(warnings()).toBe(2);
    expect(job.delayedUntil).toBe(late + DAY_MS + UNMATCH_EVIDENCE_RECHECK_MS);
    expect(await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [m.id])).toBe(1);
  });

  it('sets evidence_at only once a filing’s snapshot and its files are copied', async () => {
    const storage = new FlakyStorage();
    const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    const withMedia: JobContext = { ...context, services: { ...context.services, media } };
    const m = await match();
    const voice = ids.nextId();
    await redis.del(keys.jobLease('maint-timer-sweep'));
    await message(m.id, m.hi, { id: idAgo(3 * HOUR_MS), kind: 3, ref: voice, body: null });
    await storage.putObject('uploads', `m/${m.id}/${voice}`, new Uint8Array([1, 2, 3]), { contentType: 'audio/mp4' });
    const r = await chatReport(m.id, m.lo, m.hi, 2 * HOUR_MS);
    const data = { reportId: r.reportId, filingId: r.filingId, reporterId: m.lo, targetId: m.hi, conversationId: m.id, messageIds: [], queuedAtMs: r.atMs };

    // The snapshot is taken but its recording cannot be copied: not complete, and the job fails for its retry.
    storage.failing = true;
    await expect(reportEvidenceJob(fakeJob('report-evidence', data), withMedia)).rejects.toThrow('storage unavailable');
    const snapshot = async () =>
      (await db.admin.query<{ chat: Record<string, unknown>[] }>(`SELECT evidence -> 'chat' AS chat FROM reports WHERE id = $1`, [r.reportId])).rows[0]!.chat;
    expect(await snapshot()).toHaveLength(1);
    expect(await snapshot()).toEqual([expect.not.objectContaining({ filesAtMs: expect.anything() as unknown })]);
    expect(await evidenceAt(r.reportId)).toBe(false);
    // Its job gave up: the sweep neither takes the snapshot for complete nor sets evidence_at; it runs the job again.
    expect(await sweepNow()).toMatchObject({ failedReads: 0 });
    expect(await evidenceAt(r.reportId)).toBe(false);
    const again = await queue('safety').getJob(chatJobIds.reportEvidence(r.filingId));
    expect(again?.data).toMatchObject({ reportId: r.reportId, filingId: r.filingId });
    storage.failing = false;
    expect(await reportEvidenceJob(fakeJob('report-evidence', again!.data), withMedia)).toMatchObject({ outcome: 'copied', messages: 0, recordings: 1 });
    expect(storage.objects.has(`uploads/${evidenceMediaKey(r.reportId, voice)}`)).toBe(true);
    expect(await snapshot()).toEqual([expect.objectContaining({ filesAtMs: expect.any(Number) as number })]);
    expect(await evidenceAt(r.reportId)).toBe(true);

    // A report with two chat filings: the first one's job leaves evidence_at to the second's.
    const two = await match();
    const both = await report(two.id, two.lo, two.hi, [{ agoMs: 3 * HOUR_MS }, { agoMs: 2 * HOUR_MS }]);
    const jobOf = (f: { filingId: string; atMs: number }) => ({
      reportId: both.reportId,
      filingId: f.filingId,
      reporterId: two.lo,
      targetId: two.hi,
      conversationId: two.id,
      messageIds: [],
      queuedAtMs: f.atMs,
    });
    await reportEvidenceJob(fakeJob('report-evidence', jobOf(both.filings[0]!)), withMedia);
    expect(await evidenceAt(both.reportId)).toBe(false);
    await reportEvidenceJob(fakeJob('report-evidence', jobOf(both.filings[1]!)), withMedia);
    expect(await evidenceAt(both.reportId)).toBe(true);
  });

  it('reads each sweep through its index', async () => {
    await db.admin.query('ANALYZE matches; ANALYZE messages; ANALYZE reports');
    const { rows } = await db.admin.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'messages_unsend_id_idx'::regclass`,
    );
    const unsendIndexes = rows.map((r) => r.name);
    expect(unsendIndexes.length).toBeGreaterThan(0);
    const client = await db.admin.connect();
    try {
      await client.query('SET enable_seqscan = off');
      const planOf = async (run: (q: Queryable) => Promise<unknown>): Promise<PlanNode[]> => {
        let plan: PlanNode | null = null;
        const explaining = {
          async query(config: { text: string; values?: unknown[] }) {
            const res = await client.query({ text: `EXPLAIN (FORMAT JSON) ${config.text}`, values: config.values ?? [] });
            plan = (res.rows[0] as { 'QUERY PLAN': { Plan: PlanNode }[] })['QUERY PLAN'][0]!.Plan;
            return { ...res, rows: [], rowCount: 0 };
          },
        } as unknown as Queryable;
        // A query that wants a row (one()) refuses the empty answer: the plan is what is read.
        await run(explaining).catch((error: unknown) => {
          if (plan === null) throw error;
        });
        return nodesOf(plan!);
      };
      const seqScans = (nodes: PlanNode[]) => nodes.filter((n) => n['Node Type'] === 'Seq Scan').map((n) => n['Relation Name']);

      const unmatch = await planOf((q) => overdueUnmatchPurges(q, { defaultDays: 7, limit: TIMER_SWEEP_LIMIT }));
      expect(seqScans(unmatch)).toEqual([]);
      expect(unmatch.filter((n) => n['Relation Name'] === 'matches').map((n) => n['Index Name'])).toEqual(['matches_ended_idx']);

      const unsendReads = [
        (q: Queryable) => overdueUnsendClears(q, { defaultHours: 24, lookbackDays: TIMER_SWEEP_LOOKBACK_DAYS, limit: TIMER_SWEEP_LIMIT }),
        // A step of the deep pass, from the start and from a place.
        (q: Queryable) => unsendClearsStep(q, { defaultHours: 24, after: null, limit: 5_000 }),
        (q: Queryable) => unsendClearsStep(q, { defaultHours: 24, after: idAgo(20 * DAY_MS), limit: 5_000 }),
      ];
      for (const read of unsendReads) {
        const unsend = await planOf(read);
        expect(seqScans(unsend)).toEqual([]);
        expect(unsend.some((n) => n['Index Name'] !== undefined && unsendIndexes.includes(n['Index Name']))).toBe(true);
      }

      // Most open reports have their evidence, as in life: over a handful of rows every partial index of the open ones costs the same.
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO reports (id, target_id, reporter_id, context, reason, evidence_at)
         SELECT (SELECT max(id) FROM reports) + row_number() OVER (), t.id, r.id, 1, 2, now()
           FROM users t JOIN users r ON r.id <> t.id LIMIT 400 ON CONFLICT DO NOTHING`,
      );
      await client.query('ANALYZE reports');
      const evidence = await planOf((q) => overdueReportEvidence(q, { ageMs: HOUR_MS, limit: TIMER_SWEEP_LIMIT }));
      expect(seqScans(evidence)).toEqual([]);
      // The repair's update finds the waiting reports by their index; the due read walks the open reports (a partial index).
      const reportScans = evidence.filter((n) => n['Relation Name'] === 'reports' && n['Node Type'] !== 'ModifyTable').map((n) => n['Index Name']);
      expect(reportScans).toHaveLength(2);
      expect(reportScans).toContain('reports_evidence_wait_idx');
      const openOnes = ['reports_one_open_per_pair', 'reports_queue_idx', 'reports_open_target_idx'];
      expect(reportScans.some((name) => name !== undefined && openOnes.includes(name))).toBe(true);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.query('RESET enable_seqscan').catch(() => undefined);
      client.release();
    }
  });
  it('walks the deep unsend pass in steps across runs from its saved place, and starts one whenever none completed in 30 days', async () => {
    const u = await match();
    const targets: string[] = [];
    for (let day = 14; day >= 10; day -= 1) {
      const target = await message(u.id, u.lo, { id: idAgo(day * DAY_MS + 60_000) });
      await message(u.id, u.lo, { id: idAgo(day * DAY_MS), kind: 8, ref: target });
      targets.push(target);
    }
    const queued = async () => (await Promise.all(targets.map((t) => queue('chat').getJob(chatJobIds.unsendClear(u.id, t))))).filter(Boolean).length;
    // A deep pass completed 29 days ago: none is due, the old unsends wait.
    await deepDoneAgo(UNSEND_DEEP_EVERY_MS - DAY_MS);
    expect(await sweepNow()).toMatchObject({ unsendDeep: false, failedReads: 0 });
    expect(await queued()).toBe(0);
    // 31 days ago (whatever the day of the month): a pass starts; two unsends a step, one step a run.
    await deepDoneAgo(UNSEND_DEEP_EVERY_MS + DAY_MS);
    const places: string[] = [];
    let runs = 0;
    for (; runs < 20; runs += 1) {
      const run = await sweepNow(new Date(), context, { deepStep: 2, deepBudgetMs: 0 });
      expect(run).toMatchObject({ unsendDeep: true, failedReads: 0 });
      const record = await redis.hgetall(keys.retentionUnsendDeep());
      if (Number(record['doneAt']) > Date.now() - HOUR_MS) {
        expect(record['after']).toBeUndefined();
        break;
      }
      // Not complete: the place is saved, after the last one, and the completion is not recorded yet.
      expect(record['after']).toMatch(/^[1-9][0-9]*$/);
      if (places.length > 0) expect(BigInt(record['after']!) > BigInt(places.at(-1)!)).toBe(true);
      places.push(record['after']!);
      if (runs === 0) expect(await queued()).toBeLessThan(targets.length);
    }
    expect(places.length).toBeGreaterThanOrEqual(2);
    expect(runs).toBe(places.length);
    expect(await queued()).toBe(targets.length);
    // Completed now: the next run reads no deep pass.
    expect(await sweepNow()).toMatchObject({ unsendDeep: false });
    // Never completed (the record lost): a pass starts at once.
    await deepDoneAgo(null);
    expect(await sweepNow()).toMatchObject({ unsendDeep: true });
    expect(Number(await redis.hget(keys.retentionUnsendDeep(), 'doneAt'))).toBeGreaterThan(Date.now() - HOUR_MS);
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('sweeps the other timers when one read fails, gives its lease back and fails the run at the end', async () => {
    const ended = await match({ state: 2, endedAgoMs: 7 * DAY_MS + 30 * 60_000 });
    await message(ended.id, ended.lo);
    const u = await match();
    const target = await message(u.id, u.hi, { id: idAgo(30 * HOUR_MS + 60_000) });
    await message(u.id, u.hi, { id: idAgo(30 * HOUR_MS), kind: 8, ref: target });
    const r = await match();
    const due = await chatReport(r.id, r.lo, r.hi, 2 * HOUR_MS);
    const failing = new Proxy(pool, {
      get(target, prop) {
        if (prop === 'query') {
          return async (config: { text: string; values?: unknown[] }) => {
            if (typeof config === 'object' && config.text.includes('ORDER BY m.ended_at DESC')) throw new Error('read failed');
            return (target.query as (c: unknown) => Promise<unknown>)(config);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const broken: JobContext = { ...context, services: { ...context.services, pg: failing } };
    await deepDoneAgo(DAY_MS);
    await expect(sweepNow(new Date(), broken)).rejects.toThrow(/^timer sweep: 1 reads failed, 0 of [0-9]+ jobs not queued again$/);
    expect((await queue('chat').getJob(chatJobIds.unsendClear(u.id, target)))?.data).toEqual({ matchId: u.id, targetId: target, senderId: u.hi });
    expect((await queue('safety').getJob(chatJobIds.reportEvidence(due.filingId)))?.data).toMatchObject({ reportId: due.reportId });
    expect(await queue('account').getJob(jobId('unmatch-purge', ended.id))).toBeUndefined();
    // The queue's retry takes the lease again, and finds the purge.
    expect(await redis.get(keys.jobLease('maint-timer-sweep'))).toBeNull();
    expect(await sweepNow()).toMatchObject({ failedReads: 0 });
    expect(await queue('account').getJob(jobId('unmatch-purge', ended.id))).toBeDefined();
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });

  it('leaves a conversation a hold keeps out of the unmatch read, and reads the newest first', async () => {
    const userHeld = await match({ state: 2, endedAgoMs: 7 * DAY_MS + 60_000 });
    const next = await match({ state: 3, endedAgoMs: 7 * DAY_MS + 2 * 60_000 });
    const matchHeld = await match({ state: 2, endedAgoMs: 7 * DAY_MS + 3 * 60_000 });
    const after = await match({ state: 2, endedAgoMs: 7 * DAY_MS + 4 * 60_000 });
    const holds = [ids.nextId(), ids.nextId()];
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [holds[0], userHeld.hi]);
    await db.admin.query(`INSERT INTO legal_holds (id, match_id, kind) VALUES ($1, $2, 1)`, [holds[1], matchHeld.id]);
    try {
      expect(await overdueUnmatchPurges(pool, { defaultDays: 7, limit: 2 })).toEqual([next.id, after.id]);
      const all = await overdueUnmatchPurges(pool, { defaultDays: 7, limit: TIMER_SWEEP_LIMIT });
      expect(all).not.toContain(userHeld.id);
      expect(all).not.toContain(matchHeld.id);
      // The purge keeps them for the same reason.
      expect(await purgeUnmatched(pool, userHeld.id)).toBe('held');
      expect(await purgeUnmatched(pool, matchHeld.id)).toBe('held');
    } finally {
      await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = ANY ($1::bigint[])`, [holds]);
    }
    expect((await overdueUnmatchPurges(pool, { defaultDays: 7, limit: 1 }))[0]).toBe(userHeld.id);
  });

  it('keeps a conversation only for an open report with a reporter whose evidence is not copied; a closed one, or one without a reporter, never', async () => {
    const outcomes: Record<string, string> = {};
    const cases: [string, { status?: number; noReporter?: boolean }][] = [
      ['open', {}],
      ['in review', { status: 2 }],
      ['actioned', { status: 3 }],
      ['dismissed', { status: 4 }],
      ['duplicate', { status: 5 }],
      ['no reporter', { noReporter: true }],
    ];
    for (const [name, variant] of cases) {
      const m = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
      await message(m.id, m.lo, { id: idAgo(3 * HOUR_MS) });
      const filed = await report(m.id, variant.noReporter === true ? null : m.lo, m.hi, [{ agoMs: 2 * HOUR_MS }], variant.status === undefined ? {} : { status: variant.status });
      expect(await evidenceAt(filed.reportId)).toBe(false);
      outcomes[name] = await purgeUnmatched(pool, m.id);
      const left = await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [m.id]);
      expect(left, name).toBe(outcomes[name] === 'purged' ? 0 : 1);
    }
    expect(outcomes).toEqual({
      open: 'evidence',
      'in review': 'evidence',
      actioned: 'purged',
      dismissed: 'purged',
      duplicate: 'purged',
      'no reporter': 'purged',
    });
  });

  it('deletes a purged conversation’s files a day after its delete failed for good, unless a hold names it or a member', async () => {
    const storage = new FlakyStorage();
    const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    const withMedia: JobContext = { ...context, services: { ...context.services, media } };
    const record = keys.retentionPurgeMedia();
    /** An ended conversation with a voice message and its file; returns the file's stored name. */
    async function voiceConversation(): Promise<{ m: { id: string; lo: string; hi: string }; file: string }> {
      const m = await match({ state: 2, endedAgoMs: 8 * DAY_MS });
      const ref = ids.nextId();
      await message(m.id, m.lo, { kind: 3, ref, body: null });
      await storage.putObject('uploads', `m/${m.id}/${ref}`, new Uint8Array([1, 2, 3]), { contentType: 'audio/mp4' });
      return { m, file: `uploads/m/${m.id}/${ref}` };
    }
    /** Its purge deletes the rows, then the file delete fails (its last attempt). */
    async function purgedWithoutFiles(): Promise<{ m: { id: string; lo: string; hi: string }; file: string }> {
      const c = await voiceConversation();
      storage.failingDeletes = true;
      try {
        await expect(unmatchPurgeJob(fakeJob('unmatch-purge', { matchId: c.m.id }), withMedia)).rejects.toThrow('storage unavailable');
      } finally {
        storage.failingDeletes = false;
      }
      expect(await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [c.m.id])).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM matches WHERE id = $1 AND purged_at IS NOT NULL`, [c.m.id])).toBe(1);
      expect(storage.objects.has(c.file)).toBe(true);
      expect(await redis.zscore(record, c.m.id)).not.toBeNull();
      return c;
    }

    // A purge whose files go at once leaves no record.
    const quick = await voiceConversation();
    expect(await unmatchPurgeJob(fakeJob('unmatch-purge', { matchId: quick.m.id }), withMedia)).toEqual({ outcome: 'purged', objects: 1 });
    expect(storage.objects.has(quick.file)).toBe(false);
    expect(await redis.zscore(record, quick.m.id)).toBeNull();

    const gone = await purgedWithoutFiles();
    const held = await purgedWithoutFiles();
    const hold = ids.nextId();
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [hold, held.m.lo]);
    // Recorded, but not purged (its purge is still owed): forgotten, its rows and file left to its purge.
    const pending = await voiceConversation();
    await deepDoneAgo(DAY_MS);

    // Within the day the records are its jobs'.
    await redis.zadd(record, Date.now() - 2 * DAY_MS, pending.m.id);
    expect(await sweepNow(new Date(), withMedia)).toMatchObject({ purgedMedia: 0, failedReads: 0 });
    expect(storage.objects.has(gone.file)).toBe(true);
    expect(await redis.zscore(record, pending.m.id)).toBeNull();
    expect(storage.objects.has(pending.file)).toBe(true);
    expect(await count(`SELECT count(*)::int AS n FROM messages WHERE match_id = $1`, [pending.m.id])).toBe(1);

    // A day later: the purged conversation's files go and its record with them; the held one keeps both.
    const old = Date.now() - PURGE_MEDIA_SETTLE_MS - HOUR_MS;
    await redis.zadd(record, old, gone.m.id, old, held.m.id);
    expect(await sweepNow(new Date(), withMedia)).toMatchObject({ purgedMedia: 1, failedReads: 0 });
    expect(storage.objects.has(gone.file)).toBe(false);
    expect(await redis.zscore(record, gone.m.id)).toBeNull();
    expect(storage.objects.has(held.file)).toBe(true);
    // Looked at again a day later.
    expect(Number(await redis.zscore(record, held.m.id))).toBeGreaterThan(old);

    // Released: the next look deletes them.
    await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE id = $1`, [hold]);
    await redis.zadd(record, old, held.m.id);
    expect(await sweepNow(new Date(), withMedia)).toMatchObject({ purgedMedia: 1, failedReads: 0 });
    expect(storage.objects.has(held.file)).toBe(false);
    expect(await redis.zscore(record, held.m.id)).toBeNull();

    // A store failure keeps the record for the next daily run (not a retry minutes later) and fails the run.
    const again = await purgedWithoutFiles();
    await redis.zadd(record, old, again.m.id);
    storage.failingDeletes = true;
    try {
      await expect(sweepNow(new Date(), withMedia)).rejects.toThrow('purged files not settled');
    } finally {
      storage.failingDeletes = false;
    }
    const kept = Number(await redis.zscore(record, again.m.id));
    expect(kept).toBeGreaterThan(old);
    expect(await sweepNow(new Date(), withMedia)).toMatchObject({ purgedMedia: 0 });
    expect(storage.objects.has(again.file)).toBe(true);
    // The next day's run, even one that starts half an hour early, deletes them.
    const failedAt = kept + HOUR_MS;
    expect(await sweepNow(new Date(failedAt + PURGE_MEDIA_SETTLE_MS - 30 * 60_000), withMedia)).toMatchObject({ purgedMedia: 1 });
    expect(storage.objects.has(again.file)).toBe(false);

    // One conversation whose files the store keeps refusing never holds the others back: it goes behind them.
    const stuck = await purgedWithoutFiles();
    const next = await purgedWithoutFiles();
    await redis.zadd(record, old - HOUR_MS, stuck.m.id, old, next.m.id);
    storage.failingPrefix = `m/${stuck.m.id}/`;
    try {
      await expect(sweepNow(new Date(), withMedia)).rejects.toThrow('purged files not settled');
    } finally {
      storage.failingPrefix = null;
    }
    expect(storage.objects.has(next.file)).toBe(false);
    expect(await redis.zscore(record, next.m.id)).toBeNull();
    expect(storage.objects.has(stuck.file)).toBe(true);
    expect(Number(await redis.zscore(record, stuck.m.id))).toBeGreaterThan(old);
    await redis.del(keys.jobLease('maint-timer-sweep'));
  });
});
