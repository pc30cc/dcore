import { inflateRawSync } from 'node:zlib';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { adminUserExportStartedSchema, adminUserExportStatusSchema, idFloor, idTime, userChannel, wireTime, type AdminUserExportStatus } from '@app/shared';
import {
  ADMIN_EXPORT_RECORD_SECONDS,
  EXPORT_LINK_MIN_SECONDS,
  EXPORT_PENDING_MAX_SECONDS,
  FakeObjectStorage,
  FakeRealtimePublisher,
  adminExportContentsKey,
  adminExportFailedValue,
  adminExportKeysOf,
  adminExportLimitKey,
  adminExportObjectKey,
  adminExportRequestValue,
  adminExportStoredValue,
  parseAdminExportRequest,
  type ExportData,
  type MediaStore,
} from '@app/shared/server';
import { exportJob, loadConfig as loadWorkerConfig, removeAdminExports, type JobContext } from '@app/worker';
import { DelayedError, type Job } from 'bullmq';
import type { LightMyRequestResponse } from 'fastify';
import { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_EXPORT_EVERY_MS, adminExportRepeatOf, adminExportShownOf, adminExportStateOf } from '../src/routes/adminUserExport.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, seedAdmin, signIn, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';
import { grantPastRules } from './systemSupport.js';

/**
 * A person's data exported by an admin: `POST /v1/admin/users/{id}/export`
 * (one statement, the audit row, and one more for the person's account
 * view when it is not cached; the same request with the same contents
 * within two minutes gets the same export, other contents get one of their
 * own; one a person an hour for each contents, 20 a day per admin, the count
 * given back whenever the export is not queued or the worker gives it up; a
 * deleted account refused) and `GET` (no statement for the state; a download
 * link signed for a minute on asking, one audit row each). The messages go
 * in only for an admin holding `users.chats` who has the person's chats open
 * (one more statement for such a role), the support requests only for
 * one holding `support.read`, the reports filed only for one holding
 * `reports.read`, and a link to an archive is signed only for a reader who
 * holds what it needs. The worker's job runs in this process on
 * the same database, Valkey and object store.
 */

const ADMIN_IP = '93.184.216.34';
const USER_TARGET = 1;
/** The contents of an export the admin role asks for (users.chats, support.read and reports.read), and of one a bare exporter asks for. */
const FULL = 'm1s1';
const BARE = 'm0s0r0';
/** What a role that reads chats costs each request: the look at whether this admin has the person's chats open. */
const DOOR = 1;

/** The names in an archive and its JSON entries, read back through its central directory. */
function zipEntries(archive: Uint8Array): Map<string, Buffer> {
  const zip = Buffer.from(archive);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const out = new Map<string, Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return out;
}

describe('the state an admin export reads as', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const idAt = (ms: number) => idFloor(ms).toString();
  const asked = idAt(now - 10 * 60_000);
  const request = (id: string, m = true) => adminExportRequestValue({ id, by: { id: 4, name: 'Admin Four' }, m, s: true });

  it('is none without a request, pending until stored, ready while the archive is kept, failed when given up', () => {
    expect(adminExportStateOf(null, null, now)).toEqual({ status: 'none' });
    expect(adminExportStateOf('not json', null, now)).toEqual({ status: 'none' });
    expect(adminExportStateOf(JSON.stringify({ id: asked }), null, now)).toEqual({ status: 'none' });
    const parsed = parseAdminExportRequest(request(asked))!;
    expect(adminExportStateOf(request(asked), null, now)).toEqual({ status: 'pending', request: parsed });
    expect(adminExportStateOf(request(asked), adminExportStoredValue(asked, now + 3_600_000), now)).toEqual({ status: 'ready', request: parsed, expiresAtMs: now + 3_600_000 });
    expect(adminExportStateOf(request(asked), adminExportStoredValue(asked, now + EXPORT_LINK_MIN_SECONDS * 1_000), now).status).toBe('ready');
    // About to be removed, or removed: none.
    expect(adminExportStateOf(request(asked), adminExportStoredValue(asked, now + EXPORT_LINK_MIN_SECONDS * 1_000 - 1), now)).toEqual({ status: 'none' });
    expect(adminExportStateOf(request(asked), adminExportFailedValue(asked), now)).toEqual({ status: 'failed', request: parsed });
  });

  it('counts only the record of the requested export, and reads one never stored as failed', () => {
    const older = idAt(now - 2 * 3_600_000);
    expect(adminExportStateOf(request(asked), adminExportStoredValue(older, now + 3_600_000), now).status).toBe('pending');
    expect(adminExportStateOf(request(asked), adminExportFailedValue(older), now).status).toBe('pending');
    expect(adminExportStateOf(request(asked), '{"id":"1","exp":"soon"}', now).status).toBe('pending');
    expect(adminExportStateOf(request(idAt(now - EXPORT_PENDING_MAX_SECONDS * 1_000)), null, now).status).toBe('failed');
    expect(adminExportStateOf(request(idAt(now - EXPORT_PENDING_MAX_SECONDS * 1_000 + 1_000)), null, now).status).toBe('pending');
  });

  it('gives the same export back within two minutes, refuses another within the hour, and lets a failed one go', () => {
    const state = (ageMs: number, record: (id: string) => string | null = () => null) => {
      const id = idAt(now - ageMs);
      return { id, state: adminExportStateOf(request(id), record(id), now) };
    };
    const fresh = state(90_000);
    expect(adminExportRepeatOf(fresh.state, now)).toEqual({ exportId: fresh.id });
    const ready = state(100_000, (id) => adminExportStoredValue(id, now + 3_600_000));
    expect(adminExportRepeatOf(ready.state, now)).toEqual({ exportId: ready.id });
    expect(adminExportRepeatOf(state(10 * 60_000).state, now)).toEqual({ retryAfterSeconds: 50 * 60 });
    expect(adminExportRepeatOf(state(ADMIN_EXPORT_EVERY_MS - 500).state, now)).toEqual({ retryAfterSeconds: 1 });
    expect(adminExportRepeatOf(state(ADMIN_EXPORT_EVERY_MS).state, now)).toBeNull();
    expect(adminExportRepeatOf(state(30_000, (id) => adminExportFailedValue(id)).state, now)).toBeNull();
    expect(adminExportRepeatOf({ status: 'none' }, now)).toBeNull();
  });

  it('shows the reader’s own contents unless it reads none, else the latest of the others', () => {
    const at = (ageMs: number, m = true, record?: (id: string) => string) => {
      const id = idAt(now - ageMs);
      return adminExportStateOf(request(id, m), record ? record(id) : null, now);
    };
    const own = at(30 * 60_000, false);
    const newer = at(60_000);
    const older = at(20 * 60_000, true, (id) => adminExportStoredValue(id, now + 3_600_000));
    expect(adminExportShownOf(own, [older, newer])).toBe(own);
    expect(adminExportShownOf({ status: 'none' }, [older, newer, { status: 'none' }])).toBe(newer);
    expect(adminExportShownOf({ status: 'none' }, [{ status: 'none' }, older])).toBe(older);
    // A failed one of the reader's own contents is still theirs to try again.
    const failed = at(10 * 60_000, false, (id) => adminExportFailedValue(id));
    expect(adminExportShownOf(failed, [newer])).toBe(failed);
    expect(adminExportShownOf({ status: 'none' }, [])).toEqual({ status: 'none' });
  });
});

describe.skipIf(!hasInfrastructure)('admin: a person’s data export (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let bare: AdminHarness;
  const jobs = new MemoryJobProducer();
  const storage = new FakeObjectStorage();
  const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
  const realtime = new FakeRealtimePublisher();
  let workerPool: Pool;
  let workerRedis: Redis;
  let worker: JobContext;
  /** The admin role: users.*, users.chats and support.*. */
  let chats: AdminSession;
  /** A role granted users.read and users.export only. */
  let exporter: AdminSession;
  /** A role granted users.read, users.export and support.read. */
  let supportExporter: AdminSession;
  /** A role granted users.read, users.export and reports.read. */
  let reportsExporter: AdminSession;
  let moderator: AdminSession;
  let exporterRole = 0;

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs, media, realtime });
    bare = await startAdminHarness(db, {}, { jobs: new MemoryJobProducer(), media: null });
    chats = await adminAs(h, 'admin');
    moderator = await adminAs(h, 'moderator');
    exporterRole = 61;
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES ($1, 'exporter', '{"en": "Exporter"}') ON CONFLICT (key) DO NOTHING`, [exporterRole]);
    await grantPastRules(db, exporterRole, ['users.read', 'users.export']);
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (62, 'support_exporter', '{"en": "Support exporter"}') ON CONFLICT (key) DO NOTHING`);
    await grantPastRules(db, 62, ['users.read', 'users.export', 'support.read']);
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (63, 'reports_exporter', '{"en": "Reports exporter"}') ON CONFLICT (key) DO NOTHING`);
    await grantPastRules(db, 63, ['users.read', 'users.export', 'reports.read']);
    await h.app.adminAuth.roles.reload();
    exporter = await exporterSession();
    supportExporter = await adminAs(h, 'support_exporter');
    reportsExporter = await adminAs(h, 'reports_exporter');
    const config = loadWorkerConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: db.url,
      REDIS_URL: h.app.config.redis.url,
      REDIS_KEY_PREFIX: h.prefix,
      ID_PUBLIC_KEY: h.app.config.ids.publicKey,
      ID_BILLING_KEY: h.app.config.ids.billingKey,
      WORKER_ID: 'admin-export-test-worker',
    });
    workerPool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'admin-export-test-worker', max: 2 }), statementCounter);
    workerRedis = new Redis(h.app.config.redis.url, { maxRetriesPerRequest: null });
    worker = {
      config,
      redis: workerRedis,
      log: pino({ level: 'silent' }),
      token: 'test-token',
      services: {
        pg: workerPool,
        cache: workerRedis,
        ids: h.app.ids,
        keys: h.app.keys,
        publicIds: h.app.publicIds,
        realtime,
        media,
        photoModerator: { moderate: async () => ({ decision: 'review' }) } as never,
      },
    };
  }, 120_000);

  afterAll(async () => {
    await workerRedis?.quit();
    await workerPool?.end();
    await bare?.close();
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    jobs.jobs.length = 0;
    jobs.failWith = null;
    await refuseAudit(db);
    vi.restoreAllMocks();
  });

  async function exporterSession(): Promise<AdminSession> {
    const account = await seedAdmin(h, { roles: ['exporter'] });
    return { account, ...(await signIn(h, account)) };
  }

  const requestKey = (user: SeededUser, contents = FULL) => h.app.keys.adminExportRequest(user.id, contents);
  const recordKey = (user: SeededUser, contents = FULL) => h.app.keys.adminExportRecord(user.id, contents);
  /** The admin's exports counted today (the API's fixed window). */
  const counted = async (as: AdminSession) => Number((await h.redis.get(adminExportLimitKey(h.app.keys, as.account.id))) ?? 0);
  const anyKeys = (user: SeededUser) => h.redis.exists(...adminExportKeysOf(h.app.keys, user.id));

  /** What opens a person's chats to an admin for a while: their own `user.view_chats` row (adminUserChats.ts writes it with its reason). */
  const openChats = (user: SeededUser, as: AdminSession) =>
    db.sql.query(`INSERT INTO audit_log (id, admin_id, target_type, target_id, action, detail) VALUES ($1, $2, 1, $3, 'user.view_chats', '{"why": "reason"}')`, [h.app.ids.nextId(), as.account.id, user.id]);
  /** As half an hour after it was opened: the rows cannot be changed, so the clock the pass is read by is moved with its length. */
  const closeChats = async (user: SeededUser) => {
    await db.sql.query(`ALTER TABLE audit_log DISABLE TRIGGER USER`);
    try {
      await db.sql.query(`UPDATE audit_log SET id = id_floor(now() - interval '31 minutes') + id % 1000 WHERE action = 'user.view_chats' AND target_id = $1`, [user.id]);
    } finally {
      await db.sql.query(`ALTER TABLE audit_log ENABLE TRIGGER USER`);
    }
  };
  /** Somebody whose chats the `chats` admin has open. */
  const person = async (name: string, status?: number) => {
    const user = await seedUser(h, { name, ...(status ? { status } : {}) });
    await openChats(user, chats);
    return user;
  };
  const url = (user: SeededUser, query = '') => `/v1/admin/users/${user.publicUid}/export${query}`;
  const ask = (user: SeededUser, as: AdminSession = chats, harness: AdminHarness = h) => admin(harness, url(user), {}, { token: as.accessToken, method: 'POST', ip: ADMIN_IP });
  const look = (user: SeededUser, as: AdminSession = chats, query = '') => admin(h, url(user, query), undefined, { token: as.accessToken, ip: ADMIN_IP });

  function started(response: LightMyRequestResponse): string {
    expect(response.statusCode, response.body).toBe(202);
    expect(response.headers['cache-control']).toBe('no-store');
    const parsed = adminUserExportStartedSchema.parse(response.json());
    expect(parsed.status).toBe('pending');
    return parsed.exportId;
  }

  function stateOf(response: LightMyRequestResponse, pg = 0): AdminUserExportStatus {
    expect(response.statusCode, response.body).toBe(200);
    expect(statements(response)).toBe(pg);
    expect(response.headers['cache-control']).toBe('no-store');
    const parsed = adminUserExportStatusSchema.parse(response.json());
    expect(parsed).toEqual(response.json());
    return parsed;
  }

  function problem(response: LightMyRequestResponse): { code: string; reason?: string } {
    const { code, reason } = response.json<{ code: string; reason?: string }>();
    return reason === undefined ? { code } : { code, reason };
  }

  async function exportJobs(): Promise<{ id: string; data: Record<string, unknown> }[]> {
    return jobs.jobs.filter((job) => job.queue === 'account' && job.name === 'export').map((job) => ({ id: job.id, data: job.data }));
  }

  async function displayName(session: AdminSession): Promise<string> {
    return (await row<{ display_name: string }>(db, `SELECT display_name FROM admin_users WHERE id = $1`, [session.account.id])).display_name;
  }

  /** The queued job as the worker gets it (on its first attempt, or `attemptsMade` of 8). */
  function queuedJob(exportId: string, attemptsMade = 0): Job<ExportData> & { delayedUntil?: number } {
    const queued = jobs.jobs.find((job) => job.id === `export.${exportId}`);
    expect(queued).toBeDefined();
    const job = {
      name: 'export',
      data: structuredClone(queued!.data) as ExportData,
      id: queued!.id,
      attemptsMade,
      opts: { attempts: 8 },
      async updateData(next: ExportData) {
        job.data = next;
      },
      async moveToDelayed(timestamp: number) {
        job.delayedUntil = timestamp;
      },
    } as unknown as Job<ExportData> & { delayedUntil?: number };
    return job;
  }

  /** The queued job, run by the worker in this process: stored, then delayed until its removal. */
  async function runQueued(exportId: string): Promise<Job<ExportData> & { delayedUntil?: number }> {
    const job = queuedJob(exportId);
    expect(await exportJob(job, worker).catch((error: unknown) => error)).toBeInstanceOf(DelayedError);
    return job;
  }

  async function archiveOf(exportId: string): Promise<Map<string, Buffer>> {
    const bytes = await storage.getObject('uploads', adminExportObjectKey(exportId));
    expect(bytes, `admin-exports/${exportId}.zip`).not.toBeNull();
    return zipEntries(bytes!);
  }

  it('asks in one statement beside the look at the door, audited and queued for the worker’s admin mode; the same request within two minutes gets it back', async () => {
    const user = await person('Export Subject');
    // The person's account view cached (read for the names of their cities), as once they used the app.
    expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
    const first = await ask(user);
    const exportId = started(first);
    expect(statements(first)).toBe(DOOR + 1);
    const rows = await auditRows(db, { action: 'user.export', targetType: USER_TARGET, targetId: user.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ admin_id: chats.account.id, session_id: chats.sessionId, ip: ADMIN_IP, detail: { exportId, messages: true, support: true, reports: true } });
    expect(await exportJobs()).toEqual([{ id: `export.${exportId}`, data: { userId: user.id, exportId, admin: { adminId: chats.account.id, messages: true, support: true, reports: true } } }]);
    expect(jobs.jobs.at(-1)!.options).toEqual({ attempts: 8, backoffMs: 30_000 });
    // The request, with the admin's name from the audit row's statement; the person's own export untouched.
    const requested = parseAdminExportRequest(await h.redis.get(requestKey(user)));
    expect(requested).toEqual({ id: exportId, by: { id: chats.account.id, name: await displayName(chats) }, m: true, s: true, r: true });
    expect(await h.redis.ttl(requestKey(user))).toBeGreaterThan(ADMIN_EXPORT_RECORD_SECONDS - 60);
    expect(await h.redis.exists(h.app.keys.exportRequest(user.id), h.app.keys.exportReady(user.id))).toBe(0);
    // Again, by anyone allowed whose permissions and open door put in the same contents: the same export, nothing more written or queued.
    const colleague = await adminAs(h, 'admin');
    await openChats(user, colleague);
    for (const as of [chats, colleague]) {
      const again = await ask(user, as);
      expect(started(again)).toBe(exportId);
      expect(statements(again)).toBe(DOOR);
    }
    expect(await auditRows(db, { action: 'user.export', targetId: user.id })).toHaveLength(1);
    expect(await exportJobs()).toHaveLength(1);
    // The answers name the export only, never the person's internal id.
    expect(first.body).not.toContain(user.id);

    // A view not cached: read once more.
    const cold = await person('Export Subject Cold');
    await h.app.account.changed(cold.id);
    const read = await ask(cold);
    started(read);
    expect(statements(read)).toBe(DOOR + 2);
  });

  it('starts one export when two admins ask at once for the same contents, and gives the loser’s count back', async () => {
    const user = await person('Export Race');
    const [first, second] = [await exporterSession(), await exporterSession()];
    const [a, b] = await Promise.all([ask(user, first), ask(user, second)]);
    expect(started(a)).toBe(started(b));
    expect(await auditRows(db, { action: 'user.export', targetId: user.id })).toHaveLength(1);
    expect(await exportJobs()).toHaveLength(1);
    // One export, one count: the admin whose reservation lost (or who found it made) used none.
    expect([await counted(first), await counted(second)].sort()).toEqual([0, 1]);
  });

  it('starts an export of their own for an admin whose permissions put in other contents, whichever asks first', async () => {
    // The admin role first, then a bare exporter within the two minutes: two exports.
    const one = await person('Export Contents One');
    const full = started(await ask(one, chats));
    const bareExporter = await exporterSession();
    const bare = started(await ask(one, bareExporter));
    expect(bare).not.toBe(full);
    // The other way round: the bare one first, then the admin role.
    const two = await person('Export Contents Two');
    const bareFirst = started(await ask(two, bareExporter));
    const fullSecond = started(await ask(two, chats));
    expect(fullSecond).not.toBe(bareFirst);
    expect(await exportJobs()).toEqual([
      { id: `export.${full}`, data: { userId: one.id, exportId: full, admin: { adminId: chats.account.id, messages: true, support: true, reports: true } } },
      { id: `export.${bare}`, data: { userId: one.id, exportId: bare, admin: { adminId: bareExporter.account.id, messages: false, support: false, reports: false } } },
      { id: `export.${bareFirst}`, data: { userId: two.id, exportId: bareFirst, admin: { adminId: bareExporter.account.id, messages: false, support: false, reports: false } } },
      { id: `export.${fullSecond}`, data: { userId: two.id, exportId: fullSecond, admin: { adminId: chats.account.id, messages: true, support: true, reports: true } } },
    ]);
    for (const user of [one, two]) {
      expect(parseAdminExportRequest(await h.redis.get(requestKey(user, FULL)))).toMatchObject({ m: true, s: true });
      expect(parseAdminExportRequest(await h.redis.get(requestKey(user, BARE)))).toMatchObject({ m: false, s: false });
      expect(await auditRows(db, { action: 'user.export', targetId: user.id })).toHaveLength(2);
    }
    expect(await counted(bareExporter)).toBe(2);
    // Each reads, and gets back on asking again, the one of their own contents; another admin with the same contents gets the same.
    expect(stateOf(await look(one, chats), DOOR)).toMatchObject({ exportId: full, messages: true, support: true });
    expect(stateOf(await look(one, bareExporter))).toMatchObject({ exportId: bare, messages: false, support: false });
    expect(started(await ask(one, exporter))).toBe(bare);
    expect(started(await ask(two, chats))).toBe(fullSecond);
    expect(await exportJobs()).toHaveLength(4);
    // Both archives are built and kept side by side.
    await runQueued(full);
    await runQueued(bare);
    expect(stateOf(await look(one, chats, '?link=true'), DOOR + 1).url).toContain(`admin-exports/${full}.zip`);
    expect(stateOf(await look(one, bareExporter, '?link=true'), 1).url).toContain(`admin-exports/${bare}.zip`);
  });

  it('allows one a person an hour for the same contents, whoever asks, a failed one aside; 20 a day per admin', async () => {
    const user = await person('Export Hourly');
    const exportId = started(await ask(user));
    const key = requestKey(user);
    const older = (ms: number) => adminExportRequestValue({ id: idFloor(Date.now() - ms).toString(), by: { id: chats.account.id }, m: true, s: true });
    await h.redis.set(key, older(10 * 60_000), 'KEEPTTL');
    const colleague = await adminAs(h, 'admin');
    await openChats(user, colleague);
    const limited = await ask(user, colleague);
    expect(limited.statusCode).toBe(429);
    expect(statements(limited)).toBe(DOOR);
    expect(limited.json<{ code: string }>().code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(49 * 60);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(50 * 60);
    // An hour on, or once the last one failed: a new one.
    const stale = older(61 * 60_000);
    await h.redis.set(key, stale, 'KEEPTTL');
    const next = started(await ask(user));
    expect(next).not.toBe(exportId);
    await h.redis.set(recordKey(user), adminExportFailedValue(next), 'EX', 60);
    const retried = started(await ask(user));
    expect(retried).not.toBe(next);
    expect(await auditRows(db, { action: 'user.export', targetId: user.id })).toHaveLength(3);
    // Each new request names the ones it replaced while their archives may be kept, so a deletion finds them.
    expect(parseAdminExportRequest(await h.redis.get(key))!.p).toEqual([next, parseAdminExportRequest(stale)!.id]);

    const busy = await exporterSession();
    for (let i = 0; i < 20; i += 1) started(await ask(await person(`Export Daily ${i}`), busy));
    const daily = await ask(await person('Export Daily 20'), busy);
    expect(daily.statusCode).toBe(429);
    expect(Number(daily.headers['retry-after'])).toBeGreaterThan(23 * 3_600);
    vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
    expect((await ask(await person('Export Fail Closed'))).statusCode).toBe(503);
  });

  it('puts the messages and support requests in only for an admin holding users.chats and support.read, and signs a link to them only for such a reader', async () => {
    const user = await person('Export Without Chats');
    const exportId = started(await ask(user, exporter));
    expect((await auditRows(db, { action: 'user.export', targetId: user.id }))[0]!.detail).toEqual({ exportId, messages: false, support: false, reports: false });
    expect((await exportJobs())[0]!.data).toEqual({ userId: user.id, exportId, admin: { adminId: exporter.account.id, messages: false, support: false, reports: false } });
    expect(stateOf(await look(user, exporter))).toMatchObject({ status: 'pending', exportId, messages: false, support: false });
    await runQueued(exportId);
    const own = stateOf(await look(user, exporter, '?link=true'), 1);
    expect(own).toMatchObject({ status: 'ready', messages: false, support: false });
    expect(own.url).toContain(`admin-exports/${exportId}.zip`);
    // A role with users.read and users.export only: no messages.json, support.json or reports.json, and about.json says so.
    const entries = await archiveOf(exportId);
    expect([...entries.keys()].filter((name) => name.endsWith('.json')).sort()).toEqual([
      'about.json',
      'account.json',
      'blocks.json',
      'conversations.json',
      'hidden-numbers.json',
      'moderation.json',
      'profile.json',
      'purchases.json',
      'social.json',
    ]);
    expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: false, support: false, reports: false });

    // One with the messages, asked by the admin role: no link for the exporter.
    const other = await person('Export With Chats');
    const withChats = started(await ask(other, chats));
    await runQueued(withChats);
    expect(stateOf(await look(other, exporter))).toMatchObject({ status: 'ready', messages: true });
    const refused = await look(other, exporter, '?link=true');
    expect(refused.statusCode).toBe(403);
    expect(statements(refused)).toBe(0);
    expect(problem(refused)).toEqual({ code: 'forbidden', reason: 'chats_restricted' });
    expect(refused.body).not.toContain('admin-exports');
    expect(await auditRows(db, { action: 'user.export_link', targetId: other.id })).toEqual([]);
    expect(stateOf(await look(other, chats, '?link=true'), DOOR + 1).url).toContain(`admin-exports/${withChats}.zip`);
    expect([...(await archiveOf(withChats)).keys()]).toEqual(expect.arrayContaining(['about.json', 'messages.json', 'support.json']));
  });

  it('is no way round the door of the chats: the messages go in, and the copy with them opens, only while the asker has them open', async () => {
    const user = await seedUser(h, { name: 'Export Behind The Door' });
    // The role reads chats, but nothing was given as a reason to open this person's: their messages stay out, and the row says so.
    const without = started(await ask(user, chats));
    expect((await auditRows(db, { action: 'user.export', targetId: user.id }))[0]!.detail).toEqual({ exportId: without, messages: false, support: true, reports: true });
    expect((await exportJobs())[0]!.data).toEqual({ userId: user.id, exportId: without, admin: { adminId: chats.account.id, messages: false, support: true, reports: true } });
    await runQueued(without);
    expect([...(await archiveOf(without)).keys()]).not.toContain('messages.json');

    // Another admin's opening is not theirs.
    const other = await adminAs(h, 'admin');
    await openChats(user, other);
    expect(stateOf(await look(user, chats), DOOR)).toMatchObject({ exportId: without, messages: false });
    const withChats = started(await ask(user, other));
    expect(withChats).not.toBe(without);
    await runQueued(withChats);
    expect([...(await archiveOf(withChats)).keys()]).toContain('messages.json');
    expect(stateOf(await look(user, other, '?link=true'), DOOR + 1).url).toContain(`admin-exports/${withChats}.zip`);

    // Half an hour on the door is shut, for the copy as for the chats themselves.
    await closeChats(user);
    await h.redis.del(requestKey(user, adminExportContentsKey({ messages: false, support: true, reports: true })));
    expect(stateOf(await look(user, other), DOOR)).toMatchObject({ exportId: withChats, messages: true });
    const refused = await look(user, other, '?link=true');
    expect(refused.statusCode).toBe(403);
    expect(problem(refused)).toEqual({ code: 'forbidden', reason: 'chat_pass_needed' });
    expect(refused.body).not.toContain('admin-exports');
    expect(await auditRows(db, { action: 'user.export_link', targetId: user.id })).toHaveLength(1);
  });

  it('puts the support requests in for a role holding support.read, and signs a link to them only for such a reader', async () => {
    const user = await person('Export With Support');
    const exportId = started(await ask(user, supportExporter));
    expect((await exportJobs())[0]!.data).toEqual({ userId: user.id, exportId, admin: { adminId: supportExporter.account.id, messages: false, support: true, reports: false } });
    expect((await auditRows(db, { action: 'user.export', targetId: user.id }))[0]!.detail).toEqual({ exportId, messages: false, support: true, reports: false });
    await runQueued(exportId);
    const entries = await archiveOf(exportId);
    expect([...entries.keys()]).toContain('support.json');
    expect([...entries.keys()]).not.toContain('messages.json');
    expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: false, support: true });
    // The bare exporter has none of their own, so reads this one, and gets no link to it.
    expect(stateOf(await look(user, exporter))).toMatchObject({ status: 'ready', exportId, messages: false, support: true });
    const refused = await look(user, exporter, '?link=true');
    expect(refused.statusCode).toBe(403);
    expect(statements(refused)).toBe(0);
    expect(problem(refused)).toEqual({ code: 'forbidden', reason: 'support_restricted' });
    expect(refused.body).not.toContain('admin-exports');
    expect(await auditRows(db, { action: 'user.export_link', targetId: user.id })).toEqual([]);
    // Readers who hold support.read get it.
    expect(stateOf(await look(user, supportExporter, '?link=true'), 1).url).toContain(`admin-exports/${exportId}.zip`);
    expect(stateOf(await look(user, chats, '?link=true'), DOOR + 1).url).toContain(`admin-exports/${exportId}.zip`);
  });

  it('puts the reports filed in for a role holding reports.read, and signs a link to them only for such a reader', async () => {
    const user = await person('Export With Reports');
    const named = await person('Export Reported');
    await db.sql.query(`INSERT INTO reports (id, target_id, reporter_id, context, reason, status, details) VALUES (id_next(), $1, $2, 1, 2, 1, 'words of the filer')`, [named.id, user.id]);
    const exportId = started(await ask(user, reportsExporter));
    expect((await exportJobs())[0]!.data).toEqual({ userId: user.id, exportId, admin: { adminId: reportsExporter.account.id, messages: false, support: false, reports: true } });
    expect((await auditRows(db, { action: 'user.export', targetId: user.id }))[0]!.detail).toEqual({ exportId, messages: false, support: false, reports: true });
    expect(parseAdminExportRequest(await h.redis.get(requestKey(user, 'm0s0')))).toMatchObject({ id: exportId, m: false, s: false, r: true });
    await runQueued(exportId);
    const entries = await archiveOf(exportId);
    expect([...entries.keys()]).toContain('reports.json');
    expect(entries.get('reports.json')!.toString('utf8')).toContain('words of the filer');
    expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: false, support: false, reports: true });
    // The bare exporter (users.export without reports.read) reads this one, and gets no link to it.
    expect(stateOf(await look(user, exporter))).toMatchObject({ status: 'ready', exportId, messages: false, support: false, reports: true });
    const refused = await look(user, exporter, '?link=true');
    expect(refused.statusCode).toBe(403);
    expect(statements(refused)).toBe(0);
    expect(problem(refused)).toEqual({ code: 'forbidden', reason: 'reports_restricted' });
    expect(refused.body).not.toContain('admin-exports');
    expect(await auditRows(db, { action: 'user.export_link', targetId: user.id })).toEqual([]);
    expect(stateOf(await look(user, reportsExporter, '?link=true'), 1).url).toContain(`admin-exports/${exportId}.zip`);
    // Its own export holds none.
    const bareExport = started(await ask(user, exporter));
    await runQueued(bareExport);
    expect([...(await archiveOf(bareExport)).keys()]).not.toContain('reports.json');
  });

  it('reads where it is with nothing but the look at the door, and signs a one-minute link on asking, one audit row each', async () => {
    const user = await person('Export Reader');
    expect(stateOf(await look(user), DOOR)).toEqual({ status: 'none' });
    const exportId = started(await ask(user));
    const pending = stateOf(await look(user), DOOR);
    expect(pending).toEqual({
      status: 'pending',
      exportId,
      requestedAt: wireTime(idTime(exportId)),
      requestedBy: { id: String(chats.account.id), displayName: await displayName(chats) },
      messages: true,
      support: true,
      reports: true,
    });
    // A link is not handed out before the archive is stored.
    expect(stateOf(await look(user, chats, '?link=true'), DOOR).url).toBeUndefined();

    const job = await runQueued(exportId);
    const removeAtMs = job.data.stored!.expiresAtMs;
    const ready = stateOf(await look(user), DOOR);
    expect(ready).toEqual({ ...pending, status: 'ready', expiresAt: new Date(removeAtMs).toISOString() });
    expect(await auditRows(db, { action: 'user.export_link', targetId: user.id })).toEqual([]);

    const before = Date.now();
    const linked = stateOf(await look(user, chats, '?link=true'), DOOR + 1);
    expect(linked.url).toContain(`admin-exports/${exportId}.zip`);
    const linkEnds = Date.parse(linked.urlExpiresAt!);
    // A bearer link, opened by the panel as soon as it arrives: a minute.
    expect(linkEnds).toBeGreaterThanOrEqual(before + 59_000);
    expect(linkEnds).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(stateOf(await look(user, chats, '?link=true'), DOOR + 1).url).toBeDefined();
    const links = await auditRows(db, { action: 'user.export_link', targetType: USER_TARGET, targetId: user.id });
    expect(links).toHaveLength(2);
    for (const entry of links) {
      expect(entry).toMatchObject({ admin_id: chats.account.id, session_id: chats.sessionId, ip: ADMIN_IP, detail: { exportId } });
      expect(JSON.stringify(entry.detail)).not.toContain('http');
    }
    // Nothing reached the person.
    expect(realtime.on(userChannel(user.publicUid))).toEqual([]);

    // Given up: failed, and a new one may be asked at once.
    const failing = await person('Export Failed');
    const lost = started(await ask(failing));
    await h.redis.set(recordKey(failing), adminExportFailedValue(lost), 'EX', 60);
    expect(stateOf(await look(failing), DOOR)).toMatchObject({ status: 'failed', exportId: lost });
    expect(stateOf(await look(failing, chats, '?link=true'), DOOR).url).toBeUndefined();
    expect(started(await ask(failing))).not.toBe(lost);
  });

  it('refuses a deleted person and writes nothing; suspended, banned and shadowbanned people are exported', async () => {
    const gone = await person('Export Deleted', 7);
    const asking = await exporterSession();
    const refused = await ask(gone, asking);
    expect(refused.statusCode).toBe(404);
    expect(refused.json<{ code: string }>().code).toBe('not_found');
    expect(await anyKeys(gone)).toBe(0);
    expect(await auditRows(db, { action: 'user.export', targetId: gone.id })).toEqual([]);
    expect(await exportJobs()).toEqual([]);
    expect(await counted(asking)).toBe(0);
    // A stored archive of an account deleted since gets no link.
    const later = await person('Export Deleted Later');
    const exportId = started(await ask(later));
    await runQueued(exportId);
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [later.id]);
    expect((await look(later, chats, '?link=true')).statusCode).toBe(404);
    expect(await auditRows(db, { action: 'user.export_link', targetId: later.id })).toEqual([]);
    // Once the deletion removed the account's data, the archive and both keys are gone: nothing to read or sign.
    await removeAdminExports(worker, later.id);
    expect(await storage.getObject('uploads', adminExportObjectKey(exportId))).toBeNull();
    expect(await anyKeys(later)).toBe(0);
    expect(stateOf(await look(later), DOOR)).toEqual({ status: 'none' });
    expect(stateOf(await look(later, chats, '?link=true'), DOOR)).toEqual({ status: 'none' });
    expect(await auditRows(db, { action: 'user.export_link', targetId: later.id })).toEqual([]);

    for (const status of [5, 6]) started(await ask(await person(`Export Status ${status}`, status)));
    const hidden = await person('Export Shadowbanned');
    await db.sql.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [hidden.id]);
    started(await ask(hidden));
  });

  it('a refused audit row: 500, nothing kept or queued, the count given back; a refused link row hands out no link', async () => {
    const user = await person('Export Refused');
    await refuseAudit(db, 'user.export');
    const asking = await exporterSession();
    const refused = await ask(user, asking);
    expect(refused.statusCode, refused.body).toBe(500);
    expect(await anyKeys(user)).toBe(0);
    expect(await exportJobs()).toEqual([]);
    expect(await counted(asking)).toBe(0);
    await refuseAudit(db);
    const exportId = started(await ask(user));
    await runQueued(exportId);

    await refuseAudit(db, 'user.export_link');
    const noLink = await look(user, chats, '?link=true');
    expect(noLink.statusCode).toBe(500);
    expect(noLink.body).not.toContain('admin-exports');
    await refuseAudit(db);

    // A refusal over an earlier export puts that one back as it was.
    const key = requestKey(user);
    const earlier = adminExportRequestValue({ id: idFloor(Date.now() - 2 * 3_600_000).toString(), by: { id: chats.account.id, name: 'Earlier' }, m: true, s: true });
    await h.redis.set(key, earlier, 'EX', 7_200);
    await refuseAudit(db, 'user.export');
    expect((await ask(user)).statusCode).toBe(500);
    expect(await h.redis.get(key)).toBe(earlier);
    expect(await h.redis.ttl(key)).toBeGreaterThan(7_100);
  });

  it('keeps nothing when the job cannot be queued (the audit row stays, the count is given back), and needs object storage', async () => {
    const user = await person('Export Queue Down');
    const asking = await exporterSession();
    jobs.failWith = new Error('valkey down');
    const down = await ask(user, asking);
    expect(down.statusCode).toBe(503);
    expect(down.headers['retry-after']).toBe('5');
    jobs.failWith = null;
    expect(await anyKeys(user)).toBe(0);
    expect(await auditRows(db, { action: 'user.export', targetId: user.id })).toHaveLength(1);
    expect(await counted(asking)).toBe(0);
    started(await ask(user, asking));
    expect(await counted(asking)).toBe(1);

    const elsewhere = await adminAs(bare, 'admin');
    const other = await seedUser(bare, { name: 'Export No Storage' });
    const refused = await ask(other, elsewhere, bare);
    expect(refused.statusCode).toBe(503);
    expect(statements(refused)).toBe(0);
    expect((await admin(bare, url(other), undefined, { token: elsewhere.accessToken })).statusCode).toBe(503);
  });

  it('is for the roles holding users.export', async () => {
    const user = await person('Export Forbidden');
    for (const response of [await ask(user, moderator), await look(user, moderator)]) {
      expect(response.statusCode).toBe(403);
      expect(statements(response)).toBe(0);
    }
    expect(await anyKeys(user)).toBe(0);
  });

  it('gives the admin’s count back, once, when the worker gives the export up: the account gone, or the last attempt failed', async () => {
    const asking = await exporterSession();
    const kept = await person('Export Count Kept');
    started(await ask(kept, asking));
    // The account deleted before the job ran: recorded as failed, the count given back; run again, nothing more.
    const gone = await person('Export Count Gone');
    const goneId = started(await ask(gone, asking));
    expect(await counted(asking)).toBe(2);
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [gone.id]);
    for (let run = 0; run < 2; run += 1) {
      expect(await exportJob(queuedJob(goneId), worker)).toEqual({ outcome: 'missing' });
      expect(await counted(asking)).toBe(1);
    }
    expect(stateOf(await look(gone, asking))).toMatchObject({ status: 'failed', exportId: goneId });
    // Storage down: an attempt before the last keeps the count; the last one gives it back, once.
    const broken = Object.create(storage, {
      putObject: {
        value: async () => {
          throw new Error('storage down');
        },
      },
    }) as FakeObjectStorage;
    const failing: JobContext = { ...worker, services: { ...worker.services, media: { ...media, storage: broken } } };
    const failed = await person('Export Count Failed');
    const failedId = started(await ask(failed, asking));
    expect(await counted(asking)).toBe(2);
    await expect(exportJob(queuedJob(failedId, 0), failing)).rejects.toThrow('storage down');
    expect(await counted(asking)).toBe(2);
    for (let run = 0; run < 2; run += 1) {
      await expect(exportJob(queuedJob(failedId, 7), failing)).rejects.toThrow('storage down');
      expect(await counted(asking)).toBe(1);
    }
    expect(stateOf(await look(failed, asking))).toMatchObject({ status: 'failed', exportId: failedId });
    // A stored export keeps its count.
    const done = await person('Export Count Done');
    await runQueued(started(await ask(done, asking)));
    expect(await counted(asking)).toBe(2);
  });
});
