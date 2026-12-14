import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { FakeObjectStorage, createPublicIds, voicePromptKey, voicePromptUploadKey, type MediaStore } from '@app/shared/server';
import type { Job } from 'bullmq';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JobContext } from '../src/index.js';
import { photoQueue } from '../src/queues/photo.js';
import { purgeVoicePrompts, voicePromptSweepJob } from '../src/queues/voicePrompts.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { baseEnv } from './support.js';

/**
 * Voice prompts' files (queue `photo`, job `voice-prompt-sweep`) as the
 * application's role runs it: an upload goes once its window is over; its
 * recording stays while a prompt names it and goes otherwise; a legal hold
 * keeps both; and an account's purge deletes every file under its prefixes.
 */

describe.skipIf(!hasDatabase)('voice prompt files (PostgreSQL as app_rw)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let role: Awaited<ReturnType<typeof loginRole>>;
  let storage: FakeObjectStorage;
  let media: MediaStore;
  let context: JobContext;
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  let seq = 1000;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'voice-prompts-test', max: 2 }), statementCounter);
    storage = new FakeObjectStorage();
    media = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    // The job reads the pool, the store and the public ids only.
    const services = { pg, publicIds, media } as unknown as WorkerServices;
    context = { log: pino({ level: 'silent' }), services } as unknown as JobContext;
  }, 90_000);

  afterAll(async () => {
    await pg?.end();
    await db?.drop();
    await role?.drop();
  });

  function job(userId: string, mediaId: string): Job {
    return { name: 'voice-prompt-sweep', id: `voice-prompt-sweep.${mediaId}`, data: { userId, mediaId } } as unknown as Job;
  }

  async function person(): Promise<string> {
    seq += 1;
    const id = String(seq);
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender) VALUES ($1, 3, '1992-03-04', 1)`, [id]);
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Sam')`, [id]);
    return id;
  }

  async function files(userId: string, mediaId: string): Promise<{ upload: string; recording: string }> {
    const owner = publicIds.user.encode(userId);
    const upload = voicePromptUploadKey(owner, mediaId);
    const recording = voicePromptKey(owner, mediaId);
    await storage.putObject('uploads', upload, Buffer.from('voice'), { contentType: 'audio/mp4' });
    await storage.putObject('media', recording, Buffer.from('voice'), { contentType: 'audio/mp4' });
    return { upload, recording };
  }

  const stored = async (bucket: string, key: string) => (await storage.getObject(bucket, key)) !== null;

  it('deletes the upload of a recording a prompt names and keeps the recording, in one statement', async () => {
    const user = await person();
    const prompt = (await db.admin.query<{ id: number }>(`INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "Q"}') RETURNING id`)).rows[0]!.id;
    await db.admin.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, audio_id, audio_mt, audio_ms) VALUES ($1, 0, $2, 1, 41, 1, 4000)`, [user, prompt]);
    const { upload, recording } = await files(user, '41');
    const { result, tally } = await statementCounter.measure(() => voicePromptSweepJob(job(user, '41'), context));
    expect(result).toEqual({ outcome: 'swept', objects: 1 });
    expect(tally.statements).toBe(1);
    expect(await stored('uploads', upload)).toBe(false);
    expect(await stored('media', recording)).toBe(true);
  });

  it('deletes both files of a recording no prompt names (never set, replaced or removed), through the queue by name', async () => {
    const user = await person();
    const { upload, recording } = await files(user, '42');
    expect(await photoQueue(1).process(job(user, '42') as never, context)).toEqual({ outcome: 'swept', objects: 2 });
    expect(await stored('uploads', upload)).toBe(false);
    expect(await stored('media', recording)).toBe(false);
    // A retry finds nothing left and fails on nothing.
    expect(await voicePromptSweepJob(job(user, '42'), context)).toEqual({ outcome: 'swept', objects: 2 });
  });

  it('keeps both files while a legal hold names the account, and does nothing without a store', async () => {
    const user = await person();
    const { upload, recording } = await files(user, '43');
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [String(seq + 50_000), user]);
    expect(await voicePromptSweepJob(job(user, '43'), context)).toEqual({ outcome: 'kept', reason: 'held' });
    expect(await stored('uploads', upload)).toBe(true);
    expect(await stored('media', recording)).toBe(true);
    const bare = { ...context, services: { ...context.services, media: null } } as JobContext;
    expect(await voicePromptSweepJob(job(user, '43'), bare)).toEqual({ outcome: 'no_store' });
  });

  it("deletes every file under a purged account's prefixes and nobody else's", async () => {
    const user = await person();
    const other = await person();
    const mine = [await files(user, '51'), await files(user, '52')];
    const theirs = await files(other, '53');
    expect(await purgeVoicePrompts(media, publicIds, user)).toBe(4);
    for (const { upload, recording } of mine) {
      expect(await stored('uploads', upload)).toBe(false);
      expect(await stored('media', recording)).toBe(false);
    }
    expect(await stored('uploads', theirs.upload)).toBe(true);
    expect(await stored('media', theirs.recording)).toBe(true);
    expect(await purgeVoicePrompts(media, publicIds, user)).toBe(0);
  });
});
