import { createHash, randomBytes } from 'node:crypto';
import { STORAGE_REQUEST_ALTERED, adminStoragePoolSchema, adminStorageWriteSchema, adminStatsLiveSchema, problemSchemaFor } from '@app/shared';
import { envMemberPlaces, storageJobIds } from '@app/shared/server';
import { storageHeldRestored } from '@app/db';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { migratedDatabase, row, seedUser, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { reloadConfig, seedPhoto } from './moderationSupport.js';
import { createStorage, ftpMember, recordTest, s3Member, setState, snapshotHas, storageMember, storagePage, versionOf } from './storageSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The storage pool's admin routes (`/v1/admin/storage*`): owner role only
 * (a role granted config.providers by name is refused), with the second
 * factor; secrets write-only (fingerprints only: the access key id plain,
 * every other secret and the location keyed), audit rows without a location
 * value, the outbound rule at create, every field and conflict word, the
 * statement budgets, and the work queued after each commit.
 */

const sha12 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
const AUDIT_TARGET_STORAGE = 23;

describe.skipIf(!hasInfrastructure)('admin: the storage pool', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let adminRole: AdminSession;
  let delegated: AdminSession;
  const jobs = new MemoryJobProducer();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs, providers: { reportEveryMs: 60_000 } });
    owner = await adminAs(h, 'superadmin');
    adminRole = await adminAs(h, 'admin');
    // A role holding the exact grant: still not the owner.
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) SELECT id, 'config.providers' FROM admin_roles WHERE key = 'marketing' ON CONFLICT DO NOTHING`);
    await h.app.adminAuth.roles.reload();
    delegated = await adminAs(h, 'marketing');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    jobs.failWith = null;
    // The suite writes far more than an hour of real use: the hourly write limits start afresh per test.
    const limits = await h.redis.keys(`${h.prefix}si:rl:*`);
    if (limits.length > 0) await h.redis.del(...limits);
  });

  const post = (url: string, body: unknown, session: AdminSession = owner) => admin(h, url, body, { token: session.accessToken });
  const put = (url: string, body: unknown, session: AdminSession = owner) => admin(h, url, body, { token: session.accessToken, method: 'PUT' });
  const field = (res: LightMyRequestResponse) => res.json<{ errors?: { pointer: string; code: string }[] }>().errors?.[0];
  const reason = (res: LightMyRequestResponse) => res.json<{ reason?: string }>().reason;
  const jobsOf = (prefix: string) => jobs.jobs.filter((job) => job.id.startsWith(prefix));

  it('is the owner\'s: a role granted config.providers by name and the admin role are refused, member 0 is listed', async () => {
    const { res, pool } = await storagePage(h, owner.accessToken);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(2);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(pool!.primaryId).toBe(0);
    expect(pool!.members[0]).toMatchObject({ id: 0, role: 'primary', source: 'env', status: 'on', remove: { empty: 'primary', abandon: 'primary' } });
    const refused = await admin(h, '/v1/admin/storage', undefined, { token: delegated.accessToken });
    expect(refused.statusCode).toBe(403);
    expect(reason(refused)).toBe('owner_only');
    expect((await post('/v1/admin/storage/members', s3Member(), delegated)).json()).toMatchObject({ reason: 'owner_only' });
    const role = await admin(h, '/v1/admin/storage', undefined, { token: adminRole.accessToken });
    expect(role.statusCode).toBe(403);
    expect(reason(role)).toBe('role');
    // Every storage route carries the owner guard and the second factor.
    const routes = [
      'GET /v1/admin/storage',
      'POST /v1/admin/storage/members',
      'PUT /v1/admin/storage/members/:id',
      'POST /v1/admin/storage/members/:id/test',
      'PUT /v1/admin/storage/members/:id/state',
      'PUT /v1/admin/storage/members/:id/backups',
      'POST /v1/admin/storage/members/:id/resync',
      'POST /v1/admin/storage/members/:id/remove',
      'POST /v1/admin/storage/members/:id/mark',
    ];
    // The plans and the store's prices are the owner's too (adminFresh.test.ts).
    expect(h.app.routesRequiringOwner().filter((route) => route.includes('/v1/admin/storage')).sort()).toEqual([...routes].sort());
    for (const route of routes) expect(h.app.routesRequiringMfa()).toContain(route);
  });

  it('keeps secrets write-only: fingerprints (the key id plain, the secret keyed), no secret in an answer, the audit row or the logs', async () => {
    const body = s3Member();
    const secrets = body['secrets'] as { accessKeyId: string; secretAccessKey: string };
    const logsBefore = h.logs.length;
    const res = await post('/v1/admin/storage/members', body);
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBeLessThanOrEqual(3);
    expect(res.body).not.toContain(secrets.secretAccessKey);
    const member = adminStorageWriteSchema.parse(res.json()).member;
    expect(member).toMatchObject({ status: 'off', role: 'off', source: 'panel', encrypt: false, copies: 'all', needsTest: true, everOn: false });
    expect(member.secrets['accessKeyId']).toEqual({ set: true, fingerprint: sha12(secrets.accessKeyId), unreadable: false, keyed: false });
    expect(member.secrets['secretAccessKey']?.keyed).toBe(true);
    // Keyed: not the plain hash anyone could compute from a guessed secret.
    expect(member.secrets['secretAccessKey']?.fingerprint).not.toBe(sha12(secrets.secretAccessKey));
    expect(member.locationFingerprint).toMatch(/^[0-9a-f]{12}$/);
    const audit = await lastAudit(db, { action: 'storage.member_create', targetType: AUDIT_TARGET_STORAGE, targetId: member.id });
    const detail = JSON.stringify(audit?.detail);
    for (const value of [secrets.secretAccessKey, secrets.accessKeyId, 's3.example.com', (body['location'] as { privateBucket: string }).privateBucket]) expect(detail).not.toContain(value);
    expect(audit?.detail).toMatchObject({ name: body['name'], type: 'generic', secrets: { accessKeyId: sha12(secrets.accessKeyId) } });
    const stored = await row<{ s: string; f: string }>(db, `SELECT encode(secrets, 'escape') AS s, fingerprints::text AS f FROM storage_members WHERE id = $1`, [member.id]);
    expect(stored.s).not.toContain(secrets.secretAccessKey);
    expect(h.logs.slice(logsBefore).join('\n')).not.toContain(secrets.secretAccessKey);
    // The page reads the same, and never sends the pinned fingerprint of an FTP member back.
    const ftp = ftpMember({ settings: { tls: 'pin', certSha256: 'AB:'.repeat(31) + 'AB' } });
    const created = await post('/v1/admin/storage/members', ftp);
    expect(created.statusCode, created.body).toBe(201);
    // Neither as pasted nor as hex, whole or cut to the twelve digits a fingerprint shows; fewer could be another's by chance.
    const pinned = /AB:AB|(?:ab){6}/i;
    expect(created.body).not.toMatch(pinned);
    const ftpView = adminStorageWriteSchema.parse(created.json()).member;
    expect(ftpView).toMatchObject({ type: 'ftp', encrypt: true, copies: 'largest', pinned: true, role: 'off' });
    expect(ftpView.settings['certSha256']).toBeUndefined();
    expect(ftpView.secrets['username']?.keyed).toBe(true);
    expect(ftpView.secrets['password']?.keyed).toBe(true);
    const page = await storagePage(h, owner.accessToken);
    expect(page.res.body).not.toContain((ftp['secrets'] as { password: string }).password);
    expect(page.res.body).not.toMatch(pinned);
  });

  it('refuses addresses the server never connects to, insecure transport and bad folders; nothing is saved', async () => {
    const before = await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM storage_members`);
    const endpoint = (url: string) => post('/v1/admin/storage/members', s3Member({ location: { endpoint: url, privateBucket: 'uploads-x', mediaBucket: 'media-x' } }));
    for (const url of ['https://169.254.169.254', 'https://127.0.0.1', 'https://2130706433', 'https://0x7f.1', 'https://[::ffff:7f00:1]', 'https://0.0.0.0', 'https://10.0.0.5', 'https://minio', 'https://localhost']) {
      const res = await endpoint(url);
      expect(res.statusCode, url).toBe(422);
      expect(field(res), url).toMatchObject({ pointer: '/location/endpoint', code: 'endpoint_refused' });
    }
    expect(field(await endpoint('http://s3.example.com'))).toMatchObject({ code: 'insecure_transport' });
    expect(field(await endpoint('https://user:pw@s3.example.com'))).toMatchObject({ code: 'endpoint_refused' });
    const ftpHost = await post('/v1/admin/storage/members', ftpMember({ location: { host: '10.0.0.5', port: 21, folder: '/backups/a' } }));
    expect(field(ftpHost)).toMatchObject({ pointer: '/location/host', code: 'endpoint_refused' });
    const plainFtp = await post('/v1/admin/storage/members', ftpMember({ settings: { protocol: 'ftp' } }));
    expect(field(plainFtp)).toMatchObject({ pointer: '/settings/protocol', code: 'insecure_transport' });
    const relative = await post('/v1/admin/storage/members', ftpMember({ location: { host: 'ftp.example.com', port: 21, folder: 'backups/a' } }));
    expect(relative.statusCode).toBe(422);
    expect(field(relative)?.pointer).toBe('/location/folder');
    const dots = await post('/v1/admin/storage/members', ftpMember({ location: { host: 'ftp.example.com', port: 21, folder: '/backups/../etc' } }));
    expect(field(dots)?.pointer).toBe('/location/folder');
    const missing = await post('/v1/admin/storage/members', s3Member({ secrets: { accessKeyId: 'AKIDONLY' } }));
    expect(field(missing)).toMatchObject({ pointer: '/secrets/secretAccessKey', code: 'secret_required' });
    expect((await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM storage_members`)).n).toBe(before.n);
  });

  it('refuses a place another member holds (two spellings of one bucket, nested FTP folders, an abandoned member\'s place) and a taken name', async () => {
    const first = s3Member();
    await createStorage(h, owner.accessToken, first);
    const location = first['location'] as { privateBucket: string; mediaBucket: string };
    const respelled = await post('/v1/admin/storage/members', s3Member({ location: { endpoint: 'https://S3.Example.COM.:443/', privateBucket: location.privateBucket, mediaBucket: 'media-other' } }));
    expect(field(respelled)).toMatchObject({ pointer: '/location', code: 'location_taken' });
    const sameName = await post('/v1/admin/storage/members', s3Member({ name: (first['name'] as string).toUpperCase() }));
    expect(field(sameName)).toMatchObject({ pointer: '/name', code: 'name_taken' });
    const parent = ftpMember({ location: { host: 'nas.example.com', port: 21, folder: '/photos/backup' } });
    await createStorage(h, owner.accessToken, parent);
    for (const folder of ['/photos', '/photos/backup/inner', '/photos/backup/']) {
      const nested = await post('/v1/admin/storage/members', ftpMember({ location: { host: 'NAS.example.com', port: 21, folder } }));
      expect(field(nested), folder).toMatchObject({ code: 'location_taken' });
    }
    // Another port is another server; a sibling folder is another place.
    expect((await post('/v1/admin/storage/members', ftpMember({ location: { host: 'nas.example.com', port: 2121, folder: '/photos' } }))).statusCode).toBe(201);
    expect((await post('/v1/admin/storage/members', ftpMember({ location: { host: 'nas.example.com', port: 21, folder: '/photos/backup2' } }))).statusCode).toBe(201);
    // An abandoned member keeps its places.
    const gone = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET status = 5 WHERE id = $1`, [gone.id]);
    const goneRow = await row<{ location: { privateBucket: string; mediaBucket: string } }>(db, `SELECT location FROM storage_members WHERE id = $1`, [gone.id]);
    const reuse = await post('/v1/admin/storage/members', s3Member({ location: { endpoint: 'https://s3.example.com', privateBucket: goneRow.location.privateBucket, mediaBucket: 'media-new-one' } }));
    expect(field(reuse)).toMatchObject({ code: 'location_abandoned' });
  });

  it('saves name, settings and keys typed again; any change of keys or settings needs a Test and is a recent change', async () => {
    const body = s3Member();
    const member = await createStorage(h, owner.accessToken, body);
    await recordTest(h, member.id);
    const tested = await storageMember(h, owner.accessToken, member.id);
    expect(tested.needsTest).toBe(false);
    expect(tested.lastTest).toMatchObject({ ok: true, current: true });
    // The same values again: nothing written, no audit row.
    const auditsBefore = (await auditRows(db, { action: 'storage.member_update', targetType: AUDIT_TARGET_STORAGE, targetId: member.id })).length;
    const same = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: tested.version, name: tested.name, settings: { pathStyle: true }, secrets: { secretAccessKey: (body['secrets'] as { secretAccessKey: string }).secretAccessKey } });
    expect(same.statusCode, same.body).toBe(200);
    expect((await auditRows(db, { action: 'storage.member_update', targetType: AUDIT_TARGET_STORAGE, targetId: member.id })).length).toBe(auditsBefore);
    // A rename alone: no Test needed.
    const renamed = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: tested.version, name: `${tested.name} B` });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(statements(renamed)).toBeLessThanOrEqual(3);
    const afterRename = adminStorageWriteSchema.parse(renamed.json()).member;
    expect(afterRename.needsTest).toBe(false);
    // A stale form is refused.
    const stale = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: tested.version, name: 'Stale' });
    expect(stale.statusCode).toBe(409);
    expect(reason(stale)).toBe('storage_changed');
    // A new secret: needs a Test; the dashboard's recent line says keys.
    const key = `secret-${randomBytes(12).toString('hex')}`;
    const rekeyed = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: afterRename.version, secrets: { secretAccessKey: key } });
    expect(rekeyed.statusCode, rekeyed.body).toBe(200);
    expect(rekeyed.body).not.toContain(key);
    const afterKey = adminStorageWriteSchema.parse(rekeyed.json()).member;
    expect(afterKey).toMatchObject({ needsTest: true, state: 'needsTest' });
    expect(afterKey.lastTest?.current).toBe(false);
    const audit = await lastAudit(db, { action: 'storage.member_update', targetType: AUDIT_TARGET_STORAGE, targetId: member.id });
    expect(audit?.detail).toMatchObject({ changed: ['secrets.secretAccessKey'], needsTest: true });
    expect(JSON.stringify(audit?.detail)).not.toContain(key);
    const recent = await h.redis.lrange(h.app.keys.storageRecent(), 0, 0);
    expect(JSON.parse(recent[0]!)).toMatchObject({ action: 'keys', memberName: afterKey.name });
    // A setting: needs a Test as well.
    await recordTest(h, member.id);
    const current = await storageMember(h, owner.accessToken, member.id);
    expect(current.needsTest).toBe(false);
    const setting = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: current.version, settings: { pathStyle: false } });
    expect(adminStorageWriteSchema.parse(setting.json()).member.needsTest).toBe(true);
    expect(JSON.parse((await h.redis.lrange(h.app.keys.storageRecent(), 0, 0))[0]!)).toMatchObject({ action: 'settings' });
    // The location, encrypt and copies are fixed.
    const latest = await storageMember(h, owner.accessToken, member.id);
    for (const [name, value] of [['location', { endpoint: 'https://other.example.com' }], ['encrypt', true], ['copies', 'largest']] as const) {
      const locked = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: latest.version, [name]: value });
      expect(field(locked), name).toMatchObject({ pointer: `/${name}`, code: 'location_locked' });
    }
    // The deployment store is not edited here.
    const zero = await storageMember(h, owner.accessToken, 0);
    expect(field(await put('/v1/admin/storage/members/0', { baseVersion: zero.version, name: 'Renamed' }))).toMatchObject({ code: 'invalid' });
  });

  it('keeps a pinned certificate until a new fingerprint is pasted, and forgets it when pinning is turned off', async () => {
    const pin = 'cd'.repeat(32);
    const member = await createStorage(h, owner.accessToken, ftpMember({ settings: { tls: 'pin', certSha256: pin } }));
    const kept = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: member.version, settings: { tls: 'pin', concurrency: 3 } });
    expect(kept.statusCode, kept.body).toBe(200);
    const stored = await row<{ settings: Record<string, unknown> }>(db, `SELECT settings FROM storage_members WHERE id = $1`, [member.id]);
    expect(stored.settings).toMatchObject({ tls: 'pin', certSha256: pin, concurrency: 3 });
    const view = adminStorageWriteSchema.parse(kept.json()).member;
    const verify = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: view.version, settings: { tls: 'verify' } });
    expect(adminStorageWriteSchema.parse(verify.json()).member.pinned).toBe(false);
    expect((await row<{ settings: Record<string, unknown> }>(db, `SELECT settings FROM storage_members WHERE id = $1`, [member.id])).settings['certSha256']).toBeNull();
  });

  it('turns on only with the typed name and a fresh passing Test of the current keys and settings; off stops new copies', async () => {
    const member = await createStorage(h, owner.accessToken);
    const state = (body: Record<string, unknown>) => put(`/v1/admin/storage/members/${member.id}/state`, body);
    const fresh = async () => storageMember(h, owner.accessToken, member.id);
    expect(field(await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: member.name }))).toMatchObject({ code: 'test_required' });
    // A Test from before a key change no longer unlocks it.
    const oldVersion = await recordTest(h, member.id);
    const view = await fresh();
    const rekeyed = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: view.version, secrets: { secretAccessKey: `secret-${randomBytes(8).toString('hex')}` } });
    expect(rekeyed.statusCode).toBe(200);
    expect(await versionOf(h, member.id)).not.toBe(oldVersion);
    expect(field(await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: member.name }))).toMatchObject({ code: 'test_required' });
    // A Test older than 30 minutes neither.
    await recordTest(h, member.id, { atMs: Date.now() - 31 * 60_000 });
    expect(field(await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: member.name }))).toMatchObject({ code: 'test_required' });
    // A fresh one, but the bucket holds other files: the acknowledgement is needed.
    await recordTest(h, member.id, { dedicated: false });
    expect(field(await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: 'wrong name' }))).toMatchObject({ code: 'confirm_mismatch' });
    expect(field(await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: member.name }))).toMatchObject({ pointer: '/notDedicatedAck', code: 'not_dedicated' });
    const queued = jobs.jobs.length;
    const on = await state({ baseVersion: (await fresh()).version, enabled: true, confirmName: member.name, notDedicatedAck: true });
    expect(on.statusCode, on.body).toBe(200);
    expect(statements(on)).toBeLessThanOrEqual(3);
    const onView = adminStorageWriteSchema.parse(on.json()).member;
    expect(onView).toMatchObject({ status: 'on', role: 'mirror', everOn: true, inSync: false });
    const walk = jobs.jobs.slice(queued).find((job) => job.name === 'walk');
    expect(walk?.data).toMatchObject({ memberId: member.id, mode: 'sync', reason: 'turn_on' });
    const dbState = await row<{ on_rev: string; ever_on: boolean; copies_until: Date | null }>(
      db,
      `SELECT s.on_rev::text, m.ever_on, m.copies_until FROM storage_members m JOIN storage_member_state s ON s.member_id = m.id WHERE m.id = $1`,
      [member.id],
    );
    expect(dbState).toMatchObject({ ever_on: true, copies_until: null });
    // The walk carries the turn-on's rev: a worker that has not loaded it yet reads the pool again before it stops.
    expect((walk?.data as { rev?: number }).rev).toBe(Number(dbState.on_rev));
    expect((await lastAudit(db, { action: 'storage.member_on', targetType: AUDIT_TARGET_STORAGE, targetId: member.id }))?.detail).toMatchObject({ name: member.name, notDedicatedAck: true });
    expect(JSON.parse((await h.redis.lrange(h.app.keys.storageRecent(), 0, 0))[0]!)).toMatchObject({ action: 'on', memberName: member.name });
    await snapshotHas(h, member.id, (m) => m.status === 'on');
    // On again: nothing to do.
    const again = await state({ baseVersion: onView.version, enabled: true, confirmName: member.name });
    expect(again.statusCode).toBe(200);
    // Off.
    const off = await state({ baseVersion: onView.version, enabled: false });
    expect(off.statusCode, off.body).toBe(200);
    const offRow = await row<{ status: number; copies_until: Date | null; on_rev: string | null }>(
      db,
      `SELECT m.status, m.copies_until, s.on_rev::text FROM storage_members m JOIN storage_member_state s ON s.member_id = m.id WHERE m.id = $1`,
      [member.id],
    );
    expect(offRow.status).toBe(1);
    expect(offRow.on_rev).toBeNull();
    expect(offRow.copies_until!.getTime()).toBeGreaterThan(Date.now() + 60_000);
    // The deployment store is never turned off.
    const zero = await storageMember(h, owner.accessToken, 0);
    const primary = await put('/v1/admin/storage/members/0/state', { baseVersion: zero.version, enabled: false });
    expect(primary.statusCode).toBe(409);
    expect(reason(primary)).toBe('primary_locked');
  });

  describe('the database backup copies', () => {
    const HOUR = 3_600_000;
    /** A backup file's name stamped at `ms` (as pg-backup names it, to the second). */
    const fileAt = (ms: number) => `app-${new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.dump.gpg`;
    const backups = (id: number, body: Record<string, unknown>, session: AdminSession = owner) => put(`/v1/admin/storage/members/${id}/backups`, body, session);
    const fresh = async (id: number) => storageMember(h, owner.accessToken, id);
    /** A member that is on (its Test fresh and passing), the way the state route leaves it. */
    async function onMember(body: Record<string, unknown> = s3Member()): Promise<{ id: number; name: string }> {
      const member = await createStorage(h, owner.accessToken, body);
      await recordTest(h, member.id);
      const on = await put(`/v1/admin/storage/members/${member.id}/state`, { baseVersion: (await fresh(member.id)).version, enabled: true, confirmName: member.name });
      expect(on.statusCode, on.body).toBe(200);
      return { id: member.id, name: member.name };
    }

    it('turns on only for a store that is on, with a fresh passing Test of its current keys and settings; owner only, audited with { on }', async () => {
      const off = await createStorage(h, owner.accessToken);
      expect(off.backups).toEqual({ on: false, newestAt: null, sizeBytes: null, copies: 0, state: null, code: null, triedAt: null });
      expect(field(await backups(off.id, { baseVersion: off.version, on: true }))).toMatchObject({ pointer: '/on', code: 'invalid' });
      const member = await onMember();
      // The Turn-on check: a Test older than 30 minutes, or of other keys, no longer unlocks it.
      await recordTest(h, member.id, { atMs: Date.now() - 31 * 60_000 });
      expect(field(await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true }))).toMatchObject({ pointer: '/on', code: 'test_required' });
      await recordTest(h, member.id, { version: 'other-version' });
      expect(field(await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true }))).toMatchObject({ pointer: '/on', code: 'test_required' });
      await recordTest(h, member.id);
      // Not the owner: refused before anything is read.
      for (const session of [adminRole, delegated]) expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true }, session)).statusCode).toBe(403);
      // A stale base version.
      expect(reason(await backups(member.id, { baseVersion: 'A'.repeat(22), on: true }))).toBe('storage_changed');
      const before = Number(await h.redis.get(`${h.prefix}cfg:v`));
      const on = await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true });
      expect(on.statusCode, on.body).toBe(200);
      expect(statements(on)).toBeLessThanOrEqual(3);
      expect(on.headers['cache-control']).toBe('no-store');
      const view = adminStorageWriteSchema.parse(on.json()).member;
      expect(view.backups).toEqual({ on: true, newestAt: null, sizeBytes: null, copies: 0, state: 'none', code: null, triedAt: null });
      expect(await row<{ backups: boolean }>(db, 'SELECT backups FROM storage_members WHERE id = $1', [member.id])).toEqual({ backups: true });
      expect(Number(await h.redis.get(`${h.prefix}cfg:v`))).toBeGreaterThan(before);
      const audits = await auditRows(db, { action: 'storage.member_backups', targetType: AUDIT_TARGET_STORAGE, targetId: member.id });
      expect(audits.map((a) => a.detail)).toEqual([{ name: member.name, on: true }]);
      // On again: nothing written, no audit row.
      expect((await backups(member.id, { baseVersion: view.version, on: true })).statusCode).toBe(200);
      expect(await auditRows(db, { action: 'storage.member_backups', targetType: AUDIT_TARGET_STORAGE, targetId: member.id })).toHaveLength(1);
      // Off needs nothing (the store turned off keeps its switch; no new copy goes there while it is off).
      await recordTest(h, member.id, { atMs: Date.now() - 2 * HOUR });
      const offAnswer = await backups(member.id, { baseVersion: view.version, on: false });
      expect(offAnswer.statusCode, offAnswer.body).toBe(200);
      expect(adminStorageWriteSchema.parse(offAnswer.json()).member.backups).toMatchObject({ on: false, state: null });
      expect((await auditRows(db, { action: 'storage.member_backups', targetType: AUDIT_TARGET_STORAGE, targetId: member.id })).map((a) => a.detail)).toEqual([
        { name: member.name, on: true },
        { name: member.name, on: false },
      ]);
      // The deployment store keeps the backups on its own volume: never marked, never shown with them.
      const zero = await fresh(0);
      expect(zero.backups).toBeNull();
      const primary = await backups(0, { baseVersion: zero.version, on: true });
      expect(primary.statusCode).toBe(409);
      expect(reason(primary)).toBe('primary_locked');
      await expect(db.sql.query('UPDATE storage_members SET backups = true WHERE id = 0')).rejects.toMatchObject({ code: '23514' });
    });

    it('turns the switch off on a store being emptied or abandoned; a removed store answers 404 as the pool\'s other writes there do, never 500', async () => {
      for (const status of [3, 5]) {
        const member = await onMember();
        await recordTest(h, member.id);
        expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true })).statusCode).toBe(200);
        await db.sql.query('UPDATE storage_members SET status = $2 WHERE id = $1', [member.id, status]);
        const answer = await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: false });
        expect(answer.statusCode, answer.body).toBe(200);
        expect(await row<{ backups: boolean }>(db, 'SELECT backups FROM storage_members WHERE id = $1', [member.id])).toEqual({ backups: false });
      }
      const member = await onMember();
      await recordTest(h, member.id);
      expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true })).statusCode).toBe(200);
      const version = (await fresh(member.id)).version;
      await db.sql.query('UPDATE storage_members SET status = 4 WHERE id = $1', [member.id]);
      const off = await backups(member.id, { baseVersion: version, on: false });
      const rename = await put(`/v1/admin/storage/members/${member.id}`, { baseVersion: version, name: 'renamed' });
      for (const answer of [off, rename]) {
        expect(answer.statusCode, answer.body).toBe(404);
        problemSchemaFor('not_found').parse(answer.json());
      }
      expect(await row<{ backups: boolean }>(db, 'SELECT backups FROM storage_members WHERE id = $1', [member.id])).toEqual({ backups: true });
    });

    it('shows no state for a store that is not marked, and turning the switch off clears its last attempt\'s record', async () => {
      const member = await onMember();
      await recordTest(h, member.id);
      // On but not marked: its copies (none) and no state at all.
      expect((await fresh(member.id)).backups).toEqual({ on: false, newestAt: null, sizeBytes: null, copies: 0, state: null, code: null, triedAt: null });
      expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true })).statusCode).toBe(200);
      const key = h.app.keys.storageBackupAttempt(member.id);
      await h.redis.hset(key, 'at', String(Date.now() - 60_000), 'ok', '0', 'code', 'auth', 'fails', '3', 'until', String(Date.now() + HOUR));
      expect((await fresh(member.id)).backups).toMatchObject({ state: 'failing', code: 'auth' });
      // A copy kept from before still shows once it is unmarked.
      await db.sql.query('INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES ($1, $2, 5)', [member.id, fileAt(Date.now() - HOUR)]);
      const off = await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: false });
      expect(off.statusCode, off.body).toBe(200);
      expect(adminStorageWriteSchema.parse(off.json()).member.backups).toMatchObject({ on: false, copies: 1, sizeBytes: 5, state: null, code: null, triedAt: null });
      expect(await h.redis.exists(key)).toBe(0);
      // Marked again: it starts from nothing (no wait carried over).
      expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true })).statusCode).toBe(200);
      expect((await fresh(member.id)).backups).toMatchObject({ on: true, state: 'ok', code: null, triedAt: null });
      await db.sql.query('DELETE FROM storage_backup_copies WHERE member_id = $1', [member.id]);
    });

    it('shows the newest copy (its run\'s time), its size and the state: none, ok, late, failing with its code; no host, name or key on the wire', async () => {
      const member = await onMember();
      await recordTest(h, member.id);
      expect((await backups(member.id, { baseVersion: (await fresh(member.id)).version, on: true })).statusCode).toBe(200);
      const now = Date.now();
      await db.sql.query('DELETE FROM backup_runs');
      const run = async (startedAgoMs: number, finishedAgoMs: number, outcome = 0) =>
        db.sql.query(
          `INSERT INTO backup_runs (started_at, finished_at, outcome, size_bytes, offsite, keep_days)
           VALUES (to_timestamp($1::double precision / 1000), to_timestamp($2::double precision / 1000), $3, 10, 0, 14)`,
          [now - startedAgoMs, now - finishedAgoMs, outcome],
        );
      const copy = async (stampMs: number, size: number) =>
        db.sql.query('INSERT INTO storage_backup_copies (member_id, file, size_bytes) VALUES ($1, $2, $3)', [member.id, fileAt(stampMs), size]);
      // A run that ended an hour ago, not copied yet: within the 2 hours, so not late; nothing there yet.
      await run(HOUR + 10 * 60_000, HOUR);
      expect((await fresh(member.id)).backups).toMatchObject({ on: true, state: 'none', copies: 0, newestAt: null });
      // That run's file copied (stamped when the run began): ok, its time and size shown.
      const stamp = Math.floor((now - HOUR - 10 * 60_000) / 1_000) * 1_000 + 1_000;
      await copy(stamp - 86_400_000, 900);
      await copy(stamp, 1_234_567);
      expect((await fresh(member.id)).backups).toEqual({ on: true, newestAt: new Date(stamp).toISOString(), sizeBytes: 1_234_567, copies: 2, state: 'ok', code: null, triedAt: null });
      // Only the older copy left. A run that failed is never measured: ok.
      await db.sql.query('DELETE FROM backup_runs');
      await db.sql.query('DELETE FROM storage_backup_copies WHERE member_id = $1 AND file = $2', [member.id, fileAt(stamp)]);
      await run(3 * HOUR + 10 * 60_000, 3 * HOUR, 2);
      expect((await fresh(member.id)).backups).toMatchObject({ state: 'ok', copies: 1, sizeBytes: 900 });
      // A done run that ended 3 hours ago, whose file is not there: late.
      await run(3 * HOUR + 10 * 60_000, 3 * HOUR);
      expect((await fresh(member.id)).backups).toMatchObject({ state: 'late', copies: 1, sizeBytes: 900, newestAt: new Date(stamp - 86_400_000).toISOString() });
      // One that ended more than 26 hours ago is no longer measured.
      await db.sql.query('DELETE FROM backup_runs');
      await run(27 * HOUR + 10 * 60_000, 27 * HOUR);
      expect((await fresh(member.id)).backups?.state).toBe('ok');
      await run(3 * HOUR + 10 * 60_000, 3 * HOUR);
      // The last attempt failed (the worker's record): failing, with the pool's code and when.
      const triedAt = now - 5 * 60_000;
      await h.redis.hset(h.app.keys.storageBackupAttempt(member.id), 'at', String(triedAt), 'ok', '0', 'code', 'auth');
      const failing = await fresh(member.id);
      expect(failing.backups).toMatchObject({ state: 'failing', code: 'auth', triedAt: new Date(triedAt).toISOString() });
      // A code outside the list reads as other; a copy proven whole since: no longer failing.
      await h.redis.hset(h.app.keys.storageBackupAttempt(member.id), 'code', 'https://example.com/x');
      expect((await fresh(member.id)).backups).toMatchObject({ state: 'failing', code: 'other' });
      await h.redis.hset(h.app.keys.storageBackupAttempt(member.id), 'ok', '1', 'code', '');
      expect((await fresh(member.id)).backups).toMatchObject({ state: 'late', code: null });
      // Nothing of the store's place or keys, and no file name, rides on the backups view.
      const wire = JSON.stringify(failing.backups);
      for (const secret of [fileAt(stamp - 86_400_000), 'dump.gpg', 'example.com', String(failing.location?.privateBucket ?? 'no-bucket')]) expect(wire).not.toContain(secret);
      await h.redis.del(h.app.keys.storageBackupAttempt(member.id));
      await db.sql.query('DELETE FROM backup_runs');
    });
  });

  it('shows a walk whose next run is delayed as waiting until then; its lease, still held, keeps reading running and refusing a resync until it lapses; nothing waits once it ended', async () => {
    const member = await createStorage(h, owner.accessToken);
    const lease = h.app.keys.storageWalkLease(member.id);
    const startedAt = Date.now() - 3_600_000;
    const record = (extra: Record<string, unknown>) =>
      setState(h, member.id, {
        walk: JSON.stringify({ id: 'w1', mode: 'empty', reason: 'remove', grants: false, startedAt, scanned: 120, copied: 0, skipped: 0, sourceMissing: 0, failed: 2, deleted: 118, held: 0, done: false, endedAt: null, error: null, pass: 0, ...extra }),
      });
    // A pass left deletes unproven: the next run is due in an hour, and the lease is still held until its time-out.
    const waitUntil = Date.now() + 3_600_000;
    await record({ waitUntil });
    await h.redis.set(lease, 'w1', 'PX', 60_000);
    let walk = (await storageMember(h, owner.accessToken, member.id)).walk!;
    expect(walk).toMatchObject({ mode: 'empty', done: false, running: true, waitingUntil: new Date(waitUntil).toISOString() });
    // The lease lapsed while the walk still waits: waiting, the lease no longer held.
    await h.redis.del(lease);
    walk = (await storageMember(h, owner.accessToken, member.id)).walk!;
    expect(walk).toMatchObject({ running: false, waitingUntil: new Date(waitUntil).toISOString() });
    // Its time came and the run took the lease: running, waiting no more.
    await h.redis.set(lease, 'w1', 'PX', 60_000);
    await record({ waitUntil: Date.now() - 1_000 });
    walk = (await storageMember(h, owner.accessToken, member.id)).walk!;
    expect(walk).toMatchObject({ running: true, waitingUntil: null });
    // The run wrote its record without a wait (the worker writes null).
    await record({ waitUntil: null });
    expect((await storageMember(h, owner.accessToken, member.id)).walk).toMatchObject({ running: true, waitingUntil: null });
    // A record from before the field: as before.
    await record({});
    expect((await storageMember(h, owner.accessToken, member.id)).walk).toMatchObject({ running: true, waitingUntil: null });
    // Ended (a stale time left in the record): nothing waits.
    await h.redis.del(lease);
    await record({ done: true, endedAt: Date.now(), waitUntil });
    expect((await storageMember(h, owner.accessToken, member.id)).walk).toMatchObject({ done: true, running: false, waitingUntil: null });

    // A store that is on, its sync walk in its back-off: the wire's running and the resync route agree.
    const on = await createStorage(h, owner.accessToken);
    await recordTest(h, on.id);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [on.id]);
    await setState(h, on.id, {
      walk: JSON.stringify({ id: 'w2', mode: 'sync', reason: 'tick', grants: true, startedAt, scanned: 40, copied: 12, skipped: 0, sourceMissing: 0, failed: 1, deleted: 0, held: 0, done: false, endedAt: null, error: 'timeout', pass: 0, waitUntil }),
    });
    const onLease = h.app.keys.storageWalkLease(on.id);
    await h.redis.set(onLease, 'w2', 'PX', 60_000);
    expect((await storageMember(h, owner.accessToken, on.id)).walk).toMatchObject({ mode: 'sync', running: true, waitingUntil: new Date(waitUntil).toISOString() });
    const refused = await post(`/v1/admin/storage/members/${on.id}/resync`, {});
    expect(refused.statusCode).toBe(409);
    expect(reason(refused)).toBe('walk_running');
    // Once the lease lapsed: not running, and a resync is taken (it takes over the waiting walk).
    await h.redis.del(onLease);
    expect((await storageMember(h, owner.accessToken, on.id)).walk).toMatchObject({ running: false, waitingUntil: new Date(waitUntil).toISOString() });
    const taken = await post(`/v1/admin/storage/members/${on.id}/resync`, {});
    expect(taken.statusCode, taken.body).toBe(202);
    expect(jobs.jobs.find((job) => job.id === storageJobIds.walk(on.id, taken.json<{ walkId: string }>().walkId))?.data).toMatchObject({ mode: 'sync', reason: 'resync' });
  });

  it('refuses to turn on a store whose Test was refused on photo-named keys (request_altered), and shows that step and its code', async () => {
    const member = await createStorage(h, owner.accessToken);
    const state = (body: Record<string, unknown>) => put(`/v1/admin/storage/members/${member.id}/state`, body);
    const steps = [
      ...['connect', 'versioning', 'objectLock', 'marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone'].map((step) => ({ step, ok: true, ms: 12 })),
      { step: 'images', ok: false, ms: 9, code: STORAGE_REQUEST_ALTERED },
      { step: 'rate', ok: true, ms: 0 },
    ];
    await recordTest(h, member.id, { ok: false, tested: false, steps });
    const view = await storageMember(h, owner.accessToken, member.id);
    expect(view.lastTest).toMatchObject({ ok: false, current: true });
    expect(view.lastTest!.steps.map((s) => s.step)).toEqual(steps.map((s) => s.step));
    expect(view.lastTest!.steps.find((s) => s.step === 'images')).toEqual({ step: 'images', ok: false, ms: 9, code: STORAGE_REQUEST_ALTERED });
    expect(field(await state({ baseVersion: view.version, enabled: true, confirmName: member.name }))).toMatchObject({ pointer: '/enabled', code: 'test_required' });
    // Even with the tested version recorded by some other path, a failed last Test keeps it off.
    await recordTest(h, member.id, { ok: false, tested: true, steps });
    expect(field(await state({ baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, enabled: true, confirmName: member.name }))).toMatchObject({ code: 'test_required' });
    expect((await row<{ status: number }>(db, `SELECT status FROM storage_members WHERE id = $1`, [member.id])).status).toBe(1);
  });

  it('queues a Test (one statement), a resync of a member that is on (refused while a walk runs), and refuses a retired store\'s Test', async () => {
    const member = await createStorage(h, owner.accessToken);
    await snapshotHas(h, member.id);
    const test = await post(`/v1/admin/storage/members/${member.id}/test`, {});
    expect(test.statusCode, test.body).toBe(202);
    expect(statements(test)).toBe(1);
    expect(jobsOf(`test.${member.id}.`)).toHaveLength(1);
    expect((await lastAudit(db, { action: 'storage.test', targetType: AUDIT_TARGET_STORAGE, targetId: member.id }))?.detail).toMatchObject({ name: member.name });
    // Member 0 may be tested.
    expect((await post('/v1/admin/storage/members/0/test', {})).statusCode).toBe(202);
    // Resync: only a member that is on.
    expect(field(await post(`/v1/admin/storage/members/${member.id}/resync`, {}))).toMatchObject({ code: 'invalid' });
    await recordTest(h, member.id);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [member.id]);
    await h.redis.set(h.app.keys.storageWalkLease(member.id), 'walk-1', 'PX', 60_000);
    const running = await post(`/v1/admin/storage/members/${member.id}/resync`, {});
    expect(running.statusCode).toBe(409);
    expect(reason(running)).toBe('walk_running');
    await h.redis.del(h.app.keys.storageWalkLease(member.id));
    const resync = await post(`/v1/admin/storage/members/${member.id}/resync`, {});
    expect(resync.statusCode, resync.body).toBe(202);
    expect(statements(resync)).toBeLessThanOrEqual(2);
    const walkId = resync.json<{ walkId: string }>().walkId;
    const poolRev = Number((await row<{ rev: string }>(db, `SELECT rev::text FROM storage_pool WHERE id = 1`)).rev);
    expect(jobs.jobs.find((job) => job.id === storageJobIds.walk(member.id, walkId))?.data).toMatchObject({ mode: 'sync', reason: 'resync', rev: poolRev });
    expect((await post('/v1/admin/storage/members/0/resync', {})).json()).toMatchObject({ reason: 'primary_locked' });
    // An old deployment store has no keys to test.
    const retired = await seedRetired();
    await reloadConfig(h);
    expect(field(await post(`/v1/admin/storage/members/${retired}/test`, {}))).toMatchObject({ code: 'invalid' });
    expect((await post('/v1/admin/storage/members/999/test', {})).statusCode).toBe(404);
  });

  /** An old place of the deployment store (what the worker adds when the store moved): no keys, status 5. */
  async function seedRetired(): Promise<number> {
    const created = await row<{ id: number }>(
      db,
      `INSERT INTO storage_members (id, kind, preset, status, ever_on, copies_until, name, location)
       SELECT coalesce(max(id), 0) + 1, 1, 1, 5, true, now() + interval '1 hour', 'old deployment ' || (coalesce(max(id), 0) + 1), '{"source": "env-old"}'::jsonb FROM storage_members
       RETURNING id`,
    );
    await db.sql.query(`INSERT INTO storage_member_state (member_id) VALUES ($1)`, [created.id]);
    await db.sql.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, $2, 2)`, [randomBytes(32).toString('hex'), created.id]);
    return created.id;
  }

  it('empties and removes a member that is off (the walk after a 10-minute grace), never the primary', async () => {
    const member = await createStorage(h, owner.accessToken);
    const remove = (body: Record<string, unknown>) => post(`/v1/admin/storage/members/${member.id}/remove`, body);
    const view = await storageMember(h, owner.accessToken, member.id);
    expect(view.remove).toMatchObject({ empty: null, wiped: 'not_retired', sameStore: 'not_retired' });
    expect(field(await remove({ baseVersion: view.version, confirmName: 'nope', mode: 'empty' }))).toMatchObject({ code: 'confirm_mismatch' });
    expect(field(await remove({ baseVersion: view.version, confirmName: member.name, mode: 'wiped' }))).toMatchObject({ code: 'invalid' });
    const emptied = await remove({ baseVersion: view.version, confirmName: member.name, mode: 'empty' });
    expect(emptied.statusCode, emptied.body).toBe(200);
    expect(statements(emptied)).toBeLessThanOrEqual(3);
    expect(adminStorageWriteSchema.parse(emptied.json()).member).toMatchObject({ status: 'emptying', role: 'emptying' });
    const walk = jobs.jobs.find((job) => job.name === 'walk' && (job.data as { memberId: number }).memberId === member.id);
    // The remove's rev travels with the walk (a worker whose view still has it off reads the pool again).
    const removedRev = Number((await row<{ rev: string }>(db, `SELECT rev::text FROM storage_pool WHERE id = 1`)).rev);
    expect(walk).toMatchObject({ data: { mode: 'empty', reason: 'remove', rev: removedRev }, options: { delayMs: 600_000 } });
    expect((await lastAudit(db, { action: 'storage.remove', targetType: AUDIT_TARGET_STORAGE, targetId: member.id }))?.detail).toMatchObject({ mode: 'empty', name: member.name });
    // A member that is on is turned off first.
    const on = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [on.id]);
    const onView = await storageMember(h, owner.accessToken, on.id);
    expect(onView.remove.empty).toBe('not_off');
    expect(field(await post(`/v1/admin/storage/members/${on.id}/remove`, { baseVersion: onView.version, confirmName: on.name, mode: 'empty' }))).toMatchObject({ code: 'invalid' });
    const zero = await storageMember(h, owner.accessToken, 0);
    expect((await post('/v1/admin/storage/members/0/remove', { baseVersion: zero.version, confirmName: zero.name, mode: 'empty' })).json()).toMatchObject({ reason: 'primary_locked' });
  });

  it('removes a store never turned on at once, reachable or not, frees its place for a new store, and refuses one that was ever on or is busy (fu-dec1 St-a)', async () => {
    const body = s3Member();
    const member = await createStorage(h, owner.accessToken, body);
    const url = `/v1/admin/storage/members/${member.id}/remove`;
    const remove = async (extra: Record<string, unknown> = {}) =>
      post(url, { baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, confirmName: member.name, mode: 'never_on', ...extra });
    expect(field(await remove({ confirmName: 'nope' }))).toMatchObject({ pointer: '/confirmName', code: 'confirm_mismatch' });
    expect(reason(await post(url, { baseVersion: 'A'.repeat(22), confirmName: member.name, mode: 'never_on' }))).toBe('storage_changed');
    // A walk's lease or a Test's permit on it: refused before anything is read or written.
    const lease = h.app.keys.storageWalkLease(member.id);
    const permits = h.app.keys.storageSemaphore(member.id);
    await h.redis.set(lease, 'walk', 'PX', 60_000);
    const leased = await remove();
    expect(leased.statusCode).toBe(409);
    expect(reason(leased)).toBe('walk_running');
    expect(statements(leased)).toBe(0);
    await h.redis.del(lease);
    await h.redis.zadd(permits, String(Date.now() + 60_000), 'test-holder');
    expect(reason(await remove())).toBe('walk_running');
    await h.redis.del(permits);
    // A store that was ever on is emptied, never removed this way; the primary and an old deployment store neither.
    const used = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET ever_on = true, copies_until = now() WHERE id = $1`, [used.id]);
    const usedView = await storageMember(h, owner.accessToken, used.id);
    expect(reason(await post(`/v1/admin/storage/members/${used.id}/remove`, { baseVersion: usedView.version, confirmName: used.name, mode: 'never_on' }))).toBe('storage_changed');
    const zero = await storageMember(h, owner.accessToken, 0);
    expect(reason(await post('/v1/admin/storage/members/0/remove', { baseVersion: zero.version, confirmName: zero.name, mode: 'never_on' }))).toBe('primary_locked');
    const retired = await seedRetired();
    const retiredView = await storageMember(h, owner.accessToken, retired);
    expect(field(await post(`/v1/admin/storage/members/${retired}/remove`, { baseVersion: retiredView.version, confirmName: retiredView.name, mode: 'never_on' }))).toMatchObject({ pointer: '/mode', code: 'invalid' });

    const queuedBefore = jobs.jobs.length;
    const removed = await remove();
    expect(removed.statusCode, removed.body).toBe(200);
    expect(statements(removed)).toBeLessThanOrEqual(3);
    expect(adminStorageWriteSchema.parse(removed.json()).member).toMatchObject({ id: member.id, status: 'removed' });
    expect(jobs.jobs.length).toBe(queuedBefore);
    const left = await row<{ status: number; secrets: Buffer | null; places: string }>(
      db,
      `SELECT m.status, m.secrets, (SELECT count(p.place) FROM storage_places p WHERE p.member_id = m.id)::text AS places FROM storage_members m WHERE m.id = $1`,
      [member.id],
    );
    expect(left).toEqual({ status: 4, secrets: null, places: '0' });
    expect((await lastAudit(db, { action: 'storage.remove', targetType: AUDIT_TARGET_STORAGE, targetId: member.id }))?.detail).toMatchObject({ mode: 'never_on', name: member.name });
    expect((await storagePage(h, owner.accessToken)).pool!.members.map((m) => m.id)).not.toContain(member.id);
    // The same place can be added again (its old mark, if the Test left one there, is released: the worker's tests).
    const again = await createStorage(h, owner.accessToken, { ...s3Member(), location: body['location'] });
    expect(again.id).not.toBe(member.id);

    // A never-on store stuck emptying (unreachable) is removed the same way once no walk holds it.
    const stuck = await createStorage(h, owner.accessToken);
    const stuckView = await storageMember(h, owner.accessToken, stuck.id);
    expect((await post(`/v1/admin/storage/members/${stuck.id}/remove`, { baseVersion: stuckView.version, confirmName: stuck.name, mode: 'empty' })).statusCode).toBe(200);
    const emptying = await storageMember(h, owner.accessToken, stuck.id);
    expect(emptying.status).toBe('emptying');
    const direct = await post(`/v1/admin/storage/members/${stuck.id}/remove`, { baseVersion: emptying.version, confirmName: stuck.name, mode: 'never_on' });
    expect(direct.statusCode, direct.body).toBe(200);
    expect(adminStorageWriteSchema.parse(direct.json()).member.status).toBe('removed');
  });

  it('says a store that is on is starting until every live process has loaded the settings that turned it on (fu-dec1 St-b)', async () => {
    const member = await createStorage(h, owner.accessToken);
    await recordTest(h, member.id);
    const onRev = Number((await row<{ rev: string }>(db, `SELECT rev::text AS rev FROM storage_pool WHERE id = 1`)).rev);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true, copies_until = NULL WHERE id = $1`, [member.id]);
    await setState(h, member.id, { on_rev: onRev, synced_at: new Date(), walk_started_at: new Date(), synced_from: 0 });
    const reported = async (rev: number) => {
      const key = h.app.keys.providersApplied();
      await h.redis.del(key);
      await h.redis.hset(key, 'worker:w1', JSON.stringify({ atMs: Date.now(), storage: { rev } }), 'api:a1', JSON.stringify({ atMs: Date.now(), storage: { rev: rev + 1 } }));
    };
    // Its first walk is done, but a process still runs on the settings before it was turned on.
    await reported(onRev - 1);
    expect(await storageMember(h, owner.accessToken, member.id)).toMatchObject({ state: 'never', starting: true, inSync: false });
    // Every process has loaded them: the normal states.
    await reported(onRev);
    expect(await storageMember(h, owner.accessToken, member.id)).toMatchObject({ state: 'synced', starting: false, inSync: true });
    // Off: no state, never starting.
    await db.sql.query(`UPDATE storage_members SET status = 1, copies_until = now() WHERE id = $1`, [member.id]);
    await reported(onRev - 1);
    expect(await storageMember(h, owner.accessToken, member.id)).toMatchObject({ state: null, starting: false });
    await h.redis.del(h.app.keys.providersApplied());
  });

  describe('abandon', () => {
    /** A member off and failing for `days`, its last Test failed under its current settings, its last success under them too. */
    async function failing(days: number, body: Record<string, unknown> = s3Member()): Promise<{ id: number; name: string; version: string }> {
      const member = await createStorage(h, owner.accessToken, body);
      // Off since a moment from now: every photo of the test is owed to it.
      await db.sql.query(`UPDATE storage_members SET ever_on = true, copies_until = now() + interval '1 hour' WHERE id = $1`, [member.id]);
      const version = await recordTest(h, member.id, { ok: false, tested: false, steps: [{ step: 'connect', ok: false, ms: 5000, code: 'timeout' }] });
      await setState(h, member.id, { failing_since: new Date(Date.now() - days * 86_400_000), ok_settings_version: version });
      return { id: member.id, name: member.name, version };
    }
    const currentHeldCheck = async () => setState(h, 0, { last_check: JSON.stringify({ at: Date.now(), sampled: 0, missing: 0, mismatched: 0, sourceMissing: 0, heldMissing: 0, heldRestored: 0, heldCheckedAt: Date.now() }) });
    const abandon = async (id: number, name: string, extra: Record<string, unknown> = { copiesMayStay: true }) =>
      post(`/v1/admin/storage/members/${id}/remove`, { baseVersion: (await storageMember(h, owner.accessToken, id)).version, confirmName: name, mode: 'abandon', ...extra });

    it('is refused before 14 days of failure, after a key change and after a settings change (a pin, pathStyle)', async () => {
      await currentHeldCheck();
      const young = await failing(3);
      expect((await abandon(young.id, young.name)).json()).toMatchObject({ reason: 'not_failing_long_enough' });
      expect((await storageMember(h, owner.accessToken, young.id)).remove.abandon).toBe('not_failing_long_enough');
      const keyed = await failing(20);
      const view = await storageMember(h, owner.accessToken, keyed.id);
      expect(view.remove.abandon).toBeNull();
      await put(`/v1/admin/storage/members/${keyed.id}`, { baseVersion: view.version, secrets: { secretAccessKey: `secret-${randomBytes(8).toString('hex')}` } });
      // The Test record is the worker's: it still failed, but under other keys than the last success. The save
      // restarted the failure clock; set back by hand, the change still blocks.
      await recordTest(h, keyed.id, { ok: false, tested: false });
      expect((await abandon(keyed.id, keyed.name)).json()).toMatchObject({ reason: 'not_failing_long_enough' });
      const longAgo = async (id: number) => setState(h, id, { failing_since: new Date(Date.now() - 20 * 86_400_000) });
      await longAgo(keyed.id);
      expect((await abandon(keyed.id, keyed.name)).json()).toMatchObject({ reason: 'changed_since_success' });
      const pathStyle = await failing(20);
      const psView = await storageMember(h, owner.accessToken, pathStyle.id);
      await put(`/v1/admin/storage/members/${pathStyle.id}`, { baseVersion: psView.version, settings: { pathStyle: false } });
      await recordTest(h, pathStyle.id, { ok: false, tested: false });
      await longAgo(pathStyle.id);
      expect((await abandon(pathStyle.id, pathStyle.name)).json()).toMatchObject({ reason: 'changed_since_success' });
      const pinned = await failing(20, ftpMember({ settings: { tls: 'verify' } }));
      const pinView = await storageMember(h, owner.accessToken, pinned.id);
      await put(`/v1/admin/storage/members/${pinned.id}`, { baseVersion: pinView.version, settings: { tls: 'pin', certSha256: 'ef'.repeat(32) } });
      await recordTest(h, pinned.id, { ok: false, tested: false });
      await longAgo(pinned.id);
      expect((await abandon(pinned.id, pinned.name)).json()).toMatchObject({ reason: 'changed_since_success' });
      // A last Test that passed is not a failing store.
      const passed = await failing(20);
      await recordTest(h, passed.id, { ok: true });
      expect((await abandon(passed.id, passed.name)).json()).toMatchObject({ reason: 'not_failing_long_enough' });
    });

    it('waits for the held check: refused while a held object is missing or the check is over a day old', async () => {
      const member = await failing(20);
      await setState(h, 0, { last_check: JSON.stringify({ at: Date.now() - 2 * 86_400_000, heldCheckedAt: Date.now() - 2 * 86_400_000 }) });
      expect((await abandon(member.id, member.name)).json()).toMatchObject({ reason: 'held_objects' });
      expect((await storageMember(h, owner.accessToken, member.id)).remove.abandon).toBe('held_objects');
      await currentHeldCheck();
      await setState(h, 0, { notice: JSON.stringify({ code: 'held_missing', at: Date.now(), count: 1 }) });
      expect((await abandon(member.id, member.name)).json()).toMatchObject({ reason: 'held_objects' });
      await setState(h, 0, { notice: null });
      expect(field(await abandon(member.id, member.name, {}))).toMatchObject({ pointer: '/copiesMayStay', code: 'ack_required' });
      const done = await abandon(member.id, member.name);
      expect(done.statusCode, done.body).toBe(200);
      expect(adminStorageWriteSchema.parse(done.json()).member).toMatchObject({ status: 'abandoned', role: 'abandoned' });
    });

    it('keeps an unencrypted member\'s keys and targets; shreds an encrypted member: data key wiped, targets closed and counted', async () => {
      await currentHeldCheck();
      const user = await seedUser(h);
      const plain = await failing(20);
      const sealed = await failing(20, ftpMember());
      const photos = [h.app.ids.nextId(), h.app.ids.nextId()];
      await db.sql.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, $2::bigint[], ARRAY[1, 1]::smallint[])`, [user.id, photos]);
      const targets = async (id: number) => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM storage_delete_targets WHERE member_id = $1`, [id])).n;
      expect(await targets(plain.id)).toBe(2);
      expect(await targets(sealed.id)).toBe(2);
      expect((await abandon(plain.id, plain.name)).statusCode).toBe(200);
      const plainRow = await row<{ status: number; secrets: Buffer | null }>(db, `SELECT status, secrets FROM storage_members WHERE id = $1`, [plain.id]);
      expect(plainRow.status).toBe(5);
      expect(plainRow.secrets).not.toBeNull();
      expect(await targets(plain.id)).toBe(2);
      expect((await abandon(sealed.id, sealed.name)).statusCode).toBe(200);
      const sealedRow = await row<{ status: number; secrets: Buffer | null; data_key: Buffer | null }>(db, `SELECT status, secrets, data_key FROM storage_members WHERE id = $1`, [sealed.id]);
      expect(sealedRow).toMatchObject({ status: 5, data_key: null });
      expect(sealedRow.secrets).not.toBeNull();
      expect(await targets(sealed.id)).toBe(0);
      expect((await lastAudit(db, { action: 'storage.remove', targetType: AUDIT_TARGET_STORAGE, targetId: sealed.id }))?.detail).toMatchObject({ mode: 'abandon', shredded: 2, copiesMayStay: true, pending: 2 });
      expect(JSON.parse((await h.redis.lrange(h.app.keys.storageRecent(), 0, 0))[0]!)).toMatchObject({ action: 'abandon' });
      // An abandoned member may be emptied once it answers again.
      expect((await storageMember(h, owner.accessToken, plain.id)).remove.empty).toBeNull();
    });
  });

  it('confirms an old deployment store wiped or the same store, under the held rule and with the held acknowledgement when held heads are owed there', async () => {
    const retired = await seedRetired();
    const name = (await row<{ name: string }>(db, `SELECT name FROM storage_members WHERE id = $1`, [retired])).name;
    const view = await storageMember(h, owner.accessToken, retired);
    expect(view).toMatchObject({ role: 'retired', source: 'retired', location: null });
    expect(view.remove).toMatchObject({ empty: 'retired', abandon: 'retired' });
    const send = async (mode: string, extra: Record<string, unknown> = {}) =>
      post(`/v1/admin/storage/members/${retired}/remove`, { baseVersion: (await storageMember(h, owner.accessToken, retired)).version, confirmName: name, mode, ...extra });
    expect(field(await send('empty'))).toMatchObject({ code: 'invalid' });
    // A held head is owed there (the person is under a legal hold).
    const user = await seedUser(h);
    const photo = h.app.ids.nextId();
    await db.sql.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, ARRAY[$2]::bigint[], ARRAY[1]::smallint[])`, [user.id, photo]);
    await db.sql.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [h.app.ids.nextId(), user.id]);
    await setState(h, 0, { last_check: JSON.stringify({ at: Date.now() - 3 * 86_400_000, heldCheckedAt: Date.now() - 3 * 86_400_000 }) });
    expect((await send('wiped', { heldChecked: true })).json()).toMatchObject({ reason: 'held_objects' });
    await setState(h, 0, { last_check: JSON.stringify({ at: Date.now(), heldCheckedAt: Date.now() }) });
    expect(field(await send('wiped'))).toMatchObject({ pointer: '/heldChecked', code: 'ack_required' });
    const wiped = await send('same_store', { heldChecked: true });
    expect(wiped.statusCode, wiped.body).toBe(200);
    expect((await row<{ status: number; places: number; targets: number }>(
      db,
      `SELECT m.status, (SELECT count(*)::int FROM storage_places WHERE member_id = m.id) AS places,
              (SELECT count(*)::int FROM storage_delete_targets WHERE member_id = m.id) AS targets
         FROM storage_members m WHERE m.id = $1`,
      [retired],
    ))).toEqual({ status: 4, places: 0, targets: 0 });
    expect((await lastAudit(db, { action: 'storage.remove', targetType: AUDIT_TARGET_STORAGE, targetId: retired }))?.detail).toMatchObject({ mode: 'same_store', heldChecked: true, dropped: 1, held: 1 });
    // The deployment store's mark body is rewritten by the worker.
    expect(jobs.jobs.some((job) => job.name === 'mark' && (job.data as { memberId: number; reason: string }).memberId === 0 && (job.data as { reason: string }).reason === 'same_store')).toBe(true);
    await db.sql.query(`UPDATE legal_holds SET released_at = now() WHERE user_id = $1`, [user.id]);
  });

  it('writes a new mark only after a Test found it missing, under the settings it was last seen with', async () => {
    const member = await createStorage(h, owner.accessToken);
    const mark = async () => post(`/v1/admin/storage/members/${member.id}/mark`, { baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, confirmName: member.name });
    expect(field(await mark())).toMatchObject({ code: 'invalid' });
    const version = await recordTest(h, member.id, { ok: false, tested: false, steps: [{ step: 'marks', ok: false, ms: 20, code: 'mark_missing' }] });
    expect((await storageMember(h, owner.accessToken, member.id)).markMissing).toBe(true);
    // Never seen under the current keys and settings.
    expect((await mark()).json()).toMatchObject({ reason: 'credentials_changed' });
    await setState(h, member.id, { mark_seen_version: version });
    const done = await mark();
    expect(done.statusCode, done.body).toBe(200);
    expect(statements(done)).toBeLessThanOrEqual(2);
    expect(jobsOf(`mark.${member.id}.`)[0]?.data).toMatchObject({ memberId: member.id, reason: 'reset', settingsVersion: version });
    expect(JSON.parse((await h.redis.lrange(h.app.keys.storageRecent(), 0, 0))[0]!)).toMatchObject({ action: 'mark' });
    const zero = await storageMember(h, owner.accessToken, 0);
    expect((await post('/v1/admin/storage/members/0/mark', { baseVersion: zero.version, confirmName: zero.name })).json()).toMatchObject({ reason: 'primary_locked' });
  });

  it('shows pending deletes (held apart), the alert, the queue and the processes\' revs on the page, within its budget', async () => {
    const member = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [member.id]);
    const held = await seedUser(h);
    const free = await seedUser(h);
    await db.sql.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, ARRAY[$2]::bigint[], ARRAY[1]::smallint[])`, [held.id, h.app.ids.nextId()]);
    await db.sql.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, ARRAY[$2, $3]::bigint[], ARRAY[1, 1]::smallint[])`, [free.id, h.app.ids.nextId(), h.app.ids.nextId()]);
    await db.sql.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 3)`, [h.app.ids.nextId(), held.id]);
    const since = Date.now() - 8 * 86_400_000;
    await h.redis.hset(h.app.keys.storageAlert(), String(member.id), String(since));
    await h.redis.hset(h.app.keys.storageCounters(member.id, new Date().toISOString().slice(0, 10).replaceAll('-', '')), 'copied', '7', 'lastErr', 'timeout', 'lastErrAt', String(Date.now()));
    await h.redis.hset(h.app.keys.storageBreaker(member.id), 'state', 'open', 'openedAt', String(Date.now() - 60_000), 'code', 'connection');
    const { res, pool } = await storagePage(h, owner.accessToken);
    expect(statements(res)).toBe(2);
    const view = pool!.members.find((m) => m.id === member.id)!;
    expect(view.pendingDeletes).toMatchObject({ count: 3, held: 1, capped: false });
    expect(view.pendingDeletes?.oldestAt).toBe(new Date(since).toISOString());
    expect(view.counters.today.copied).toBe(7);
    expect(view.counters.lastError?.code).toBe('timeout');
    expect(view.breaker).toMatchObject({ state: 'open', code: 'connection' });
    expect(view.state).toBe('needsTest');
    expect(pool!.alert.map((a) => a.id)).toContain(member.id);
    expect(pool!.flags).toEqual({ insecure: false, privateAllow: 0, mfaOff: false, backupKeepDays: 14 });
    expect(pool!.queue).not.toBeNull();
    // This process reports the pool rev it holds.
    await reloadConfig(h);
    await h.app.inject({ method: 'GET', url: '/healthz' });
    for (let i = 0; i < 200; i += 1) {
      const raw = await h.redis.hgetall(h.app.keys.providersApplied());
      if (Object.values(raw).some((v) => (JSON.parse(v) as { storage?: { rev: number } }).storage?.rev === h.app.storagePool.current()?.rev)) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const again = adminStoragePoolSchema.parse((await admin(h, '/v1/admin/storage', undefined, { token: owner.accessToken })).json());
    expect(again.applied.some((a) => a.process === 'api' && a.rev === again.rev)).toBe(true);
    await db.sql.query(`UPDATE legal_holds SET released_at = now() WHERE user_id = $1`, [held.id]);
  });

  it('gives the owner\'s dashboard the storage lines; other roles never see them', async () => {
    await h.redis.hset(h.app.keys.storageAlert(), '0', String(Date.now() - 2 * 86_400_000), 'n:0', JSON.stringify([{ code: 'place_changed', at: Date.now() }]));
    await h.app.storagePool.recent({ action: 'create', memberName: 'Dashboard line' });
    const live = await admin(h, '/v1/admin/stats/live', undefined, { token: owner.accessToken });
    expect(live.statusCode, live.body).toBe(200);
    expect(statements(live)).toBe(0);
    const storage = adminStatsLiveSchema.parse(live.json()).storage!;
    expect(storage.alert.find((a) => a.id === 0)).toBeDefined();
    expect(storage.notices).toContainEqual(expect.objectContaining({ memberId: 0, code: 'place_changed' }));
    expect(storage.recent[0]).toMatchObject({ action: 'create', memberName: 'Dashboard line' });
    const other = await admin(h, '/v1/admin/stats/live', undefined, { token: adminRole.accessToken });
    expect(other.statusCode).toBe(200);
    expect(other.json<{ storage?: unknown }>().storage).toBeUndefined();
    await h.redis.hdel(h.app.keys.storageAlert(), '0', 'n:0');
  });

  it('copies an approved photo to every mirror that is on, delayed 6 minutes; a failed enqueue marks them for a sync walk; a rejection wakes the deletes', async () => {
    const mirror = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [mirror.id]);
    await reloadConfig(h);
    await snapshotHas(h, mirror.id, (m) => m.status === 'on');
    const user = await seedUser(h);
    const labelled = await seedPhoto(h, user.id, { status: 2, modFlags: 1 });
    const approve = await admin(h, `/v1/admin/moderation/photos/${labelled}/approve`, { from: 'review' }, { token: owner.accessToken });
    expect(approve.statusCode, approve.body).toBe(200);
    expect(statements(approve)).toBe(2);
    const copy = jobs.jobs.find((job) => job.name === 'copy' && (job.data as { photoId: string }).photoId === labelled && (job.data as { memberId: number }).memberId === mirror.id);
    expect(copy?.id).toMatch(new RegExp(`^copy\\.${mirror.id}\\.${labelled}\\.1\\.a\\d+$`));
    expect(copy).toMatchObject({ queue: 'storage', data: { origin: 'a', blobVer: 1 }, options: { delayMs: 360_000, attempts: 6 } });
    // Rejecting it again: the mirrors' deletes are woken at the end of the grace.
    const reject = await admin(h, `/v1/admin/moderation/photos/${labelled}/reject`, { reason: 'nudity', from: 'approved' }, { token: owner.accessToken });
    expect(reject.statusCode, reject.body).toBe(200);
    expect(statements(reject)).toBe(2);
    expect((await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM storage_delete_targets WHERE photo_id = $1 AND member_id = $2`, [labelled, mirror.id])).n).toBe(1);
    const wake = jobs.jobs.find((job) => job.name === 'delete' && (job.data as { memberId: number }).memberId === mirror.id);
    expect(wake?.options.delayMs).toBeGreaterThanOrEqual(600_000);
    // The queue refuses: the decision stands, the mirrors owe a full sync walk.
    const other = await seedPhoto(h, user.id, { status: 4, position: 1 });
    jobs.failWith = new Error('valkey down');
    const failed = await admin(h, `/v1/admin/moderation/photos/${other}/approve`, { from: 'rejected' }, { token: owner.accessToken });
    jobs.failWith = null;
    expect(failed.statusCode, failed.body).toBe(200);
    expect(failed.json()).toMatchObject({ sideEffects: 'failed', photo: { status: 'approved' } });
    expect(statements(failed)).toBe(3);
    const marked = await row<{ walk_needed_at: Date | null; walk_reason: number | null }>(db, `SELECT walk_needed_at, walk_reason FROM storage_member_state WHERE member_id = $1`, [mirror.id]);
    expect(marked.walk_needed_at).not.toBeNull();
    expect(marked.walk_reason).toBe(1);
    await db.sql.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [mirror.id]);
    await reloadConfig(h);
  });

  it('shows an admin reading the audit log (page and CSV) no location value of a storage row', async () => {
    const body = s3Member();
    const member = await createStorage(h, owner.accessToken, body);
    const location = body['location'] as { privateBucket: string; mediaBucket: string };
    const page = await admin(h, `/v1/admin/audit?targetType=storage&target=${member.id}`, undefined, { token: adminRole.accessToken });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.body).toContain('storage.member_create');
    const csv = await admin(h, '/v1/admin/audit/export', { targetType: 'storage', target: String(member.id) }, { token: adminRole.accessToken });
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.body).toContain('storage.member_create');
    for (const text of [page.body, csv.body]) {
      for (const value of ['s3.example.com', location.privateBucket, location.mediaBucket]) expect(text).not.toContain(value);
    }
  });

  // ─── review round 1 ─────────────────────────────────────────────────────

  it('cannot be abandoned by breaking a member, waiting 14 days and restoring its settings (review r1 #4)', async () => {
    await setState(h, 0, { last_check: JSON.stringify({ at: Date.now(), heldCheckedAt: Date.now() }), notice: null });
    const member = await createStorage(h, owner.accessToken, s3Member({ settings: { pathStyle: true } }));
    await db.sql.query(`UPDATE storage_members SET ever_on = true, copies_until = now() + interval '1 hour' WHERE id = $1`, [member.id]);
    const good = await recordTest(h, member.id, { ok: true });
    await setState(h, member.id, { ok_settings_version: good });
    const save = async (settings: Record<string, unknown>) =>
      put(`/v1/admin/storage/members/${member.id}`, { baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, settings });
    const abandon = async () =>
      post(`/v1/admin/storage/members/${member.id}/remove`, { baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, confirmName: member.name, mode: 'abandon', copiesMayStay: true });
    const failingSince = async () => (await row<{ f: Date | null }>(db, `SELECT failing_since AS f FROM storage_member_state WHERE member_id = $1`, [member.id])).f;
    // Broken on purpose, a failed Test under the broken settings, and the failure clock 20 days old.
    expect((await save({ pathStyle: false })).statusCode).toBe(200);
    expect(await versionOf(h, member.id)).not.toBe(good);
    await recordTest(h, member.id, { ok: false, tested: false, steps: [{ step: 'connect', ok: false, ms: 20, code: 'connection' }] });
    await setState(h, member.id, { failing_since: new Date(Date.now() - 20 * 86_400_000) });
    expect((await storageMember(h, owner.accessToken, member.id)).remove.abandon).toBe('changed_since_success');
    // Restored: the version of the last success again, but the save restarts the clock.
    expect((await save({ pathStyle: true })).statusCode).toBe(200);
    expect(await versionOf(h, member.id)).toBe(good);
    expect(await failingSince()).toBeNull();
    const refused = await abandon();
    expect(refused.statusCode).toBe(409);
    expect(reason(refused)).toBe('not_failing_long_enough');
    // Even with the clock set back by hand: the failed Test did not run under these settings.
    await setState(h, member.id, { failing_since: new Date(Date.now() - 20 * 86_400_000) });
    const still = await abandon();
    expect(still.statusCode).toBe(409);
    expect(reason(still)).toBe('changed_since_success');
    expect((await row<{ status: number }>(db, `SELECT status FROM storage_members WHERE id = $1`, [member.id])).status).toBe(1);
  });

  it('keeps an ArvanCloud member to encrypted copies of the largest size (review r1 #9, #49)', async () => {
    const arvan = (location: Record<string, unknown>) =>
      s3Member({ type: 'arvan', location: { region: 'ir-central1', privateBucket: `arv-p-${randomBytes(3).toString('hex')}`, mediaBucket: `arv-m-${randomBytes(3).toString('hex')}`, ...location } });
    const all = await post('/v1/admin/storage/members', arvan({ copies: 'all' }));
    expect(all.statusCode, all.body).toBe(422);
    expect(field(all)).toMatchObject({ pointer: '/location/copies' });
    const plain = await post('/v1/admin/storage/members', arvan({ encrypt: false }));
    expect(plain.statusCode).toBe(422);
    expect(field(plain)).toMatchObject({ pointer: '/location/encrypt' });
    const created = await post('/v1/admin/storage/members', arvan({}));
    expect(created.statusCode, created.body).toBe(201);
    expect(adminStorageWriteSchema.parse(created.json()).member).toMatchObject({ type: 'arvan', encrypt: true, copies: 'largest' });
  });

  it('lists the deployment store\'s audit rows (its Test, a held object restored) on the audit page and in the CSV (review r1 #29)', async () => {
    const zero = await storageMember(h, owner.accessToken, 0);
    expect(zero.id).toBe(0);
    const test = await post('/v1/admin/storage/members/0/test', {});
    expect(test.statusCode, test.body).toBeLessThan(300);
    await storageHeldRestored(db.sql, { auditId: h.app.ids.nextId(), primaryId: 0, sourceMemberId: 1, count: 2 });
    for (const session of [owner, adminRole]) {
      const page = await admin(h, '/v1/admin/audit', undefined, { token: session.accessToken });
      expect(page.statusCode, page.body).toBe(200);
      expect(page.body).toContain('storage.held_restore');
      const csv = await admin(h, '/v1/admin/audit/export', {}, { token: session.accessToken });
      expect(csv.statusCode, csv.body).toBe(200);
      expect(csv.body).toContain('storage.held_restore');
    }
    const byTarget = await admin(h, '/v1/admin/audit?targetType=storage&target=0', undefined, { token: owner.accessToken });
    expect(byTarget.statusCode, byTarget.body).toBe(200);
    const items = byTarget.json<{ items: { action: string; targetRef: string | null }[] }>().items;
    expect(items.map((item) => item.action)).toEqual(expect.arrayContaining(['storage.test', 'storage.held_restore']));
    expect(items.every((item) => item.targetRef === '0')).toBe(true);
    // Member 0 only for storage rows: elsewhere 0 is still not an id.
    expect((await admin(h, '/v1/admin/audit?targetType=user&target=0', undefined, { token: owner.accessToken })).statusCode).toBe(400);
  });

  it('shows the oldest delete still owed to a member kept out of the alert (an abandoned store) on its card (review r1 #51)', async () => {
    const member = await createStorage(h, owner.accessToken);
    await db.sql.query(`UPDATE storage_members SET status = 5, ever_on = true WHERE id = $1`, [member.id]);
    const user = await seedUser(h);
    await db.sql.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, ARRAY[$2]::bigint[], ARRAY[1]::smallint[])`, [user.id, h.app.ids.nextId()]);
    const since = Date.now() - 40 * 86_400_000;
    await h.redis.hset(h.app.keys.storageAlert(), `a:${member.id}`, String(since));
    const { pool } = await storagePage(h, owner.accessToken);
    const view = pool!.members.find((m) => m.id === member.id)!;
    expect(view.role).toBe('abandoned');
    expect(view.pendingDeletes?.oldestAt).toBe(new Date(since).toISOString());
    expect(pool!.alert.map((a) => a.id)).not.toContain(member.id);
    await h.redis.hdel(h.app.keys.storageAlert(), `a:${member.id}`);
  });

  it('drops a member\'s repair set when it is turned off (review r1 #28)', async () => {
    const member = await createStorage(h, owner.accessToken);
    await recordTest(h, member.id);
    const on = await put(`/v1/admin/storage/members/${member.id}/state`, { baseVersion: (await storageMember(h, owner.accessToken, member.id)).version, enabled: true, confirmName: member.name });
    expect(on.statusCode, on.body).toBe(200);
    await h.redis.sadd(h.app.keys.storageRepair(member.id), '210000000000000000.1');
    await h.redis.set(h.app.keys.storageRepairOverflow(member.id), '1');
    const off = await put(`/v1/admin/storage/members/${member.id}/state`, { baseVersion: adminStorageWriteSchema.parse(on.json()).member.version, enabled: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(await h.redis.exists(h.app.keys.storageRepair(member.id), h.app.keys.storageRepairOverflow(member.id))).toBe(0);
  });

  describe('with the deployment store configured (S3_*)', () => {
    let e: AdminHarness;
    let eOwner: AdminSession;
    let eDelegated: AdminSession;

    beforeAll(async () => {
      e = await startAdminHarness(db, {
        S3_ENDPOINT: 'https://primary.example.com',
        S3_BUCKET_PRIVATE: 'env-uploads',
        S3_BUCKET_MEDIA: 'env-media',
        S3_ACCESS_KEY_ID: 'AKIDENVSTORE0001',
        S3_SECRET_ACCESS_KEY: `env-secret-${randomBytes(12).toString('hex')}`,
      }, { jobs: new MemoryJobProducer(), providers: { reportEveryMs: 60_000 } });
      eOwner = await adminAs(e, 'superadmin');
      eDelegated = await adminAs(e, 'marketing');
    }, 120_000);

    afterAll(async () => {
      await e?.close();
    });

    it('serves the deployment store\'s secret keys on the providers page as keyed fingerprints only (review r1 #5)', async () => {
      const env = e.app.config.storage!;
      const res = await admin(e, '/v1/admin/providers', undefined, { token: eDelegated.accessToken });
      expect(res.statusCode, res.body).toBe(200);
      const storage = res.json<{ readOnly: { storage: { accessKeyId: { fingerprint: string | null }; secretAccessKey: { set: boolean; fingerprint: string | null } } } }>().readOnly.storage;
      expect(storage.accessKeyId.fingerprint).toBe(sha12(env.accessKeyId));
      expect(storage.secretAccessKey.set).toBe(true);
      expect(res.body).not.toContain(sha12(env.secretAccessKey));
      expect(res.body).not.toContain(env.secretAccessKey);
      // The same keyed fingerprint as the storage page's member 0.
      const zero = await storageMember(e, eOwner.accessToken, 0);
      expect(storage.secretAccessKey.fingerprint).toBe(zero.secrets['secretAccessKey']?.fingerprint);
    });

    it('neither turns on nor empties a member holding one of the deployment store\'s places, nor any while its place holds another mark (review r1 #48)', async () => {
      const member = await createStorage(e, eOwner.accessToken);
      const media = envMemberPlaces(e.app.config.storage!).find((place) => place.role === 'media')!;
      await db.sql.query(`DELETE FROM storage_places WHERE place = $1`, [media.hash]);
      await db.sql.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, $2, 2)`, [media.hash, member.id]);
      await recordTest(e, member.id);
      const turnOn = async () => admin(e, `/v1/admin/storage/members/${member.id}/state`, { baseVersion: (await storageMember(e, eOwner.accessToken, member.id)).version, enabled: true, confirmName: member.name }, { token: eOwner.accessToken, method: 'PUT' });
      const empty = async () => admin(e, `/v1/admin/storage/members/${member.id}/remove`, { baseVersion: (await storageMember(e, eOwner.accessToken, member.id)).version, confirmName: member.name, mode: 'empty' }, { token: eOwner.accessToken });
      for (const res of [await turnOn(), await empty()]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(reason(res)).toBe('primary_place');
      }
      await db.sql.query(`DELETE FROM storage_places WHERE place = $1`, [media.hash]);
      // The deployment store's start found another mark at its place: no member is turned on or emptied until it is solved.
      await setState(e, 0, { notice: JSON.stringify({ code: 'location_conflict', at: Date.now() }) });
      for (const res of [await turnOn(), await empty()]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(reason(res)).toBe('primary_place');
      }
      await setState(e, 0, { notice: null });
      const on = await turnOn();
      expect(on.statusCode, on.body).toBe(200);
      expect((await admin(e, `/v1/admin/storage/members/${member.id}/state`, { baseVersion: adminStorageWriteSchema.parse(on.json()).member.version, enabled: false }, { token: eOwner.accessToken, method: 'PUT' })).statusCode).toBe(200);
    });

    it('holds back only the members a conflict at the deployment store\'s place names, and every member while it names none; the notice cleared, they are turned on again (review r2 #2)', async () => {
      const named = await createStorage(e, eOwner.accessToken);
      const other = await createStorage(e, eOwner.accessToken);
      for (const m of [named, other]) await recordTest(e, m.id);
      const turnOn = async (m: { id: number; name: string }) =>
        admin(e, `/v1/admin/storage/members/${m.id}/state`, { baseVersion: (await storageMember(e, eOwner.accessToken, m.id)).version, enabled: true, confirmName: m.name }, { token: eOwner.accessToken, method: 'PUT' });
      const turnOff = async (m: { id: number }, version: string) =>
        admin(e, `/v1/admin/storage/members/${m.id}/state`, { baseVersion: version, enabled: false }, { token: eOwner.accessToken, method: 'PUT' });
      const empty = async (m: { id: number; name: string }) =>
        admin(e, `/v1/admin/storage/members/${m.id}/remove`, { baseVersion: (await storageMember(e, eOwner.accessToken, m.id)).version, confirmName: m.name, mode: 'empty' }, { token: eOwner.accessToken });
      // The worker found the named member's mark at the deployment store's place (with another notice beside it).
      await setState(e, 0, { notice: JSON.stringify([{ code: 'primary_versioning', at: Date.now() }, { code: 'location_conflict', at: Date.now(), members: [named.id] }]) });
      for (const res of [await turnOn(named), await empty(named)]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(reason(res)).toBe('primary_place');
      }
      const otherOn = await turnOn(other);
      expect(otherOn.statusCode, otherOn.body).toBe(200);
      expect((await turnOff(other, adminStorageWriteSchema.parse(otherOn.json()).member.version)).statusCode).toBe(200);
      // A foreign deployment's mark: the notice names nobody, and every member waits.
      await setState(e, 0, { notice: JSON.stringify({ code: 'location_conflict', at: Date.now() }) });
      for (const res of [await turnOn(other), await turnOn(named)]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(reason(res)).toBe('primary_place');
      }
      // The worker's next check (or a Test of the deployment store) found the place clean and cleared the notice.
      await setState(e, 0, { notice: JSON.stringify([{ code: 'primary_versioning', at: Date.now() }]) });
      for (const m of [named, other]) {
        const on = await turnOn(m);
        expect(on.statusCode, on.body).toBe(200);
        expect((await turnOff(m, adminStorageWriteSchema.parse(on.json()).member.version)).statusCode).toBe(200);
      }
      await setState(e, 0, { notice: null });
    });
  });

  it('refuses a 101st member', async () => {
    await db.sql.query(
      `INSERT INTO storage_members (id, kind, preset, status, ever_on, name, location, secrets)
       SELECT n, 1, 1, 1, false, 'filler ' || n, jsonb_build_object('endpoint', 'https://s3.example.com', 'privateBucket', 'f' || n, 'mediaBucket', 'g' || n), '\\x7b7d'::bytea
         FROM generate_series((SELECT max(id) + 1 FROM storage_members), 150) n`,
    );
    const full = await post('/v1/admin/storage/members', s3Member());
    expect(field(full)).toMatchObject({ code: 'pool_full' });
    await db.sql.query(`UPDATE storage_members SET status = 4, secrets = NULL WHERE name LIKE 'filler %'`);
  });
});
