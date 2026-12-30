import { z } from 'zod';
import { jobId } from '../queues.js';

/**
 * The clip of a face check: its two files and its jobs.
 *
 * `POST /v1/me/verification` writes the check's row. Once the clip is
 * filmed, `POST /v1/me/verification/:checkId/upload` hands out a presigned
 * PUT to the private bucket, `fcu/<owner>/<checkId>` (`<owner>` the account's
 * public id, so every file of an account is one prefix), for exactly the
 * size announced. The submit checks the upload (its size and its `ftyp` box)
 * and queues `video/face-process`, which writes the clip the team watches,
 * `fc/<owner>/<checkId>.mp4` (in the private bucket too; encoded again,
 * without sound or metadata), deletes the upload and puts the check in the
 * queue. The two keys are worked out from the ids whenever a file is read or
 * deleted: no row, link, card, export or log line says where a clip is, and
 * the panel gets its bytes from the API.
 *
 * A decision deletes the clip. `video/face-sweep` (every
 * {@link FACE_SWEEP_EVERY_MS}, also while the switch is off) deletes what is
 * left when a row's `media_purge_at` has come: an upload that was never
 * sent, a clip nobody looked at in time, and whatever a decision's own
 * delete or a late upload left behind. A legal hold on the account keeps its
 * files. The account purge deletes both prefixes.
 */

/** How long an upload link takes a file (0082's face_check_purge_at() waits as long after the submit). */
export const FACE_CHECK_UPLOAD_TTL_SECONDS = 15 * 60;
/** How long a started check waits for its clip to be sent; then it is over and its upload swept. */
export const FACE_CHECK_SEND_TTL_SECONDS = 3_600;
/** A check's last link ends this long before the check does: an upload begun in its last second has then arrived when the sweep deletes. */
export const FACE_CHECK_UPLOAD_MARGIN_SECONDS = 120;
/** The largest file the worker writes: 15 s at the encoder's maxrate (2.5 Mbit/s), with room for the container and the rate control. */
export const FACE_CHECK_CLIP_MAX_BYTES = 8 * 1024 * 1024;
export const FACE_SWEEP_EVERY_MS = 15 * 60_000;
/** A check sent this long ago and still not prepared lost its job: the sweep queues it again. */
export const FACE_CHECK_PREPARE_WAIT_MS = 10 * 60_000;

export function faceCheckUploadKey(owner: string, checkId: string): string {
  return `fcu/${owner}/${checkId}`;
}

export function faceCheckClipKey(owner: string, checkId: string): string {
  return `fc/${owner}/${checkId}.mp4`;
}

/** Every file of one account, both in the private bucket. */
export function faceCheckPrefixes(owner: string): { uploads: string; clips: string } {
  return { uploads: `fcu/${owner}/`, clips: `fc/${owner}/` };
}

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** `video/face-process`: prepare a sent clip for the team. */
export const faceProcessJobSchema = z.object({ checkId: ID, userId: ID });
export type FaceProcessJob = z.infer<typeof faceProcessJobSchema>;

export const faceCheckJobIds = {
  process: (checkId: string) => jobId('face-process', checkId),
};
