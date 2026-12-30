import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { photoModFlags, photoRejectReason } from '@app/shared';
import {
  FakeObjectStorage,
  FakeRealtimePublisher,
  IdGenerator,
  createKeys,
  createPublicIds,
  profileVideoKey,
  profileVideoPosterKey,
  profileVideoUploadKey,
  type MediaStore,
  type ProfileVideoProcessJob,
  type ProfileVideoSweepJob,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator, type ModerationInput, type ModerationVerdict, type PhotoModerator } from '../src/photos/moderation.js';
import { combineVerdicts, processVideoJob, purgeProfileVideos, videoQueue, videoSweepJob } from '../src/queues/video.js';
import type { WorkerServices } from '../src/services.js';
import { checkOutput, probeVideo, processVideo, UnreadableVideoError, type VideoProbe } from '../src/video/pipeline.js';
import { hasDatabase, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

const run = promisify(execFile);

/** ffmpeg is a dependency of the worker image and of CI; elsewhere these tests run only where it is installed. */
const hasFfmpeg = !spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).error;
const withFfmpeg = hasFfmpeg || Boolean(process.env['CI']);
/** Encoders and decoders of the ffmpeg installed, for the clips only some builds can make or read. */
const codecList = (kind: '-encoders' | '-decoders') => (hasFfmpeg ? spawnSync('ffmpeg', ['-hide_banner', kind], { encoding: 'utf8' }).stdout : '');
const encoders = codecList('-encoders');
const decoders = codecList('-decoders');
const has = (list: string, name: string) => list.includes(` ${name} `);

const LOCATION = '+35.6892+051.3890/';
const CREATED = '2026-01-01T10:00:00Z';
const NUDITY = photoRejectReason.code('nudity');
const VIOLENCE = photoRejectReason.code('violence');
const NO_FACE = photoRejectReason.code('no_face');

async function ffmpeg(args: readonly string[]): Promise<void> {
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { timeout: 60_000, maxBuffer: 1024 * 1024 });
}

interface RawStream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  tags?: Record<string, string>;
  side_data_list?: { side_data_type?: string; rotation?: number }[];
}

async function rawProbe(path: string): Promise<{ format: { duration?: string; tags?: Record<string, string> }; streams: RawStream[] }> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout) as { format: { duration?: string; tags?: Record<string, string> }; streams: RawStream[] };
}

function rate(value: string | undefined): number {
  const [n, d] = (value ?? '0/1').split('/').map(Number);
  return d ? n! / d : 0;
}

/** Test clips made by ffmpeg's own sources: a picture with moving content and a tone. */
async function clips(dir: string) {
  const source = (size: string, fps: number, seconds: number) => [
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ];
  // A phone's portrait clip: stored landscape with a 90° display rotation, a location and a creation time.
  const landscape = join(dir, 'landscape.mov');
  await ffmpeg([...source('1920x1080', 60, 3), landscape]);
  const portrait = join(dir, 'portrait.mov');
  await ffmpeg([
    '-display_rotation:v:0', '90', '-i', landscape, '-c', 'copy',
    '-metadata', `location=${LOCATION}`, '-metadata', `creation_time=${CREATED}`,
    '-metadata:s:v:0', `creation_time=${CREATED}`, '-f', 'mov', portrait,
  ]);
  const long = join(dir, 'long.mp4');
  await ffmpeg([...source('640x360', 30, 5.8), long]);
  const over = join(dir, 'over.mp4');
  await ffmpeg([...source('640x360', 30, 7), over]);
  const text = join(dir, 'notes.mp4');
  await writeFile(text, 'not a video at all\n'.repeat(200));
  // A picture shorter than its sound (no -shortest): half a second of video under five of audio, and two under eight.
  const picture = (seconds: number, sound: number) => [
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${sound}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
  ];
  const blink = join(dir, 'blink.mp4');
  await ffmpeg([...picture(0.5, 5), blink]);
  const brief = join(dir, 'brief.mp4');
  await ffmpeg([...picture(2, 8), brief]);
  return { portrait, long, over, text, blink, brief };
}

/** Clips in codecs on either side of the decoders allowed; null where this ffmpeg cannot make one. */
async function codecClips(dir: string) {
  const make = async (name: string, encoder: string | null, args: readonly string[]) => {
    if (encoder && !has(encoders, encoder)) return null;
    const path = join(dir, name);
    await ffmpeg([...args, path]);
    return path;
  };
  const picture = ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=2'];
  const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'];
  const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
  return {
    // Outside the list: PCM audio beside an H.264 picture, an MPEG-2 picture.
    pcm: (await make('pcm.mov', null, [...picture, ...tone, ...h264, '-c:a', 'pcm_s16le', '-f', 'mov']))!,
    mpeg2: (await make('mpeg2.mov', null, [...picture, '-c:v', 'mpeg2video', '-f', 'mov']))!,
    // Inside it, through the decoders ffmpeg picks for them (mp3float, libdav1d).
    mp3: await make('mp3.mp4', 'libmp3lame', [...picture, ...tone, ...h264, '-c:a', 'libmp3lame']),
    av1: has(decoders, 'libdav1d') ? await make('av1.mp4', 'libaom-av1', [...picture, ...tone, '-c:v', 'libaom-av1', '-cpu-used', '8', '-pix_fmt', 'yuv420p', '-c:a', 'aac']) : null,
  };
}

describe.skipIf(!withFfmpeg)('the video pipeline (ffmpeg)', () => {
  let dir: string;
  let files: Awaited<ReturnType<typeof clips>>;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pv-test-'));
    files = await clips(dir);
    // The test clip really is stored landscape, turned, and carries the tags.
    const source = await rawProbe(files.portrait);
    expect(source.format.tags?.['location']).toBe(LOCATION);
    expect(source.format.tags?.['creation_time']).toMatch(/^2026-01-01T10:00:00/);
    const video = source.streams.find((s) => s.codec_type === 'video');
    expect([video?.width, video?.height]).toEqual([1920, 1080]);
    expect(video?.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) === 90)).toBe(true);
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('turns a portrait clip upright within 720 x 1280, as H.264 and AAC, with none of the source tags', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    const out = await processVideo(work, files.portrait, 15);
    expect([out.width, out.height]).toEqual([720, 1280]);
    expect(out.durationMs).toBeGreaterThanOrEqual(2_900);
    expect(out.durationMs).toBeLessThanOrEqual(3_100);

    const probed = await rawProbe(out.output);
    expect(probed.streams.map((s) => s.codec_type).sort()).toEqual(['audio', 'video']);
    const video = probed.streams.find((s) => s.codec_type === 'video')!;
    const audio = probed.streams.find((s) => s.codec_type === 'audio')!;
    expect(video).toMatchObject({ codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', width: 720, height: 1280 });
    expect(rate(video.avg_frame_rate)).toBeLessThanOrEqual(30);
    expect(audio.codec_name).toBe('aac');
    // No rotation left to apply, no location, no creation time, anywhere in the file.
    expect(video.side_data_list ?? []).toEqual([]);
    expect(Object.keys(probed.format.tags ?? {}).sort()).toEqual(['compatible_brands', 'major_brand', 'minor_version']);
    for (const stream of probed.streams) {
      expect(stream.tags?.['creation_time']).toBeUndefined();
      expect(stream.tags?.['location']).toBeUndefined();
    }
    const bytes = (await readFile(out.output)).toString('latin1');
    for (const needle of ['35.6892', '051.3890', '2026-01-01', '\u00a9xyz', 'Lavf']) expect(bytes).not.toContain(needle);
    const again = await probeVideo(out.output);
    expect(() => checkOutput(again)).not.toThrow();
    expect(out.bytes).toBe(bytes.length);

    // Poster and the three moderation frames: WebP, 640 wide, upright.
    for (const frame of [out.poster, ...out.frames]) {
      const meta = await sharp(frame.body).metadata();
      expect(meta.format).toBe('webp');
      expect([meta.width, meta.height]).toEqual([640, 1138]);
      expect([frame.width, frame.height]).toEqual([640, 1138]);
      expect(meta.exif).toBeUndefined();
    }
    expect(out.frames).toHaveLength(3);
    expect(out.blurhash.length).toBeGreaterThan(20);
    expect(out.blurhash.length).toBeLessThanOrEqual(64);
  }, 120_000);

  it('cuts a clip a little longer than the switch allows to its length', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    const out = await processVideo(work, files.long, 5);
    expect(out.durationMs).toBeLessThanOrEqual(5_100);
    expect(out.durationMs).toBeGreaterThanOrEqual(4_900);
    expect([out.width, out.height]).toEqual([640, 360]);
  }, 120_000);

  it('refuses a text file named .mp4 and a clip past the length bound as not usable', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    await expect(processVideo(work, files.text, 15)).rejects.toMatchObject({ reason: 'probe' });
    await expect(processVideo(work, files.over, 5)).rejects.toBeInstanceOf(UnreadableVideoError);
    await expect(processVideo(work, files.over, 5)).rejects.toMatchObject({ reason: 'duration' });
  }, 120_000);

  it('measures the picture, not the longer sound: under a second of it is refused, two seconds are cut where the picture ends', async () => {
    const work = await mkdtemp(join(dir, 'job-'));
    // The file runs five seconds; its picture half of one.
    expect((await rawProbe(files.blink)).format.duration).toMatch(/^5\./);
    await expect(processVideo(work, files.blink, 15)).rejects.toMatchObject({ reason: 'duration' });

    // Eight seconds of sound under two of picture: within a five-second switch, and served two seconds long.
    const out = await processVideo(work, files.brief, 5);
    expect(out.durationMs).toBeGreaterThanOrEqual(1_900);
    expect(out.durationMs).toBeLessThanOrEqual(2_100);
    expect(out.frames).toHaveLength(3);
    const probed = await rawProbe(out.output);
    expect(Number(probed.format.duration)).toBeLessThanOrEqual(2.2);
  }, 120_000);

  it('opens only the decoders allowed: other codecs are not usable, MP3 and AV1 through the decoders ffmpeg picks are', async () => {
    const codecs = await codecClips(dir);
    const work = await mkdtemp(join(dir, 'job-'));
    // ffprobe refuses to open a decoder outside the list, whichever stream needs it.
    await expect(processVideo(work, codecs.pcm, 15)).rejects.toMatchObject({ reason: 'probe' });
    await expect(processVideo(work, codecs.mpeg2, 15)).rejects.toMatchObject({ reason: 'probe' });
    for (const path of [codecs.mp3, codecs.av1]) {
      if (!path) continue;
      const out = await processVideo(work, path, 15);
      expect([out.width, out.height, out.frames.length]).toEqual([320, 240, 3]);
    }
  }, 120_000);
});

describe('the output\'s checks', () => {
  const good: VideoProbe = {
    format: { duration: '3.000000', tags: { major_brand: 'isom', minor_version: '512', compatible_brands: 'isomiso2avc1mp41' } },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'h264', width: 720, height: 1280, duration: '3.000000', tags: { language: 'und', handler_name: 'VideoHandler', vendor_id: '[0][0][0][0]', encoder: 'Lavc libx264' } },
      { index: 1, codec_type: 'audio', codec_name: 'aac', duration: '3.100000', tags: { language: 'und', handler_name: 'SoundHandler' } },
    ],
  };

  it('takes the video stream\'s own length, and refuses an output not as it must be as unreadable', () => {
    expect(checkOutput(good)).toEqual({ width: 720, height: 1280, durationSeconds: 3 });
    const [video, audio] = good.streams as [VideoProbe['streams'][number], VideoProbe['streams'][number]];
    for (const [detail, probe] of [
      ['format tag location left', { ...good, format: { ...good.format, tags: { ...good.format?.tags, location: '+35.6892+051.3890/' } } }],
      ['unexpected streams', { ...good, streams: [video, audio, { ...audio, index: 2 }] }],
      ['unexpected size', { ...good, streams: [{ ...video, width: 1080, height: 1920 }, audio] }],
      ['no video length', { ...good, streams: [{ ...video, duration: undefined }, audio] }],
    ] as const) {
      let thrown: unknown = null;
      try {
        checkOutput(probe as VideoProbe);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, detail).toBeInstanceOf(UnreadableVideoError);
      expect(thrown).toMatchObject({ reason: 'output', detail });
    }
  });
});

describe('the frames\' verdicts as one', () => {
  it('lets the worst win, ORs the labels and keeps the first rejection\'s reason', () => {
    const approve: ModerationVerdict = { verdict: 'approve', labels: 0 };
    const review: ModerationVerdict = { verdict: 'review', labels: photoModFlags.code('text') };
    expect(combineVerdicts([approve, approve, approve])).toEqual({ verdict: 'approve', labels: 0 });
    expect(combineVerdicts([approve, review, approve])).toEqual({ verdict: 'review', labels: photoModFlags.code('text') });
    expect(
      combineVerdicts([
        review,
        { verdict: 'reject', labels: photoModFlags.code('nudity'), reason: NUDITY },
        { verdict: 'reject', labels: photoModFlags.code('violence'), reason: VIOLENCE },
      ]),
    ).toEqual({ verdict: 'reject', labels: photoModFlags.code('text') | photoModFlags.code('nudity') | photoModFlags.code('violence'), reason: NUDITY });
    // A frame without a face is no reason to refuse a video: it waits for a human.
    expect(combineVerdicts([approve, { verdict: 'reject', labels: photoModFlags.code('no_face'), reason: NO_FACE }, approve])).toEqual({
      verdict: 'review',
      labels: photoModFlags.code('no_face'),
    });
  });
});

type FakeJob<T> = Job<T> & { delayedUntil?: number };

function fakeJob<T>(name: string, data: T): FakeJob<T> {
  const job = {
    name,
    data,
    id: `${name}.test`,
    async updateData(next: T) {
      job.data = next;
    },
    async moveToDelayed(timestamp: number) {
      job.delayedUntil = timestamp;
    },
  } as unknown as FakeJob<T>;
  return job;
}

/** A moderator answering each frame in turn from a list, and running a hook on each call. */
class ScriptedModerator implements PhotoModerator {
  readonly name = 'scripted';
  readonly seen: ModerationInput[] = [];
  constructor(
    private readonly verdicts: ModerationVerdict[],
    private readonly onCheck?: (input: ModerationInput) => Promise<void>,
  ) {}

  async check(input: ModerationInput): Promise<ModerationVerdict> {
    this.seen.push(input);
    if (this.onCheck) await this.onCheck(input);
    return this.verdicts[this.seen.length - 1] ?? { verdict: 'approve', labels: 0 };
  }
}

describe.skipIf(!hasDatabase || !hasRedis || !withFfmpeg)('the video jobs (PostgreSQL, Valkey, ffmpeg)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let storage: FakeObjectStorage;
  let media: MediaStore;
  let realtime: FakeRealtimePublisher;
  let services: WorkerServices;
  let context: JobContext;
  let dir: string;
  let files: Awaited<ReturnType<typeof clips>>;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);

  beforeAll(async () => {
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.url, applicationName: 'worker-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    storage = new FakeObjectStorage();
    media = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    realtime = new FakeRealtimePublisher();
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
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    dir = await mkdtemp(join(tmpdir(), 'pv-test-'));
    files = await clips(dir);
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
  });

  async function person(): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1994-05-17', 2, 'IR', 30)`,
      [id],
    );
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, 'Sam')`, [id]);
    return id;
  }

  const owner = (userId: string) => services.publicIds.user.encode(userId);

  /** What `complete` leaves: the upload in the private bucket and a row in status 1. */
  async function uploaded(userId: string, path: string): Promise<string> {
    const videoId = ids.nextId();
    await storage.putObject('uploads', profileVideoUploadKey(owner(userId), videoId), await readFile(path), { contentType: 'video/mp4' });
    await db.admin.query(`INSERT INTO profile_videos (id, user_id, status) VALUES ($1, $2, 1)`, [videoId, userId]);
    return videoId;
  }

  async function videoRow(videoId: string) {
    const { rows } = await db.admin.query<{
      status: number;
      reject_reason: number | null;
      mod_flags: number;
      duration_ms: number | null;
      w: number | null;
      h: number | null;
      bytes: number | null;
      blurhash: string | null;
      decided_at: Date | null;
    }>(`SELECT status, reject_reason, mod_flags, duration_ms, w, h, bytes, blurhash, decided_at FROM profile_videos WHERE id = $1`, [videoId]);
    return rows[0];
  }

  function job(videoId: string, userId: string, maxSeconds = 15) {
    return fakeJob<ProfileVideoProcessJob>('process', { videoId, userId, maxSeconds });
  }

  function servedKeys(userId: string): string[] {
    return storage.keys('media', `pv/${owner(userId)}/`);
  }

  it('re-encodes, stores the clip and its poster, moderates three frames and finishes the row in two statements', async () => {
    const moderator = new ScriptedModerator([]);
    services.photoModerator = moderator;
    const userId = await person();
    const videoId = await uploaded(userId, files.portrait);
    const version = await redis.get(keys.meVersion(userId));

    const { result, tally } = await statementCounter.measure(() => processVideoJob(job(videoId, userId), context));
    expect(result).toEqual({ outcome: 'processed', status: 'approved' });
    expect(tally.statements).toBe(2);

    const row = await videoRow(videoId);
    expect(row).toMatchObject({ status: 3, reject_reason: null, mod_flags: 0, w: 720, h: 1280 });
    expect(row?.duration_ms).toBeGreaterThanOrEqual(2_900);
    expect(row?.duration_ms).toBeLessThanOrEqual(3_100);
    expect(row?.blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{20,64}$/);
    expect(row?.decided_at).toBeInstanceOf(Date);

    // The upload is gone; the media bucket holds the MP4 and its poster only.
    expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toEqual([]);
    expect(servedKeys(userId)).toEqual([profileVideoKey(owner(userId), videoId), profileVideoPosterKey(owner(userId), videoId)].sort());
    const mp4 = storage.objects.get(`media/${profileVideoKey(owner(userId), videoId)}`);
    expect(mp4?.contentType).toBe('video/mp4');
    expect(row?.bytes).toBe(mp4?.body.length);
    const text = Buffer.from(mp4!.body).toString('latin1');
    for (const needle of ['35.6892', '2026-01-01']) expect(text).not.toContain(needle);
    const poster = storage.objects.get(`media/${profileVideoPosterKey(owner(userId), videoId)}`);
    expect(poster?.contentType).toBe('image/webp');
    expect((await sharp(poster!.body).metadata()).width).toBe(640);

    // The moderator saw three WebP frames of the re-encoded clip, nothing else.
    expect(moderator.seen.map((s) => [s.photoId, s.mime, s.width, s.height])).toEqual([
      [videoId, 'image/webp', 640, 1138],
      [videoId, 'image/webp', 640, 1138],
      [videoId, 'image/webp', 640, 1138],
    ]);
    // The own view is read again, and the person hears of it.
    expect(await redis.get(keys.meVersion(userId))).not.toBe(version);
    const event = realtime.published.find((p) => p.envelope.t === 'profile' && JSON.stringify(p.envelope.d).includes(videoId));
    expect(event?.channels).toEqual([`user:#${owner(userId)}`]);
    expect(event?.envelope.d).toEqual({ video: { id: videoId, status: 'approved' } });
  }, 120_000);

  it('lets the worst of the three frames\' verdicts win', async () => {
    const userId = await person();
    services.photoModerator = new ScriptedModerator([
      { verdict: 'approve', labels: 0 },
      { verdict: 'review', labels: photoModFlags.code('text') },
      { verdict: 'approve', labels: 0 },
    ]);
    const waiting = await uploaded(userId, files.long);
    expect(await processVideoJob(job(waiting, userId, 5), context)).toEqual({ outcome: 'processed', status: 'review' });
    const row = await videoRow(waiting);
    expect(row).toMatchObject({ status: 2, mod_flags: photoModFlags.code('text'), reject_reason: null, decided_at: null });
    // Cut to the switch's length.
    expect(row?.duration_ms).toBeLessThanOrEqual(5_100);

    const other = await person();
    services.photoModerator = new ScriptedModerator([
      { verdict: 'review', labels: 0 },
      { verdict: 'approve', labels: 0 },
      { verdict: 'reject', labels: photoModFlags.code('nudity'), reason: NUDITY },
    ]);
    const refused = await uploaded(other, files.long);
    expect(await processVideoJob(job(refused, other, 5), context)).toEqual({ outcome: 'processed', status: 'rejected' });
    expect(await videoRow(refused)).toMatchObject({ status: 4, reject_reason: NUDITY, mod_flags: photoModFlags.code('nudity') });
    // Rejected: nothing was written to the media bucket, and the upload is gone.
    expect(servedKeys(other)).toEqual([]);
    expect(storage.keys('uploads', `pvu/${owner(other)}/`)).toEqual([]);
  }, 120_000);

  it('rejects a text file named .mp4, a clip past the length bound and a picture under a second as unreadable, with nothing written', async () => {
    const moderator = new ScriptedModerator([]);
    services.photoModerator = moderator;
    // The half-second picture under five seconds of sound finishes (no retry), as unreadable.
    for (const path of [files.text, files.over, files.blink]) {
      const userId = await person();
      const videoId = await uploaded(userId, path);
      const version = await redis.get(keys.meVersion(userId));
      expect(await processVideoJob(job(videoId, userId, 5), context)).toEqual({ outcome: 'processed', status: 'rejected' });
      expect(await videoRow(videoId)).toMatchObject({ status: 4, reject_reason: photoRejectReason.code('unreadable'), duration_ms: null, w: null, h: null, bytes: null, blurhash: null });
      expect(servedKeys(userId)).toEqual([]);
      expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toEqual([]);
      expect(await redis.get(keys.meVersion(userId))).not.toBe(version);
    }
    expect(moderator.seen).toEqual([]);
  }, 120_000);

  it('leaves nothing when the video is deleted while it is processed, unless a legal hold keeps it', async () => {
    const userId = await person();
    const videoId = await uploaded(userId, files.long);
    services.photoModerator = new ScriptedModerator([], async (input) => {
      await db.admin.query(`DELETE FROM profile_videos WHERE id = $1`, [input.photoId]);
    });
    expect(await processVideoJob(job(videoId, userId, 5), context)).toEqual({ outcome: 'skipped', reason: 'deleted' });
    expect(await videoRow(videoId)).toBeUndefined();
    expect(servedKeys(userId)).toEqual([]);
    expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toEqual([]);
    expect(realtime.published.some((p) => JSON.stringify(p.envelope.d).includes(videoId))).toBe(false);

    const held = await person();
    const heldVideo = await uploaded(held, files.long);
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [ids.nextId(), held]);
    expect(await processVideoJob(job(heldVideo, held, 5), context)).toEqual({ outcome: 'skipped', reason: 'deleted' });
    expect(servedKeys(held)).toHaveLength(2);
    expect(storage.keys('uploads', `pvu/${owner(held)}/`)).toHaveLength(1);
  }, 120_000);

  it('waits for a row written just after the job, then leaves the upload to its sweep', async () => {
    services.photoModerator = new ScriptedModerator([]);
    const userId = await person();
    const videoId = ids.nextId();
    const waiting = job(videoId, userId);
    await expect(processVideoJob(waiting, context)).rejects.toThrow();
    expect(waiting.delayedUntil).toBeGreaterThan(Date.now());
    expect(waiting.data).toMatchObject({ videoId, waits: 1 });
    const last = fakeJob('process', { videoId, userId, maxSeconds: 15, waits: 5 });
    expect(await processVideoJob(last, context)).toEqual({ outcome: 'skipped', reason: 'no_row' });

    // A re-run after the row was finished only tidies the upload.
    const done = await uploaded(userId, files.long);
    await db.admin.query(`UPDATE profile_videos SET status = 4, reject_reason = 8 WHERE id = $1`, [done]);
    expect(await processVideoJob(job(done, userId, 5), context)).toEqual({ outcome: 'skipped', reason: 'finished' });
    expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toEqual([]);
  });

  async function files3(userId: string, videoId: string): Promise<void> {
    const body = new Uint8Array([1, 2, 3]);
    await storage.putObject('uploads', profileVideoUploadKey(owner(userId), videoId), body, { contentType: 'video/mp4' });
    await storage.putObject('media', profileVideoKey(owner(userId), videoId), body, { contentType: 'video/mp4' });
    await storage.putObject('media', profileVideoPosterKey(owner(userId), videoId), body, { contentType: 'image/webp' });
  }

  function sweep(userId: string, videoId: string, reason: ProfileVideoSweepJob['reason'] = 'upload') {
    return videoSweepJob(fakeJob<ProfileVideoSweepJob>('video-sweep', { userId, videoId, reason }), context);
  }

  it('sweeps what no row needs: everything of an unused video, the upload of a used one, nothing under a hold', async () => {
    const unused = await person();
    const gone = ids.nextId();
    await files3(unused, gone);
    expect(await sweep(unused, gone, 'deleted')).toEqual({ outcome: 'swept', objects: 3 });
    expect(servedKeys(unused)).toEqual([]);
    expect(storage.keys('uploads', `pvu/${owner(unused)}/`)).toEqual([]);

    const used = await person();
    const shown = ids.nextId();
    await db.admin.query(`INSERT INTO profile_videos (id, user_id, status, duration_ms, w, h) VALUES ($1, $2, 3, 9000, 720, 1280)`, [shown, used]);
    await files3(used, shown);
    expect(await sweep(used, shown)).toEqual({ outcome: 'swept', objects: 1 });
    expect(servedKeys(used)).toHaveLength(2);
    expect(storage.keys('uploads', `pvu/${owner(used)}/`)).toEqual([]);

    // Still processing: its job reads the upload and may be writing the served files.
    const processing = await person();
    const working = ids.nextId();
    await db.admin.query(`INSERT INTO profile_videos (id, user_id, status) VALUES ($1, $2, 1)`, [working, processing]);
    await files3(processing, working);
    expect(await sweep(processing, working)).toEqual({ outcome: 'kept', reason: 'processing' });
    expect(storage.keys('uploads', `pvu/${owner(processing)}/`)).toHaveLength(1);
    expect(servedKeys(processing)).toHaveLength(2);

    const held = await person();
    const kept = ids.nextId();
    await files3(held, kept);
    await db.admin.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES ($1, $2, 1)`, [ids.nextId(), held]);
    expect(await sweep(held, kept)).toEqual({ outcome: 'kept', reason: 'held' });
    expect(servedKeys(held)).toHaveLength(2);
    expect(storage.keys('uploads', `pvu/${owner(held)}/`)).toHaveLength(1);

    // A rejected one's files go; its upload too.
    const refused = await person();
    const rejected = ids.nextId();
    await db.admin.query(`INSERT INTO profile_videos (id, user_id, status, reject_reason) VALUES ($1, $2, 4, 2)`, [rejected, refused]);
    await files3(refused, rejected);
    expect(await sweep(refused, rejected, 'rejected')).toEqual({ outcome: 'swept', objects: 3 });
    expect(servedKeys(refused)).toEqual([]);
  });

  it('waits while a deleted or replaced video\'s row is still there, then keeps its files; sweeps them once the row is gone', async () => {
    for (const reason of ['deleted', 'replaced'] as const) {
      const userId = await person();
      const videoId = ids.nextId();
      await db.admin.query(`INSERT INTO profile_videos (id, user_id, status, duration_ms, w, h) VALUES ($1, $2, 3, 9000, 720, 1280)`, [videoId, userId]);
      await files3(userId, videoId);

      // The delete has not committed yet: the sweep comes back later, files untouched.
      const first = fakeJob<ProfileVideoSweepJob>('video-sweep', { userId, videoId, reason });
      await expect(videoSweepJob(first, context)).rejects.toThrow();
      expect(first.delayedUntil).toBeGreaterThan(Date.now());
      expect(first.data).toEqual({ userId, videoId, reason, waits: 1 });
      expect(servedKeys(userId)).toHaveLength(2);

      // Still there after every wait: the delete failed, the files stay with the row.
      expect(await videoSweepJob(fakeJob<ProfileVideoSweepJob>('video-sweep', { userId, videoId, reason, waits: 5 }), context)).toEqual({ outcome: 'kept', reason: 'not_deleted' });
      expect(servedKeys(userId)).toHaveLength(2);
      expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toHaveLength(1);

      // Committed: the next run sweeps everything.
      await db.admin.query(`DELETE FROM profile_videos WHERE id = $1`, [videoId]);
      expect(await videoSweepJob(first, context)).toEqual({ outcome: 'swept', objects: 3 });
      expect(servedKeys(userId)).toEqual([]);
      expect(storage.keys('uploads', `pvu/${owner(userId)}/`)).toEqual([]);
    }
  });

  it('purges every video file of an account, and only its own', async () => {
    const purged = await person();
    const other = await person();
    await files3(purged, ids.nextId());
    await files3(purged, ids.nextId());
    await files3(other, ids.nextId());
    expect(await purgeProfileVideos(media, services.publicIds, purged)).toBe(6);
    expect(servedKeys(purged)).toEqual([]);
    expect(storage.keys('uploads', `pvu/${owner(purged)}/`)).toEqual([]);
    expect(servedKeys(other)).toHaveLength(2);
    expect(storage.keys('uploads', `pvu/${owner(other)}/`)).toHaveLength(1);
  });

  it('runs one job at a time and takes only the jobs it has', async () => {
    const queue = videoQueue();
    expect(queue.name).toBe('video');
    expect(queue.concurrency).toBe(1);
    await expect(queue.process(fakeJob('other', {}), context)).rejects.toThrow(/no job named "other"/);
    const userId = await person();
    const videoId = ids.nextId();
    expect(await queue.process(fakeJob<ProfileVideoSweepJob>('video-sweep', { userId, videoId, reason: 'upload' }), context)).toEqual({ outcome: 'swept', objects: 3 });
  });
});
