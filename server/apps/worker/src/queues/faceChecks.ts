import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  deleteOldFaceChecks,
  expireFaceChecks,
  FACE_CHECK_STATUS,
  faceCheckFilesDue,
  faceCheckFilesGone,
  faceCheckFileState,
  faceChecksToPrepare,
  faceCheckToPrepare,
  finishFaceCheck,
} from '@app/db';
import { FACE_CHECK_MAX_BYTES, realtimeEnvelope, userChannel, type FaceCheckState } from '@app/shared';
import {
  FACE_CHECK_PREPARE_WAIT_MS,
  FACE_SWEEP_EVERY_MS,
  faceCheckClipKey,
  faceCheckJobIds,
  faceCheckPrefixes,
  faceCheckUploadKey,
  faceProcessJobSchema,
  jobId,
  ProviderError,
  type FaceProcessJob,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { deckSettingsOf } from '../deck/settings.js';
import { releaseLease, takeLease } from '../lease.js';
import type { WorkerServices } from '../services.js';
import { queueJob, requeueJob } from '../social/jobs.js';
import { prepareFaceClip, UnreadableVideoError } from '../video/pipeline.js';
import { withTempDir } from '../video/tools.js';
import type { JobContext } from './types.js';

/**
 * The face check's clips (queue `video`; the files and their keys are
 * described with `faceCheckUploadKey`):
 *
 * - `face-process` (`face-process.<checkId>`, queued by the submit): reads
 *   the upload into a private temporary directory, encodes it again without
 *   sound or metadata (`prepareFaceClip`), writes the clip the team watches
 *   and puts the check in the queue. A file that is no clip of 4 to 15
 *   seconds is refused as unreadable, which costs the person no start: they
 *   hear it as they hear a decision (`profile` event, push). Then the upload
 *   goes. A check that is over by then (its main photo changed, the account
 *   is gone) loses what this wrote.
 * - `face-sweep` (every 15 minutes, under a lease): open checks past their
 *   time expire (a clip never sent within the hour, or one nobody looked at
 *   within `keep_days`; that person hears that they may start again), then
 *   the files of every check that is over are deleted and only then is the
 *   row's `media_purge_at` emptied, so a file whose delete failed stays due.
 *   One started within the last day is looked at once more a day after its
 *   start: an upload begun in its link's last second may land after that.
 *   Rows go {@link FACE_CHECK_ROW_DAYS} days after the check ended, starts
 *   that sent nothing after {@link FACE_CHECK_UNSENT_DAYS}.
 *
 * Under a legal hold on the account its files and rows stay as they are. With
 * `profile.face_check` off nothing is prepared (the sweep queues what waits
 * once it is on again); the sweep still expires and deletes. No log line says
 * where a file is.
 */

/** One sweep takes this many checks at a time … */
export const FACE_SWEEP_BATCH = 200;
/** … and this many batches of each step at most; the next run takes the rest. */
export const FACE_SWEEP_BATCHES = 20;
/** How long a check that is over stays on record: the person's earlier checks beside their next one. */
export const FACE_CHECK_ROW_DAYS = 180;
/** A start that sent nothing counts among the starts of a day, and no longer. */
export const FACE_CHECK_UNSENT_DAYS = 2;
const PROCESS_ATTEMPTS = 3;
const PROCESS_BACKOFF_MS = 15_000;
const STORAGE_WAIT_MS = 60_000;

export type FaceProcessResult =
  | { outcome: 'prepared'; durationMs: number }
  | { outcome: 'unreadable' }
  | { outcome: 'skipped'; reason: 'off' | 'no_row' | 'finished' | 'over' };

export interface FaceSweepResult {
  leased: boolean;
  /** Clips nobody looked at in time. */
  unseen: number;
  /** Starts whose clip never came. */
  unsent: number;
  /** Checks whose files were deleted. */
  cleared: number;
  /** Clips queued again for preparing. */
  requeued: number;
  /** Rows past their days. */
  deleted: number;
}

async function later(job: Job, context: JobContext, delayMs: number): Promise<never> {
  if (!context.token) throw new Error('a delayed retry needs the job token');
  await job.moveToDelayed(Date.now() + delayMs, context.token);
  throw new DelayedError();
}

/** Tells the person's apps where their check stands now (best effort: the screen reads it when it opens). */
async function announce(context: JobContext, userId: string, state: FaceCheckState): Promise<void> {
  const { services, log } = context;
  if (!services.realtime) return;
  try {
    const envelope = realtimeEnvelope('profile', services.ids.nextId(), Date.now(), { verification: state });
    await services.realtime.publish(userChannel(services.publicIds.user.encode(userId)), envelope);
  } catch (error) {
    log.warn({ err: error }, 'face check: profile event not published');
  }
}

async function readUpload(media: MediaStore, key: string): Promise<Uint8Array | null> {
  try {
    return await media.storage.getObject(media.privateBucket, key, { maxBytes: FACE_CHECK_MAX_BYTES });
  } catch (error) {
    // Another file was sent to the same link after the submit measured the first.
    if (error instanceof ProviderError && error.code === 'too_large') return null;
    throw error;
  }
}

export async function faceProcessJob(job: Job, context: JobContext): Promise<FaceProcessResult> {
  const { services, redis, log } = context;
  const { checkId, userId } = faceProcessJobSchema.parse(job.data);
  if (!(await deckSettingsOf(services, redis, log).get()).faceCheck.enabled) return { outcome: 'skipped', reason: 'off' };
  const media = services.media;
  if (!media) return later(job, context, STORAGE_WAIT_MS);
  const owner = services.publicIds.user.encode(userId);
  const uploadKey = faceCheckUploadKey(owner, checkId);
  const clipKey = faceCheckClipKey(owner, checkId);

  const row = await faceCheckToPrepare(services.pg, checkId);
  const known = row?.userId === userId;
  if (known && row.status === FACE_CHECK_STATUS.started) {
    const durationMs = await withTempDir(async (dir): Promise<number | null> => {
      const upload = await readUpload(media, uploadKey);
      if (!upload) {
        log.info('face check: the upload is gone or larger than allowed');
        return null;
      }
      const input = join(dir, 'in');
      await writeFile(input, upload, { mode: 0o600 });
      try {
        const clip = await prepareFaceClip(dir, input);
        // The file first: a check in the queue always has its clip.
        await media.storage.putObject(media.privateBucket, clipKey, await readFile(clip.output), { contentType: 'video/mp4' });
        return clip.durationMs;
      } catch (error) {
        if (!(error instanceof UnreadableVideoError)) throw error;
        log.info({ reason: error.reason, detail: error.detail }, 'face check: clip not usable');
        return null;
      }
    });
    if (await finishFaceCheck(services.pg, checkId, userId, durationMs)) {
      const { held } = await faceCheckFileState(services.pg, userId, checkId);
      if (!held) await media.storage.deleteObject(media.privateBucket, uploadKey);
      if (durationMs !== null) return { outcome: 'prepared', durationMs };
      await announce(context, userId, 'refused');
      await queueJob(redis, context.config.queuePrefix, {
        queue: 'push',
        name: 'send',
        id: jobId('send', 'verification', checkId),
        data: { type: 'verification', userId },
        attempts: 3,
        backoffMs: 5_000,
      }).catch((error: unknown) => log.warn({ err: error, checkId }, 'face check: push not queued'));
      return { outcome: 'unreadable' };
    }
  }

  // Finished by another run, over since, or gone with its account after a run that was stopped: the upload goes, and
  // a clip that nobody is to look at. Both keys are the job's own account's, never another's; a check that was not
  // sent keeps its upload.
  const { status, held } = await faceCheckFileState(services.pg, userId, checkId);
  const waiting = status === FACE_CHECK_STATUS.review;
  if (!held && status !== FACE_CHECK_STATUS.started) {
    await media.storage.deleteObject(media.privateBucket, uploadKey);
    if (!waiting) await media.storage.deleteObject(media.privateBucket, clipKey);
  }
  return { outcome: 'skipped', reason: !known ? 'no_row' : waiting ? 'finished' : 'over' };
}

/** Runs `step` until it finds less than a batch, at most `most` times; what it did in all. */
async function batches(step: () => Promise<number>, batch: number, most: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < most; i += 1) {
    const done = await step();
    total += done;
    if (done < batch) break;
  }
  return total;
}

export async function faceSweepJob(context: JobContext, options: { batch?: number; batches?: number } = {}): Promise<FaceSweepResult> {
  const { services, config, log } = context;
  const lease = services.keys.jobLease('face-sweep');
  if (!(await takeLease(context.redis, lease, FACE_SWEEP_EVERY_MS - 60_000, config.workerId))) {
    return { leased: false, unseen: 0, unsent: 0, cleared: 0, requeued: 0, deleted: 0 };
  }
  try {
    return await sweep(context, options.batch ?? FACE_SWEEP_BATCH, options.batches ?? FACE_SWEEP_BATCHES);
  } catch (error) {
    // Given back, so the queue's retry of this run finds it free.
    await releaseLease(context.redis, lease, config.workerId).catch((released: unknown) => log.warn({ err: released }, 'face sweep: the lease was not given back'));
    throw error;
  }
}

async function sweep(context: JobContext, batch: number, most: number): Promise<FaceSweepResult> {
  const { services, redis, config, log } = context;
  const result: FaceSweepResult = { leased: true, unseen: 0, unsent: 0, cleared: 0, requeued: 0, deleted: 0 };
  const over = await batches(
    async () => {
      const rows = await expireFaceChecks(services.pg, batch);
      for (const row of rows.filter((r) => r.sent)) {
        result.unseen += 1;
        await announce(context, row.userId, 'none');
      }
      return rows.length;
    },
    batch,
    most,
  );
  result.unsent = over - result.unseen;

  // A file that will not go keeps neither the others nor the steps below: its row stays due, and the run fails at its end.
  const failures: unknown[] = [];
  const media = services.media;
  if (media) {
    await batches(
      async () => {
        const rows = await faceCheckFilesDue(services.pg, batch);
        const gone: string[] = [];
        for (const row of rows) {
          const owner = services.publicIds.user.encode(row.userId);
          try {
            await media.storage.deleteObject(media.privateBucket, faceCheckUploadKey(owner, row.id));
            await media.storage.deleteObject(media.privateBucket, faceCheckClipKey(owner, row.id));
            gone.push(row.id);
          } catch (error) {
            failures.push(error);
          }
        }
        result.cleared += await faceCheckFilesGone(services.pg, gone);
        return failures.length > 0 ? 0 : rows.length;
      },
      batch,
      most,
    );
  }

  if ((await deckSettingsOf(services, redis, log).get()).faceCheck.enabled) {
    for (const row of await faceChecksToPrepare(services.pg, FACE_CHECK_PREPARE_WAIT_MS, batch)) {
      const data: FaceProcessJob = { checkId: row.id, userId: row.userId };
      const added = await requeueJob(redis, config.queuePrefix, {
        queue: 'video',
        name: 'face-process',
        id: faceCheckJobIds.process(row.id),
        data,
        attempts: PROCESS_ATTEMPTS,
        backoffMs: PROCESS_BACKOFF_MS,
      });
      if (added === 'queued') result.requeued += 1;
    }
  }

  result.deleted = await batches(
    () => deleteOldFaceChecks(services.pg, { days: FACE_CHECK_ROW_DAYS, unsentDays: FACE_CHECK_UNSENT_DAYS, limit: batch }),
    batch,
    most,
  );
  if (result.unseen > 0) log.warn({ unseen: result.unseen }, 'face sweep: clips nobody looked at in time');
  if (over > 0 || result.cleared > 0 || result.requeued > 0 || result.deleted > 0) log.info(result, 'face sweep: done');
  if (failures.length > 0) throw failures[0];
  return result;
}

/** Every face check file of a purged account (its uploads and clips); the count deleted. */
export async function purgeFaceChecks(media: MediaStore, publicIds: WorkerServices['publicIds'], userId: string): Promise<number> {
  const prefixes = faceCheckPrefixes(publicIds.user.encode(userId));
  let deleted = 0;
  for (const prefix of [prefixes.uploads, prefixes.clips]) {
    // Each page is listed again from the start: what was deleted is no longer listed.
    for (;;) {
      const page = await media.storage.listObjects(media.privateBucket, { prefix });
      for (const item of page.items) {
        await media.storage.deleteObject(media.privateBucket, item.key);
        deleted += 1;
      }
      if (!page.truncated || page.items.length === 0) break;
    }
  }
  return deleted;
}
