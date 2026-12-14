import { randomBytes } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { userChannel } from '@app/shared';
import {
  ADMIN_EXPORT_RECORD_SECONDS,
  EXPORT_EVERY_SECONDS,
  FakeObjectStorage,
  FakeRealtimePublisher,
  IdGenerator,
  createKeys,
  createPublicIds,
  adminExportKeysOf,
  adminExportLimitKey,
  adminExportObjectKey,
  adminExportRequestValue,
  adminExportStoredValue,
  exportObjectKey,
  parseAdminExportRecord,
  parseExportReady,
  photoVariantKey,
  type ExportData,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { exportJob, removeAdminExports } from '../src/export/job.js';
import { buildZip } from '../src/export/zip.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The data export: the ZIP writer on its own, then the `account/export` job
 * against PostgreSQL and Valkey with an in-memory object store: what goes in
 * the archive (the person's own data only), the link announced over
 * realtime, a retry after the upload, the removal once the link ran out;
 * then the same job in its admin mode (own prefix and keys, `about.json`,
 * the messages only with the chat permission, the support requests only with
 * the support permission, nothing announced, the admin's count given back
 * once when it is given up), and the removal of every admin export of a
 * person.
 */

/** Reads a ZIP back through its central directory, checking every CRC. */
function readZip(archive: Buffer): Map<string, Buffer> {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(0);
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const sum = archive.readUInt32LE(at + 16);
    const size = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    expect(flags & 0x0800).toBe(0x0800);
    expect(archive.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const body = archive.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    expect(crc32(data) >>> 0, name).toBe(sum);
    out.set(name, data);
    at += 46 + nameLength;
  }
  return out;
}

describe('the ZIP writer', () => {
  it('deflates text, stores pictures as they are, and reads back with every CRC right', () => {
    const picture = randomBytes(2_000);
    const archive = buildZip([
      { name: 'account.json', data: Buffer.from(JSON.stringify({ name: 'Négar نگار' })) },
      { name: 'photos/1.webp', data: picture, compress: false },
      { name: 'empty.json', data: new Uint8Array() },
    ]);
    const entries = readZip(archive);
    expect([...entries.keys()]).toEqual(['account.json', 'photos/1.webp', 'empty.json']);
    expect(JSON.parse(entries.get('account.json')!.toString('utf8'))).toEqual({ name: 'Négar نگار' });
    expect(entries.get('photos/1.webp')!.equals(picture)).toBe(true);
    expect(entries.get('empty.json')!.length).toBe(0);
  });

  it('refuses names that could leave the archive, and a name twice', () => {
    for (const name of ['../x', '/etc/passwd', 'a//b', 'a\\b', '', 'photos/..']) {
      expect(() => buildZip([{ name, data: new Uint8Array(1) }]), name).toThrow(/not a safe entry name/);
    }
    expect(() => buildZip([{ name: 'a', data: new Uint8Array(1) }, { name: 'a', data: new Uint8Array(1) }])).toThrow(/twice/);
  });
});

describe.skipIf(!hasDatabase || !hasRedis)('the account/export job (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let storage: FakeObjectStorage;
  let realtime: FakeRealtimePublisher;
  let context: JobContext;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  let workerRole: Awaited<ReturnType<typeof loginRole>>;

  beforeAll(async () => {
    await ensureGroupRoles();
    workerRole = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(workerRole.name, workerRole.password), applicationName: 'export-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    storage = new FakeObjectStorage();
    const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    realtime = new FakeRealtimePublisher();
    const services: WorkerServices = { pg, cache: redis, ids, keys, publicIds, realtime, media, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'export-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
  }, 90_000);

  afterAll(async () => {
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await workerRole?.drop();
  });

  type FakeJob = Job<ExportData> & { delayedUntil?: number };
  function fakeJob(data: ExportData): FakeJob {
    const job = {
      name: 'export',
      data,
      id: `export.${data.exportId}`,
      async updateData(next: ExportData) {
        job.data = next;
      },
      async moveToDelayed(timestamp: number) {
        job.delayedUntil = timestamp;
      },
    } as unknown as FakeJob;
    return job;
  }

  async function person(name: string, status = 3): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, $2, DATE '1994-05-17', 2, 'IR', 30)`, [id, status]);
    await db.admin.query(`INSERT INTO profiles (user_id, display_name, about) VALUES ($1, $2, 'Tea and mountains.')`, [id, name]);
    return id;
  }

  async function match(a: string, b: string, state = 1): Promise<string> {
    const [lo, hi] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by) VALUES ($1, $2, $3, 1, $4::smallint, CASE WHEN $4::smallint = 1 THEN NULL ELSE now() END, CASE WHEN $4::smallint = 1 THEN NULL ELSE 3 END)`,
      [id, lo, hi, state],
    );
    return id;
  }

  async function message(matchId: string, senderId: string, body: string): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, $4)`, [matchId, id, senderId, body]);
    return id;
  }

  it('puts the person’s own data in a ZIP, announces a 24-hour link, and removes the archive when it runs out', async () => {
    const me = await person('Mina');
    await db.admin.query(`UPDATE profiles SET instagram = 'mina.tea', spotify = 'playlist:37i9dQZF1DXcBWIGoYBM5M' WHERE user_id = $1`, [me]);
    const peer = await person('Peyman Secret');
    const blocker = await person('Bahar Hidden');
    const active = await match(me, peer);
    const blocked = await match(me, blocker, 3);
    const mine = [await message(active, me, 'hello from me'), await message(blocked, me, 'are you there?')];
    await message(active, peer, 'a reply that is not mine');
    // Two photos, one approved with its variants in the media bucket, one rejected.
    const photo = ids.nextId();
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, 0, 3, 10, 10, 2)`, [photo, me]);
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status, reject_reason, width, height) VALUES ($1, $2, 1, 4, 1, 10, 10)`, [ids.nextId(), me]);
    const picture = randomBytes(512);
    await storage.putObject('media', photoVariantKey(photo, 2, 1080), picture, { contentType: 'image/webp' });
    // A purchase of the person's, with its store token (which never goes in the archive).
    await db.admin.query(
      `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, product_ref, store, kind, state, token_hash, token, order_id)
       SELECT $1, $2, now(), now() + interval '30 days', p.id, p.store, p.kind, 2, sha256('tok-secret-123456'::bytea), 'tok-secret-123456', 'GPA.1234'
         FROM store_products p ORDER BY p.id LIMIT 1`,
      [ids.nextId(), me],
    );

    // A support request: the person's words and the team's answer go in; the team's note and the admin's name never.
    const admin = (await db.admin.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('agent@example.com', 'Agent Shirin', '$argon2id$x') RETURNING id`)).rows[0]!.id;
    const ticket = ids.nextId();
    await db.admin.query(`INSERT INTO support_tickets (id, user_id, category, subject, status, due_at, assigned_to) VALUES ($1, $2, 2, 'Plan', 2, NULL, $3)`, [ticket, me, admin]);
    await db.admin.query(`INSERT INTO support_messages (id, ticket_id, body) VALUES ($1, $2, 'my plan is gone')`, [ids.nextId(), ticket]);
    await db.admin.query(`INSERT INTO support_messages (id, ticket_id, author_admin, kind, body) VALUES ($1, $2, $3, 2, 'internal: refunded by hand')`, [ids.nextId(), ticket, admin]);
    await db.admin.query(`INSERT INTO support_messages (id, ticket_id, author_admin, body) VALUES ($1, $2, $3, 'it is back now')`, [ids.nextId(), ticket, admin]);

    const exportId = ids.nextId();
    const job = fakeJob({ userId: me, exportId });
    const startedAt = Date.now();
    const { result, tally } = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
    // Announced, then delayed until the link runs out (the same job removes the archive then).
    expect(result).toBeInstanceOf(DelayedError);
    expect(tally.statements).toBe(3);
    expect(job.data.stored?.key).toBe(exportObjectKey(exportId));
    expect(job.data.published).toBe(true);
    const expiresAtMs = job.data.stored!.expiresAtMs;
    expect(expiresAtMs - startedAt).toBeGreaterThanOrEqual(24 * 3_600_000 - 5_000);
    expect(job.delayedUntil).toBe(expiresAtMs);
    // What GET /v1/me/export reads: this export, stored, with its link's end, kept for the week.
    expect(parseExportReady(await redis.get(keys.exportReady(me)))).toEqual({ id: exportId, exp: expiresAtMs });
    expect(await redis.ttl(keys.exportReady(me))).toBeGreaterThan(EXPORT_EVERY_SECONDS - 60);

    const stored = await storage.getObject('uploads', `exports/${exportId}.zip`);
    expect(stored).not.toBeNull();
    const entries = readZip(Buffer.from(stored!));
    expect([...entries.keys()].sort()).toEqual(['account.json', 'conversations.json', 'messages.json', 'photos/1.webp', 'purchases.json', 'support.json']);
    const support = JSON.parse(entries.get('support.json')!.toString('utf8')) as { requests: { id: string; category: string; subject: string; status: string; messages: { from: string; body: string }[] }[] };
    expect(support.requests).toEqual([
      expect.objectContaining({ id: ticket, category: 'billing', subject: 'Plan', status: 'answered', messages: [expect.objectContaining({ from: 'you', body: 'my plan is gone' }), expect.objectContaining({ from: 'team', body: 'it is back now' })] }),
    ]);
    expect(entries.get('photos/1.webp')!.equals(picture)).toBe(true);
    const account = JSON.parse(entries.get('account.json')!.toString('utf8')) as unknown;
    expect(account).toMatchObject({
      account: { status: 'active', country: 'IR', birthDate: '1994-05-17' },
      profile: { displayName: 'Mina', about: 'Tea and mountains.', instagram: 'mina.tea', spotify: 'playlist:37i9dQZF1DXcBWIGoYBM5M' },
    });
    // A block reads as an ended conversation, like any other end.
    const conversations = JSON.parse(entries.get('conversations.json')!.toString('utf8')) as { conversationId: string; state: string }[];
    expect(conversations.map((c) => [c.conversationId, c.state])).toEqual([
      [active, 'active'],
      [blocked, 'ended'],
    ]);
    const messages = JSON.parse(entries.get('messages.json')!.toString('utf8')) as { conversationId: string; messages: { id: string; kind: string; body: string }[] }[];
    expect(messages.flatMap((c) => c.messages.map((m) => m.id))).toEqual(mine);
    expect(messages[0]!.messages[0]).toMatchObject({ kind: 'text', body: 'hello from me' });
    const purchases = JSON.parse(entries.get('purchases.json')!.toString('utf8')) as { purchases: unknown[] };
    expect(purchases.purchases).toHaveLength(1);
    expect(purchases.purchases[0]).toMatchObject({ orderId: 'GPA.1234', state: 2 });
    // Nothing of anybody else, and no store token or internal id of the person.
    const text = [...entries].filter(([name]) => name.endsWith('.json')).map(([, data]) => data.toString('utf8')).join('\n');
    for (const leaked of [peer, blocker, me, publicIds.user.encode(peer), publicIds.user.encode(blocker), 'Peyman', 'Bahar', 'a reply that is not mine', 'tok-secret', 'internal: refunded', 'Shirin', 'agent@example.com']) {
      expect(text, leaked).not.toContain(leaked);
    }

    // The link, over realtime, to the person only.
    const events = realtime.on(userChannel(publicIds.user.encode(me))).filter((e) => e.t === 'account');
    expect(events).toHaveLength(1);
    expect(events[0]!.id).toBe(job.data.stored!.eventId);
    const announced = events[0]!.d as { status: string; export: { url: string; expiresAt: string } };
    expect(announced.status).toBe('active');
    expect(announced.export.url).toContain(`exports/${exportId}.zip`);
    expect(announced.export.expiresAt).toBe(new Date(expiresAtMs).toISOString());

    // Woken early: it waits again, touching nothing.
    const early = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
    expect(early.result).toBeInstanceOf(DelayedError);
    expect(early.tally.statements).toBe(0);
    expect(await storage.getObject('uploads', `exports/${exportId}.zip`)).not.toBeNull();
    // Past the link's end: the archive goes.
    job.data = { ...job.data, stored: { ...job.data.stored!, expiresAtMs: Date.now() - 1 } };
    expect(await exportJob(job, context)).toEqual({ outcome: 'removed' });
    expect(await storage.getObject('uploads', `exports/${exportId}.zip`)).toBeNull();
  });

  it('announces the same archive under the same event id when the worker died after the upload', async () => {
    const me = await person('Sara');
    const exportId = ids.nextId();
    const job = fakeJob({ userId: me, exportId });
    // The first run dies right after recording the upload.
    let first = true;
    const dying = Object.assign(Object.create(Object.getPrototypeOf(job) as object) as object, job, {
      async updateData(next: ExportData) {
        job.data = next;
        if (first && next.stored && !next.published) {
          first = false;
          throw new Error('the worker died');
        }
      },
    }) as FakeJob;
    await expect(exportJob(dying, context)).rejects.toThrow('the worker died');
    const eventId = job.data.stored!.eventId;
    expect(realtime.on(userChannel(publicIds.user.encode(me))).filter((e) => e.t === 'account')).toHaveLength(0);
    // The retry publishes (reading the status once), without building the archive again.
    const retry = await statementCounter.measure(() => exportJob(fakeJob(job.data), context).catch((error: unknown) => error));
    expect(retry.result).toBeInstanceOf(DelayedError);
    expect(retry.tally.statements).toBe(1);
    expect(realtime.on(userChannel(publicIds.user.encode(me))).filter((e) => e.t === 'account').map((e) => e.id)).toEqual([eventId]);
  });

  it('exports nothing for an account deleted meanwhile', async () => {
    const gone = await person('Gone');
    await db.admin.query(`UPDATE users SET status = 7, deleted_at = now(), deleted_via = 1 WHERE id = $1`, [gone]);
    const exportId = ids.nextId();
    expect(await exportJob(fakeJob({ userId: gone, exportId }), context)).toEqual({ outcome: 'missing' });
    expect(await storage.getObject('uploads', `exports/${exportId}.zip`)).toBeNull();
    expect(await redis.exists(keys.exportReady(gone))).toBe(0);
  });

  describe('for an admin', () => {
    const part = (messages: boolean, support: boolean) => `m${messages ? 1 : 0}s${support ? 1 : 0}`;

    /** The API's request record, as `POST /v1/admin/users/{id}/export` writes it. */
    async function requested(userId: string, exportId: string, messages: boolean, support = true, earlier?: string[]): Promise<void> {
      await redis.set(
        keys.adminExportRequest(userId, part(messages, support)),
        adminExportRequestValue({ id: exportId, by: { id: 1, name: 'Admin One' }, m: messages, s: support, ...(earlier ? { p: earlier } : {}) }),
        'EX',
        ADMIN_EXPORT_RECORD_SECONDS,
      );
    }

    const recordOf = async (userId: string, messages: boolean, support = true) => parseAdminExportRecord(await redis.get(keys.adminExportRecord(userId, part(messages, support))));

    async function seeded(name: string): Promise<{ me: string; mine: string[] }> {
      const me = await person(name);
      const peer = await person(`${name} Peer`);
      const conversation = await match(me, peer);
      const mine = [await message(conversation, me, `${name}: hello`)];
      await message(conversation, peer, 'not mine');
      return { me, mine };
    }

    it('with the chat permission: the same archive and about.json, under its own prefix and keys, announced to nobody, removed a day after', async () => {
      const { me, mine } = await seeded('Leila');
      const exportId = ids.nextId();
      await requested(me, exportId, true);
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: true, support: true } });
      const startedAt = Date.now();
      const { result, tally } = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
      expect(result).toBeInstanceOf(DelayedError);
      // The account, a page of messages, the support requests: as the person's own.
      expect(tally.statements).toBe(3);
      expect(job.data.stored?.key).toBe(adminExportObjectKey(exportId));
      expect(job.data.stored?.key).toBe(`admin-exports/${exportId}.zip`);
      expect(job.data.published).toBe(true);
      const removeAtMs = job.data.stored!.expiresAtMs;
      expect(removeAtMs - startedAt).toBeGreaterThanOrEqual(24 * 3_600_000 - 5_000);
      expect(removeAtMs - startedAt).toBeLessThanOrEqual(24 * 3_600_000 + 5_000);
      expect(job.delayedUntil).toBe(removeAtMs);
      // What GET /v1/admin/users/{id}/export reads, kept past the removal.
      expect(await recordOf(me, true)).toEqual({ id: exportId, exp: removeAtMs });
      expect(await redis.ttl(keys.adminExportRecord(me, 'm1s1'))).toBeGreaterThan(ADMIN_EXPORT_RECORD_SECONDS - 60);
      // The person's own export is neither used nor replaced, and nothing reaches them.
      expect(await redis.exists(keys.exportRequest(me), keys.exportReady(me))).toBe(0);
      expect(await storage.getObject('uploads', exportObjectKey(exportId))).toBeNull();
      expect(realtime.on(userChannel(publicIds.user.encode(me)))).toHaveLength(0);

      const entries = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${exportId}.zip`))!));
      expect([...entries.keys()].sort()).toEqual(['about.json', 'account.json', 'conversations.json', 'messages.json', 'purchases.json', 'support.json']);
      expect([...entries.keys()][0]).toBe('about.json');
      const about = JSON.parse(entries.get('about.json')!.toString('utf8')) as { messages: boolean; support: boolean; createdAt: string };
      expect(about.messages).toBe(true);
      expect(about.support).toBe(true);
      expect(Date.parse(about.createdAt)).toBeGreaterThanOrEqual(startedAt - 1_000);
      const messages = JSON.parse(entries.get('messages.json')!.toString('utf8')) as { messages: { id: string }[] }[];
      expect(messages.flatMap((c) => c.messages.map((m) => m.id))).toEqual(mine);
      expect([...entries.values()].map((data) => data.toString('utf8')).join('\n')).not.toContain('not mine');

      // Woken early it waits again; past its day the archive goes.
      const early = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
      expect(early.result).toBeInstanceOf(DelayedError);
      expect(early.tally.statements).toBe(0);
      job.data = { ...job.data, stored: { ...job.data.stored!, expiresAtMs: Date.now() - 1 } };
      expect(await exportJob(job, context)).toEqual({ outcome: 'removed' });
      expect(await storage.getObject('uploads', `admin-exports/${exportId}.zip`)).toBeNull();
    });

    it('without the chat permission: the messages are not read, and about.json says so', async () => {
      const { me } = await seeded('Navid');
      const exportId = ids.nextId();
      await requested(me, exportId, false);
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: false, support: true } });
      const { result, tally } = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
      expect(result).toBeInstanceOf(DelayedError);
      // No message page is read.
      expect(tally.statements).toBe(2);
      const entries = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${exportId}.zip`))!));
      expect([...entries.keys()].sort()).toEqual(['about.json', 'account.json', 'conversations.json', 'purchases.json', 'support.json']);
      expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: false, support: true });
      expect([...entries.values()].map((data) => data.toString('utf8')).join('\n')).not.toContain('hello');
      expect(await recordOf(me, false)).toMatchObject({ id: exportId });
    });

    it('without the support permission: the support requests are not read, and about.json says so', async () => {
      const { me } = await seeded('Shirin');
      await db.admin.query(`INSERT INTO support_tickets (id, user_id, category, subject, status, due_at) VALUES ($1, $2, 2, 'Lost my gold week', 2, NULL)`, [ids.nextId(), me]);
      for (const messages of [true, false]) {
        const exportId = ids.nextId();
        await requested(me, exportId, messages, false);
        const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages, support: false } });
        const { result, tally } = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
        expect(result).toBeInstanceOf(DelayedError);
        // The account, and a page of messages only with the chat permission: never the support requests.
        expect(tally.statements).toBe(messages ? 2 : 1);
        const entries = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${exportId}.zip`))!));
        expect([...entries.keys()]).not.toContain('support.json');
        expect([...entries.keys()].includes('messages.json')).toBe(messages);
        expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages, support: false });
        expect([...entries.values()].map((data) => data.toString('utf8')).join('\n')).not.toContain('gold week');
        expect(await recordOf(me, messages, false)).toMatchObject({ id: exportId });
      }
    });

    it('leaves the record of a later request alone', async () => {
      const { me } = await seeded('Ramin');
      const older = ids.nextId();
      const newer = ids.nextId();
      await requested(me, newer, false, true, [older]);
      const job = fakeJob({ userId: me, exportId: older, admin: { adminId: 1, messages: false, support: true } });
      expect(await exportJob(job, context).catch((error: unknown) => error)).toBeInstanceOf(DelayedError);
      expect(await redis.exists(keys.adminExportRecord(me, 'm0s1'))).toBe(0);
      // Its archive is still removed on time by its own job.
      expect(job.delayedUntil).toBe(job.data.stored!.expiresAtMs);
      expect(await storage.getObject('uploads', `admin-exports/${older}.zip`)).not.toBeNull();
    });

    it('records an account gone meanwhile as failed, and gives the admin’s count back once', async () => {
      const gone = await person('Gone Too');
      await db.admin.query(`UPDATE users SET status = 7, deleted_at = now(), deleted_via = 1 WHERE id = $1`, [gone]);
      const exportId = ids.nextId();
      await requested(gone, exportId, true);
      const limit = adminExportLimitKey(keys, 41);
      await redis.set(limit, '2', 'PX', 86_400_000);
      for (let run = 0; run < 2; run += 1) {
        expect(await exportJob(fakeJob({ userId: gone, exportId, admin: { adminId: 41, messages: true, support: true } }), context)).toEqual({ outcome: 'missing' });
        expect(await recordOf(gone, true)).toEqual({ id: exportId, failed: true });
        expect(await redis.get(limit)).toBe('1');
      }
      expect(await storage.getObject('uploads', `admin-exports/${exportId}.zip`)).toBeNull();
      // Its day's window kept.
      expect(await redis.pttl(limit)).toBeGreaterThan(86_000_000);
    });

    it('removes an archive stored after the person’s exports were removed, and keeps no record of it', async () => {
      const { me } = await seeded('Darius');
      const exportId = ids.nextId();
      // No request: the deletion removed the person's exports while this one was built.
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: true, support: true } });
      expect(await exportJob(job, context)).toEqual({ outcome: 'missing' });
      expect(await storage.getObject('uploads', `admin-exports/${exportId}.zip`)).toBeNull();
      expect(await redis.exists(...adminExportKeysOf(keys, me))).toBe(0);
    });

    it('removes every admin export of a person: each contents’ archive, the earlier ones still kept, and every key', async () => {
      const { me } = await seeded('Golnar');
      const other = await person('Golnar Bystander');
      const [earlier, full, bare, failed, theirs] = [ids.nextId(), ids.nextId(), ids.nextId(), ids.nextId(), ids.nextId()];
      await requested(me, full, true, true, [earlier]);
      await redis.set(keys.adminExportRecord(me, 'm1s1'), adminExportStoredValue(full, Date.now() + 3_600_000), 'EX', 3_600);
      await requested(me, bare, false, false);
      await redis.set(keys.adminExportRecord(me, 'm0s0'), adminExportStoredValue(bare, Date.now() + 3_600_000), 'EX', 3_600);
      await requested(me, failed, true, false);
      await requested(other, theirs, true);
      for (const exportId of [earlier, full, bare, theirs]) {
        await storage.putObject('uploads', adminExportObjectKey(exportId), new Uint8Array([1]), { contentType: 'application/zip' });
      }
      const { result, tally } = await statementCounter.measure(() => removeAdminExports(context, me));
      expect(result).toBe(4);
      expect(tally.statements).toBe(0);
      for (const exportId of [earlier, full, bare]) expect(await storage.getObject('uploads', adminExportObjectKey(exportId)), exportId).toBeNull();
      expect(await redis.exists(...adminExportKeysOf(keys, me))).toBe(0);
      // Another person's export stays.
      expect(await storage.getObject('uploads', adminExportObjectKey(theirs))).not.toBeNull();
      expect(await redis.exists(keys.adminExportRequest(other, 'm1s1'))).toBe(1);
      // Nothing left: nothing to do.
      expect(await removeAdminExports(context, me)).toBe(0);
      // Storage down: it throws before a key goes, so a retry finds them again.
      await requested(me, full, true);
      const broken = Object.create(storage, {
        deleteObject: {
          value: async () => {
            throw new Error('storage down');
          },
        },
      }) as FakeObjectStorage;
      const failing: JobContext = { ...context, services: { ...context.services, media: { ...context.services.media!, storage: broken } } };
      await expect(removeAdminExports(failing, me)).rejects.toThrow('storage down');
      expect(await redis.exists(keys.adminExportRequest(me, 'm1s1'))).toBe(1);
      expect(await removeAdminExports(context, me)).toBe(1);
      expect(await redis.exists(...adminExportKeysOf(keys, me))).toBe(0);
    });

    it('records a failure only on the last attempt', async () => {
      const { me } = await seeded('Taraneh');
      const exportId = ids.nextId();
      await requested(me, exportId, true);
      const limit = adminExportLimitKey(keys, 42);
      await redis.set(limit, '3', 'PX', 86_400_000);
      const broken = Object.create(storage, {
        putObject: {
          value: async () => {
            throw new Error('storage down');
          },
        },
      }) as FakeObjectStorage;
      const failing: JobContext = { ...context, services: { ...context.services, media: { ...context.services.media!, storage: broken } } };
      const attempt = (made: number) => Object.assign(fakeJob({ userId: me, exportId, admin: { adminId: 42, messages: true, support: true } }), { attemptsMade: made, opts: { attempts: 3 } });
      await expect(exportJob(attempt(0), failing)).rejects.toThrow('storage down');
      expect(await redis.exists(keys.adminExportRecord(me, 'm1s1'))).toBe(0);
      expect(await redis.get(limit)).toBe('3');
      // The last attempt gives the count back, once, however often it runs.
      for (let run = 0; run < 2; run += 1) {
        await expect(exportJob(attempt(2), failing)).rejects.toThrow('storage down');
        expect(await recordOf(me, true)).toEqual({ id: exportId, failed: true });
        expect(await redis.get(limit)).toBe('2');
      }
    });
  });
});
