import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { adminDecideFaceCheck, createPool, faceCheckView, instrumentPool, statementCounter, type Pool } from '@app/db';
import { FACE_CHECK_MAX_BYTES, verificationRejectReason } from '@app/shared';
import {
  FACE_CHECK_CLIP_MAX_BYTES,
  FakeObjectStorage,
  FakeRealtimePublisher,
  IdGenerator,
  createKeys,
  createPublicIds,
  faceCheckClipKey,
  faceCheckJobIds,
  faceCheckUploadKey,
  ProviderError,
  type FaceProcessJob,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, Queue, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deckSettingsOf } from '../src/deck/settings.js';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { FACE_CHECK_ROW_DAYS, FACE_CHECK_UNSENT_DAYS, faceProcessJob, faceSweepJob, purgeFaceChecks } from '../src/queues/faceChecks.js';
import { videoQueue } from '../src/queues/video.js';
import type { WorkerServices } from '../src/services.js';
import { closeSocialQueues } from '../src/social/jobs.js';
import { prepareFaceClip, transcodeArgs } from '../src/video/pipeline.js';
import { hasDatabase, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

const run = promisify(execFile);

/** ffmpeg is a dependency of the worker image and of CI; elsewhere these tests run only where it is installed. */
const withFfmpeg = !spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).error || Boolean(process.env['CI']);

const LOCATION = '+35.6892+051.3890/';
const CREATED = '2026-01-01T10:00:00Z';
const UNREADABLE = verificationRejectReason.code('unreadable');

async function ffmpeg(args: readonly string[]): Promise<void> {
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { timeout: 60_000, maxBuffer: 1024 * 1024 });
}

async function rawProbe(path: string) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout) as {
    format: { duration?: string; tags?: Record<string, string> };
    streams: { codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string; side_data_list?: unknown[] }[];
  };
}

/** A clip of a moving picture with a tone, `seconds` long. */
async function clip(path: string, size: string, seconds: number, extra: readonly string[] = []): Promise<string> {
  await ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ...extra, path,
  ]);
  return path;
}

/** Every media header of an MP4 says `seconds`, whatever the file holds. */
function saying(file: Buffer, seconds: number): Buffer {
  const out = Buffer.from(file);
  let patched = 0;
  for (let at = out.indexOf('mdhd'); at !== -1; at = out.indexOf('mdhd', at + 4)) {
    // version and flags, creation, modification, time scale, duration (version 0: four bytes each).
    expect(out[at + 4]).toBe(0);
    out.writeUInt32BE(Math.round(out.readUInt32BE(at + 16) * seconds), at + 20);
    patched += 1;
  }
  expect(patched).toBeGreaterThan(0);
  return out;
}

async function clips(dir: string) {
  // A phone's front camera: stored landscape with a 90° display rotation, a location and a creation time, small enough to be sent.
  const stored = await clip(join(dir, 'stored.mov'), '1280x720', 6, ['-b:v', '1500k', '-maxrate', '2000k', '-bufsize', '2000k']);
  const face = join(dir, 'face.mov');
  await ffmpeg([
    '-display_rotation:v:0', '90', '-i', stored, '-c', 'copy', '-metadata', `location=${LOCATION}`, '-metadata', `creation_time=${CREATED}`,
    '-metadata:s:v:0', `creation_time=${CREATED}`, '-f', 'mov', face,
  ]);
  const long = await clip(join(dir, 'long.mp4'), '320x240', 12);
  const endless = join(dir, 'endless.mp4');
  await writeFile(endless, saying(await readFile(long), 5));
  // Its headers in front name twelve seconds; most of the picture is not there.
  const front = await clip(join(dir, 'front.mp4'), '320x240', 12, ['-movflags', '+faststart']);
  const torn = join(dir, 'torn.mp4');
  const whole = await readFile(front);
  await writeFile(torn, whole.subarray(0, whole.indexOf('mdat') + Math.floor((whole.length - whole.indexOf('mdat')) / 5)));
  const text = join(dir, 'notes.mp4');
  await writeFile(text, 'not a video at all\n'.repeat(200));
  return {
    face,
    small: await clip(join(dir, 'small.mp4'), '320x240', 5),
    short: await clip(join(dir, 'short.mp4'), '320x240', 3),
    over: await clip(join(dir, 'over.mp4'), '320x240', 16),
    large: await clip(join(dir, 'large.mp4'), '1920x1080', 5),
    endless,
    torn,
    text,
  };
}

describe('a face check\'s clip', () => {
  it('is encoded without the sound: no audio is mapped, encoded or named', () => {
    const args = transcodeArgs('in', 'out', 0, 9, false);
    expect(args.filter((arg) => arg.includes('0:'))).toEqual(['0:0']);
    for (const arg of ['0:a:0?', '-c:a', '-b:a', '-flags:a']) expect(args).not.toContain(arg);
    expect(transcodeArgs('in', 'out', 0, 9)).toEqual(expect.arrayContaining(['0:a:0?', '-c:a']));
  });
});

describe.skipIf(!withFfmpeg)('preparing a face check\'s clip (ffmpeg)', () => {
  let dir: string;
  let files: Awaited<ReturnType<typeof clips>>;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fc-test-'));
    files = await clips(dir);
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('turns it upright as H.264, without sound, place, time or rotation, at its own length', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    const source = await rawProbe(files.face);
    expect(source.format.tags?.['location']).toBe(LOCATION);
    expect(source.streams.map((s) => s.codec_type).sort()).toEqual(['audio', 'video']);
    const out = await prepareFaceClip(work, files.face);
    expect(out.durationMs).toBeGreaterThanOrEqual(5_900);
    expect(out.durationMs).toBeLessThanOrEqual(6_100);
    const probed = await rawProbe(out.output);
    expect(probed.streams).toHaveLength(1);
    expect(probed.streams[0]).toMatchObject({ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 });
    expect(probed.streams[0]!.side_data_list ?? []).toEqual([]);
    const bytes = await readFile(out.output);
    expect(bytes.length).toBeLessThan(FACE_CHECK_CLIP_MAX_BYTES);
    for (const needle of ['35.6892', '051.3890', '2026-01-01', '\u00a9xyz', 'Lavf', 'soun']) expect(bytes.toString('latin1')).not.toContain(needle);
  }, 120_000);

  it('takes 4 to 15 seconds of picture at 1280 at most, and only as long as the file says it is', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    expect((await prepareFaceClip(work, files.small)).durationMs).toBeGreaterThan(4_800);
    await expect(prepareFaceClip(work, files.short)).rejects.toMatchObject({ name: 'UnreadableVideoError', reason: 'duration' });
    await expect(prepareFaceClip(work, files.over)).rejects.toMatchObject({ name: 'UnreadableVideoError', reason: 'duration' });
    await expect(prepareFaceClip(work, files.large)).rejects.toMatchObject({ name: 'UnreadableVideoError', reason: 'too_large' });
    await expect(prepareFaceClip(work, files.text)).rejects.toMatchObject({ name: 'UnreadableVideoError', reason: 'probe' });
    // It says five seconds and runs twelve; it says twelve and holds two or three.
    expect(Number((await rawProbe(files.endless)).streams.find((s) => s.codec_type === 'video')?.duration)).toBeCloseTo(5, 1);
    await expect(prepareFaceClip(work, files.endless)).rejects.toMatchObject({ name: 'UnreadableVideoError', reason: 'duration' });
    expect(Number((await rawProbe(files.torn)).streams.find((s) => s.codec_type === 'video')?.duration)).toBeCloseTo(12, 1);
    await expect(prepareFaceClip(work, files.torn)).rejects.toMatchObject({ name: 'UnreadableVideoError' });
  }, 120_000);
});

type FakeJob = Job & { delayedUntil?: number };

function processJob(data: FaceProcessJob): FakeJob {
  const job = {
    name: 'face-process',
    data,
    id: faceCheckJobIds.process(data.checkId),
    async moveToDelayed(timestamp: number) {
      job.delayedUntil = timestamp;
    },
  } as unknown as FakeJob;
  return job;
}

/** Storage that refuses to delete some keys, and tells when something was written. */
class TestStorage extends FakeObjectStorage {
  stuck: ((key: string) => boolean) | null = null;
  onPut: ((key: string) => Promise<void>) | null = null;

  override async putObject(...args: Parameters<FakeObjectStorage['putObject']>): Promise<void> {
    await super.putObject(...args);
    await this.onPut?.(args[1]);
  }

  override async deleteObject(bucket: string, key: string): Promise<void> {
    if (this.stuck?.(key)) throw new ProviderError('s3', 'DELETE 503 SlowDown', { status: 503, retryable: true, code: 'SlowDown' });
    await super.deleteObject(bucket, key);
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe.skipIf(!hasDatabase || !hasRedis || !withFfmpeg)('the face check\'s jobs (PostgreSQL, Valkey, ffmpeg)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let storage: TestStorage;
  let media: MediaStore;
  let realtime: FakeRealtimePublisher;
  let services: WorkerServices;
  let context: JobContext;
  let dir: string;
  let files: Awaited<ReturnType<typeof clips>>;
  const queues: Queue[] = [];
  const lines: string[] = [];
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const people: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.url, applicationName: 'worker-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    realtime = new FakeRealtimePublisher();
    storage = new TestStorage();
    media = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    const env = baseEnv();
    services = {
      pg,
      cache: redis,
      ids,
      keys,
      publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
      realtime,
      media,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix });
    const log = pino({ level: 'trace' }, new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString('utf8'));
        done();
      },
    }));
    context = { config, redis, log, services, token: 'test-token' };
    dir = await mkdtemp(join(tmpdir(), 'fc-test-'));
    files = await clips(dir);
  }, 120_000);

  afterAll(async () => {
    await Promise.allSettled(queues.map((queue) => queue.close()));
    if (redis) await closeSocialQueues(redis);
    if (dir) await rm(dir, { recursive: true, force: true });
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
  });

  beforeEach(async () => {
    storage.stuck = null;
    storage.onPut = null;
    realtime.published.length = 0;
    await turn(true);
    await redis.del(keys.jobLease('face-sweep'));
    // What an earlier test left is not this one's.
    await db.admin.query(`DELETE FROM verifications`);
    await db.admin.query(`DELETE FROM legal_holds`);
    storage.objects.clear();
  });

  /** The switch, as the panel saves it (the row, then `cfg:v`), and the worker has read it. */
  async function turn(enabled: boolean): Promise<void> {
    await db.admin.query(`UPDATE app_config SET value = jsonb_build_object('enabled', $1::boolean, 'keep_days', 7, 'super_like', true) WHERE key = 'profile.face_check'`, [enabled]);
    await redis.incr(keys.configVersion());
    await deckSettingsOf(services, redis, context.log).get({ fresh: true });
  }

  const owner = (userId: string) => services.publicIds.user.encode(userId);
  const stored = (userId: string) => [...storage.keys('uploads', `fcu/${owner(userId)}/`), ...storage.keys('uploads', `fc/${owner(userId)}/`)];

  async function person(): Promise<{ id: string; photo: string }> {
    const id = ids.nextId();
    const photo = ids.nextId();
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1994-05-17', 2, 'IR', 30)`, [id]);
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Sam')`, [id]);
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status, blob_ver, width, height) VALUES ($1, $2, 0, 3, 1, 1080, 1440)`, [photo, id]);
    people.push(id);
    return { id, photo };
  }

  /** An id a check started `ago` milliseconds ago would have. */
  async function idAt(ago: number): Promise<string> {
    const { rows } = await db.admin.query<{ id: string }>(`SELECT (id_floor(now() - make_interval(secs => $1::double precision / 1000)) + (random() * 1000)::bigint)::text AS id`, [ago]);
    return rows[0]!.id;
  }

  /** What the submit leaves: a sent check, its upload in the private bucket. */
  async function sent(user: { id: string; photo: string }, path: string | null, ago = 0): Promise<string> {
    const checkId = await idAt(ago);
    await db.admin.query(
      `INSERT INTO verifications (id, user_id, photo_id, method, status, prompts, submitted_at, media_purge_at)
       VALUES ($1, $2, $3, 2, 1, '{1,3}', now() - make_interval(secs => $4::double precision / 1000), now() + interval '7 days' - make_interval(secs => $4::double precision / 1000))`,
      [checkId, user.id, user.photo, ago],
    );
    if (path) await storage.putObject('uploads', faceCheckUploadKey(owner(user.id), checkId), await readFile(path), { contentType: 'video/mp4' });
    return checkId;
  }

  /** A check waiting for the team, its clip in storage. */
  async function waiting(user: { id: string; photo: string }, ago = 0): Promise<string> {
    const checkId = await sent(user, null, ago);
    await db.admin.query(`UPDATE verifications SET status = 2, duration_ms = 9000 WHERE id = $1`, [checkId]);
    await storage.putObject('uploads', faceCheckClipKey(owner(user.id), checkId), Buffer.from('a face'), { contentType: 'video/mp4' });
    return checkId;
  }

  async function checkRow(checkId: string) {
    const { rows } = await db.admin.query<{ status: number; reject_reason: number | null; duration_ms: number | null; decided_at: Date | null; media_purge_at: Date | null }>(
      `SELECT status, reject_reason, duration_ms, decided_at, media_purge_at FROM verifications WHERE id = $1`,
      [checkId],
    );
    return rows[0];
  }

  const process = (userId: string, checkId: string) => faceProcessJob(processJob({ checkId, userId }), context);
  const events = (userId: string) => realtime.published.filter((p) => p.channels.includes(`user:#${owner(userId)}`)).map((p) => [p.envelope.t, p.envelope.d]);
  const hold = (userId: string) => db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [ids.nextId(), userId]);

  function queue(name: string): Queue {
    const made = new Queue(name, { connection: redis, prefix: context.config.queuePrefix });
    queues.push(made);
    return made;
  }

  /** A sweep of its own: the lease of the one before is over. */
  async function sweep() {
    await redis.del(keys.jobLease('face-sweep'));
    return faceSweepJob(context);
  }

  it('prepares a sent clip in three statements: in the queue, its own copy kept without sound, the upload gone, nobody told yet', async () => {
    const user = await person();
    const checkId = await sent(user, files.face);
    const { result, tally } = await statementCounter.measure(() => process(user.id, checkId));
    expect(result).toEqual({ outcome: 'prepared', durationMs: expect.any(Number) as unknown });
    expect(tally.statements).toBeLessThanOrEqual(3);
    const row = await checkRow(checkId);
    expect(row).toMatchObject({ status: 2, reject_reason: null, decided_at: null });
    expect(row?.duration_ms).toBeGreaterThanOrEqual(5_900);
    expect(row!.media_purge_at!.getTime() - Date.now()).toBeGreaterThan(6 * DAY);
    expect(stored(user.id)).toEqual([faceCheckClipKey(owner(user.id), checkId)]);
    const clipFile = storage.objects.get(`uploads/${faceCheckClipKey(owner(user.id), checkId)}`)!;
    expect(clipFile.contentType).toBe('video/mp4');
    expect(Buffer.from(clipFile.body).toString('latin1')).not.toContain('35.6892');
    // Nothing of it in the bucket that is served.
    expect(storage.keys('media', '')).toEqual([]);
    expect(events(user.id)).toEqual([]);
    expect(await queue('push').getJob(`send.verification.${checkId}`)).toBeUndefined();

    // Run again (a job that stopped before it could say it was done): the clip stays the team's.
    expect(await process(user.id, checkId)).toEqual({ outcome: 'skipped', reason: 'finished' });
    expect(stored(user.id)).toEqual([faceCheckClipKey(owner(user.id), checkId)]);
  }, 120_000);

  it('refuses a file that is no clip as unreadable, tells the person, deletes it, and counts it as none of their three', async () => {
    const user = await person();
    for (const [name, path] of Object.entries({ text: files.text, short: files.short, large: files.large, gone: null })) {
      const checkId = await sent(user, path);
      realtime.published.length = 0;
      expect(await process(user.id, checkId), name).toEqual({ outcome: 'unreadable' });
      expect(await checkRow(checkId), name).toMatchObject({ status: 4, reject_reason: UNREADABLE, duration_ms: null, decided_at: expect.any(Date) as unknown });
      expect(stored(user.id), name).toEqual([]);
      expect(events(user.id), name).toEqual([['profile', { verification: 'refused' }]]);
      const push = await queue('push').getJob(`send.verification.${checkId}`);
      expect(push?.data, name).toEqual({ type: 'verification', userId: user.id });
      expect(push?.opts.attempts).toBe(3);
    }
    // Four of them today, and the next start is free.
    expect((await faceCheckView(pg, user.id, { starts: 3, windowHours: 24 }))?.nextStartAtMs).toBeNull();

    // A larger file sent to the same link after the submit measured the first.
    const swapped = await sent(user, null);
    await storage.putObject('uploads', faceCheckUploadKey(owner(user.id), swapped), Buffer.alloc(FACE_CHECK_MAX_BYTES + 1), { contentType: 'video/mp4' });
    expect(await process(user.id, swapped)).toEqual({ outcome: 'unreadable' });
    expect(stored(user.id)).toEqual([]);
  }, 120_000);

  it('leaves nothing behind when the main photo changes, or the account goes, while it works', async () => {
    const changed = await person();
    const lapsed = await sent(changed, files.small);
    storage.onPut = async (key) => {
      if (key.startsWith('fc/')) await db.admin.query(`UPDATE photos SET position = 3 WHERE id = $1`, [changed.photo]);
    };
    expect(await process(changed.id, lapsed)).toEqual({ outcome: 'skipped', reason: 'over' });
    expect(await checkRow(lapsed)).toMatchObject({ status: 6 });
    expect(stored(changed.id)).toEqual([]);
    expect(events(changed.id)).toEqual([]);

    const purged = await person();
    const gone = await sent(purged, files.small);
    storage.onPut = async (key) => {
      if (key.startsWith('fc/')) await db.admin.query(`DELETE FROM verifications WHERE id = $1`, [gone]);
    };
    expect(await process(purged.id, gone)).toEqual({ outcome: 'skipped', reason: 'over' });
    expect(stored(purged.id)).toEqual([]);

    // Stopped after it had written the clip; by the time the queue runs it again the account and its row are gone.
    const swept = await person();
    const lost = await sent(swept, files.small);
    storage.onPut = async (key) => {
      if (key.startsWith('fc/')) throw new Error('the worker was stopped');
    };
    await expect(process(swept.id, lost)).rejects.toThrow(/stopped/);
    expect(stored(swept.id)).toHaveLength(2);
    await db.admin.query(`DELETE FROM verifications WHERE id = $1`, [lost]);
    expect(await process(swept.id, lost)).toEqual({ outcome: 'skipped', reason: 'no_row' });
    expect(stored(swept.id)).toEqual([]);

    // Another person's id in the job, or a check nobody sent: nothing of theirs is read, written or deleted.
    storage.onPut = null;
    const other = await person();
    const theirs = await sent(other, files.small);
    expect(await process(purged.id, theirs)).toEqual({ outcome: 'skipped', reason: 'no_row' });
    expect(await process(other.id, ids.nextId())).toEqual({ outcome: 'skipped', reason: 'no_row' });
    expect(stored(other.id)).toEqual([faceCheckUploadKey(owner(other.id), theirs)]);
    const filming = await person();
    const unsent = await idAt(MINUTE);
    await db.admin.query(
      `INSERT INTO verifications (id, user_id, photo_id, method, status, prompts, media_purge_at) VALUES ($1, $2, $3, 2, 1, '{2,4}', now() + interval '59 minutes')`,
      [unsent, filming.id, filming.photo],
    );
    await storage.putObject('uploads', faceCheckUploadKey(owner(filming.id), unsent), Buffer.from('a face'), { contentType: 'video/mp4' });
    expect(await process(filming.id, unsent)).toEqual({ outcome: 'skipped', reason: 'no_row' });
    expect(stored(filming.id)).toEqual([faceCheckUploadKey(owner(filming.id), unsent)]);
  }, 120_000);

  it('comes back when storage is not there, and fails for the queue to try again when it does not answer', async () => {
    const user = await person();
    const checkId = await sent(user, files.small);
    const job = processJob({ checkId, userId: user.id });
    await expect(faceProcessJob(job, { ...context, services: { ...services, media: null } })).rejects.toBeInstanceOf(DelayedError);
    expect(job.delayedUntil).toBeGreaterThan(Date.now());

    storage.onPut = async (key) => {
      if (key.startsWith('fc/')) throw new ProviderError('s3', 'PUT 503 SlowDown', { status: 503, retryable: true, code: 'SlowDown' });
    };
    await expect(process(user.id, checkId)).rejects.toThrow(/SlowDown/);
    expect(await checkRow(checkId)).toMatchObject({ status: 1 });
    expect(storage.keys('uploads', `fcu/${owner(user.id)}/`)).toHaveLength(1);
    storage.onPut = null;
    expect(await process(user.id, checkId)).toMatchObject({ outcome: 'prepared' });
  }, 120_000);

  it('prepares nothing while the check is off, and the sweep hands over what waited once it is on again', async () => {
    const user = await person();
    const checkId = await sent(user, files.small, 11 * MINUTE);
    const fresh = await sent(await person(), files.small, 9 * MINUTE);
    await turn(false);
    expect(await process(user.id, checkId)).toEqual({ outcome: 'skipped', reason: 'off' });
    expect(await sweep()).toMatchObject({ leased: true, requeued: 0 });
    expect(await checkRow(checkId)).toMatchObject({ status: 1 });
    expect(stored(user.id)).toHaveLength(1);

    await turn(true);
    const video = queue('video');
    expect(await sweep()).toMatchObject({ requeued: 1 });
    const job = await video.getJob(faceCheckJobIds.process(checkId));
    expect(job?.name).toBe('face-process');
    expect(job?.data).toEqual({ checkId, userId: user.id });
    expect(job?.opts.attempts).toBe(3);
    // Sent nine minutes ago: its own job may still be on its way.
    expect(await video.getJob(faceCheckJobIds.process(fresh))).toBeUndefined();
    // Waiting in the queue: not added a second time.
    expect(await sweep()).toMatchObject({ requeued: 0 });
    expect(await faceProcessJob(job!, context)).toMatchObject({ outcome: 'prepared' });
  }, 120_000);

  it('deletes a clip nobody looked at once its days are over, not a minute before, and lets the person start again', async () => {
    const user = await person();
    const checkId = await waiting(user, 6 * DAY);
    await db.admin.query(`UPDATE verifications SET media_purge_at = now() + interval '1 minute' WHERE id = $1`, [checkId]);
    expect(await sweep()).toMatchObject({ unseen: 0, cleared: 0 });
    expect(stored(user.id)).toHaveLength(1);

    await db.admin.query(`UPDATE verifications SET media_purge_at = now() - interval '1 second' WHERE id = $1`, [checkId]);
    expect(await sweep()).toMatchObject({ leased: true, unseen: 1, unsent: 0, cleared: 1 });
    expect(stored(user.id)).toEqual([]);
    expect(await checkRow(checkId)).toMatchObject({ status: 5, media_purge_at: null, decided_at: expect.any(Date) as unknown });
    expect(events(user.id)).toEqual([['profile', { verification: 'none' }]]);
    expect(await queue('push').getJob(`send.verification.${checkId}`)).toBeUndefined();
    expect((await faceCheckView(pg, user.id, { starts: 1, windowHours: 24 }))?.nextStartAtMs).toBeNull();

    // The same while the switch is off: what was filmed is never kept past its days.
    const second = await waiting(user, 8 * DAY);
    await turn(false);
    expect(await sweep()).toMatchObject({ unseen: 1, cleared: 1 });
    expect(stored(user.id)).toEqual([]);
    expect(await checkRow(second)).toMatchObject({ status: 5 });
  });

  it('sweeps an upload that was never sent within the hour, without a word to the person', async () => {
    const user = await person();
    const started = await idAt(61 * MINUTE);
    await db.admin.query(
      `INSERT INTO verifications (id, user_id, photo_id, method, status, prompts, media_purge_at) VALUES ($1, $2, $3, 2, 1, '{2,4}', now() - interval '1 minute')`,
      [started, user.id, user.photo],
    );
    await storage.putObject('uploads', faceCheckUploadKey(owner(user.id), started), Buffer.from('a face'), { contentType: 'video/mp4' });
    expect(await sweep()).toMatchObject({ unseen: 0, unsent: 1, cleared: 1 });
    expect(stored(user.id)).toEqual([]);
    expect(await checkRow(started)).toMatchObject({ status: 5, decided_at: null, media_purge_at: expect.any(Date) as unknown });
    expect(events(user.id)).toEqual([]);
  });

  it('looks once more a day after the start, for an upload that was still on its way when it came', async () => {
    const user = await person();
    const started = await idAt(61 * MINUTE);
    await db.admin.query(
      `INSERT INTO verifications (id, user_id, photo_id, method, status, prompts, media_purge_at) VALUES ($1, $2, $3, 2, 1, '{2,4}', now() - interval '1 minute')`,
      [started, user.id, user.photo],
    );
    expect(await sweep()).toMatchObject({ unsent: 1, cleared: 1 });
    // Begun in the link's last second over a slow line, it lands after the delete.
    await storage.putObject('uploads', faceCheckUploadKey(owner(user.id), started), Buffer.from('a face'), { contentType: 'video/mp4' });
    expect(await sweep()).toMatchObject({ cleared: 0 });
    const again = (await checkRow(started))!.media_purge_at;
    expect(again).toBeInstanceOf(Date);
    expect(again!.getTime() - Date.now()).toBeGreaterThan(22 * 60 * MINUTE);
    expect(again!.getTime() - Date.now()).toBeLessThan(23 * 60 * MINUTE);
    await db.admin.query(`UPDATE verifications SET media_purge_at = now() WHERE id = $1`, [started]);
    expect(await sweep()).toMatchObject({ cleared: 1 });
    expect(stored(user.id)).toEqual([]);
  });

  it('deletes what a decision could not: the clip after a yes and after a no, and a file sent to the link afterwards', async () => {
    const admin = (await db.admin.query<{ id: number }>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('team@example.org', 'Team', '$argon2id$x') RETURNING id`)).rows[0]!.id;
    for (const reason of [null, 1, 2, 3, 4, 6]) {
      const user = await person();
      // Started twenty minutes ago, so its upload link takes nothing any more.
      const checkId = await waiting(user, 20 * MINUTE);
      expect(await adminDecideFaceCheck(pg, { checkId, adminId: admin, reason, gift: true, ledgerId: ids.nextId() })).toMatchObject({ outcome: 'done' });
      expect(stored(user.id)).toHaveLength(1);
      expect(await sweep(), String(reason)).toMatchObject({ cleared: 1, unseen: 0 });
      expect(stored(user.id), String(reason)).toEqual([]);
      expect(await checkRow(checkId)).toMatchObject({ status: reason === null ? 3 : 4, media_purge_at: expect.any(Date) as unknown });
    }

    // Decided while the link still takes a file: looked at again once it does not.
    const user = await person();
    const quick = await waiting(user, 2 * MINUTE);
    expect(await adminDecideFaceCheck(pg, { checkId: quick, adminId: admin, reason: 1, gift: true, ledgerId: ids.nextId() })).toMatchObject({ outcome: 'done' });
    await storage.putObject('uploads', faceCheckUploadKey(owner(user.id), quick), Buffer.from('late'), { contentType: 'video/mp4' });
    expect(await sweep()).toMatchObject({ cleared: 0 });
    const due = (await checkRow(quick))!.media_purge_at!.getTime() - Date.now();
    expect(due).toBeGreaterThan(13 * MINUTE);
    expect(due).toBeLessThanOrEqual(14 * MINUTE);
    await db.admin.query(`UPDATE verifications SET media_purge_at = now() WHERE id = $1`, [quick]);
    expect(await sweep()).toMatchObject({ cleared: 1 });
    expect(stored(user.id)).toEqual([]);
  });

  it('keeps every file of an account under a legal hold, and deletes them once it ends', async () => {
    const user = await person();
    const checkId = await sent(user, files.small, 8 * DAY);
    await hold(user.id);
    await db.admin.query(`UPDATE verifications SET media_purge_at = now() + interval '1 day' WHERE id = $1`, [checkId]);
    expect(await process(user.id, checkId)).toMatchObject({ outcome: 'prepared' });
    // The original too: it is what a request would ask for.
    expect(stored(user.id)).toHaveLength(2);

    await db.admin.query(`UPDATE verifications SET media_purge_at = now() WHERE id = $1`, [checkId]);
    expect(await sweep()).toMatchObject({ unseen: 1, cleared: 0, deleted: 0 });
    await db.admin.query(`UPDATE verifications SET decided_at = now() - interval '400 days' WHERE id = $1`, [checkId]);
    expect(await sweep()).toMatchObject({ cleared: 0, deleted: 0 });
    expect(stored(user.id)).toHaveLength(2);

    await db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE user_id = $1`, [user.id]);
    expect(await sweep()).toMatchObject({ cleared: 1, deleted: 1 });
    expect(stored(user.id)).toEqual([]);
    expect(await checkRow(checkId)).toBeUndefined();
  }, 120_000);

  it('keeps a file it could not delete due, deletes the others, does the rest of its work, and gives its lease back', async () => {
    const [stuck, other] = [await person(), await person()];
    const first = await waiting(stuck, 9 * DAY);
    const second = await waiting(other, 8 * DAY);
    const lost = await sent(await person(), files.small, 11 * MINUTE);
    storage.stuck = (key) => key.includes(first);
    await redis.del(keys.jobLease('face-sweep'));
    await expect(faceSweepJob(context)).rejects.toThrow(/SlowDown/);
    expect(await redis.exists(keys.jobLease('face-sweep'))).toBe(0);
    expect(stored(stuck.id)).toHaveLength(1);
    expect(stored(other.id)).toEqual([]);
    expect(await checkRow(first)).toMatchObject({ status: 5, media_purge_at: expect.any(Date) as unknown });
    expect(await checkRow(second)).toMatchObject({ status: 5, media_purge_at: null });
    expect(await queue('video').getJob(faceCheckJobIds.process(lost))).toBeDefined();

    // The queue's retry: the lease is free, and what is left goes.
    storage.stuck = null;
    expect(await faceSweepJob(context)).toMatchObject({ leased: true, unseen: 0, cleared: 1 });
    expect(stored(stuck.id)).toEqual([]);
    // Another process's run in the same quarter of an hour does nothing.
    expect(await faceSweepJob(context)).toEqual({ leased: false, unseen: 0, unsent: 0, cleared: 0, requeued: 0, deleted: 0 });
  });

  it('works through more than a batch, and drops old rows but never the yes a badge stands on', async () => {
    const due: { id: string }[] = [];
    for (let i = 0; i < 5; i += 1) {
      const user = await person();
      await waiting(user, 8 * DAY);
      due.push(user);
    }
    const old = await person();
    const rows: Record<string, string> = {};
    for (const [name, days, status, reason] of [
      ['yes', 400, 3, null],
      ['no', FACE_CHECK_ROW_DAYS + 1, 4, 1],
      ['recent', FACE_CHECK_ROW_DAYS - 1, 4, 1],
    ] as const) {
      rows[name] = await waiting(old, days * DAY);
      await db.admin.query(`UPDATE verifications SET status = $2, reject_reason = $3, decided_at = submitted_at, media_purge_at = NULL WHERE id = $1`, [rows[name], status, reason]);
    }
    for (const [name, days] of [
      ['unsent', FACE_CHECK_UNSENT_DAYS + 1],
      ['unsentToday', 0],
    ] as const) {
      rows[name] = await idAt(days * DAY);
      await db.admin.query(`INSERT INTO verifications (id, user_id, method, status, prompts) VALUES ($1, $2, 2, 5, '{1,2}')`, [rows[name], old.id]);
    }
    await redis.del(keys.jobLease('face-sweep'));
    expect(await faceSweepJob(context, { batch: 2, batches: 10 })).toEqual({ leased: true, unseen: 5, unsent: 0, cleared: 5, requeued: 0, deleted: 2 });
    for (const user of due) expect(stored(user.id)).toEqual([]);
    const left = (await db.admin.query<{ id: string }>(`SELECT id::text AS id FROM verifications WHERE user_id = $1`, [old.id])).rows.map((r) => r.id);
    expect(left.sort()).toEqual([rows['yes'], rows['recent'], rows['unsentToday']].sort());
  });

  it('purges every file of an account, uploads and clips, and only its own', async () => {
    const [purged, other] = [await person(), await person()];
    await waiting(purged);
    await storage.putObject('uploads', faceCheckUploadKey(owner(purged.id), ids.nextId()), Buffer.from('a face'), { contentType: 'video/mp4' });
    const kept = await waiting(other);
    expect(await purgeFaceChecks(media, services.publicIds, purged.id)).toBe(2);
    expect(stored(purged.id)).toEqual([]);
    expect(stored(other.id)).toEqual([faceCheckClipKey(owner(other.id), kept)]);
  });

  it('runs in the video queue, one at a time, the sweep every quarter of an hour', async () => {
    const definition = videoQueue();
    expect(definition.schedules).toEqual([
      { id: 'face-sweep', name: 'face-sweep', repeat: { every: 15 * MINUTE }, opts: { attempts: 3, backoff: { type: 'exponential', delay: MINUTE } } },
    ]);
    const user = await person();
    const checkId = await sent(user, files.text);
    expect(await definition.process(processJob({ checkId, userId: user.id }), context)).toEqual({ outcome: 'unreadable' });
    await redis.del(keys.jobLease('face-sweep'));
    expect(await definition.process({ name: 'face-sweep', data: {} } as unknown as Parameters<typeof definition.process>[0], context)).toMatchObject({ leased: true });
  });

  it('never wrote in a log line where a clip is or whose', () => {
    // Everything above logged into `lines`.
    expect(lines.length).toBeGreaterThan(5);
    const all = lines.join('');
    for (const needle of ['fc/', 'fcu/', '.mp4', ...people, ...people.map(owner)]) expect(all.includes(needle), needle).toBe(false);
  });
});
