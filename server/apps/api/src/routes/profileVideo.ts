import { deleteProfileVideo, profileVideoOf, replaceProfileVideo, withTransaction, type ProfileVideoRow } from '@app/db';
import {
  profileVideoCompletedSchema,
  profileVideoMaxMs,
  profileVideoParamsSchema,
  profileVideoTicketSchema,
  profileVideoUploadSchema,
  wireTime,
} from '@app/shared';
import {
  hasFtypBox,
  parseProfileVideoIntent,
  PROFILE_VIDEO_INTENT_TTL_SECONDS,
  PROFILE_VIDEO_SWEEP_DELAY_MS,
  PROFILE_VIDEO_UPLOAD_TTL_SECONDS,
  profileVideoJobIds,
  profileVideoKeys,
  profileVideoUploadKey,
  type MediaStore,
  type ProfileVideoIntent,
  type ProfileVideoSweepJob,
  type ProfileVideoSweepReason,
} from '@app/shared/server';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { nextId } from '../auth/sessions.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { refuseUploadWhileClosed } from '../services/brakes.js';
import { JobsUnavailableError } from '../services/jobs.js';
import { ownVideoOf } from '../services/me.js';
import { requireScope, sessionOf } from '../services/session.js';
import { meContextOf } from './me.js';

/**
 * The profile's short video (see the shared `profileVideos` module):
 *
 * - `POST /v1/me/video` hands out a presigned PUT to the private bucket
 *   (`pvu/<owner>/<videoId>`; type and length signed) and keeps the intent
 *   in Valkey. No statement.
 * - `POST /v1/me/video/:videoId/complete` checks the upload (there, the
 *   size declared at most, an `ftyp` box), queues `video/process` with the
 *   switch's current `maxSeconds` (first, a little delayed: a row always has
 *   a job, and a job that finds no row cleans the upload up) and replaces
 *   the account's video with this one in one transaction (two statements),
 *   which also queues the sweep of the replaced video's files (a failure to
 *   queue it rolls the replacement back). A repeat answers the row as it is.
 * - `DELETE /v1/me/video` removes the row and queues the sweep of its
 *   files in the same transaction (one statement); allowed while the switch
 *   is off.
 *
 * Sending is held to app_config `profile.video`: off answers 403
 * `profile_video_off`.
 */

/** Uploads per account and day. */
export const PROFILE_VIDEO_UPLOADS_PER_DAY = 10;
/** Room to commit the row before the worker looks for it. */
const PROCESS_DELAY_MS = 1_000;
const PROCESS_ATTEMPTS = 3;
const PROCESS_BACKOFF_MS = 15_000;
/** The sweep of a deleted or replaced video waits until the write has most likely committed; it deletes only what no row needs. */
const SWEEP_DELAY_MS = 10_000;
const SWEEP_ATTEMPTS = 10;
const SWEEP_BACKOFF_MS = 60_000;

function unavailable(what: string, cause?: unknown): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: `${what} is not available; try again shortly.`, headers: { 'retry-after': '30' }, cause });
}

function switchedOff(): HttpProblem {
  return new HttpProblem('profile_video_off', { detail: 'Profile videos are switched off.' });
}

function refused(): HttpProblem {
  return new HttpProblem('unsupported_media_type', { detail: 'The file is not an MP4 video of the size announced.' });
}

/** Queues the sweep of a video's files (`video-sweep.<videoId>.<reason>`); a failure rejects with the producer's error. */
function addVideoSweep(app: FastifyInstance, userId: string, videoId: string, reason: ProfileVideoSweepReason, delayMs: number = SWEEP_DELAY_MS): Promise<void> {
  const data: ProfileVideoSweepJob = { userId, videoId, reason };
  return app.jobs.add('video', 'video-sweep', profileVideoJobIds.sweep(videoId, reason), data, { delayMs, attempts: SWEEP_ATTEMPTS, backoffMs: SWEEP_BACKOFF_MS });
}

export const profileVideoRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  function media(): MediaStore {
    if (!app.media) throw unavailable('Video storage');
    return app.media;
  }

  function settings() {
    return app.cfg.get().app['profile.video'];
  }

  async function readIntent(videoId: string): Promise<ProfileVideoIntent | null> {
    try {
      return parseProfileVideoIntent(await app.redis.get(profileVideoKeys(app.keys).intent(videoId)));
    } catch (error) {
      throw unavailable('Uploading', error);
    }
  }

  // ─── POST /v1/me/video ─────────────────────────────────────────────────
  app.post(
    '/v1/me/video',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: PROFILE_VIDEO_UPLOADS_PER_DAY,
          timeWindow: 86_400_000,
          keyGenerator: (request) => `profile-video:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: { tags: ['me'], summary: 'A presigned upload for the profile video', body: profileVideoUploadSchema, response: { 201: profileVideoTicketSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const setting = settings();
      if (!setting.enabled) throw switchedOff();
      await refuseUploadWhileClosed(app, request, session.userId);
      const { bytes, durationMs } = request.body;
      const maxMs = profileVideoMaxMs(setting.maxSeconds);
      if (durationMs > maxMs) {
        const message = `At most ${maxMs} ms.`;
        throw new HttpProblem('validation_failed', { detail: message, errors: [{ in: 'body', pointer: '/durationMs', code: 'too_big', message }] });
      }
      const store = media();
      const videoId = nextId(app);
      const intent: ProfileVideoIntent = { u: session.userId, b: bytes, ms: durationMs, mx: setting.maxSeconds, t: Date.now() };
      try {
        await app.redis.set(profileVideoKeys(app.keys).intent(videoId), JSON.stringify(intent), 'EX', PROFILE_VIDEO_INTENT_TTL_SECONDS);
      } catch (error) {
        throw unavailable('Uploading', error);
      }
      const upload = await store.storage.presignPut({
        bucket: store.privateBucket,
        key: profileVideoUploadKey(session.publicUid, videoId),
        contentType: 'video/mp4',
        contentLength: bytes,
        expiresInSeconds: PROFILE_VIDEO_UPLOAD_TTL_SECONDS,
      });
      // Deletes the upload once its intent is gone, unless a row still processing names it. A failure is logged (the account's purge deletes it anyway).
      await addVideoSweep(app, session.userId, videoId, 'upload', PROFILE_VIDEO_SWEEP_DELAY_MS).catch((error: unknown) =>
        request.log.error({ err: error, reason: 'upload' }, 'profile video: sweep not queued'),
      );
      return reply.code(201).send({
        videoId,
        upload: { url: upload.url, method: 'PUT', headers: upload.headers, expiresAt: wireTime(upload.expiresAt.getTime()) },
      });
    },
  );

  // ─── POST /v1/me/video/:videoId/complete ───────────────────────────────
  app.post(
    '/v1/me/video/:videoId/complete',
    {
      preHandler: fullOnly,
      // The replace (2); a repeat reads the row (1).
      config: { pgBudget: 2 },
      schema: {
        tags: ['me'],
        summary: 'The upload is done: the profile video is replaced and processing starts',
        params: profileVideoParamsSchema,
        response: { 202: profileVideoCompletedSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const setting = settings();
      if (!setting.enabled) throw switchedOff();
      const { videoId } = request.params;
      const ctx = meContextOf(app, request, session);
      const answer = (row: ProfileVideoRow) => reply.code(202).send({ video: ownVideoOf(row, ctx) });
      const intent = await readIntent(videoId);
      if (intent?.u !== session.userId) throw new HttpProblem('not_found', { detail: 'No such upload.' });
      const existing = async () => {
        const row = await scrubbed(() => profileVideoOf(app.pg, session.userId, videoId));
        if (!row) throw new HttpProblem('not_found', { detail: 'This video was replaced or deleted.' });
        return answer(row);
      };
      if (intent.c === 1) return existing();

      const store = media();
      const uploadKey = profileVideoUploadKey(session.publicUid, videoId);
      let head: Uint8Array | null = null;
      let size: number | null;
      try {
        size = (await store.storage.headObject(store.privateBucket, uploadKey))?.size ?? null;
        if (size !== null && size <= intent.b) head = await store.storage.getObject(store.privateBucket, uploadKey, { firstBytes: 8 });
      } catch (error) {
        throw unavailable('Video storage', error);
      }
      // Processed already (the worker deletes the upload) after a completion whose answer was lost.
      if (size === null) {
        const row = await scrubbed(() => profileVideoOf(app.pg, session.userId, videoId));
        if (row) return answer(row);
        throw new HttpProblem('upload_missing', { detail: 'The video has not arrived in storage; send it again.' });
      }
      if (size < intent.b) throw new HttpProblem('upload_missing', { detail: 'The video has not fully arrived in storage; send it again.' });
      if (size > intent.b || !head || !hasFtypBox(head)) {
        await store.storage.deleteObject(store.privateBucket, uploadKey).catch((error: unknown) => request.log.warn({ err: error }, 'profile video: refused file not deleted'));
        await app.redis.del(profileVideoKeys(app.keys).intent(videoId)).catch(() => undefined);
        throw refused();
      }

      try {
        // The length the switch allows now, not when the ticket was handed out.
        await app.jobs.add('video', 'process', profileVideoJobIds.process(videoId), { videoId, userId: session.userId, maxSeconds: setting.maxSeconds }, {
          delayMs: PROCESS_DELAY_MS,
          attempts: PROCESS_ATTEMPTS,
          backoffMs: PROCESS_BACKOFF_MS,
        });
      } catch (error) {
        if (error instanceof JobsUnavailableError) throw unavailable('Processing', error);
        throw error;
      }
      const result = await scrubbed(() =>
        withTransaction(app.pg, async (tx) => {
          const replacement = await replaceProfileVideo(tx, session.userId, videoId);
          for (const replaced of replacement?.replaced ?? []) {
            try {
              await addVideoSweep(app, session.userId, replaced, 'replaced');
            } catch (error) {
              // Rolls the replacement back: the old video stays until its files can be removed too.
              if (error instanceof JobsUnavailableError) throw unavailable('Processing', error);
              throw error;
            }
          }
          return replacement;
        }),
      );
      if (!result) throw new HttpProblem('conflict', { detail: 'Another video was completed at the same time; send this one again.' });
      await app.redis
        .set(profileVideoKeys(app.keys).intent(videoId), JSON.stringify({ ...intent, c: 1 } satisfies ProfileVideoIntent), 'KEEPTTL')
        .catch((error: unknown) => request.log.warn({ err: error }, 'profile video: completion not recorded on its intent'));
      if (result.created || result.replaced.length > 0) await app.account.changed(session.userId);
      return answer(result.video);
    },
  );

  // ─── DELETE /v1/me/video ───────────────────────────────────────────────
  app.delete(
    '/v1/me/video',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags: ['me'], summary: 'Deletes the profile video (also while videos are switched off)' },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const deleted = await scrubbed(() =>
        withTransaction(app.pg, async (tx) => {
          const row = await deleteProfileVideo(tx, session.userId);
          if (row) {
            try {
              await addVideoSweep(app, session.userId, row.id, 'deleted');
            } catch (error) {
              // Rolls the delete back: the video stays until its files can be removed too.
              if (error instanceof JobsUnavailableError) throw unavailable('Deleting videos', error);
              throw error;
            }
          }
          return row;
        }),
      );
      if (deleted) await app.account.changed(session.userId);
      return reply.code(204).send();
    },
  );
};
