import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { finishProfileVideo, profileVideoFileState, profileVideoToProcess, type ProfileVideoOutcome } from '@app/db';
import { photoRejectReason, photoStatus, realtimeEnvelope, userChannel } from '@app/shared';
import {
  bumpVersion,
  FACE_SWEEP_EVERY_MS,
  IdGeneratorUnavailableError,
  markProfilesChanged,
  ProviderError,
  PROFILE_VIDEO_CACHE_CONTROL,
  PROFILE_VIDEO_READ_MAX_BYTES,
  profileVideoKey,
  profileVideoPosterKey,
  profileVideoPrefixes,
  profileVideoProcessJobSchema,
  profileVideoSweepJobSchema,
  profileVideoUploadKey,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { ModerationVerdict, PhotoModerator } from '../photos/moderation.js';
import type { WorkerServices } from '../services.js';
import { processVideo, UnreadableVideoError, type ProcessedVideo, type WebpFrame } from '../video/pipeline.js';
import { withTempDir } from '../video/tools.js';
import { faceProcessJob, faceSweepJob, type FaceProcessResult, type FaceSweepResult } from './faceChecks.js';
import type { JobContext, QueueDefinition } from './types.js';

/**
 * The profile video pipeline (queue `video`, one job at a time):
 *
 * - `process` (`process.<videoId>`, queued by the completion just before
 *   its row is written): reads the upload (at most 25 MiB) into a fresh
 *   0700 temporary directory, which is removed whatever happens; probes,
 *   re-encodes and frames it (video/pipeline.ts); runs the photo moderator
 *   on three frames (the worst verdict wins, labels OR'ed, the first
 *   rejection's reason kept); unless that verdict rejects it, writes the
 *   MP4 and its poster to the media bucket; then the outcome to the row in
 *   one statement, only while the row is still this account's video and
 *   processing (otherwise it deletes what it wrote); deletes the upload;
 *   bumps the own-account version, notes the card change and tells the
 *   person (`profile` event). A rejected row never has served files. A file
 *   the pipeline does not take is rejected `unreadable` with nothing
 *   written; only a tool that does not start, storage, the moderator or
 *   the database make the job retry.
 * - `video-sweep` (`video-sweep.<videoId>.<reason>`): deletes the upload,
 *   and the served files unless the row waits or is approved; nothing while
 *   the row is still processing (its job may be writing them) or a legal
 *   hold names the account. The sweep of a deleted or replaced video waits
 *   while its row is still there (the delete may not have committed yet);
 *   if it stays, the delete failed and the files are kept.
 *
 * Both are idempotent: a re-run of `process` finds the row finished and only
 * tidies the upload; deleting objects that are gone succeeds.
 *
 * The face check's clips (`face-process`, `face-sweep`) are prepared and
 * swept in this queue too: `faceChecks.ts`.
 */

export const VIDEO_QUEUE = 'video';

/**
 * Waits while a row's transaction may not have committed yet: `process`
 * waits for its row to appear (then it counts as never written), the sweep
 * of a deleted or replaced video for its row to go (then the delete counts
 * as failed).
 */
const ROW_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const STORAGE_WAIT_MS = 60_000;
const REJECT_UNREADABLE = photoRejectReason.code('unreadable');
const NO_FACE = photoRejectReason.code('no_face');

export type VideoJobResult =
  | { outcome: 'processed'; status: 'review' | 'approved' | 'rejected' }
  | { outcome: 'skipped'; reason: 'no_row' | 'finished' | 'deleted' }
  | { outcome: 'swept'; objects: number }
  | { outcome: 'kept'; reason: 'held' | 'processing' | 'not_deleted' }
  | { outcome: 'no_store' };

async function later(job: Job, context: JobContext, delayMs: number, data?: Record<string, unknown>): Promise<never> {
  if (!context.token) throw new Error('a delayed retry needs the job token');
  if (data) await job.updateData(data);
  await job.moveToDelayed(Date.now() + delayMs, context.token);
  throw new DelayedError();
}

const RANK = { approve: 0, review: 1, reject: 2 } as const;

/**
 * The verdicts of the three frames as one: the worst wins (reject over
 * review over approve), labels OR'ed, the first rejection's reason kept.
 * A frame without a face is no reason to refuse a video: such a rejection
 * counts as review.
 */
export function combineVerdicts(verdicts: readonly ModerationVerdict[]): ModerationVerdict {
  let labels = 0;
  let worst: ModerationVerdict['verdict'] = 'approve';
  let reason: number | null = null;
  for (const verdict of verdicts) {
    labels |= verdict.labels;
    const kind = verdict.verdict === 'reject' && verdict.reason === NO_FACE ? 'review' : verdict.verdict;
    if (RANK[kind] > RANK[worst]) worst = kind;
    if (kind === 'reject' && verdict.verdict === 'reject' && reason === null) reason = verdict.reason;
  }
  if (worst === 'reject') return { verdict: 'reject', labels, reason: reason ?? photoRejectReason.code('other') };
  return { verdict: worst, labels };
}

async function moderate(moderator: PhotoModerator, videoId: string, frames: readonly WebpFrame[]): Promise<ModerationVerdict> {
  const verdicts: ModerationVerdict[] = [];
  for (const frame of frames) {
    verdicts.push(await moderator.check({ photoId: videoId, image: frame.body, mime: 'image/webp', width: frame.width, height: frame.height }));
  }
  return combineVerdicts(verdicts);
}

function unreadable(): ProfileVideoOutcome {
  return { status: 4, rejectReason: REJECT_UNREADABLE, modFlags: 0, durationMs: null, w: null, h: null, bytes: null, blurhash: null };
}

function outcomeOf(video: ProcessedVideo, verdict: ModerationVerdict): ProfileVideoOutcome {
  const base = { modFlags: verdict.labels, durationMs: video.durationMs, w: video.width, h: video.height, bytes: video.bytes, blurhash: video.blurhash };
  if (verdict.verdict === 'reject') return { ...base, status: 4, rejectReason: verdict.reason };
  return { ...base, status: verdict.verdict === 'approve' ? 3 : 2, rejectReason: null };
}

/** After a durable change: the own view is read again, prepared decks build the card again, and the person's apps hear of it. */
async function announce(context: JobContext, userId: string, videoId: string, status: number): Promise<void> {
  const { services, redis, log } = context;
  try {
    await bumpVersion(redis, services.keys.meVersion(userId));
  } catch (error) {
    log.error({ err: error }, 'video: own-account version not bumped; the cached view is stale until it expires');
  }
  await markProfilesChanged(redis, services.keys, [userId]).catch((error: unknown) =>
    log.warn({ err: error }, 'video: card change not noted; prepared decks may show the old card until their next refill'),
  );
  if (!services.realtime) return;
  try {
    const envelope = realtimeEnvelope('profile', services.ids.nextId(), Date.now(), { video: { id: videoId, status: photoStatus.name(status) } });
    await services.realtime.publish(userChannel(services.publicIds.user.encode(userId)), envelope);
  } catch (error) {
    if (error instanceof IdGeneratorUnavailableError) log.warn('video: no id lease; profile event skipped');
    else log.warn({ err: error }, 'video: profile event not published');
  }
}

async function readUpload(media: MediaStore, key: string, context: JobContext): Promise<Uint8Array | null> {
  try {
    return await media.storage.getObject(media.privateBucket, key, { maxBytes: PROFILE_VIDEO_READ_MAX_BYTES });
  } catch (error) {
    if (!(error instanceof ProviderError && error.code === 'too_large')) throw error;
    context.log.warn('video: upload larger than allowed; rejected as unreadable');
    return null;
  }
}

async function deleteKeys(media: MediaStore, bucket: string, keys: readonly string[]): Promise<void> {
  for (const key of keys) await media.storage.deleteObject(bucket, key);
}

export async function processVideoJob(job: Job, context: JobContext): Promise<VideoJobResult> {
  const { services, log } = context;
  const data = profileVideoProcessJobSchema.parse(job.data);
  const { videoId, userId, maxSeconds } = data;
  const media = services.media;
  if (!media) return later(job, context, STORAGE_WAIT_MS);
  const owner = services.publicIds.user.encode(userId);
  const uploadKey = profileVideoUploadKey(owner, videoId);

  const row = await profileVideoToProcess(services.pg, videoId);
  if (row?.userId !== userId) {
    const raw = job.data as { waits?: unknown } | null;
    const waits = typeof raw?.waits === 'number' ? raw.waits : 0;
    const wait = ROW_WAITS_MS[waits];
    if (wait !== undefined) return later(job, context, wait, { ...data, waits: waits + 1 });
    // Never written, or deleted or replaced before processing: the upload's sweep (by its ticket, and by the delete) removes it.
    log.info('video: no row; nothing processed');
    return { outcome: 'skipped', reason: 'no_row' };
  }
  if (row.status !== photoStatus.code('processing')) {
    // Finished by an earlier run that stopped before tidying up.
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    return { outcome: 'skipped', reason: 'finished' };
  }

  const written: string[] = [];
  const outcome = await withTempDir(async (dir): Promise<ProfileVideoOutcome> => {
    const upload = await readUpload(media, uploadKey, context);
    if (!upload) {
      log.warn('video: upload missing or too large; rejected as unreadable');
      return unreadable();
    }
    const input = join(dir, 'in');
    await writeFile(input, upload, { mode: 0o600 });
    let video: ProcessedVideo;
    try {
      video = await processVideo(dir, input, maxSeconds);
    } catch (error) {
      if (!(error instanceof UnreadableVideoError)) throw error;
      log.info({ reason: error.reason, detail: error.detail }, 'video: not usable');
      return unreadable();
    }
    const verdict = await moderate(services.photoModerator, videoId, video.frames);
    // A rejected video is never served: nothing goes to the media bucket.
    if (verdict.verdict === 'reject') return outcomeOf(video, verdict);
    // The files first: a row that says approved always has them.
    const mp4 = profileVideoKey(owner, videoId);
    await media.storage.putObject(media.mediaBucket, mp4, await readFile(video.output), { contentType: 'video/mp4', cacheControl: PROFILE_VIDEO_CACHE_CONTROL });
    written.push(mp4);
    const poster = profileVideoPosterKey(owner, videoId);
    await media.storage.putObject(media.mediaBucket, poster, video.poster.body, { contentType: 'image/webp', cacheControl: PROFILE_VIDEO_CACHE_CONTROL });
    written.push(poster);
    return outcomeOf(video, verdict);
  });

  const finished = await finishProfileVideo(services.pg, videoId, userId, outcome);
  if (!finished) {
    // Deleted, replaced or finished by another run while this one worked: what it wrote goes, unless a row needs it or a hold keeps it.
    const state = await profileVideoFileState(services.pg, userId, videoId);
    if (state.status !== null) return { outcome: 'skipped', reason: 'finished' };
    if (state.held) {
      log.info('video: deleted while processed under a legal hold; what was written is kept');
      return { outcome: 'skipped', reason: 'deleted' };
    }
    await deleteKeys(media, media.mediaBucket, written);
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    return { outcome: 'skipped', reason: 'deleted' };
  }
  await media.storage.deleteObject(media.privateBucket, uploadKey);
  await announce(context, userId, videoId, finished.status);
  const status = photoStatus.name(finished.status) as 'review' | 'approved' | 'rejected';
  log.info({ status, modFlags: outcome.modFlags }, 'video: processed');
  return { outcome: 'processed', status };
}

export async function videoSweepJob(job: Job, context: JobContext): Promise<VideoJobResult> {
  const data = profileVideoSweepJobSchema.parse(job.data);
  const { userId, videoId, reason } = data;
  const { services, log } = context;
  const media = services.media;
  if (!media) return { outcome: 'no_store' };
  const state = await profileVideoFileState(services.pg, userId, videoId);
  if ((reason === 'deleted' || reason === 'replaced') && state.status !== null) {
    // The delete's (or the replacement's) transaction has not committed (yet): the files are still the row's.
    const waits = data.waits ?? 0;
    const wait = ROW_WAITS_MS[waits];
    if (wait !== undefined) return later(job, context, wait, { ...data, waits: waits + 1 });
    log.warn({ reason }, 'video: the row is still there; its delete did not commit, files kept');
    return { outcome: 'kept', reason: 'not_deleted' };
  }
  if (state.held) return { outcome: 'kept', reason: 'held' };
  if (state.status === photoStatus.code('processing')) return { outcome: 'kept', reason: 'processing' };
  const owner = services.publicIds.user.encode(userId);
  await media.storage.deleteObject(media.privateBucket, profileVideoUploadKey(owner, videoId));
  let objects = 1;
  if (state.status !== photoStatus.code('review') && state.status !== photoStatus.code('approved')) {
    await deleteKeys(media, media.mediaBucket, [profileVideoKey(owner, videoId), profileVideoPosterKey(owner, videoId)]);
    objects += 2;
  }
  return { outcome: 'swept', objects };
}

/** Every profile video file of a purged account (its uploads and served files); the count deleted. */
export async function purgeProfileVideos(media: MediaStore, publicIds: WorkerServices['publicIds'], userId: string): Promise<number> {
  const prefixes = profileVideoPrefixes(publicIds.user.encode(userId));
  let deleted = 0;
  for (const [bucket, prefix] of [
    [media.privateBucket, prefixes.uploads],
    [media.mediaBucket, prefixes.served],
  ] as const) {
    // Each page is listed again from the start: what was deleted is no longer listed.
    for (;;) {
      const page = await media.storage.listObjects(bucket, { prefix });
      for (const item of page.items) {
        await media.storage.deleteObject(bucket, item.key);
        deleted += 1;
      }
      if (!page.truncated || page.items.length === 0) break;
    }
  }
  return deleted;
}

export function videoQueue(): QueueDefinition<unknown, VideoJobResult | FaceProcessResult | FaceSweepResult> {
  return {
    name: VIDEO_QUEUE,
    concurrency: 1,
    schedules: [
      // Face check clips nobody needs any more, and checks that lost their job.
      { id: 'face-sweep', name: 'face-sweep', repeat: { every: FACE_SWEEP_EVERY_MS }, opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } } },
    ],
    async process(job, context) {
      switch (job.name) {
        case 'process':
          return processVideoJob(job, context);
        case 'video-sweep':
          return videoSweepJob(job, context);
        case 'face-process':
          return faceProcessJob(job, context);
        case 'face-sweep':
          return faceSweepJob(context);
        default:
          throw new Error(`the video queue has no job named "${job.name}"`);
      }
    },
  };
}
