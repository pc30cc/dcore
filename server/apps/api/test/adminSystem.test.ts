import { ALERT_PLAY_ACK_LATE_MS } from '@app/db';
import {
  ALERT_PARTITION_XID_AGE_MARGIN,
  ALERT_STORE_ACK_LATE_MS,
  ALERT_TESTS_PER_HOUR,
  BACKUP_LATE_MS,
  adminAlertMutedSchema,
  adminAlertTestResultSchema,
  adminDeadLetterPageSchema,
  adminJobGroupResultSchema,
  adminSystemAlertsSchema,
  adminSystemBackupsSchema,
  adminSystemHealthSchema,
  adminSystemNewsSchema,
  adminSystemPartitionsSchema,
  adminSystemQueuesSchema,
  adminSystemStreamsSchema,
  adminTaskRunResultSchema,
  backupOutcome,
  backupState,
  composeId,
  problemSchemaFor,
  PUBLIC_UID_PATTERN,
  RESTORE_DRILL_LATE_MS,
  restoreDrillOutcome,
  statsDay,
} from '@app/shared';
import { countEvents, manualRunId, queuePrefix, type Fetch } from '@app/shared/server';
import { Job, Queue } from 'bullmq';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, migratedDatabase, seedUser, setAppConfig, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, installAuditFailure, lastAudit, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';
import { deadLetter, failJobs, failedKey, waitUntil } from './systemSupport.js';

/**
 * The jobs and health page (`/v1/admin/system/*`): its reads cost Valkey and
 * at most one statement and name no person; its writes take the hourly
 * count, write their audit row, act after the commit, and write nothing when
 * they find nothing to do. Failed stream entries show no person, no
 * conversation and no public id (finding 8). The phones are counted by how a
 * push reaches them, never one by one. The backup runs pg-backup
 * records are read in one statement and carry no file name, URL, key or
 * host. The alerts card says whether a channel is set up (never its token
 * or URL); muting a kind and the test message are audited system writes.
 */

describe.skipIf(!hasInfrastructure)('admin: jobs and health', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  const queues: Queue[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    // A keep figure of its own: the backups card answers the API's.
    h = await startAdminHarness(db, { BACKUP_KEEP_DAYS: '21' });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await Promise.allSettled(queues.map((q) => q.close()));
    await h?.close();
    await db?.drop();
  });

  const get = (url: string, session: { accessToken: string } = owner) => admin(h, url, undefined, { token: session.accessToken });
  const post = (url: string, body: unknown, session: { accessToken: string } = owner) => admin(h, url, body, { token: session.accessToken });
  const queue = (name: string) => {
    const q = new Queue(name, { connection: h.redis, prefix: queuePrefix(h.prefix) });
    queues.push(q);
    return q;
  };
  const appId = (agoMs: number) => composeId({ ms: Date.now() - agoMs, generator: 7, sequence: 1 }).toString();
  const fieldError = (res: LightMyRequestResponse) => res.json<{ errors?: { pointer: string; code: string }[] }>().errors?.[0];

  it('reports the database, Valkey, the job pipeline beat and the live processes', async () => {
    const now = Date.now();
    await h.redis.set(h.app.keys.workerHeartbeat(), JSON.stringify({ at: new Date(now - 10_000).toISOString(), workerId: 'w-1' }));
    const report = (atMs: number, proc: Record<string, unknown>) => JSON.stringify({ atMs, hash: 'h', kinds: {}, proc });
    await h.redis.hset(h.app.keys.providersApplied(), {
      'worker:w-1': report(now - 5_000, { kind: 'worker', startedAtMs: now - 600_000, cfgVersion: 3, queues: ['photo', 'maint'], streams: ['like', 'match', 'msg'], maint: true }),
      'worker:w-gone': report(now - 120_000, { kind: 'worker', startedAtMs: now - 900_000, cfgVersion: 1, queues: [], streams: [], maint: false }),
      'api:other-host': report(now - 3_000, { kind: 'api', startedAtMs: now - 60_000, cfgVersion: 2, rolesVersion: 2, rolesFailing: true }),
    });
    await waitUntil(async () => (await h.redis.hexists(h.app.keys.providersApplied(), h.app.providers.processName)) === 1);
    const res = await get('/v1/admin/system/health');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(1);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = adminSystemHealthSchema.parse(res.json());
    expect(body.database.status).toBe('up');
    expect(body.valkey[0]).toMatchObject({ name: 'core', status: 'up', sharedWithCore: false });
    expect(body.valkey[0]!.usedBytes).toBeGreaterThan(0);
    expect(body.valkey[1]).toMatchObject({ name: 'cache', status: 'up', sharedWithCore: true });
    expect(body.heartbeat).toEqual({ at: new Date(now - 10_000).toISOString(), worker: 'w-1' });
    expect(body.workers.map((w) => w.name)).toEqual(['w-1']);
    expect(body.workers[0]).toMatchObject({ cfgVersion: 3, queues: ['photo', 'maint'], maint: true });
    const self = body.apis.find((a) => a.self)!;
    expect(self.name).toBe(h.app.providers.processName.slice('api:'.length));
    expect(self.cfgVersion).toBe(h.app.cfg.peek()?.version);
    expect(body.apis.find((a) => a.name === 'other-host')).toMatchObject({ self: false, rolesFailing: true, cfgVersion: 2 });
    expect(body.config.loaded).toBe(h.app.cfg.peek()?.version);
  });

  it('counts the phones by how a push reaches them, at most every ten minutes, and the pushes of the day by way', async () => {
    const phone = async (pushToken: string | null, news?: 'checks' | 'live', notificationsEnabled = true) => {
      const { token } = await seedUser(h);
      const body = { pushToken, notificationsEnabled, appVersion: '1.0.0', locale: 'en', ...(news ? { news } : {}) };
      expect((await call(h, '/v1/devices/current', { method: 'PUT', token, body })).statusCode).toBe(204);
    };
    await phone('system-news-google-only');
    await phone('system-news-both-ways', 'checks');
    await phone(null, 'checks');
    await phone(null, 'live');
    await phone(null);
    // Notifications are off there: nothing reaches it, and it is not counted.
    await phone(null, 'live', false);
    await countEvents(h.redis, h.app.keys, { push_ok: 7, news_checks: 3 });

    const first = await get('/v1/admin/system/news');
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(statements(first)).toBe(1);
    const body = adminSystemNewsSchema.parse(first.json());
    expect(body.settings).toEqual({ enabled: true, checkMinutes: 15, live: true });
    expect(body.phones).toMatchObject({ token: 2, checks: 2, live: 1, both: 1 });
    expect(body.pushes).toEqual({ day: statsDay(Date.now()), fcm: 7, checks: 3, live: 0 });

    // A phone more: the count stays as it was for ten minutes, and costs nothing; the pushes and the switch are as they are now.
    await phone(null, 'live');
    await countEvents(h.redis, h.app.keys, { news_live: 2 });
    await setAppConfig(h, 'news.settings', { enabled: true, check_minutes: 30, live: false });
    const again = await get('/v1/admin/system/news');
    expect(statements(again)).toBe(0);
    expect(adminSystemNewsSchema.parse(again.json())).toMatchObject({
      settings: { checkMinutes: 30, live: false },
      phones: body.phones!,
      pushes: { live: 2 },
    });
    expect(await h.redis.ttl(h.app.keys.newsWays())).toBeGreaterThan(500);
    await setAppConfig(h, 'news.settings', { enabled: true, check_minutes: 15, live: true });

    // PostgreSQL away: the rest of the card is still there.
    await h.redis.del(h.app.keys.newsWays());
    const query = h.app.pg.query;
    h.app.pg.query = () => Promise.reject(new Error('PostgreSQL is away'));
    try {
      const partial = await get('/v1/admin/system/news');
      expect(adminSystemNewsSchema.parse(partial.json())).toMatchObject({ phones: null, pushes: { fcm: 7, checks: 3, live: 2 } });
    } finally {
      h.app.pg.query = query;
    }
  });

  it('counts the queues, groups failed jobs by name and lists the scheduled tasks with their last runs', async () => {
    await failJobs(h, 'photo', 'process', ['process.101', 'process.102']);
    await failJobs(h, 'push', 'send', ['send.message.103']);
    await queue('maint').upsertJobScheduler('partitions', { pattern: '17 3 * * *', tz: 'UTC' }, { name: 'partitions', data: {} });
    const lastRun = { atMs: Date.now() - 3_600_000, ok: false, ms: 120, attempt: 2, attempts: 8, willRetry: true, error: 'PartitionsDeferredError', manual: false, summary: { leased: true } };
    await h.redis.hset(h.app.keys.opsRuns(), 'maint/partitions', JSON.stringify(lastRun));
    await h.redis.hset(h.app.keys.opsRunsOk(), 'maint/partitions', String(Date.now() - 86_400_000));
    const res = await get('/v1/admin/system/queues');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    const body = adminSystemQueuesSchema.parse(res.json());
    const photo = body.queues.find((q) => q.name === 'photo')!;
    expect(photo.counts.failed).toBe(2);
    expect(photo.failed.groups).toEqual([expect.objectContaining({ name: 'process', count: 2, retryable: true })]);
    expect(body.queues.find((q) => q.name === 'push')!.failed.groups).toEqual([expect.objectContaining({ name: 'send', count: 1, retryable: false })]);
    expect(body.queues.map((q) => q.name)).toContain('stats');
    const partitions = body.tasks.find((t) => t.queue === 'maint' && t.name === 'partitions')!;
    expect(partitions).toMatchObject({ pattern: '17 3 * * *', tz: 'UTC', runnable: true, last: { ok: false, willRetry: true, error: 'PartitionsDeferredError', attempt: 2, attempts: 8, durationMs: 120 } });
    expect(partitions.nextAt).not.toBeNull();
    expect(partitions.lastOkAt).not.toBeNull();
    // A task started by hand is listed even without its scheduler here.
    expect(body.tasks.find((t) => t.queue === 'stats' && t.name === 'rollup')).toMatchObject({ runnable: true, last: null, every: null });
    // No job id or failure message on the wire.
    expect(res.body).not.toMatch(/process\.10|send\.message|the test fails it/);
  });

  it('reads the write-behind streams: pending, lag, missing group, watermark', async () => {
    const like = `${h.prefix}wb:like`;
    await h.redis.xgroup('CREATE', like, 'pg', '0', 'MKSTREAM');
    await h.redis.xadd(like, '*', 'k', '1');
    await h.redis.xadd(like, '*', 'k', '1');
    await h.redis.xreadgroup('GROUP', 'pg', 'c1', 'COUNT', 1, 'STREAMS', like, '>');
    await h.redis.set(`${h.prefix}wb:like:wm`, appId(60_000));
    // msg: three entries written and acknowledged, still kept by the stream (as a trim leaves them).
    const msg = `${h.prefix}wb:msg`;
    await h.redis.xgroup('CREATE', msg, 'pg', '0', 'MKSTREAM');
    for (let i = 0; i < 3; i += 1) await h.redis.xadd(msg, '*', 'k', '1');
    const read = (await h.redis.xreadgroup('GROUP', 'pg', 'c1', 'COUNT', 10, 'STREAMS', msg, '>')) as [string, [string, string[]][]][];
    await h.redis.xack(msg, 'pg', ...read[0]![1].map(([id]) => id));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const res = await get('/v1/admin/system/streams');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    const streams = adminSystemStreamsSchema.parse(res.json()).streams;
    const likes = streams.find((s) => s.name === 'like')!;
    // What waits is the delivered-unacknowledged one plus the undelivered one.
    expect(likes).toMatchObject({ length: 2, waiting: 2, pending: 1, group: true, consumers: 1, undelivered: 1 });
    expect(likes.lagMs).toBeGreaterThan(0);
    expect(likes.watermarkLagMs).toBeGreaterThan(50_000);
    // Written entries the stream keeps are not waiting.
    expect(streams.find((s) => s.name === 'msg')).toMatchObject({ length: 3, waiting: 0, pending: 0, undelivered: 0, lagMs: 0 });
    expect(streams.find((s) => s.name === 'match')).toMatchObject({ group: false, waiting: null, lagMs: null, watermarkLagMs: null });
    await h.redis.del(msg);
  });

  it('never counts as waiting the undelivered entries a trim removed', async () => {
    // Ten written, six read and acknowledged, then a MAXLEN 2 trim: the group's lag stays 4, two remain to be read.
    const msg = `${h.prefix}wb:msg`;
    await h.redis.xgroup('CREATE', msg, 'pg', '0', 'MKSTREAM');
    for (let i = 0; i < 10; i += 1) await h.redis.xadd(msg, '*', 'k', '1');
    const read = (await h.redis.xreadgroup('GROUP', 'pg', 'c1', 'COUNT', 6, 'STREAMS', msg, '>')) as [string, [string, string[]][]][];
    await h.redis.xack(msg, 'pg', ...read[0]![1].map(([id]) => id));
    await h.redis.xtrim(msg, 'MAXLEN', 2);
    const streams = adminSystemStreamsSchema.parse((await get('/v1/admin/system/streams')).json()).streams;
    expect(streams.find((s) => s.name === 'msg')).toMatchObject({ length: 2, undelivered: 4, pending: 0, waiting: 2 });
    await h.redis.del(msg);
  });

  it('pages failed entries without any person, conversation or public id', async () => {
    const sender = await seedUser(h, { name: 'Dead Sender' });
    const other = await seedUser(h, { name: 'Dead Other' });
    const match = appId(30_000);
    for (let i = 0; i < 3; i += 1) {
      await deadLetter(h, 'msg', { id: `${Date.now() - 1_000}-${i}`, reason: i === 0 ? 'malformed' : 'rejected', fields: { id: appId(1_000 + i), m: match, s: sender.id, k: '1', b: '[redacted]' } });
    }
    await deadLetter(h, 'like', { id: `${Date.now() - 2_000}-0`, fields: { id: appId(2_000), a: sender.id, t: other.id, k: '2', c: '[redacted]' } });
    const first = await get('/v1/admin/system/streams/msg/dead-letters?limit=2');
    expect(first.statusCode, first.body).toBe(200);
    expect(statements(first)).toBe(0);
    const page = adminDeadLetterPageSchema.parse(first.json());
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    for (const item of page.items) expect(Object.keys(item).sort()).toEqual(['at', 'deliveries', 'entryAt', 'id', 'kind', 'reason', 'stream']);
    expect(page.items[0]).toMatchObject({ stream: 'msg', reason: 'rejected', deliveries: 1, kind: 'text' });
    const rest = adminDeadLetterPageSchema.parse((await get(`/v1/admin/system/streams/msg/dead-letters?limit=2&cursor=${page.nextCursor}`)).json());
    expect(rest.items).toHaveLength(1);
    expect(rest.items[0]).toMatchObject({ reason: 'malformed' });
    expect(rest.nextCursor).toBeNull();
    const likes = adminDeadLetterPageSchema.parse((await get('/v1/admin/system/streams/like/dead-letters')).json());
    expect(likes.items.find((i) => i.kind === 'superlike')).toBeDefined();
    for (const body of [first.body, likes.items.map((i) => JSON.stringify(i)).join()]) {
      for (const secret of [sender.id, other.id, sender.publicUid, other.publicUid, match, '[redacted]']) expect(body).not.toContain(secret);
      expect(body).not.toMatch(new RegExp(PUBLIC_UID_PATTERN.source.slice(1, -1)));
    }
    expect((await get('/v1/admin/system/streams/nope/dead-letters')).statusCode).toBe(400);
  });

  it('lists the partitions of the three parents from the catalog in one statement', async () => {
    const res = await get('/v1/admin/system/partitions');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const parents = adminSystemPartitionsSchema.parse(res.json()).parents;
    expect(parents.map((p) => p.parent)).toEqual(['audit_log', 'likes', 'messages']);
    for (const parent of parents) {
      expect(parent.current, parent.parent).toBe(true);
      expect(parent.ahead, parent.parent).toBe(parent.premake);
      expect(parent.nextDropAfter).not.toBeNull();
      expect(parent.partitions[0]!.from < parent.partitions.at(-1)!.from).toBe(true);
    }
    expect(parents.find((p) => p.parent === 'likes')).toMatchObject({ period: 'week', retention: { months: 0, days: 37 } });
  });

  describe('the backups', () => {
    const HOUR = 3_600_000;
    /** Rows as pg-backup writes them: (started, finished ago, outcome, size, offsite), newest last. */
    const runs = async (...rows: [finishedAgoMs: number, outcome: number, size: number | null, offsite: number][]) => {
      await db.sql.query('DELETE FROM backup_runs');
      for (const [ago, outcome, size, offsite] of rows) {
        await db.sql.query(
          `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days)
           VALUES (now() - make_interval(secs => $1::double precision / 1000) - interval '4 minutes',
                   now() - make_interval(secs => $1::double precision / 1000), $2, $3, $4, 14)`,
          [ago, outcome, size, offsite],
        );
      }
    };
    const finishedOf = async (outcome: number) =>
      new Date(Number((await db.sql.query<{ ms: string }>(`SELECT floor(extract(epoch FROM max(finished_at)) * 1000)::bigint::text AS ms FROM backup_runs WHERE outcome = $1`, [outcome])).rows[0]!.ms)).toISOString();
    const backups = async () => {
      const res = await get('/v1/admin/system/backups');
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(1);
      expect(res.headers['cache-control']).toBe('no-store');
      return { raw: res.json<Record<string, unknown>>(), body: adminSystemBackupsSchema.parse(res.json()) };
    };

    it('answers never with no run recorded, with the API\'s own keep figure; no drill, no kv-core copy run', async () => {
      await runs();
      await h.redis.del(h.app.keys.opsKvBackup());
      const { raw, body } = await backups();
      expect(body).toEqual({ keepDays: 21, state: 'never', runs: [], stores: [], drill: null, kvCopy: null });
      expect(raw).not.toHaveProperty('lastSuccessAt');
    });

    it('answers ok while the newest run is done and finished within 26 hours, its finish the last success', async () => {
      await runs([30 * HOUR, 2, 900, 2], [HOUR, 0, 5_000, 1]);
      const { raw, body } = await backups();
      expect(body.state).toBe('ok');
      expect(body.lastSuccessAt).toBe(await finishedOf(0));
      expect(body.runs).toEqual([
        { startedAt: expect.any(String) as string, finishedAt: await finishedOf(0), outcome: 'done', sizeBytes: 5_000, offsite: 'uploaded' },
        { startedAt: expect.any(String) as string, finishedAt: await finishedOf(2), outcome: 'upload_failed', sizeBytes: 900, offsite: 'not_uploaded' },
      ]);
      expect(Date.parse(body.runs[0]!.finishedAt) - Date.parse(body.runs[0]!.startedAt)).toBe(4 * 60_000);
      // Nothing else on the wire: no file name, URL, key or host.
      for (const run of raw['runs'] as Record<string, unknown>[]) expect(Object.keys(run).sort()).toEqual(['finishedAt', 'offsite', 'outcome', 'sizeBytes', 'startedAt']);
      expect(Object.keys(raw).sort()).toEqual(['drill', 'keepDays', 'kvCopy', 'lastSuccessAt', 'runs', 'state', 'stores']);
    });

    it('answers late once the newest run, done, finished more than 26 hours ago (the boundary itself is not late)', async () => {
      await runs([26 * HOUR - 30_000, 0, 5_000, 0]);
      expect((await backups()).body.state).toBe('ok');
      await runs([26 * HOUR + 30_000, 0, 5_000, 0]);
      const { body } = await backups();
      expect(body.state).toBe('late');
      expect(body.lastSuccessAt).toBe(await finishedOf(0));
      expect(body.runs[0]).toMatchObject({ outcome: 'done', offsite: 'none' });
      const finishedAtMs = Date.parse(body.lastSuccessAt!);
      expect(BACKUP_LATE_MS).toBe(26 * HOUR);
      expect(backupState({ outcome: 'done', finishedAtMs }, finishedAtMs + BACKUP_LATE_MS)).toBe('ok');
      expect(backupState({ outcome: 'done', finishedAtMs }, finishedAtMs + BACKUP_LATE_MS + 1)).toBe('late');
      expect(backupState({ outcome: 'prune_failed', finishedAtMs }, finishedAtMs)).toBe('failing');
      expect(backupState(undefined, finishedAtMs)).toBe('never');
    });

    it('answers failing when the newest run did not end done, keeping the last success; names every outcome and off-site state', async () => {
      await runs(
        [6 * 24 * HOUR, 0, 7_000, 1],
        [5 * 24 * HOUR, 5, 7_100, 1],
        [4 * 24 * HOUR, 4, 7_200, 1],
        [3 * 24 * HOUR, 3, 7_300, 2],
        [2 * 24 * HOUR, 2, 7_400, 2],
        [HOUR, 1, null, 0],
      );
      const { raw, body } = await backups();
      expect(body.state).toBe('failing');
      expect(body.lastSuccessAt).toBe(await finishedOf(0));
      expect(body.runs.map((r) => [r.outcome, r.offsite, r.sizeBytes ?? null])).toEqual([
        ['not_written', 'none', null],
        ['upload_failed', 'not_uploaded', 7_400],
        ['offsite_settings', 'not_uploaded', 7_300],
        ['offsite_kept', 'uploaded', 7_200],
        ['prune_failed', 'uploaded', 7_100],
        ['done', 'uploaded', 7_000],
      ]);
      // No file written: no size at all (not null).
      expect((raw['runs'] as Record<string, unknown>[])[0]).not.toHaveProperty('sizeBytes');
    });

    it('lists the stores marked for the backup copies (on or off) with their newest copy, size and state; nothing of their place or keys', async () => {
      const fileAt = (ms: number) => `app-${new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.dump.gpg`;
      const ids = [201, 202, 203, 204, 205];
      await db.sql.query(
        `INSERT INTO storage_members (id, kind, preset, status, ever_on, name, location, secrets, backups)
         SELECT n, 1, 1, CASE WHEN n = 204 THEN 3 WHEN n = 203 THEN 1 ELSE 2 END, true, 'Backups ' || n,
                jsonb_build_object('endpoint', 'https://s3.backup-host.example', 'privateBucket', 'p' || n, 'mediaBucket', 'm' || n), '\\x7b7d'::bytea, n <> 205
           FROM unnest($1::smallint[]) n`,
        [ids],
      );
      try {
        // A done run that ended 3 hours ago (begun 4 minutes before).
        await runs([3 * HOUR, 0, 5_000, 1]);
        const startedMs = Date.parse((await backups()).body.runs[0]!.startedAt);
        const stamp = Math.floor(startedMs / 1_000) * 1_000 + 1_000;
        // 201 holds that run's file; 202 only the day before's; 203 (off) none.
        await db.sql.query('INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES (201, $1, 4096), (201, $2, 4000), (202, $2, 4000)', [fileAt(stamp), fileAt(stamp - 86_400_000)]);
        await h.redis.hset(h.app.keys.storageBackupAttempt(202), 'at', String(Date.now() - 60_000), 'ok', '0', 'code', 'connection');
        const { raw, body } = await backups();
        // Marked and on or off, by id: not the one being emptied, not an unmarked one.
        expect(body.stores).toEqual([
          { memberId: 201, name: 'Backups 201', on: true, newestAt: new Date(stamp).toISOString(), sizeBytes: 4096, copies: 2, state: 'ok', code: null, triedAt: null },
          { memberId: 202, name: 'Backups 202', on: true, newestAt: new Date(stamp - 86_400_000).toISOString(), sizeBytes: 4000, copies: 1, state: 'failing', code: 'connection', triedAt: expect.any(String) as string },
          { memberId: 203, name: 'Backups 203', on: true, newestAt: null, sizeBytes: null, copies: 0, state: 'late', code: null, triedAt: null },
        ]);
        const wire = JSON.stringify(raw);
        for (const text of ['backup-host', 'dump.gpg', 'p201', 'endpoint', 'Bucket']) expect(wire).not.toContain(text);
        expect(raw).not.toHaveProperty('storesSummary');
        // Another role that reads the page: one line, how many stores and the worst state, no store named.
        await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (62, 'backupwatch', '{"en": "Backup watch"}') ON CONFLICT DO NOTHING`);
        await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (62, 'system.read') ON CONFLICT DO NOTHING`);
        await h.app.adminAuth.roles.reload();
        const watcher = await adminAs(h, 'backupwatch');
        const seen = await get('/v1/admin/system/backups', watcher);
        expect(seen.statusCode, seen.body).toBe(200);
        expect(statements(seen)).toBe(1);
        const theirs = adminSystemBackupsSchema.parse(seen.json());
        expect(theirs.stores).toBeUndefined();
        expect(theirs.storesSummary).toEqual({ count: 3, worst: 'failing' });
        expect(seen.body).not.toContain('Backups 20');
        expect(seen.body).not.toContain('memberId');
        // The copies of a store are counted whatever the run: one marked, none done yet: none.
        await runs();
        expect((await backups()).body.stores?.find((s) => s.memberId === 203)?.state).toBe('none');
        await h.redis.del(h.app.keys.storageBackupAttempt(202));
        expect(adminSystemBackupsSchema.parse((await get('/v1/admin/system/backups', watcher)).json()).storesSummary).toEqual({ count: 3, worst: 'none' });
        // None marked: a count of none and no state.
        await db.sql.query('UPDATE storage_members SET backups = false WHERE id = ANY($1::smallint[])', [ids]);
        expect(adminSystemBackupsSchema.parse((await get('/v1/admin/system/backups', watcher)).json()).storesSummary).toEqual({ count: 0, worst: null });
      } finally {
        await h.redis.del(h.app.keys.storageBackupAttempt(202));
        await db.sql.query('DELETE FROM storage_backup_copies WHERE member_id = ANY($1::smallint[])', [ids]);
        await db.sql.query('UPDATE storage_members SET status = 4, secrets = NULL, backups = false WHERE id = ANY($1::smallint[])', [ids]);
        await runs();
      }
    });

    it('the newest restore drill, in the same statement: when, outcome, the backup\'s time, its size and the restore\'s duration; late after 35 days, failing unless done', async () => {
      const DAY = 24 * HOUR;
      const drills = async (...rows: [finishedAgoMs: number, outcome: number, backupAgoMs: number | null, size: number | null, restoreMs: number | null][]) => {
        await db.sql.query('DELETE FROM restore_drills');
        for (const [ago, outcome, backupAgo, size, restoreMs] of rows) {
          await db.sql.query(
            `INSERT INTO restore_drills (started_at, finished_at, outcome, backup_at, size_bytes, restore_ms, restored_users, restored_matches, restored_purchases)
             VALUES (now() - make_interval(secs => $1::double precision / 1000) - interval '3 minutes', now() - make_interval(secs => $1::double precision / 1000), $2,
                     now() - make_interval(secs => $3::double precision / 1000), $4, $5, 10, 4, 2)`,
            [ago, outcome, backupAgo, size, restoreMs],
          );
        }
      };
      try {
        await runs([HOUR, 0, 5_000, 1]);
        await drills([40 * DAY, 2, 41 * DAY, 9_000, 1_000], [2 * DAY, restoreDrillOutcome.code('done'), 2 * DAY + 3 * HOUR, 9_500, 125_000]);
        const { raw, body } = await backups();
        expect(body.drill).toEqual({
          startedAt: expect.any(String) as string,
          finishedAt: expect.any(String) as string,
          outcome: 'done',
          state: 'ok',
          backupAt: expect.any(String) as string,
          sizeBytes: 9_500,
          restoreMs: 125_000,
        });
        // The backup restored was 3 hours old when the drill began (3 minutes before it finished).
        expect(Date.parse(body.drill!.startedAt) - Date.parse(body.drill!.backupAt!)).toBe(3 * HOUR - 3 * 60_000);
        expect(Date.parse(body.drill!.finishedAt) - Date.parse(body.drill!.startedAt)).toBe(3 * 60_000);
        // Nothing else on the wire: no counts, no file, path or host.
        expect(Object.keys(raw['drill'] as Record<string, unknown>).sort()).toEqual(['backupAt', 'finishedAt', 'outcome', 'restoreMs', 'sizeBytes', 'startedAt', 'state']);
        // Done, more than 35 days ago: late; the boundary itself is not.
        await drills([RESTORE_DRILL_LATE_MS - 60_000, 0, RESTORE_DRILL_LATE_MS, 9_000, 1_000]);
        expect((await backups()).body.drill?.state).toBe('ok');
        await drills([RESTORE_DRILL_LATE_MS + 60_000, 0, RESTORE_DRILL_LATE_MS + 2 * HOUR, 9_000, 1_000]);
        expect((await backups()).body.drill?.state).toBe('late');
        // The newest did not end done (by id, whatever its times): failing, with what it has.
        await drills([HOUR, 0, 2 * HOUR, 9_000, 1_000], [HOUR, restoreDrillOutcome.code('no_backup'), null, null, null]);
        const failing = await backups();
        expect(failing.body.drill).toEqual({ startedAt: expect.any(String) as string, finishedAt: expect.any(String) as string, outcome: 'no_backup', state: 'failing' });
        for (const name of ['restore_failed', 'checks_failed', 'no_room', 'interrupted', 'copy_left'] as const) {
          await drills([HOUR, restoreDrillOutcome.code(name), 2 * HOUR, 9_000, name === 'no_room' ? null : 500]);
          expect((await backups()).body.drill).toMatchObject({ outcome: name, state: 'failing' });
        }
      } finally {
        await db.sql.query('DELETE FROM restore_drills');
        await runs();
      }
    });

    it('the newest kv-core copy run from its hash (one HGETALL): when, outcome, size; late after 26 hours, failing unless done, not set up as such, left out when kv-core cannot be read', async () => {
      const key = h.app.keys.opsKvBackup();
      const at = Date.now() - HOUR;
      try {
        await h.redis.hset(key, { outcome: 'done', at: String(at), size: '73400320' });
        const { raw, body } = await backups();
        expect(body.kvCopy).toEqual({ at: new Date(at).toISOString(), outcome: 'done', state: 'ok', sizeBytes: 73_400_320 });
        expect(Object.keys(raw['kvCopy'] as Record<string, unknown>).sort()).toEqual(['at', 'outcome', 'sizeBytes', 'state']);
        await h.redis.hset(key, { at: String(Date.now() - BACKUP_LATE_MS - 60_000) });
        expect((await backups()).body.kvCopy?.state).toBe('late');
        await h.redis.del(key);
        await h.redis.hset(key, { outcome: 'upload_failed', at: String(at), size: '1000' });
        expect((await backups()).body.kvCopy).toMatchObject({ outcome: 'upload_failed', state: 'failing', sizeBytes: 1_000 });
        await h.redis.del(key);
        // Not set up: never late or failing, however old.
        await h.redis.hset(key, { outcome: 'not_set_up', at: String(Date.now() - 40 * BACKUP_LATE_MS) });
        expect((await backups()).body.kvCopy).toEqual({ at: expect.any(String) as string, outcome: 'not_set_up', state: 'not_set_up' });
        // A hash the script does not write reads as none.
        await h.redis.del(key);
        await h.redis.hset(key, { outcome: 'maybe', at: String(at) });
        expect((await backups()).body.kvCopy).toBeNull();
        // kv-core that cannot be read (here the key holds no hash): the field is left out, the rest answers.
        await h.redis.del(key);
        await h.redis.set(key, 'not a hash');
        const unread = await backups();
        expect(Object.keys(unread.raw)).not.toContain('kvCopy');
        expect(unread.body.kvCopy).toBeUndefined();
        expect(unread.body.state).toBeDefined();
      } finally {
        await h.redis.del(key);
      }
    });

    it('lists the newest 30 runs, newest first, and the last success even when it is older than those', async () => {
      await runs([40 * 24 * HOUR, 0, 8_000, 1], ...Array.from({ length: 34 }, (_, i) => [(34 - i) * 24 * HOUR, 2, 8_000 + i, 2] as [number, number, number, number]));
      const { body } = await backups();
      expect(body.runs).toHaveLength(30);
      expect(body.runs.map((r) => r.sizeBytes)).toEqual(Array.from({ length: 30 }, (_, i) => 8_033 - i));
      expect(body.state).toBe('failing');
      expect(body.lastSuccessAt).toBe(await finishedOf(0));
      await runs();
    });
  });

  it('deletes failed entries by id and up to an id, writing nothing when nothing matches', async () => {
    const dead = `${h.prefix}wb:match:dead`;
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await deadLetter(h, 'match', { id: `${Date.now()}-${i}`, fields: { m: appId(1), s: '1' } }));
    const byIds = await post('/v1/admin/system/dead-letters/delete', { stream: 'match', ids: [ids[0], ids[1], '1-1'] });
    expect(byIds.statusCode, byIds.body).toBe(200);
    expect(statements(byIds)).toBe(1);
    expect(byIds.json()).toEqual({ deleted: 2, sideEffects: 'done' });
    expect((await lastAudit(db, { action: 'system.dead_letters_delete' }))).toMatchObject({ target_type: 0, target_id: null, detail: { stream: 'match', ids: [ids[0], ids[1]] } });
    const audits = async () => (await db.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'system.dead_letters_delete'`)).rows[0]!.n;
    const before = await audits();
    expect((await post('/v1/admin/system/dead-letters/delete', { stream: 'match', ids: ['1-1'] })).json()).toEqual({ deleted: 0, sideEffects: 'done' });
    expect(await audits()).toBe(before);
    const upTo = await post('/v1/admin/system/dead-letters/delete', { stream: 'match', upTo: ids[2] });
    expect(upTo.json()).toEqual({ deleted: 1, sideEffects: 'done' });
    expect((await h.redis.xrange(dead, '-', '+')).map(([id]) => id)).toEqual([ids[3]]);
    // The row names how many entries the delete covers: the two left, less the one newer than upTo.
    expect((await lastAudit(db, { action: 'system.dead_letters_delete' }))!.detail).toEqual({ stream: 'match', upTo: ids[2], lengthBefore: 2, count: 1 });
    expect((await post('/v1/admin/system/dead-letters/delete', { stream: 'match', ids: [] })).statusCode).toBe(400);
  });

  it('counts what "up to" deleted even while new entries keep failing', async () => {
    const dead = `${h.prefix}wb:like:dead`;
    await h.redis.del(dead);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await deadLetter(h, 'like', { id: `${Date.now()}-${i}`, fields: { k: '1' } }));
    // Three more fail between the read before the transaction and the trim after it.
    const real = h.app.redis.xtrim.bind(h.app.redis);
    const spy = vi.spyOn(h.app.redis, 'xtrim').mockImplementation(async (...args: Parameters<typeof real>) => {
      for (let i = 0; i < 3; i += 1) await deadLetter(h, 'like', { id: `${Date.now()}-${10 + i}`, fields: { k: '1' } });
      return real(...args);
    });
    try {
      const res = await post('/v1/admin/system/dead-letters/delete', { stream: 'like', upTo: ids[3] });
      expect(res.json()).toEqual({ deleted: 4, sideEffects: 'done' });
    } finally {
      spy.mockRestore();
    }
    // The audit row counted at the read: four up to ids[3] of the five then.
    expect((await lastAudit(db, { action: 'system.dead_letters_delete' }))!.detail).toEqual({ stream: 'like', upTo: ids[3], lengthBefore: 5, count: 4 });
    expect(await h.redis.xlen(dead)).toBe(4);
    await h.redis.del(dead);
  });

  it('leaves the count of an "up to" delete open when more entries are newer than it reads', async () => {
    const dead = `${h.prefix}wb:like:dead`;
    await h.redis.del(dead);
    const oldest = await deadLetter(h, 'like', { id: `${Date.now()}-0`, fields: { k: '1' } });
    const pipeline = h.redis.pipeline();
    for (let i = 0; i < 1_001; i += 1) pipeline.xadd(dead, '*', 'reason', 'rejected', 'deliveries', '1', 'fields', '{}');
    await pipeline.exec();
    const res = await post('/v1/admin/system/dead-letters/delete', { stream: 'like', upTo: oldest });
    expect(res.json()).toEqual({ deleted: 1, sideEffects: 'done' });
    expect((await lastAudit(db, { action: 'system.dead_letters_delete' }))!.detail).toEqual({ stream: 'like', upTo: oldest, lengthBefore: 1_002, count: null });
    expect(await h.redis.xlen(dead)).toBe(1_001);
    await h.redis.del(dead);
  });

  it('deletes nothing "up to" an id when its audit row is refused, and deletes once it is written', async () => {
    // The guard's row for this route sends ids; the "up to" form reads before the transaction and trims after it.
    const dead = `${h.prefix}wb:like:dead`;
    await h.redis.del(dead);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await deadLetter(h, 'like', { id: `${Date.now()}-${i}`, fields: { k: '1' } }));
    const audits = async () => (await db.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'system.dead_letters_delete'`)).rows[0]!.n;
    const limitKey = h.app.keys.signInIpLimit('system_write', String(owner.account.id));
    const taken = async () => Number((await h.redis.get(limitKey)) ?? 0);
    await installAuditFailure(db);
    await refuseAudit(db, 'system.dead_letters_delete');
    const before = await audits();
    const spent = await taken();
    try {
      const refused = await post('/v1/admin/system/dead-letters/delete', { stream: 'like', upTo: ids[2] });
      expect(refused.statusCode, refused.body).toBe(500);
      expect(await h.redis.xlen(dead)).toBe(3);
      expect(await audits()).toBe(before);
      // The hour's count stays spent, as for any system write that fails after taking it.
      expect(await taken()).toBe(spent + 1);
    } finally {
      await refuseAudit(db);
    }
    const done = await post('/v1/admin/system/dead-letters/delete', { stream: 'like', upTo: ids[2] });
    expect(done.json()).toEqual({ deleted: 3, sideEffects: 'done' });
    expect(await audits()).toBe(before + 1);
    expect((await lastAudit(db, { action: 'system.dead_letters_delete' }))!.detail).toEqual({ stream: 'like', upTo: ids[2], lengthBefore: 3, count: 3 });
    expect(await h.redis.xlen(dead)).toBe(0);
  });

  it('retries failed jobs whose late run is harmless, with their attempts reset, and removes others', async () => {
    const retried = await post('/v1/admin/system/jobs/retry', { queue: 'photo', name: 'process' });
    expect(retried.statusCode, retried.body).toBe(200);
    expect(statements(retried)).toBe(1);
    expect(adminJobGroupResultSchema.parse(retried.json())).toMatchObject({ matched: 2, done: 2, more: false, sideEffects: 'done' });
    expect(await h.redis.zcard(failedKey(h, 'photo'))).toBe(0);
    const job = await Job.fromId(queue('photo'), 'process.101');
    expect(await job!.getState()).toBe('waiting');
    expect(job!.attemptsMade).toBe(0);
    expect((await lastAudit(db, { action: 'system.jobs_retry' }))).toMatchObject({ target_type: 0, detail: { queue: 'photo', name: 'process', count: 2, more: false } });

    const push = await post('/v1/admin/system/jobs/retry', { queue: 'push', name: 'send' });
    expect(push.statusCode).toBe(422);
    expect(fieldError(push)).toMatchObject({ pointer: '/name', code: 'not_retryable' });
    const removed = await post('/v1/admin/system/jobs/remove', { queue: 'push', name: 'send' });
    expect(adminJobGroupResultSchema.parse(removed.json())).toMatchObject({ matched: 1, done: 1 });
    expect(await h.redis.zcard(failedKey(h, 'push'))).toBe(0);
    const unknown = await post('/v1/admin/system/jobs/remove', { queue: 'nope', name: 'send' });
    expect(unknown.statusCode).toBe(422);
    expect(fieldError(unknown)).toMatchObject({ pointer: '/queue', code: 'unknown_job' });
    // Nothing failed of the name: nothing written.
    const none = await post('/v1/admin/system/jobs/remove', { queue: 'push', name: 'send' });
    expect(none.json()).toMatchObject({ matched: 0, done: 0 });
  });

  it('acts on no more failed jobs than it was asked for (the count the page showed)', async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `refill.${1000 + i}`);
    await failJobs(h, 'deck', 'refill', ids);
    const overview = adminSystemQueuesSchema.parse((await get('/v1/admin/system/queues')).json());
    const deck = overview.queues.find((q) => q.name === 'deck')!;
    // The page counts among the newest 200 only.
    expect(deck.failed).toMatchObject({ scanned: 200, more: true });
    expect(deck.failed.groups).toEqual([expect.objectContaining({ name: 'refill', count: 200 })]);
    const bounded = await post('/v1/admin/system/jobs/remove', { queue: 'deck', name: 'refill', max: 200 });
    expect(bounded.statusCode, bounded.body).toBe(200);
    expect(adminJobGroupResultSchema.parse(bounded.json())).toMatchObject({ matched: 200, done: 200, more: true });
    expect((await lastAudit(db, { action: 'system.jobs_remove' }))!.detail).toMatchObject({ queue: 'deck', name: 'refill', count: 200, more: true });
    expect(await h.redis.zcard(failedKey(h, 'deck'))).toBe(30);
    expect((await post('/v1/admin/system/jobs/remove', { queue: 'deck', name: 'refill', max: 501 })).statusCode).toBe(400);
    const rest = await post('/v1/admin/system/jobs/retry', { queue: 'deck', name: 'refill' });
    expect(adminJobGroupResultSchema.parse(rest.json())).toMatchObject({ matched: 30, done: 30, more: false });
  });

  it('answers sideEffects failed when retrying or removing breaks after the audit row, and reads again afterwards', async () => {
    await failJobs(h, 'iap', 'recheck', ['recheck.201', 'recheck.202']);
    const fromId = vi.spyOn(Job, 'fromId').mockRejectedValue(new Error('Connection is closed.'));
    try {
      const res = await post('/v1/admin/system/jobs/retry', { queue: 'iap', name: 'recheck' });
      expect(res.statusCode, res.body).toBe(200);
      expect(adminJobGroupResultSchema.parse(res.json())).toMatchObject({ matched: 2, done: 0, sideEffects: 'failed' });
    } finally {
      fromId.mockRestore();
    }
    const remove = vi.spyOn(Queue.prototype, 'remove').mockRejectedValue(new Error('Connection is closed.'));
    try {
      const res = await post('/v1/admin/system/jobs/remove', { queue: 'iap', name: 'recheck' });
      expect(adminJobGroupResultSchema.parse(res.json())).toMatchObject({ matched: 2, done: 0, sideEffects: 'failed' });
    } finally {
      remove.mockRestore();
    }
    // The queues were made again: the page reads, and the action works.
    expect((await get('/v1/admin/system/queues')).statusCode).toBe(200);
    expect(adminJobGroupResultSchema.parse((await post('/v1/admin/system/jobs/remove', { queue: 'iap', name: 'recheck' })).json())).toMatchObject({ matched: 2, done: 2, sideEffects: 'done' });
  });

  it('starts a maintenance task once a minute, and refuses the others', async () => {
    // Not in the last seconds of a minute: both clicks fall in the same one.
    const intoMinute = Date.now() % 60_000;
    if (intoMinute > 55_000) await new Promise((resolve) => setTimeout(resolve, 60_100 - intoMinute));
    const res = await post('/v1/admin/system/tasks/run', { queue: 'maint', name: 'partitions' });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const body = adminTaskRunResultSchema.parse(res.json());
    expect(body).toMatchObject({ queued: true, already: false, sideEffects: 'done' });
    expect(body.jobId).toMatch(/^partitions\.run\.[0-9]+$/);
    const audits = async () => (await db.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'system.task_run'`)).rows[0]!.n;
    const before = await audits();
    // A second click within the minute: the run is there already, nothing is written.
    const again = await post('/v1/admin/system/tasks/run', { queue: 'maint', name: 'partitions' });
    expect(statements(again)).toBe(0);
    expect(adminTaskRunResultSchema.parse(again.json())).toEqual({ queued: false, already: true, jobId: body.jobId, sideEffects: 'done' });
    expect(await audits()).toBe(before);
    const maint = queue('maint');
    const job = await Job.fromId(maint, body.jobId);
    expect(job?.name).toBe('partitions');
    expect(body.jobId === manualRunId('partitions', Date.now()) || body.jobId === manualRunId('partitions', Date.now() - 60_000)).toBe(true);
    expect((await lastAudit(db, { action: 'system.task_run' }))).toMatchObject({ target_type: 0, detail: { queue: 'maint', name: 'partitions', jobId: body.jobId } });
    const refused = await post('/v1/admin/system/tasks/run', { queue: 'maint', name: 'sessions-cleanup' });
    expect(refused.statusCode).toBe(422);
    expect(fieldError(refused)).toMatchObject({ pointer: '/name', code: 'not_runnable' });
    expect((await post('/v1/admin/system/tasks/run', { queue: 'stats', name: 'rollup' })).statusCode).toBe(200);
  });

  it('answers the alerts card without a channel set up, reading nothing, and refuses its writes', async () => {
    const res = await get('/v1/admin/system/alerts');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(adminSystemAlertsSchema.parse(res.json())).toMatchObject({
      setUp: false,
      channels: [
        { name: 'telegram', setUp: false, lastSentAt: null, lastFailure: null },
        { name: 'webhook', setUp: false, lastSentAt: null, lastFailure: null },
      ],
      kinds: [],
    });
    expect(h.app.alerts.enabled).toBe(false);
    expect(await h.app.alerts.tick()).toEqual({ checked: false, kvDown: false, sent: [] });
    expect(await h.redis.exists(h.app.keys.alertLease(), h.app.keys.alertState())).toBe(0);
    for (const [url, body] of [
      ['/v1/admin/system/alerts/mute', { kind: 'backup', hours: 1 }],
      ['/v1/admin/system/alerts/test', {}],
    ] as const) {
      const refused = await post(url, body);
      expect(refused.statusCode, url).toBe(409);
      expect(problemSchemaFor('conflict').parse(refused.json())).toMatchObject({ reason: 'alerts_not_set_up' });
      expect(statements(refused)).toBe(0);
    }
  });

  it('keeps the page to system.read and its actions to system.write', async () => {
    const support = await adminAs(h, 'support');
    for (const url of ['/v1/admin/system/health', '/v1/admin/system/news', '/v1/admin/system/queues', '/v1/admin/system/streams', '/v1/admin/system/partitions', '/v1/admin/system/backups', '/v1/admin/system/alerts', '/v1/admin/system/streams/like/dead-letters']) {
      const res = await get(url, support);
      expect(res.statusCode, url).toBe(403);
      problemSchemaFor('forbidden').parse(res.json());
    }
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (61, 'watcher', '{"en": "Watcher"}')`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (61, 'system.read')`);
    await h.app.adminAuth.roles.reload();
    const watcher = await adminAs(h, 'watcher');
    expect((await get('/v1/admin/system/queues', watcher)).statusCode).toBe(200);
    expect((await get('/v1/admin/system/backups', watcher)).statusCode).toBe(200);
    expect((await get('/v1/admin/system/alerts', watcher)).statusCode).toBe(200);
    for (const [url, body] of [
      ['/v1/admin/system/tasks/run', { queue: 'maint', name: 'partitions' }],
      ['/v1/admin/system/jobs/remove', { queue: 'push', name: 'send' }],
      ['/v1/admin/system/dead-letters/delete', { stream: 'like', upTo: '1-0' }],
      ['/v1/admin/system/alerts/mute', { kind: 'backup', hours: 1 }],
      ['/v1/admin/system/alerts/test', {}],
    ] as const) {
      expect((await post(url, body, watcher)).statusCode, url).toBe(403);
    }
  });
});

describe.skipIf(!hasInfrastructure)('admin: jobs and health limits and outages', () => {
  let db: TestDatabase;
  let h: AdminHarness;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { adminSystem: { writesPerHour: 2 } });
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  it('limits system writes per admin and hour, and gives back a write that did nothing', async () => {
    const intoMinute = Date.now() % 60_000;
    if (intoMinute > 55_000) await new Promise((resolve) => setTimeout(resolve, 60_100 - intoMinute));
    const owner = await adminAs(h, 'superadmin');
    const run = (queue: string, name: string, token = owner.accessToken) => admin(h, '/v1/admin/system/tasks/run', { queue, name }, { token });
    const noop = () => admin(h, '/v1/admin/system/jobs/remove', { queue: 'photo', name: 'process' }, { token: owner.accessToken });
    expect((await noop()).statusCode).toBe(200);
    expect((await run('maint', 'lk-rebuild')).statusCode).toBe(200);
    // This minute's run again: nothing added, the count given back.
    expect((await run('maint', 'lk-rebuild')).json()).toMatchObject({ already: true });
    expect((await run('maint', 'partitions')).statusCode).toBe(200);
    const limited = await run('stats', 'rollup');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    const other = await adminAs(h, 'superadmin');
    expect((await run('stats', 'rollup', other.accessToken)).statusCode).toBe(200);
  });

  it('answers 503 when the queues cannot be read, and refuses the token in a full Valkey outage', async () => {
    const owner = await adminAs(h, 'superadmin');
    const spy = vi.spyOn(h.app.redis, 'zrevrange').mockRejectedValue(new Error('connection lost'));
    try {
      const res = await admin(h, '/v1/admin/system/queues', undefined, { token: owner.accessToken });
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('5');
    } finally {
      spy.mockRestore();
    }
    h.app.redis.disconnect();
    try {
      // The deny list cannot be read: admin tokens are refused before the route runs.
      const res = await admin(h, '/v1/admin/system/health', undefined, { token: owner.accessToken });
      expect(res.statusCode).not.toBe(200);
    } finally {
      await h.app.redis.connect().catch(() => undefined);
    }
  });
});

describe.skipIf(!hasInfrastructure)('admin: alerts', () => {
  const HOOK = 'https://hooks.example.test/p/zz-very-private-path';
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  const sent: Record<string, unknown>[] = [];
  let answer = 200;
  const fetch: Fetch = (_input, init) => {
    sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>);
    return Promise.resolve(new Response('{}', { status: answer }));
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, { ALERT_WEBHOOK_URL: HOOK, ALERT_LOCALE: 'en' }, { alerts: { fetch, everyMs: 0 } });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const get = (url: string, session: { accessToken: string } = owner) => admin(h, url, undefined, { token: session.accessToken });
  const post = (url: string, body: unknown, session: { accessToken: string } = owner) => admin(h, url, body, { token: session.accessToken });
  const card = async () => {
    const res = await get('/v1/admin/system/alerts');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    expect(res.body).not.toContain('hooks.example.test');
    return adminSystemAlertsSchema.parse(res.json());
  };

  it('shows the channel set up (never its URL) and every kind fine before a check', async () => {
    const body = await card();
    expect(body.setUp).toBe(true);
    expect(body.channels).toEqual([
      { name: 'telegram', setUp: false, lastSentAt: null, lastFailure: null },
      { name: 'webhook', setUp: true, lastSentAt: null, lastFailure: null },
    ]);
    expect(body.kinds.map((k) => k.kind)).toEqual([
      'worker_down',
      'kv_memory',
      'backup',
      'dead_letters',
      'stream_lag',
      'partitions',
      'jobs_failed',
      'kv_down',
      'reports_overdue',
      'photos_waiting',
      'restore_drill',
      'db_down',
      'write_behind_stuck',
      'store_ack',
      'partition_xid_age',
      'app_crash',
      'brake',
      'danger',
      'codes_not_sent',
      'disk',
      'api_down',
    ]);
    expect(body.kinds.every((k) => k.state === 'fine' && k.since === null && k.mutedUntil === null && k.lastSentAt === null)).toBe(true);
    // partition_xid_age's line comes from the server's setting: none before the first read; the photos' is the panel's setting.
    expect(body.kinds.find((k) => k.kind === 'partition_xid_age')!.line).toBeNull();
    expect(body.kinds.find((k) => k.kind === 'photos_waiting')!.line).toBe(120);
    expect(body.kinds.filter((k) => k.line !== undefined).map((k) => k.kind)).toEqual(['photos_waiting', 'partition_xid_age']);
  });

  it('checks under the lease from an API process, reads the backups and partitions out of any request, and posts the start', async () => {
    // No backup run recorded yet: nothing fires (the 26 hours count from now); the partitions the migrations made are ahead.
    expect(await h.app.alerts.tick()).toEqual({ checked: true, kvDown: false, sent: [] });
    expect(sent).toEqual([]);
    expect(await h.redis.hexists(h.app.keys.alertState(), 'backup:empty')).toBe(1);
    // A failed run: backup fires.
    await db.sql.query(
      `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days)
       VALUES (now() - interval '5 minutes', now() - interval '1 minute', $1, NULL, 0, 14)`,
      [backupOutcome.code('upload_failed')],
    );
    const tick = await h.app.alerts.tick();
    expect(tick).toMatchObject({ checked: true, kvDown: false });
    expect(tick.sent).toEqual([{ kind: 'backup', state: 'firing', delivered: true }]);
    expect(sent.at(-1)).toEqual({ kind: 'backup', state: 'firing', title: 'Backups are failing', detail: 'The newest database backup failed', at: expect.any(String) as string });
    expect(await h.redis.hexists(h.app.keys.alertState(), 'backup:empty')).toBe(0);
    expect(await h.redis.ttl(h.app.keys.alertLease())).toBeGreaterThan(60);
    const body = await card();
    const backup = body.kinds.find((k) => k.kind === 'backup')!;
    expect(backup.state).toBe('firing');
    expect(backup.since).not.toBeNull();
    expect(backup.lastSentAt).toBe(backup.since);
    expect(body.channels[1]!.lastSentAt).toBe(backup.since);
    // Again within the 6 hours: nothing new.
    expect((await h.app.alerts.tick()).sent).toEqual([]);
    // The newest restore drill ended with its checks failed: restore_drill fires, naming what failed.
    try {
      await db.sql.query(
        `INSERT INTO restore_drills (started_at, finished_at, outcome, backup_at, size_bytes, restore_ms)
         VALUES (now() - interval '20 minutes', now() - interval '2 minutes', $1, now() - interval '3 hours', 9000, 1000)`,
        [restoreDrillOutcome.code('checks_failed')],
      );
      expect((await h.app.alerts.tick()).sent).toEqual([{ kind: 'restore_drill', state: 'firing', delivered: true }]);
      expect(sent.at(-1)).toEqual({ kind: 'restore_drill', state: 'firing', title: 'The restore drill is failing', detail: 'The newest drill: the restored copy failed its checks', at: expect.any(String) as string });
      expect((await card()).kinds.find((k) => k.kind === 'restore_drill')!.state).toBe('firing');
    } finally {
      await db.sql.query('DELETE FROM restore_drills');
    }
  });

  it('reads the database on a pool of its own: every connection of the main pool held by requests is no db_down', async () => {
    const freezeMaxAge = Number((await db.sql.query<{ autovacuum_freeze_max_age: string }>('SHOW autovacuum_freeze_max_age')).rows[0]!.autovacuum_freeze_max_age);
    // Written again only by a read that answered.
    await h.redis.hdel(h.app.keys.alertState(), 'xid:line');
    const held = await Promise.all(Array.from({ length: h.app.config.database.poolMax }, () => h.app.pg.connect()));
    try {
      expect(h.app.pg.totalCount).toBe(h.app.config.database.poolMax);
      expect(h.app.pg.idleCount).toBe(0);
      const started = Date.now();
      const tick = await h.app.alerts.tick();
      expect(tick.checked).toBe(true);
      expect(tick.sent.map((s) => s.kind)).not.toContain('db_down');
      expect(Date.now() - started).toBeLessThan(10_000);
      expect((await h.redis.hget(h.app.keys.alertState(), 'db:fails')) ?? '0').toBe('0');
      expect(await h.redis.hget(h.app.keys.alertState(), 'xid:line')).toBe(String(freezeMaxAge + ALERT_PARTITION_XID_AGE_MARGIN));
      expect(h.app.pg.waitingCount).toBe(0);
    } finally {
      for (const client of held) client.release();
    }
    // The card shows the line the checker read: the server's setting plus 50 million.
    const xid = (await card()).kinds.find((k) => k.kind === 'partition_xid_age')!;
    expect(xid.line).toBe(freezeMaxAge + ALERT_PARTITION_XID_AGE_MARGIN);
  });

  it('counts a Play purchase unacknowledged after the same 48 hours store_ack names', () => {
    expect(ALERT_PLAY_ACK_LATE_MS).toBe(ALERT_STORE_ACK_LATE_MS);
  });

  it('reads the granted Play purchases still unacknowledged after 48 hours in the same statement: store_ack fires, and clears once none is left', async () => {
    const user = await db.sql.query<{ id: string }>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-01-01', 3, 2, 30, 'IR') RETURNING id::text AS id`);
    const userId = user.rows[0]!.id;
    try {
      await db.sql.query(
        `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, product_ref, store, kind, state, token_hash, token)
         SELECT id_next(), $1, now() - interval '49 hours', now() + interval '20 days', p.id, 1, 1, 2, sha256(convert_to('alert-ack-probe', 'UTF8')), 'alert-ack-probe'
           FROM store_products p WHERE p.store = 1 AND p.kind = 1 ORDER BY p.id LIMIT 1`,
        [userId],
      );
      const tick = await h.app.alerts.tick();
      expect(tick.checked).toBe(true);
      expect(tick.sent).toContainEqual({ kind: 'store_ack', state: 'firing', delivered: true });
      expect(sent.find((m) => m['kind'] === 'store_ack')).toEqual({
        kind: 'store_ack',
        state: 'firing',
        title: 'Play purchases are not being acknowledged',
        detail: 'Play purchases not acknowledged after 48 h: 1',
        at: expect.any(String) as string,
      });
      expect((await card()).kinds.find((k) => k.kind === 'store_ack')!.state).toBe('firing');
      // Acknowledged: it clears after 5 fine checks.
      await db.sql.query(`UPDATE store_purchases SET acknowledged_at = now() WHERE token = 'alert-ack-probe'`);
      const after: string[] = [];
      for (let i = 0; i < 5; i += 1) for (const s of (await h.app.alerts.tick()).sent) after.push(`${s.kind}:${s.state}`);
      expect(after).toContain('store_ack:cleared');
      expect((await card()).kinds.find((k) => k.kind === 'store_ack')!.state).toBe('fine');
    } finally {
      await db.sql.query(`DELETE FROM store_purchases WHERE token = 'alert-ack-probe'`);
      await db.sql.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });

  it('mutes a kind for 1, 6 or 24 hours, audited, and shows it on the card', async () => {
    const res = await post('/v1/admin/system/alerts/mute', { kind: 'backup', hours: 6 });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const body = adminAlertMutedSchema.parse(res.json());
    expect(body).toMatchObject({ kind: 'backup', sideEffects: 'done' });
    const until = Date.parse(body.mutedUntil);
    expect(Math.abs(until - (Date.now() + 6 * 3_600_000))).toBeLessThan(10_000);
    expect(await h.redis.pttl(h.app.keys.alertMute('backup'))).toBeGreaterThan(6 * 3_600_000 - 10_000);
    expect(await lastAudit(db, { action: 'system.alert_mute' })).toMatchObject({ target_type: 0, detail: { kind: 'backup', hours: 6, until: body.mutedUntil } });
    expect((await card()).kinds.find((k) => k.kind === 'backup')!.mutedUntil).toBe(body.mutedUntil);
    for (const bad of [{ kind: 'backup', hours: 2 }, { kind: 'nope', hours: 1 }, { kind: 'backup', hours: 1, extra: true }]) {
      const refused = await post('/v1/admin/system/alerts/mute', bad);
      expect(refused.statusCode, JSON.stringify(bad)).toBe(400);
      problemSchemaFor('validation_failed').parse(refused.json());
    }
  });

  it('sends a test message to every channel set up, audited, answering each channel\'s outcome; 5 an hour per admin', async () => {
    const tester = await adminAs(h, 'superadmin');
    const before = sent.length;
    const res = await post('/v1/admin/system/alerts/test', {}, tester);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(adminAlertTestResultSchema.parse(res.json())).toEqual({ channels: [{ name: 'webhook', ok: true, code: null }], sideEffects: 'done' });
    expect(sent.slice(before)).toEqual([{ kind: 'test', state: 'test', title: 'Test alert', detail: 'The alert channel works.', at: expect.any(String) as string }]);
    expect(await lastAudit(db, { action: 'system.alert_test' })).toMatchObject({ target_type: 0, detail: { channels: ['webhook'] } });

    // A channel that refuses it: an answer, kept for the card as a code.
    answer = 500;
    try {
      const refused = await post('/v1/admin/system/alerts/test', {}, tester);
      expect(adminAlertTestResultSchema.parse(refused.json())).toEqual({ channels: [{ name: 'webhook', ok: false, code: 'http_500' }], sideEffects: 'done' });
      expect((await card()).channels[1]!.lastFailure).toMatchObject({ code: 'http_500' });
    } finally {
      answer = 200;
    }
    for (let i = 2; i < ALERT_TESTS_PER_HOUR; i += 1) expect((await post('/v1/admin/system/alerts/test', {}, tester)).statusCode).toBe(200);
    const limited = await post('/v1/admin/system/alerts/test', {}, tester);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    // Another admin still can: the limit is each admin's own.
    expect((await post('/v1/admin/system/alerts/test', {})).statusCode).toBe(200);
    expect((await post('/v1/admin/system/alerts/test', { channel: 'webhook' })).statusCode).toBe(400);
  });

  it('answers 503 when Valkey cannot be read', async () => {
    const spy = vi.spyOn(h.app.alerts, 'status').mockRejectedValue(new Error('connection lost'));
    try {
      const res = await get('/v1/admin/system/alerts');
      expect(res.statusCode).toBe(503);
    } finally {
      spy.mockRestore();
    }
  });
});
