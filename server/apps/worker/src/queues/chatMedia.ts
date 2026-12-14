import { recordingSent } from '@app/db';
import { idFloor, idTime } from '@app/shared';
import {
  chatMediaKey,
  chatMediaKeys,
  chatMediaPrefix,
  evidenceMediaPrefix,
  evidenceMediaPurgeJobSchema,
  MEDIA_SEND_WINDOW_MS,
  mediaOrphanJobSchema,
  parseMediaIntent,
  readWatermark,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { z } from 'zod';
import type { JobContext } from './types.js';

/**
 * A conversation's recordings (`m/<m>/<mediaId>` in the private bucket).
 *
 * - `chat/media-orphan`, two hours after an upload: a recording no message
 *   names is deleted. Its intent says when it was sent; without that mark
 *   the job waits until the message stream is durable past the upload's
 *   send window and then asks PostgreSQL, so a send whose mark was lost
 *   keeps its file.
 * - `chat/media-purge`: every recording of a conversation whose messages
 *   were purged (an account purge queues one per conversation; the unmatch
 *   purge deletes them itself).
 * - `chat/evidence-media-purge`: a report's copies of recordings, once the
 *   evidence sweep emptied its evidence.
 *
 * A store that is not configured holds nothing to delete.
 */

/** The orphan check looks again this often while the stream is behind. */
export const ORPHAN_RECHECK_MS = 5 * 60_000;
/** After this long the orphan check stops waiting for the stream and asks PostgreSQL anyway. */
export const ORPHAN_MAX_WAIT_MS = 24 * 3_600_000;
/** The margin past the send window for a send in flight. */
const SEND_MARGIN_MS = 60_000;

export type MediaOrphanResult = { outcome: 'sent' | 'deleted' | 'no_store' };

export async function mediaOrphanJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<MediaOrphanResult> {
  const { services, redis, log } = context;
  const data = mediaOrphanJobSchema.parse(job.data);
  const media = services.media;
  if (!media) return { outcome: 'no_store' };
  const intentKey = chatMediaKeys(services.keys).intent(data.mediaId);
  const intent = parseMediaIntent(await redis.get(intentKey));
  if (intent?.s !== undefined) return { outcome: 'sent' };
  const uploadedMs = intent?.t ?? idTime(data.mediaId).getTime();
  const deadline = uploadedMs + MEDIA_SEND_WINDOW_MS + SEND_MARGIN_MS;
  const watermark = await readWatermark(redis, services.keys, 'msg');
  if ((watermark === null || watermark <= idFloor(deadline)) && now() - uploadedMs < ORPHAN_MAX_WAIT_MS) {
    if (!context.token) throw new Error('a delayed retry needs the job token');
    await job.moveToDelayed(now() + ORPHAN_RECHECK_MS, context.token);
    throw new DelayedError();
  }
  if (await recordingSent(services.pg, data.matchId, data.mediaId)) return { outcome: 'sent' };
  await media.storage.deleteObject(media.privateBucket, chatMediaKey(data.matchId, data.mediaId));
  await redis.del(intentKey);
  log.info({ matchId: data.matchId }, 'recording: never sent; deleted');
  return { outcome: 'deleted' };
}

/** Deletes every recording of a conversation; returns how many objects went. */
export async function purgeConversationMedia(media: MediaStore, matchId: string): Promise<number> {
  return purgePrefix(media, chatMediaPrefix(matchId));
}

async function purgePrefix(media: MediaStore, prefix: string): Promise<number> {
  let deleted = 0;
  // Each page is listed again from the start: what was deleted is no longer listed.
  for (;;) {
    const page = await media.storage.listObjects(media.privateBucket, { prefix });
    for (const item of page.items) {
      await media.storage.deleteObject(media.privateBucket, item.key);
      deleted += 1;
    }
    if (!page.truncated || page.items.length === 0) break;
  }
  return deleted;
}

export const mediaPurgeJobSchema = z.object({ matchId: z.string().regex(/^[1-9][0-9]{0,18}$/) });

export type MediaPurgeResult = { outcome: 'purged'; objects: number } | { outcome: 'no_store' };

export async function mediaPurgeJob(job: Job, context: JobContext): Promise<MediaPurgeResult> {
  const { matchId } = mediaPurgeJobSchema.parse(job.data);
  const media = context.services.media;
  if (!media) return { outcome: 'no_store' };
  return { outcome: 'purged', objects: await purgeConversationMedia(media, matchId) };
}

export async function evidenceMediaPurgeJob(job: Job, context: JobContext): Promise<MediaPurgeResult> {
  const { reportId } = evidenceMediaPurgeJobSchema.parse(job.data);
  const media = context.services.media;
  if (!media) return { outcome: 'no_store' };
  return { outcome: 'purged', objects: await purgePrefix(media, evidenceMediaPrefix(reportId)) };
}
