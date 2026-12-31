import { createHash } from 'node:crypto';
import { finishPhoto, photoDeletionState, photoToProcess, storageHeadExists, storageLedgerAdd, storageMarkDirty, type PhotoOutcome } from '@app/db';
import { PHOTO_MAX_BYTES, photoStatus, realtimeEnvelope, userChannel } from '@app/shared';
import {
  bumpVersion,
  markProfilesChanged,
  IdGeneratorUnavailableError,
  PHOTO_VARIANT_CACHE_CONTROL,
  PHOTO_VARIANT_MIME,
  PHOTO_VARIANT_SIZES,
  ProviderError,
  STORAGE_DELETE_GRACE_MS,
  STORAGE_QUEUE,
  photoUploadKey,
  photoVariantKey,
  photoVariantKeys,
  referralMayWait,
  storageJobAttempts,
  storageJobIds,
  type MediaStore,
  type VoicePromptSweepJob,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { processImage, UnreadableImageError, type ProcessedImage } from '../photos/image.js';
import type { ModerationVerdict } from '../photos/moderation.js';
import { addStorageJob, addStorageJobs, deleteOwedMembers, mirrorsOn, VARIANT_MAX_BYTES } from '../storage/common.js';
import { wakeDeletes } from '../storage/deletes.js';
import { queueJob } from '../social/jobs.js';
import { copyJobsFor } from '../storage/fanout.js';
import { referralCheckJobOf } from './referral.js';
import { shownJobOf } from './shown.js';
import type { JobContext, QueueDefinition } from './types.js';
import { voicePromptSweepJob, type VoicePromptSweepResult } from './voicePrompts.js';

/**
 * The photo pipeline (queue `photo`):
 *
 * - `process` (`process.<photoId>`, queued by `complete`): reads the upload
 *   from the private bucket, strips it (see photos/image.ts), runs automatic
 *   moderation on the stripped 640 px variant, writes the variants to the
 *   media bucket, then the outcome to the row (status 2, 3 or 4) in one
 *   statement, deletes the upload, bumps the own-account version and tells
 *   the person (`profile` event). Two statements per photo.
 * - `delete` (`delete.<photoId>.<ms>`, queued by the delete route inside
 *   the delete's transaction): removes the variants of every version and the
 *   upload from the primary once the row is gone, then wakes the storage
 *   pool's deletion ledger (which the row's delete wrote, and which owes and
 *   proves the delete on every store that may hold the photo, the primary
 *   included). While the row is still there it waits a little (the delete
 *   may not have committed yet); if it stays, the delete failed and the blobs
 *   are kept. When a legal hold names the account, nothing is deleted: the
 *   ledger's head is written (again: idempotent; a job queued before the
 *   ledger existed) with the SHA-256 of the primary's variants, and the job
 *   ends; the ledger keeps the blobs until the hold ends.
 *
 * When a photo ends up served (its status and account let mirrors hold it),
 * `process` queues one copy per mirror that is on in the pool's view read at
 * that moment (one fan-out job when no view is loaded yet), also in the
 * finished branch of a retry. A failed enqueue owes those mirrors a full sync
 * walk (one statement on that path only).
 *
 * Both are idempotent: a re-run of `process` finds the row finished and only
 * tidies the upload; deleting objects that are gone succeeds.
 */

export const PHOTO_QUEUE = 'photo';

/** photos.reject_reason codes this pipeline sets (the uploader sees their texts). */
export const REJECT_TOO_SMALL = 6;
export const REJECT_UNREADABLE = 8;

/**
 * Waits while a row's transaction may not have committed yet: `process` waits
 * for its row to appear (then it counts as never written), `delete` for its
 * row to go (then the delete counts as failed).
 */
const ROW_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const STORAGE_WAIT_MS = 60_000;
const ID = /^[1-9][0-9]{0,18}$/;

export interface ProcessJobData {
  photoId: string;
  userId?: string | undefined;
  /** How often the row was looked for and not found. */
  waits?: number | undefined;
}

export interface DeleteJobData {
  photoId: string;
  userId: string;
  blobVer: number;
  /** How often the row was found still there. */
  waits?: number | undefined;
}

export type PhotoJobResult =
  | { outcome: 'processed'; status: 'review' | 'approved' | 'rejected' }
  | { outcome: 'skipped'; reason: 'no_row' | 'finished' | 'deleted' | 'not_deleted' | 'held' }
  | { outcome: 'deleted'; objects: number };

/** Puts the running job back in the delayed set; BullMQ then neither counts an attempt nor logs a failure. */
async function later(job: Job, context: JobContext, delayMs: number, data?: Record<string, unknown>): Promise<never> {
  if (!context.token) throw new Error('a delayed retry needs the job token');
  if (data) await job.updateData(data);
  await job.moveToDelayed(Date.now() + delayMs, context.token);
  throw new DelayedError();
}

function requireMedia(context: JobContext): MediaStore | null {
  return context.services.media;
}

/**
 * A served photo's copies: one job per mirror that is on in the view read now (one fan-out job without a view). A
 * failed enqueue marks those mirrors for a full sync walk, then throws (the retry's finished branch queues them again).
 */
async function queueCopies(context: JobContext, photoId: string, blobVer: number): Promise<number> {
  const pool = context.services.storage;
  if (!pool) return 0;
  const view = context.services.storagePool ?? pool.view();
  try {
    if (!view) {
      await addStorageJob(context, {
        queue: STORAGE_QUEUE,
        name: 'fanout',
        id: storageJobIds.fanout(photoId, blobVer),
        data: { photoId, blobVer },
        attempts: storageJobAttempts.copy.attempts,
        backoffMs: storageJobAttempts.copy.backoffMs,
      });
      return 1;
    }
    const jobs = copyJobsFor(view, photoId, blobVer, 'p');
    if (jobs.length > 0) await addStorageJobs(context, jobs);
    return jobs.length;
  } catch (error) {
    const mirrors = view ? mirrorsOn(view).map((m) => m.id) : [];
    if (mirrors.length > 0) await storageMarkDirty(context.services.pg, mirrors, 1);
    throw error;
  }
}

/** After a photo's row went: the ledger's delete chains of every store that may hold it, at the end of its grace. */
async function wakeLedger(context: JobContext, kind: 1 | 2): Promise<void> {
  const view = context.services.storagePool ?? context.services.storage?.view() ?? null;
  if (!view) return;
  const due = Date.now() + STORAGE_DELETE_GRACE_MS + 5_000;
  for (const member of deleteOwedMembers(view, kind)) {
    await wakeDeletes(context, member.id, due).catch((error: unknown) => context.log.warn({ err: error, memberId: member.id }, 'photo: the ledger was not woken; the tick does it'));
  }
}

async function deleteObjects(media: MediaStore, bucket: string, keys: readonly string[]): Promise<void> {
  // Sequential: a failure stops the job, which retries; each delete is idempotent.
  for (const key of keys) await media.storage.deleteObject(bucket, key);
}

function rejection(reason: number): PhotoOutcome {
  return { status: 4, rejectReason: reason, modFlags: 0, hasFace: null, width: null, height: null, blurhash: null, phash: null };
}

function outcomeOf(image: ProcessedImage, verdict: ModerationVerdict): PhotoOutcome {
  const base = {
    modFlags: verdict.labels,
    hasFace: verdict.hasFace ?? null,
    width: image.width,
    height: image.height,
    blurhash: image.blurhash,
    phash: image.phash.toString(),
  };
  if (verdict.verdict === 'reject') return { ...base, status: 4, rejectReason: verdict.reason };
  return { ...base, status: verdict.verdict === 'approve' ? 3 : 2, rejectReason: null };
}

/** After a durable change: the own-account view is rebuilt on the next read, and the person's apps hear of it. */
async function announce(context: JobContext, userId: string, photoId: string, status: number): Promise<void> {
  const { services, redis, log } = context;
  try {
    await bumpVersion(redis, services.keys.meVersion(userId));
  } catch (error) {
    log.error({ err: error }, 'photo: own-account version not bumped; the cached view is stale until it expires');
  }
  // Prepared decks holding the card at an older version build it again (a photo approved, refused or gone).
  await markProfilesChanged(redis, services.keys, [userId]).catch((error: unknown) =>
    log.warn({ err: error }, 'photo: card change not noted; prepared decks may show the old card until their next refill'),
  );
  if (!services.realtime) return;
  try {
    const name = photoStatus.name(status);
    const envelope = realtimeEnvelope('profile', services.ids.nextId(), Date.now(), { photo: { id: photoId, status: name } });
    await services.realtime.publish(userChannel(services.publicIds.user.encode(userId)), envelope);
  } catch (error) {
    // The change is durable and the next read of the account shows it; the event is a convenience.
    if (error instanceof IdGeneratorUnavailableError) log.warn('photo: no id lease; profile event skipped');
    else log.warn({ err: error }, 'photo: profile event not published');
  }
}

export async function processPhotoJob(job: Job<ProcessJobData>, context: JobContext): Promise<PhotoJobResult> {
  const { services, log, config } = context;
  const photoId = job.data.photoId;
  if (!ID.test(photoId)) throw new Error('process: not a photo id');
  const media = requireMedia(context);
  if (!media) return later(job, context, STORAGE_WAIT_MS);
  const uploadKey = photoUploadKey(photoId);

  const row = await photoToProcess(services.pg, photoId);
  if (!row) {
    const waits = job.data.waits ?? 0;
    const wait = ROW_WAITS_MS[waits];
    if (wait !== undefined) return later(job, context, wait, { ...job.data, waits: waits + 1 });
    // Deleted before processing: the deletion ledger owes the upload (by its proof, kept while a hold names the
    // person). Never written (the insert failed): the upload is an orphan.
    if (await storageHeadExists(services.pg, photoId)) {
      log.info('photo: no row; the upload is the ledger\'s');
      return { outcome: 'skipped', reason: 'no_row' };
    }
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    log.info('photo: no row; upload removed');
    return { outcome: 'skipped', reason: 'no_row' };
  }
  if (row.status !== photoStatus.code('processing')) {
    // Finished by an earlier run that stopped before tidying up (or before its copies were queued).
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    if (row.served) await queueCopies(context, photoId, row.blobVer);
    return { outcome: 'skipped', reason: 'finished' };
  }

  let upload: Uint8Array | null;
  try {
    // At most what an upload may be: a larger object is refused unread, as unreadable.
    upload = await media.storage.getObject(media.privateBucket, uploadKey, { maxBytes: PHOTO_MAX_BYTES });
  } catch (error) {
    if (!(error instanceof ProviderError && error.code === 'too_large')) throw error;
    upload = null;
    log.warn('photo: upload larger than allowed; rejected as unreadable');
  }
  let outcome: PhotoOutcome;
  const written: string[] = [];
  if (!upload) {
    outcome = rejection(REJECT_UNREADABLE);
    log.warn('photo: upload missing in storage; rejected as unreadable');
  } else {
    let image: ProcessedImage | null = null;
    try {
      image = await processImage(upload, { maxPixels: config.photos.maxPixels });
    } catch (error) {
      if (!(error instanceof UnreadableImageError)) throw error;
      log.info({ reason: error.reason }, 'photo: not usable');
      outcome = rejection(error.reason === 'too_small' ? REJECT_TOO_SMALL : REJECT_UNREADABLE);
    }
    if (image) {
      const preview = image.variants.find((v) => v.size === 640) ?? image.variants[0]!;
      const verdict = await services.photoModerator.check({
        photoId,
        image: preview.body,
        mime: PHOTO_VARIANT_MIME,
        width: preview.width,
        height: preview.height,
      });
      // The pixels first: a row that says approved always has its variants.
      for (const variant of image.variants) {
        const key = photoVariantKey(photoId, row.blobVer, variant.size);
        await media.storage.putObject(media.mediaBucket, key, variant.body, {
          contentType: PHOTO_VARIANT_MIME,
          cacheControl: PHOTO_VARIANT_CACHE_CONTROL,
        });
        written.push(key);
      }
      outcome = outcomeOf(image, verdict);
    }
  }

  const finished = await finishPhoto(services.pg, photoId, outcome!);
  if (!finished) {
    const state = await photoDeletionState(services.pg, photoId, row.userId);
    if (state.present) return { outcome: 'skipped', reason: 'finished' };
    if (state.held) {
      // Deleted while it was processed, under a legal hold: what it wrote stays; the ledger's targets remove it after the release.
      log.info('photo: deleted while processed under a legal hold; what was written is kept');
      return { outcome: 'skipped', reason: 'deleted' };
    }
    // Deleted while it was processed: what this run wrote goes too.
    await deleteObjects(media, media.mediaBucket, written);
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    return { outcome: 'skipped', reason: 'deleted' };
  }
  await media.storage.deleteObject(media.privateBucket, uploadKey);
  await announce(context, finished.userId, photoId, finished.status);
  // An approved photo may qualify an invited account (a young one only); the daily sweep catches a lost check.
  if (finished.status === photoStatus.code('approved') && referralMayWait(finished.userId)) {
    await queueJob(context.redis, config.queuePrefix, referralCheckJobOf(finished.userId, Date.now())).catch((error: unknown) =>
      log.warn({ err: error }, 'photo: the invite check was not queued; the daily sweep makes it'),
    );
  }
  if (finished.status !== photoStatus.code('review')) {
    const decided = { userId: finished.userId, photoId, approved: finished.status === photoStatus.code('approved') };
    await queueJob(context.redis, config.queuePrefix, shownJobOf(decided)).catch((error: unknown) => log.warn({ err: error }, 'photo: the person was not told where they stand'));
  }
  const status = photoStatus.name(finished.status);
  log.info({ status, modFlags: finished.modFlags }, 'photo: processed');
  // Copies to the mirrors, from the view read now (a mirror turned on while this ran gets it too).
  if (finished.served) await queueCopies(context, photoId, row.blobVer);
  return { outcome: 'processed', status: status as 'review' | 'approved' | 'rejected' };
}

export async function deletePhotoJob(job: Job<DeleteJobData>, context: JobContext): Promise<PhotoJobResult> {
  const { services, log } = context;
  const { photoId, userId, blobVer } = job.data;
  if (!ID.test(photoId) || !ID.test(userId) || !Number.isInteger(blobVer) || blobVer < 1) throw new Error('delete: bad job data');
  const media = requireMedia(context);
  if (!media) return later(job, context, STORAGE_WAIT_MS);
  const state = await photoDeletionState(services.pg, photoId, userId);
  if (state.present) {
    // The delete's transaction has not committed (yet): its blobs are the photo's.
    const waits = job.data.waits ?? 0;
    const wait = ROW_WAITS_MS[waits];
    if (wait !== undefined) return later(job, context, wait, { ...job.data, waits: waits + 1 });
    log.warn('photo: the row is still there; the delete did not commit, blobs kept');
    return { outcome: 'skipped', reason: 'not_deleted' };
  }
  if (state.held) {
    // The ledger keeps the blobs for the hold (its head, written by the delete, again here: idempotent), with the
    // SHA-256 of the primary's variants, so a held copy lost later comes back only with the same bytes.
    const sha256: Record<string, string> = {};
    for (const size of PHOTO_VARIANT_SIZES) {
      const bytes = await media.storage.getObject(media.mediaBucket, photoVariantKey(photoId, blobVer, size), { maxBytes: VARIANT_MAX_BYTES });
      if (bytes) sha256[String(size)] = createHash('sha256').update(bytes).digest('hex');
    }
    await storageLedgerAdd(services.pg, 1, userId, [{ photoId, blobVer, sha256 }]);
    log.info('photo: a legal hold names the account; blobs kept in the ledger until it ends');
    return { outcome: 'skipped', reason: 'held' };
  }
  const variants = photoVariantKeys(photoId, blobVer);
  await deleteObjects(media, media.mediaBucket, variants);
  await media.storage.deleteObject(media.privateBucket, photoUploadKey(photoId));
  // The ledger proves the delete on the primary and every other store that may hold it.
  await wakeLedger(context, 1);
  return { outcome: 'deleted', objects: variants.length + 1 };
}

export function photoQueue(concurrency: number): QueueDefinition<ProcessJobData | DeleteJobData | VoicePromptSweepJob, PhotoJobResult | VoicePromptSweepResult> {
  return {
    name: PHOTO_QUEUE,
    concurrency,
    async process(job, context) {
      if (job.name === 'process') return processPhotoJob(job as Job<ProcessJobData>, context);
      if (job.name === 'delete') return deletePhotoJob(job as Job<DeleteJobData>, context);
      if (job.name === 'voice-prompt-sweep') return voicePromptSweepJob(job, context);
      throw new Error(`the photo queue has no job named "${job.name}"`);
    },
  };
}
