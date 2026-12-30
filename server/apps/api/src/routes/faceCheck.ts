import { faceCheckSendUntil, faceCheckSent, faceCheckView, sendFaceCheck, startFaceCheck, type FaceCheckStart } from '@app/db';
import {
  FACE_CHECK_MAX_BYTES,
  FACE_CHECK_STARTS,
  FACE_CHECK_WINDOW_HOURS,
  verificationParamsSchema,
  verificationPrompt,
  verificationSchema,
  verificationTicketSchema,
  verificationUploadSchema,
  verificationUploadTicketSchema,
  wireTime,
  type Verification,
  type VerificationPrompt,
} from '@app/shared';
import {
  FACE_CHECK_SEND_TTL_SECONDS,
  FACE_CHECK_UPLOAD_MARGIN_SECONDS,
  FACE_CHECK_UPLOAD_TTL_SECONDS,
  faceCheckJobIds,
  faceCheckUploadKey,
  hasFtypBox,
  type FaceProcessJob,
  type MediaStore,
} from '@app/shared/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { nextId } from '../auth/sessions.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { refuseUploadWhileClosed } from '../services/brakes.js';
import { sessionOf, requireScope, unauthorized, type AppSession } from '../services/session.js';
import { drawFacePrompts, onlyWhileFaceCheckOn, verificationOf } from '../services/verification.js';
import { meContextOf } from './me.js';

/**
 * The face check (see `services/verification.ts` and the shared
 * `faceChecks` module):
 *
 * - `GET /v1/me/verification` says where the person stands.
 * - `POST /v1/me/verification` starts a check: the two movements the server
 *   picked. A start whose clip was not sent is replaced.
 * - `POST /v1/me/verification/:checkId/upload` hands out a presigned PUT of
 *   the clip, once it is filmed, to the private bucket
 *   (`fcu/<owner>/<checkId>`; type and length signed, so storage takes no
 *   other size). Another clip, or a link whose time is over, asks again.
 * - `POST /v1/me/verification/:checkId/submit` checks the file (there, its
 *   size, an `ftyp` box), hands the check to the team and queues
 *   `video/face-process`. A refused file leaves the check as it was: the
 *   person sends another one. A repeat answers where the check stands.
 *
 * One statement each, two more for the submit. Held to app_config
 * `profile.face_check`: while it is off none of these routes exists.
 */

/** Starts of an account a day that were made, counted ones and free ones together (three count; see FACE_CHECK_STARTS). */
export const FACE_CHECK_STARTS_PER_DAY = 12;
/** Requests of an account an hour to each route that writes or signs, whatever its answer. */
export const FACE_CHECK_REQUESTS_PER_HOUR = 30;
const HOUR_MS = 3_600_000;
const PROCESS_ATTEMPTS = 3;
const PROCESS_BACKOFF_MS = 15_000;
const LIMITS = { starts: FACE_CHECK_STARTS, windowHours: FACE_CHECK_WINDOW_HOURS } as const;

function unavailable(what: string, cause?: unknown): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: `${what} is not available; try again shortly.`, headers: { 'retry-after': '30' }, cause });
}

function noMainPhoto(): HttpProblem {
  return new HttpProblem('main_photo_required', { detail: 'The clip is compared with the approved main photo; there is none yet.' });
}

function noSuchCheck(): HttpProblem {
  return new HttpProblem('not_found', { detail: 'No such check, or its time is over; start another one.' });
}

function tooLarge(): HttpProblem {
  return new HttpProblem('payload_too_large', { detail: `A clip is at most ${FACE_CHECK_MAX_BYTES} bytes.` });
}

/** One bucket per account (the address for a request without one). */
const hourly = (name: string) => ({
  max: FACE_CHECK_REQUESTS_PER_HOUR,
  timeWindow: HOUR_MS,
  keyGenerator: (request: FastifyRequest) => `${name}:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
});

export const faceCheckRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const onRequest = onlyWhileFaceCheckOn(app);
  const tags = ['me'];

  function media(): MediaStore {
    if (!app.media) throw unavailable('Video storage');
    return app.media;
  }

  /**
   * Starts a check, counted among the day's; the count is given back when
   * none was made (no main photo, one with the team, the three used).
   */
  async function startCounted(userId: string, checkId: string, prompts: readonly VerificationPrompt[]): Promise<FaceCheckStart> {
    const key = app.keys.raw('rl', 'face', userId);
    let verdict;
    try {
      verdict = await app.limits.take([{ name: 'face_start_daily', key, cap: FACE_CHECK_STARTS_PER_DAY, windowMs: 24 * HOUR_MS }]);
    } catch (error) {
      throw unavailable('The check', error);
    }
    if (!verdict.ok) {
      const retryAfterSeconds = Math.max(1, Math.ceil(verdict.retryAfterMs / 1_000));
      throw new HttpProblem('rate_limited', { detail: `Too many requests; retry in ${retryAfterSeconds} s.`, retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
    }
    let made = false;
    try {
      const started = await scrubbed(() =>
        startFaceCheck(app.pg, { userId, checkId, prompts: prompts.map((prompt) => verificationPrompt.code(prompt)), ...LIMITS, sendSeconds: FACE_CHECK_SEND_TTL_SECONDS }),
      );
      made = started.outcome === 'started';
      return started;
    } finally {
      if (!made) await app.limits.refund([key]);
    }
  }

  /** Where the person stands now (one statement). */
  async function standing(request: FastifyRequest, session: AppSession): Promise<Verification> {
    const view = await scrubbed(() => faceCheckView(app.pg, session.userId, LIMITS));
    if (!view) throw unauthorized();
    const { cfg, locale } = meContextOf(app, request, session);
    return verificationOf(view, cfg, locale);
  }

  // ─── GET /v1/me/verification ───────────────────────────────────────────
  app.get(
    '/v1/me/verification',
    {
      onRequest,
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Where the face check stands', response: { 200: verificationSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return standing(request, sessionOf(app, request));
    },
  );

  // ─── POST /v1/me/verification ──────────────────────────────────────────
  app.post(
    '/v1/me/verification',
    {
      onRequest,
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: hourly('face-start') },
      schema: { tags, summary: 'Starts a face check: the two movements to film', response: { 201: verificationTicketSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      // A check is never started without a place to send its clip, nor while clips are not taken.
      await refuseUploadWhileClosed(app, request, session.userId);
      media();
      const checkId = nextId(app);
      const prompts = drawFacePrompts();
      const started = await startCounted(session.userId, checkId, prompts);
      switch (started.outcome) {
        case 'missing':
          throw unauthorized();
        case 'verified':
          throw new HttpProblem('already_verified', { detail: 'This account is verified.' });
        case 'open':
          throw new HttpProblem('face_check_open', { detail: 'The team is still to look at the last clip.' });
        case 'no_photo':
          throw noMainPhoto();
        case 'limit':
          throw new HttpProblem('quota_exceeded', { extensions: { feature: 'face_check', resetsAt: wireTime(started.nextAtMs), canBuy: false } });
        case 'started':
          return reply.code(201).header('cache-control', 'no-store').send({ checkId, prompts, expiresAt: wireTime(started.untilMs) });
      }
    },
  );

  // ─── POST /v1/me/verification/:checkId/upload ──────────────────────────
  app.post(
    '/v1/me/verification/:checkId/upload',
    {
      onRequest,
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: hourly('face-upload') },
      schema: { tags, summary: 'A presigned upload for the clip of a started check', params: verificationParamsSchema, body: verificationUploadSchema, response: { 201: verificationUploadTicketSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const { checkId } = request.params;
      const { bytes } = request.body;
      if (bytes > FACE_CHECK_MAX_BYTES) throw tooLarge();
      await refuseUploadWhileClosed(app, request, session.userId);
      const store = media();
      const until = await scrubbed(() => faceCheckSendUntil(app.pg, session.userId, checkId));
      const left = until === null ? 0 : Math.floor((until - Date.now()) / 1_000) - FACE_CHECK_UPLOAD_MARGIN_SECONDS;
      if (left < 1) throw new HttpProblem('not_found', { detail: 'No check of this account waits for its clip under this id.' });
      const upload = await store.storage.presignPut({
        bucket: store.privateBucket,
        key: faceCheckUploadKey(session.publicUid, checkId),
        contentType: 'video/mp4',
        contentLength: bytes,
        expiresInSeconds: Math.min(FACE_CHECK_UPLOAD_TTL_SECONDS, left),
      });
      return reply
        .code(201)
        .header('cache-control', 'no-store')
        .send({ upload: { url: upload.url, method: 'PUT', headers: upload.headers, expiresAt: wireTime(upload.expiresAt.getTime()) } });
    },
  );

  // ─── POST /v1/me/verification/:checkId/submit ──────────────────────────
  app.post(
    '/v1/me/verification/:checkId/submit',
    {
      onRequest,
      preHandler: fullOnly,
      // The check, handing it over, where it stands then.
      config: { pgBudget: 3, rateLimit: hourly('face-submit') },
      schema: { tags, summary: 'The clip is uploaded: the check goes to the team', params: verificationParamsSchema, response: { 202: verificationSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const { checkId } = request.params;
      const answer = async () => reply.code(202).header('cache-control', 'no-store').send(await standing(request, session));
      const sent = await scrubbed(() => faceCheckSent(app.pg, session.userId, checkId));
      if (sent === null) throw noSuchCheck();
      if (sent) return answer();

      const store = media();
      const key = faceCheckUploadKey(session.publicUid, checkId);
      let size: number | null;
      let head: Uint8Array | null = null;
      try {
        size = (await store.storage.headObject(store.privateBucket, key))?.size ?? null;
        if (size !== null && size > 0 && size <= FACE_CHECK_MAX_BYTES) head = await store.storage.getObject(store.privateBucket, key, { firstBytes: 8 });
      } catch (error) {
        throw unavailable('Video storage', error);
      }
      if (size === null) throw new HttpProblem('upload_missing', { detail: 'The clip has not arrived in storage; send it again.' });
      if (!head || !hasFtypBox(head)) {
        await store.storage.deleteObject(store.privateBucket, key).catch((error: unknown) => request.log.warn({ err: error }, 'face check: refused file not deleted'));
        if (size > FACE_CHECK_MAX_BYTES) throw tooLarge();
        throw new HttpProblem('unsupported_media_type', { detail: 'The file is not an MP4 video.' });
      }

      const keepDays = app.cfg.get().app['profile.face_check'].keep_days;
      const outcome = await scrubbed(() => sendFaceCheck(app.pg, { userId: session.userId, checkId, keepDays }));
      if (outcome === 'missing') throw noSuchCheck();
      if (outcome === 'no_photo') throw noMainPhoto();
      // A job that could not be queued is queued by the sweep: the check is the team's from here on.
      if (outcome === 'sent') {
        const data: FaceProcessJob = { checkId, userId: session.userId };
        await app.jobs
          .add('video', 'face-process', faceCheckJobIds.process(checkId), data, { attempts: PROCESS_ATTEMPTS, backoffMs: PROCESS_BACKOFF_MS })
          .catch((error: unknown) => request.log.error({ err: error, checkId }, 'face check: not queued for preparing; the sweep queues it'));
      }
      return answer();
    },
  );
};
