import { z } from 'zod';
import { PROFILE_VIDEO_MAX_BYTES, PROFILE_VIDEO_MAX_SECONDS, PROFILE_VIDEO_MIN_MS, profileVideoMaxMs } from '../../profileVideo.js';
import type { KeyBuilder } from '../kv/keys.js';
import { jobId } from '../queues.js';
import type { MediaStore } from './store.js';

/**
 * The profile video's files and jobs.
 *
 * `POST /v1/me/video` hands out a presigned PUT to the private bucket,
 * `pvu/<owner>/<videoId>` (`<owner>` the account's public id, so every file
 * of an account is one prefix and no internal id reaches a link), and leaves
 * an intent in kv-core, `pvi:<videoId>` (JSON: uploader `u`, declared size
 * `b` and length `ms`, the switch's `maxSeconds` `mx`, when `t`, and `c` once
 * completed), kept {@link PROFILE_VIDEO_INTENT_TTL_SECONDS}. The completion
 * checks the upload (its size and its `ftyp` box), replaces the account's
 * row and queues `video/process`, which writes the re-encoded file and its
 * poster to the media bucket, `pv/<owner>/<videoId>.mp4` and `.webp`
 * (behind the CDN, signed links only; every upload has a new id, so a key
 * never changes content), and deletes the upload.
 *
 * `video/video-sweep` deletes what no row needs: the upload unless a row
 * names the id and is still processing, the served files unless a row names
 * it waiting or approved; nothing while a legal hold names the account. It
 * runs {@link PROFILE_VIDEO_SWEEP_DELAY_MS} after a ticket, and shortly
 * after a video is replaced, deleted or rejected (queued in the transaction
 * of the replacement or the delete; for a replaced or deleted video it waits
 * while the row is still there). The account purge deletes both prefixes.
 */

export const PROFILE_VIDEO_UPLOAD_TTL_SECONDS = 15 * 60;
export const PROFILE_VIDEO_INTENT_TTL_SECONDS = 2 * 3_600;
/**
 * The sweep of an upload runs a quarter of an hour after its intent is gone,
 * so a completion sent just before the intent expires has committed its row.
 */
export const PROFILE_VIDEO_SWEEP_DELAY_MS = PROFILE_VIDEO_INTENT_TTL_SECONDS * 1_000 + 15 * 60_000;
export const PROFILE_VIDEO_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** The largest upload a reader takes from storage. */
export const PROFILE_VIDEO_READ_MAX_BYTES = PROFILE_VIDEO_MAX_BYTES;
/**
 * The largest file the worker writes: `maxSeconds` (30 at most) at the
 * encoder's maxrate (2.5 Mbit/s) and the audio's 96 kbit/s, with room for
 * the container and the rate control's overshoot.
 */
export const PROFILE_VIDEO_SERVED_MAX_BYTES = 16 * 1024 * 1024;

export function profileVideoUploadKey(owner: string, videoId: string): string {
  return `pvu/${owner}/${videoId}`;
}

export function profileVideoKey(owner: string, videoId: string): string {
  return `pv/${owner}/${videoId}.mp4`;
}

export function profileVideoPosterKey(owner: string, videoId: string): string {
  return `pv/${owner}/${videoId}.webp`;
}

/** Signed links of a video's MP4 and poster; undefined without a CDN. */
export function profileVideoUrls(media: Pick<MediaStore, 'urls'> | null | undefined, owner: string, videoId: string): { url: string; posterUrl: string } | undefined {
  const urls = media?.urls;
  return urls ? { url: urls.url(profileVideoKey(owner, videoId)), posterUrl: urls.url(profileVideoPosterKey(owner, videoId)) } : undefined;
}

/** Every file of one account: its uploads (private bucket) and its served files (media bucket). */
export function profileVideoPrefixes(owner: string): { uploads: string; served: string } {
  return { uploads: `pvu/${owner}/`, served: `pv/${owner}/` };
}

export function profileVideoKeys(keys: KeyBuilder) {
  return { intent: (videoId: string) => keys.raw('pvi', videoId) };
}

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const profileVideoIntentSchema = z.object({
  u: ID,
  b: z.number().int().min(1).max(PROFILE_VIDEO_MAX_BYTES),
  ms: z.number().int().min(PROFILE_VIDEO_MIN_MS).max(profileVideoMaxMs(PROFILE_VIDEO_MAX_SECONDS.max)),
  mx: z.number().int().min(PROFILE_VIDEO_MAX_SECONDS.min).max(PROFILE_VIDEO_MAX_SECONDS.max),
  t: z.number().int().nonnegative(),
  /** Set once the completion committed: a repeat answers the row without reading storage again. */
  c: z.literal(1).optional(),
});
export type ProfileVideoIntent = z.infer<typeof profileVideoIntentSchema>;

export function parseProfileVideoIntent(raw: string | null | undefined): ProfileVideoIntent | null {
  if (!raw) return null;
  try {
    const parsed = profileVideoIntentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `video/process`: `maxSeconds` as the switch holds it when the upload is completed. */
export const profileVideoProcessJobSchema = z.object({
  videoId: ID,
  userId: ID,
  maxSeconds: z.number().int().min(PROFILE_VIDEO_MAX_SECONDS.min).max(PROFILE_VIDEO_MAX_SECONDS.max),
});
export type ProfileVideoProcessJob = z.infer<typeof profileVideoProcessJobSchema>;

export const profileVideoSweepReasonSchema = z.enum(['upload', 'replaced', 'deleted', 'rejected']);
export type ProfileVideoSweepReason = z.infer<typeof profileVideoSweepReasonSchema>;

/**
 * `video/video-sweep`: delete the video's files that no row needs. `waits`
 * counts the times the sweep of a deleted or replaced video found its row
 * still there.
 */
export const profileVideoSweepJobSchema = z.object({
  userId: ID,
  videoId: ID,
  reason: profileVideoSweepReasonSchema,
  waits: z.number().int().nonnegative().optional(),
});
export type ProfileVideoSweepJob = z.infer<typeof profileVideoSweepJobSchema>;

export const profileVideoJobIds = {
  process: (videoId: string) => jobId('process', videoId),
  sweep: (videoId: string, reason: ProfileVideoSweepReason) => jobId('video-sweep', videoId, reason),
};

/** Whether bytes 4..8 of a file are the ISO BMFF `ftyp` box type (MP4, MOV, 3GP). */
export function hasFtypBox(head: Uint8Array): boolean {
  return head.byteLength >= 8 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70;
}
