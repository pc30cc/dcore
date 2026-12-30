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
  chatMediaKey,
  faceCheckClipKey,
  faceCheckUploadKey,
  photoVariantKey,
  profileVideoKey,
  voicePromptKey,
  type ExportData,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { EXPORT_FILE_MAX_BYTES, exportJob, removeAdminExports, type ExportOptions } from '../src/export/job.js';
import { buildZip } from '../src/export/zip.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The data export: the ZIP writer on its own, then the `account/export` job
 * against PostgreSQL and Valkey with an in-memory object store: what goes in
 * the archive (the person's own data only: voice prompts, the files of their
 * own photo and voice messages still kept, the social profile, the city
 * names the API gave, warnings, suspensions and bans without a shadowban,
 * blocks, their own reports without the evidence, how each face check went
 * without its clip; never a location; a file
 * over the per-file limit, or past the archive's budget, named in
 * README.txt; a message unsent before its clear without its body or file),
 * the link announced over realtime, a retry after the upload, the removal
 * once the link ran out; then the same job in its admin mode (own prefix and
 * keys, `about.json`, the messages only with the chat permission, the
 * support requests only with the support permission, the reports filed only
 * with the reports permission, nothing announced, the admin's count given
 * back once when it is given up), and the removal of every admin export of a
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
    expect([...entries.keys()].sort()).toEqual([
      'README.txt',
      'account.json',
      'blocks.json',
      'conversations.json',
      'hidden-numbers.json',
      'messages.json',
      'moderation.json',
      'photos/1.webp',
      'profile.json',
      'purchases.json',
      'reports.json',
      'social.json',
      'support.json',
    ]);
    // README.txt names every other file, and leaves nothing out here.
    const readme = entries.get('README.txt')!.toString('utf8');
    for (const name of entries.keys()) if (name !== 'README.txt') expect(readme, name).toContain(`- ${name}\n`);
    expect(readme).not.toContain('Not included');
    const support = JSON.parse(entries.get('support.json')!.toString('utf8')) as { requests: { id: string; category: string; subject: string; status: string; messages: { from: string; body: string }[] }[] };
    expect(support.requests).toEqual([
      expect.objectContaining({ id: ticket, category: 'billing', subject: 'Plan', status: 'answered', messages: [expect.objectContaining({ from: 'you', body: 'my plan is gone' }), expect.objectContaining({ from: 'team', body: 'it is back now' })] }),
    ]);
    expect(entries.get('photos/1.webp')!.equals(picture)).toBe(true);
    const account = JSON.parse(entries.get('account.json')!.toString('utf8')) as Record<string, unknown>;
    expect(account).toMatchObject({ account: { status: 'active', country: 'IR', birthDate: '1994-05-17' } });
    expect(account).not.toHaveProperty('profile');
    expect(JSON.parse(entries.get('profile.json')!.toString('utf8'))).toMatchObject({
      profile: { displayName: 'Mina', about: 'Tea and mountains.', instagram: 'mina.tea', spotify: 'playlist:37i9dQZF1DXcBWIGoYBM5M' },
    });
    // Nothing of the rest yet: an empty social profile, record, block list and report list.
    expect(JSON.parse(entries.get('social.json')!.toString('utf8'))).toBeNull();
    for (const name of ['moderation.json', 'blocks.json', 'reports.json']) expect(JSON.parse(entries.get(name)!.toString('utf8')), name).toEqual([]);
    expect(JSON.parse(entries.get('hidden-numbers.json')!.toString('utf8'))).toEqual({ count: 0, addedAt: [] });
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

  /** Runs a person's export to its upload and reads the archive back. */
  async function archiveOf(data: ExportData, options?: ExportOptions): Promise<Map<string, Buffer>> {
    const job = fakeJob(data);
    expect(await exportJob(job, context, options).catch((error: unknown) => error)).toBeInstanceOf(DelayedError);
    return readZip(Buffer.from((await storage.getObject('uploads', `exports/${data.exportId}.zip`))!));
  }

  const parsed = (entries: Map<string, Buffer>, name: string): unknown => JSON.parse(entries.get(name)!.toString('utf8'));

  it('puts in the voice prompts and the files of the person’s own photo and voice messages still kept, naming each one too large in README.txt', async () => {
    const me = await person('Lale');
    const peer = await person('Navid');
    const conversation = await match(me, peer);
    const owner = publicIds.user.encode(me);
    // Three voice prompts: an m4a, an ogg, and one over the per-file limit.
    const recordings: Buffer[] = [];
    for (const [position, mt, size] of [
      [0, 1, 600],
      [1, 2, 700],
      [2, 1, EXPORT_FILE_MAX_BYTES + 1],
    ] as const) {
      const prompt = (await db.admin.query<{ id: number }>(`INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "Say hi"}') RETURNING id`)).rows[0]!.id;
      const audioId = ids.nextId();
      await db.admin.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, audio_ms, audio_id, audio_mt) VALUES ($1, $2, $3, 3000, $4, $5)`, [me, position, prompt, audioId, mt]);
      const recording = randomBytes(size);
      recordings.push(recording);
      await storage.putObject('media', voicePromptKey(owner, audioId), recording, { contentType: mt === 1 ? 'audio/mp4' : 'audio/ogg' });
    }

    const image = '{"v":1,"mt":"image/webp","w":800,"h":600,"bh":"LEHV6nWB2yk8pyo0adR*.7kCMdnj"}';
    const voice = '{"v":1,"mt":"audio/mp4","ms":2000}';
    /** A photo or voice message of `sender`, its file stored under the conversation (absent: no file). */
    const sent = async (sender: string, kind: 2 | 3, flags: number, body: string, size: number | null = 300) => {
      const id = ids.nextId();
      const mediaId = ids.nextId();
      await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [conversation, id, sender, mediaId, kind, flags, body]);
      const file = size === null ? null : randomBytes(size);
      if (file) await storage.putObject('uploads', chatMediaKey(conversation, mediaId), file, { contentType: kind === 2 ? 'image/webp' : 'audio/mp4' });
      return { id, mediaId, file };
    };
    const photo = await sent(me, 2, 0, image);
    const recording = await sent(me, 3, 0, voice);
    const unsent = await sent(me, 2, 8, image);
    const openedByFlag = await sent(me, 2, 16 | 32, image);
    const openedByMark = await sent(me, 2, 16, image);
    await redis.set(keys.raw('vo', openedByMark.mediaId), String(Date.now()));
    const swept = await sent(me, 2, 16, image);
    await redis.set(keys.raw('vo', swept.mediaId), 'x');
    const unopened = await sent(me, 2, 16, image);
    const big = await sent(me, 2, 0, image, EXPORT_FILE_MAX_BYTES + 1);
    const theirs = await sent(peer, 2, 0, image);
    const missing = await sent(me, 3, 0, voice, null);

    const exportId = ids.nextId();
    const { result: entries, tally } = await statementCounter.measure(() => archiveOf({ userId: me, exportId }));
    expect(tally.statements).toBe(3);
    const names = [...entries.keys()];
    expect(names.filter((n) => n.startsWith('voice/')).sort()).toEqual(['voice/1.m4a', 'voice/2.ogg']);
    expect(entries.get('voice/1.m4a')!.equals(recordings[0]!)).toBe(true);
    expect(entries.get('voice/2.ogg')!.equals(recordings[1]!)).toBe(true);
    expect(names.filter((n) => n.startsWith('chat-media/')).sort()).toEqual([`chat-media/${photo.id}.webp`, `chat-media/${recording.id}.m4a`, `chat-media/${unopened.id}.webp`].sort());
    expect(entries.get(`chat-media/${photo.id}.webp`)!.equals(photo.file!)).toBe(true);
    expect(entries.get(`chat-media/${recording.id}.m4a`)!.equals(recording.file!)).toBe(true);
    for (const gone of [unsent, openedByFlag, openedByMark, swept, theirs, missing]) expect(names.some((n) => n.includes(gone.id))).toBe(false);

    // The prompts name their recording's file; the one too large is named in README.txt instead.
    const profile = parsed(entries, 'profile.json') as { prompts: { position: number; recording?: string }[] };
    expect(profile.prompts.map((p) => [p.position, p.recording])).toEqual([
      [0, 'voice/1.m4a'],
      [1, 'voice/2.ogg'],
      [2, 'voice/3.m4a'],
    ]);
    const readme = entries.get('README.txt')!.toString('utf8');
    const [listed, left] = readme.split('Not included, each larger than 4 MB:');
    expect(left).toBeDefined();
    expect(left!.trim().split('\n').sort()).toEqual(['- voice/3.m4a', `- chat-media/${big.id}.webp`].sort());
    for (const name of names.filter((n) => n !== 'README.txt')) expect(listed, name).toContain(`- ${name}\n`);
    expect(listed).not.toContain('voice/3.m4a');
  });

  it('puts the opening question in profile.json with its state, and the reason of a rejection', async () => {
    const shown = await person('Roya');
    await db.admin.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, 'Where was the best tea?', 2)`, [shown]);
    const refused = await person('Kian');
    await db.admin.query(`INSERT INTO profile_openers (user_id, text, status, reject_reason) VALUES ($1, 'My number?', 3, 1)`, [refused]);
    const openerOf = async (userId: string) => (parsed(await archiveOf({ userId, exportId: ids.nextId() }), 'profile.json') as { opener: unknown }).opener;
    expect(await openerOf(shown)).toEqual({ text: 'Where was the best tea?', status: 'approved', updatedAt: expect.any(String) as unknown });
    expect(await openerOf(refused)).toEqual({ text: 'My number?', status: 'rejected', rejectReason: 'contact_details', updatedAt: expect.any(String) as unknown });
    expect(await openerOf(await person('Nima'))).toBeNull();
  });

  it('puts in the profile video while it waits or is approved, and only its state once it is rejected', async () => {
    const owners: string[] = [];
    const videos: string[] = [];
    for (const [name, status, reason] of [
      ['Roya', 3, null],
      ['Kian', 2, null],
      ['Dara', 4, 2],
    ] as const) {
      const me = await person(name);
      const video = ids.nextId();
      await db.admin.query(
        `INSERT INTO profile_videos (id, user_id, status, reject_reason, duration_ms, w, h) VALUES ($1, $2, $3, $4, 9000, 720, 1280)`,
        [video, me, status, reason],
      );
      await storage.putObject('media', profileVideoKey(publicIds.user.encode(me), video), Buffer.from(`clip of ${name}`), { contentType: 'video/mp4' });
      owners.push(me);
      videos.push(video);
    }

    for (const [i, status] of (['approved', 'review'] as const).entries()) {
      const entries = await archiveOf({ userId: owners[i]!, exportId: ids.nextId() });
      const file = `video/${videos[i]}.mp4`;
      expect([...entries.keys()].filter((n) => n.startsWith('video/'))).toEqual([file]);
      expect(entries.get(file)!.toString('utf8')).toMatch(/^clip of /);
      expect(entries.get('README.txt')!.toString('utf8')).toContain(`- ${file}\n`);
      expect((parsed(entries, 'profile.json') as { video: unknown }).video).toEqual({ status, durationMs: 9000, uploadedAt: expect.any(String) as unknown, file });
    }

    const rejected = await archiveOf({ userId: owners[2]!, exportId: ids.nextId() });
    expect([...rejected.keys()].some((n) => n.startsWith('video/'))).toBe(false);
    expect((parsed(rejected, 'profile.json') as { video: unknown }).video).toEqual({ status: 'rejected', rejectReason: 'nudity', durationMs: 9000, uploadedAt: expect.any(String) as unknown });

    const none = await archiveOf({ userId: await person('Nima'), exportId: ids.nextId() });
    expect((parsed(none, 'profile.json') as { video: unknown }).video).toBeNull();
  });

  it('says how each face check went, and holds no clip, no word on where one is and nobody of the team', async () => {
    const me = await person('Mina');
    const owner = publicIds.user.encode(me);
    const reviewer = (
      await db.admin.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('faces@example.org', 'Faces', '$argon2id$x') RETURNING id`)
    ).rows[0]!.id;
    const refused = ids.nextId();
    const waiting = ids.nextId();
    await db.admin.query(
      `INSERT INTO verifications (id, user_id, method, status, prompts, submitted_at, duration_ms, decided_at, reject_reason, reviewed_by, media_purge_at) VALUES
         ($1, $3, 2, 4, '{1,4}', now(), 9000, now(), 3, $4, now()),
         ($2, $3, 2, 2, '{3,2}', now(), 8000, NULL, NULL, NULL, now() + interval '7 days')`,
      [refused, waiting, me, reviewer],
    );
    for (const key of [faceCheckClipKey(owner, waiting), faceCheckUploadKey(owner, waiting)]) {
      await storage.putObject('uploads', key, Buffer.from('a face'), { contentType: 'video/mp4' });
    }

    const entries = await archiveOf({ userId: me, exportId: ids.nextId() });
    const time = expect.any(String) as unknown;
    expect((parsed(entries, 'account.json') as { faceChecks: unknown }).faceChecks).toEqual([
      { startedAt: time, sentAt: time, decidedAt: time, durationMs: 9000, prompts: ['turn_right', 'blink'], status: 'rejected', rejectReason: 'unclear' },
      { startedAt: time, sentAt: time, durationMs: 8000, prompts: ['smile', 'turn_left'], status: 'review' },
    ]);
    // No file but the ones an account without a check has, and no byte of the clip or of its place in any of them.
    const plain = await archiveOf({ userId: await person('Nava'), exportId: ids.nextId() });
    expect([...entries.keys()].sort()).toEqual([...plain.keys()].sort());
    expect((parsed(plain, 'account.json') as { faceChecks: unknown }).faceChecks).toEqual([]);
    for (const [name, body] of entries) {
      const text = body.toString('utf8');
      for (const needle of ['a face', 'fc/', 'fcu/', '.mp4', refused, waiting, 'faces@example.org', 'reviewed']) expect(text.includes(needle), `${name}: ${needle}`).toBe(false);
    }
  });

  it('lists a photo, a voice message and a text unsent before their clear as unsent, without their bodies or files', async () => {
    const me = await person('Sara');
    const peer = await person('Kian');
    const conversation = await match(me, peer);
    const image = '{"v":1,"mt":"image/webp","w":800,"h":600,"bh":"LEHV6nWB2yk8pyo0adR*.7kCMdnj"}';
    const voice = '{"v":1,"mt":"audio/mp4","ms":2000}';
    const sent = async (kind: 2 | 3, body: string) => {
      const id = ids.nextId();
      const mediaId = ids.nextId();
      await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, body) VALUES ($1, $2, $3, $4, $5, $6)`, [conversation, id, me, mediaId, kind, body]);
      await storage.putObject('uploads', chatMediaKey(conversation, mediaId), randomBytes(300), { contentType: kind === 2 ? 'image/webp' : 'audio/mp4' });
      return { id, mediaId };
    };
    const kept = await sent(2, image);
    const photo = await sent(2, image);
    const recording = await sent(3, voice);
    const text = await message(conversation, me, 'words taken back');
    // The unsends; the bodies are still stored (the clear runs hours later, or a hold keeps them).
    const unsends: string[] = [];
    for (const target of [photo.id, recording.id, text]) {
      const id = ids.nextId();
      unsends.push(id);
      await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind) VALUES ($1, $2, $3, $4, 8)`, [conversation, id, me, target]);
    }

    const entries = await archiveOf({ userId: me, exportId: ids.nextId() });
    expect([...entries.keys()].filter((n) => n.startsWith('chat-media/'))).toEqual([`chat-media/${kept.id}.webp`]);
    const [listed] = parsed(entries, 'messages.json') as { conversationId: string; messages: Record<string, unknown>[] }[];
    expect(listed!.messages).toEqual([
      { id: kept.id, kind: 'image', refId: kept.mediaId, body: image, flags: 0 },
      { id: photo.id, kind: 'image', unsent: true, flags: 0 },
      { id: recording.id, kind: 'voice', unsent: true, flags: 0 },
      { id: text, kind: 'text', unsent: true, flags: 0 },
      ...[photo.id, recording.id, text].map((target, i) => ({ id: unsends[i], kind: 'unsend', refId: target, flags: 0 })),
    ]);
    const all = [...entries.values()].map((data) => data.toString('utf8')).join('\n');
    for (const gone of [photo.mediaId, recording.mediaId, 'words taken back', '"ms":2000']) expect(all).not.toContain(gone);
  });

  it('keeps the archive within its budget: profile photos and voice prompts first, then chat media newest first, the rest named in README.txt', async () => {
    const me = await person('Darya');
    const peer = await person('Omid');
    const conversation = await match(me, peer);
    const size = 20_000;
    const photo = ids.nextId();
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, 0, 3, 10, 10, 1)`, [photo, me]);
    await storage.putObject('media', photoVariantKey(photo, 1, 1080), randomBytes(size), { contentType: 'image/webp' });
    const prompt = (await db.admin.query<{ id: number }>(`INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "Say hi"}') RETURNING id`)).rows[0]!.id;
    const audioId = ids.nextId();
    await db.admin.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, audio_ms, audio_id, audio_mt) VALUES ($1, 0, $2, 3000, $3, 1)`, [me, prompt, audioId]);
    await storage.putObject('media', voicePromptKey(publicIds.user.encode(me), audioId), randomBytes(size), { contentType: 'audio/mp4' });
    const image = '{"v":1,"mt":"image/webp","w":800,"h":600,"bh":"LEHV6nWB2yk8pyo0adR*.7kCMdnj"}';
    const chat: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const id = ids.nextId();
      const mediaId = ids.nextId();
      await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, body) VALUES ($1, $2, $3, $4, 2, $5)`, [conversation, id, me, mediaId, image]);
      await storage.putObject('uploads', chatMediaKey(conversation, mediaId), randomBytes(size), { contentType: 'image/webp' });
      chat.push(id);
    }
    const [oldest, middle, newest] = chat as [string, string, string];

    // Room for the text files and three of the five files (each entry's headers aside).
    const entries = await archiveOf({ userId: me, exportId: ids.nextId() }, { archiveBudgetBytes: 3 * size + 12_000 });
    const files = [...entries.keys()].filter((n) => /^(?:photos|voice|chat-media)\//.test(n));
    expect(files).toEqual(['photos/1.webp', 'voice/1.m4a', `chat-media/${newest}.webp`]);
    const readme = entries.get('README.txt')!.toString('utf8');
    const [, left] = readme.split('Not included, the archive reached its size limit:');
    expect(left!.trim().split('\n')).toEqual([`- chat-media/${middle}.webp`, `- chat-media/${oldest}.webp`]);

    // The default budget takes them all.
    const whole = await archiveOf({ userId: me, exportId: ids.nextId() });
    expect([...whole.keys()].filter((n) => n.startsWith('chat-media/'))).toEqual([newest, middle, oldest].map((id) => `chat-media/${id}.webp`));
    expect(whole.get('README.txt')!.toString('utf8')).not.toContain('size limit');
  });

  it('puts in the social profile, the city names, the record shown, the blocks and the person’s own reports: never a location, a shadowban or another person’s words', async () => {
    const me = await person('Roya');
    const CELL = '608692970769612799';
    const POINT = 'ST_SetSRID(ST_MakePoint(51.391234, 35.694321), 4326)::geography';
    await db.admin.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo, travel_until, travel_h3, travel_city_id, travel_country, travel_geo)
       VALUES ($1, $2, 112931, 2, 'IR', ${POINT}, now() + interval '3 days', $2, 745044, 'TR', ${POINT})`,
      [me, CELL],
    );
    await db.admin.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, 3, false, 'Coffee after work?')`, [me]);
    // Where the person is from: kept as a code, handed over as a name.
    const { rows: origins } = await db.admin.query<{ id: number }>(`INSERT INTO profile_field_defs (type, key, i18n) VALUES (6, 'origin', '{"en": "From"}'), (5, 'homeland', '{"en": "Country"}') RETURNING id`);
    await db.admin.query(`INSERT INTO profile_field_values (user_id, field_id, txt) VALUES ($1, $2, 'p:4'), ($1, $3, 'IR')`, [me, origins[0]!.id, origins[1]!.id]);

    // A warning, a suspension, a ban lifted on appeal, and a shadowban (never shown).
    const action = async (kind: number, reason: string, extra = '') => {
      const id = ids.nextId();
      await db.admin.query(
        `INSERT INTO moderation_actions (id, user_id, kind, reason_code, reason_text, note, ends_at, revoked_at)
         VALUES ($1, $2, $3, 1, $4, 'internal: keep an eye', ${kind === 2 ? "now() + interval '1 day'" : 'NULL'}, ${extra || 'NULL'})`,
        [id, me, kind, reason],
      );
      return id;
    };
    await action(1, 'Be kind in chat');
    await action(2, 'Spam in requests');
    const ban = await action(3, 'Photos of someone else', 'now()');
    await action(4, 'quiet shadow reason');
    await db.admin.query(`INSERT INTO appeals (id, user_id, action_id, status, body, decision_text, decided_at) VALUES ($1, $2, $3, 3, 'They are my photos', 'We lifted it.', now())`, [
      ids.nextId(),
      me,
      ban,
    ]);

    // Blocks: one the person made of someone still here, one of an account since deleted, and one made of the person.
    const kian = await person('Kian Blocked');
    const gone = await person('Gone Person');
    const blocker = await person('Blocker Secret');
    await db.admin.query(`UPDATE users SET status = 7, deleted_at = now(), deleted_via = 1 WHERE id = $1`, [gone]);
    const block = async (by: string, of: string) => {
      const [lo, hi] = BigInt(by) < BigInt(of) ? [by, of] : [of, by];
      await db.admin.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, $3)`, [lo, hi, by === lo ? 1 : 2]);
    };
    await block(me, kian);
    await block(me, gone);
    await block(blocker, me);

    // Reports: two the person filed (one with evidence), one filed about the person.
    const named = await person('Named Target');
    const filer = await person('Filer Other');
    await db.admin.query(
      `INSERT INTO reports (id, target_id, reporter_id, context, reason, status, details, evidence) VALUES ($1, $2, $3, 2, 2, 1, 'He kept insulting me', '{"chat": [{"messages": [{"body": "evidence words"}]}]}')`,
      [ids.nextId(), named, me],
    );
    await db.admin.query(`INSERT INTO reports (id, target_id, reporter_id, context, reason, status, resolved_at) VALUES ($1, $2, $3, 1, 1, 3, now())`, [ids.nextId(), named, me]);
    await db.admin.query(`INSERT INTO reports (id, target_id, reporter_id, context, reason, details) VALUES ($1, $2, $3, 1, 2, 'about Roya, filed by another')`, [ids.nextId(), me, filer]);

    const untilMs = Date.now() + 3 * 86_400_000;
    const entries = await archiveOf({ userId: me, exportId: ids.nextId(), cities: { home: 'Tehran', travel: { name: 'Istanbul', untilMs } } });

    const social = parsed(entries, 'social.json') as { purposes: { id: number; label?: string }[]; line: string; onMap: boolean };
    expect(social).toMatchObject({ line: 'Coffee after work?', onMap: false });
    expect(social.purposes.map((p) => p.id)).toEqual([1, 2]);
    for (const purpose of social.purposes) expect(typeof purpose.label, String(purpose.id)).toBe('string');
    expect(Object.keys(social).sort()).toEqual(['line', 'onMap', 'purposes', 'updatedAt']);

    expect((parsed(entries, 'profile.json') as { fields: unknown }).fields).toEqual([
      { field: 'origin', place: 'Isfahan' },
      { field: 'homeland', text: 'IR' },
    ]);
    expect(parsed(entries, 'profile.json')).toMatchObject({ homeCity: 'Tehran', travelCity: { name: 'Istanbul', until: new Date(untilMs).toISOString() } });

    const moderation = parsed(entries, 'moderation.json') as { kind: string; reason: string; startsAt: string; endsAt?: string; liftedAt?: string; appeals: unknown[] }[];
    expect(moderation.map((m) => [m.kind, m.reason])).toEqual([
      ['warning', 'Be kind in chat'],
      ['suspension', 'Spam in requests'],
      ['ban', 'Photos of someone else'],
    ]);
    expect(moderation[1]!.endsAt).toEqual(expect.any(String));
    expect(moderation[2]!.liftedAt).toEqual(expect.any(String));
    expect(moderation[2]!.appeals).toEqual([expect.objectContaining({ text: 'They are my photos', status: 'overturned', decision: 'We lifted it.', decidedAt: expect.any(String) as string })]);
    expect(moderation[0]!.appeals).toEqual([]);

    const blocks = parsed(entries, 'blocks.json') as { name: string; at: string }[];
    expect(blocks.map((b) => b.name).sort()).toEqual(['Deleted account', 'Kian Blocked']);
    for (const b of blocks) expect(b.at).toEqual(expect.any(String));

    const reports = parsed(entries, 'reports.json') as Record<string, unknown>[];
    expect(reports).toEqual([
      { filedAt: expect.any(String) as string, context: 'chat', reason: 'harassment', note: 'He kept insulting me', state: 'open' },
      { filedAt: expect.any(String) as string, context: 'profile', reason: 'fake', state: 'actioned', decidedAt: expect.any(String) as string },
    ]);

    // Never a location, a shadowban, a team note, the evidence, another person's id or words, or who blocked the person.
    const text = [...entries].filter(([name]) => name.endsWith('.json')).map(([, data]) => data.toString('utf8')).join('\n');
    for (const leaked of [
      CELL,
      '112931',
      '745044',
      '51.39',
      '35.69',
      'quiet shadow reason',
      'shadowban',
      'internal: keep an eye',
      'evidence words',
      'about Roya',
      'Blocker Secret',
      'Gone Person',
      named,
      kian,
      filer,
      publicIds.user.encode(named),
      publicIds.user.encode(kian),
    ]) {
      expect(text, leaked).not.toContain(leaked);
    }
    expect(text).not.toMatch(/"(lat|lng|h3|cell|geo|cityId|homeH3|travelH3|target|evidence)"/i);
  });

  it('says how many numbers the person hides from and when, never which; somebody who hides the person’s own number is nowhere in theirs', async () => {
    const her = await person('Sara');
    const him = await person('Brother Name');
    const [his, nobodys] = [randomBytes(32), randomBytes(32)];
    await db.admin.query(
      `INSERT INTO hidden_contacts (id, owner_id, viewer_id, created_at, subject_hash)
       VALUES ($1, $2, $3, '2026-12-01T10:00:00Z', $4), ($5, $2, NULL, '2026-12-03T11:30:00Z', $6)`,
      [ids.nextId(), her, him, his, ids.nextId(), nobodys],
    );
    // He blocked her before.
    const [lo, hi] = BigInt(him) < BigInt(her) ? [him, her] : [her, him];
    await db.admin.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, $3)`, [lo, hi, him === lo ? 1 : 2]);
    const textOf = (entries: Map<string, Buffer>) => [...entries.values()].map((data) => data.toString('utf8')).join('\n');

    const hers = await archiveOf({ userId: her, exportId: ids.nextId() });
    const numbers = parsed(hers, 'hidden-numbers.json') as { count: number; addedAt: string[] };
    expect(numbers.count).toBe(2);
    expect(numbers.addedAt.map((at) => new Date(at).toISOString())).toEqual(['2026-12-01T10:00:00.000Z', '2026-12-03T11:30:00.000Z']);
    expect(Object.keys(numbers)).toEqual(['count', 'addedAt']);
    for (const hash of [his, nobodys]) for (const form of ['hex', 'base64', 'base64url'] as const) expect(textOf(hers)).not.toContain(hash.toString(form));
    expect(textOf(hers)).not.toContain('Brother Name');

    const theirs = await archiveOf({ userId: him, exportId: ids.nextId() });
    expect(parsed(theirs, 'hidden-numbers.json')).toEqual({ count: 0, addedAt: [] });
    expect((parsed(theirs, 'blocks.json') as { name: string }[]).map((b) => b.name)).toEqual(['Deleted account']);
    expect(textOf(theirs)).not.toContain('Sara');
  });

  describe('for an admin', () => {
    const part = (messages: boolean, support: boolean, reports = true) => `m${messages ? 1 : 0}s${support ? 1 : 0}${reports ? '' : 'r0'}`;

    /** The API's request record, as `POST /v1/admin/users/{id}/export` writes it (`reports` undefined: as written before reports were asked about). */
    async function requested(userId: string, exportId: string, messages: boolean, support = true, earlier?: string[], reports: boolean | undefined = true): Promise<void> {
      await redis.set(
        keys.adminExportRequest(userId, part(messages, support, reports ?? true)),
        adminExportRequestValue({
          id: exportId,
          by: { id: 1, name: 'Admin One' },
          m: messages,
          s: support,
          ...(reports === undefined ? {} : { r: reports }),
          ...(earlier ? { p: earlier } : {}),
        }),
        'EX',
        ADMIN_EXPORT_RECORD_SECONDS,
      );
    }

    const recordOf = async (userId: string, messages: boolean, support = true, reports = true) =>
      parseAdminExportRecord(await redis.get(keys.adminExportRecord(userId, part(messages, support, reports))));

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
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: true, support: true, reports: true } });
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
      expect([...entries.keys()].sort()).toEqual([
        'README.txt',
        'about.json',
        'account.json',
        'blocks.json',
        'conversations.json',
        'hidden-numbers.json',
        'messages.json',
        'moderation.json',
        'profile.json',
        'purchases.json',
        'reports.json',
        'social.json',
        'support.json',
      ]);
      expect([...entries.keys()][0]).toBe('about.json');
      const about = JSON.parse(entries.get('about.json')!.toString('utf8')) as { messages: boolean; support: boolean; reports: boolean; createdAt: string };
      expect(about.messages).toBe(true);
      expect(about.support).toBe(true);
      expect(about.reports).toBe(true);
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
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: false, support: true, reports: true } });
      const { result, tally } = await statementCounter.measure(() => exportJob(job, context).catch((error: unknown) => error));
      expect(result).toBeInstanceOf(DelayedError);
      // No message page is read.
      expect(tally.statements).toBe(2);
      const entries = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${exportId}.zip`))!));
      expect([...entries.keys()].sort()).toEqual([
        'README.txt',
        'about.json',
        'account.json',
        'blocks.json',
        'conversations.json',
        'hidden-numbers.json',
        'moderation.json',
        'profile.json',
        'purchases.json',
        'reports.json',
        'social.json',
        'support.json',
      ]);
      expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: false, support: true, reports: true });
      expect([...entries.values()].map((data) => data.toString('utf8')).join('\n')).not.toContain('hello');
      expect(await recordOf(me, false)).toMatchObject({ id: exportId });
    });

    it('without the support permission: the support requests are not read, and about.json says so', async () => {
      const { me } = await seeded('Shirin');
      await db.admin.query(`INSERT INTO support_tickets (id, user_id, category, subject, status, due_at) VALUES ($1, $2, 2, 'Lost my gold week', 2, NULL)`, [ids.nextId(), me]);
      for (const messages of [true, false]) {
        const exportId = ids.nextId();
        await requested(me, exportId, messages, false);
        const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages, support: false, reports: true } });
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

    it('without the reports permission: no reports.json, and about.json says so; a job queued before reports were asked about holds none', async () => {
      const { me } = await seeded('Pari');
      const target = await person('Pari Named');
      await db.admin.query(
        `INSERT INTO reports (id, target_id, reporter_id, context, reason, status, details) VALUES ($1, $2, $3, 1, 2, 1, 'my own words about it')`,
        [ids.nextId(), target, me],
      );
      const exportId = ids.nextId();
      await requested(me, exportId, true, true, undefined, false);
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: true, support: true, reports: false } });
      expect(await exportJob(job, context).catch((error: unknown) => error)).toBeInstanceOf(DelayedError);
      const entries = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${exportId}.zip`))!));
      expect([...entries.keys()]).not.toContain('reports.json');
      expect([...entries.keys()]).toContain('messages.json');
      expect(JSON.parse(entries.get('about.json')!.toString('utf8'))).toMatchObject({ messages: true, support: true, reports: false });
      expect([...entries.values()].map((data) => data.toString('utf8')).join('\n')).not.toContain('my own words');
      expect(await recordOf(me, true, true, false)).toMatchObject({ id: exportId });
      expect(await redis.exists(keys.adminExportRecord(me, 'm1s1'))).toBe(0);

      // Queued without `reports` (its request in the key without `r0`): recorded there, without reports.json.
      const legacy = ids.nextId();
      await requested(me, legacy, true, true, undefined, undefined);
      const old = fakeJob({ userId: me, exportId: legacy, admin: { adminId: 1, messages: true, support: true } });
      expect(await exportJob(old, context).catch((error: unknown) => error)).toBeInstanceOf(DelayedError);
      const held = readZip(Buffer.from((await storage.getObject('uploads', `admin-exports/${legacy}.zip`))!));
      expect([...held.keys()]).not.toContain('reports.json');
      expect(JSON.parse(held.get('about.json')!.toString('utf8'))).toMatchObject({ reports: false });
      expect(await recordOf(me, true, true)).toMatchObject({ id: legacy });
    });

    it('leaves the record of a later request alone', async () => {
      const { me } = await seeded('Ramin');
      const older = ids.nextId();
      const newer = ids.nextId();
      await requested(me, newer, false, true, [older]);
      const job = fakeJob({ userId: me, exportId: older, admin: { adminId: 1, messages: false, support: true, reports: true } });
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
        expect(await exportJob(fakeJob({ userId: gone, exportId, admin: { adminId: 41, messages: true, support: true, reports: true } }), context)).toEqual({ outcome: 'missing' });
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
      const job = fakeJob({ userId: me, exportId, admin: { adminId: 1, messages: true, support: true, reports: true } });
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
      const attempt = (made: number) => Object.assign(fakeJob({ userId: me, exportId, admin: { adminId: 42, messages: true, support: true, reports: true } }), { attemptsMade: made, opts: { attempts: 3 } });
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
