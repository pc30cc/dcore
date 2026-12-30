import { adminDecideFaceCheck, adminFaceClipOwner, adminFaceQueue, FACE_CHECK_STATUS, type AdminQueueFaceRow, type FaceDecisionOutcome } from '@app/db';
import {
  adminFaceDecisionSchema,
  adminFaceQueueQuerySchema,
  adminFaceQueueSchema,
  adminFaceRejectRequestSchema,
  gender,
  idSchema,
  verificationPrompt,
  verificationRejectReason,
  verificationStatus,
  wireTime,
  type AdminFaceDecision,
  type AdminQueueFace,
  type VerificationRejectReason,
} from '@app/shared';
import { FACE_CHECK_CLIP_MAX_BYTES, faceCheckClipKey, faceCheckUploadKey, jobId, photoVariantUrl } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, publishToUser, withIdLease, worst } from '../admin/effects.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { viewStoreOf } from '../admin/purchases.js';
import { userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { queueReferralCheck } from '../services/referrals.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The face check queue: a member of the team compares a person's clip with
 * their approved photos.
 *
 *   GET  /v1/admin/moderation/faces                 moderation.read   waiting for a human, oldest first
 *   POST /v1/admin/moderation/faces/{id}/clip       users.verify      the clip's bytes (each view is audited)
 *   POST /v1/admin/moderation/faces/{id}/approve    users.verify      the badge, and once in the account's life a super like
 *   POST /v1/admin/moderation/faces/{id}/reject     users.verify      { reason }
 *
 * No answer says where a clip is: the panel gets its bytes from here, never
 * a link that works outside it. A decision is one statement and its audit
 * row, about the person, and is made once: two admins at the same moment
 * get one decision and one 409 `already_decided`. A check whose main photo
 * changed since it was sent cannot give the badge (409 `photo_changed`).
 * After the commit the clip is deleted (a legal hold on the account keeps
 * it; `video/face-sweep` deletes what this could not), the person's own view
 * and card move on, and they are told: `profile` with the state, and a push
 * that does not say what it is about.
 *
 * While the check is off nobody can send a new clip, but the ones that were
 * sent still wait for an answer: the queue and its decisions work as before
 * until it is empty.
 */

const faceParams = z.object({ id: idSchema });
const faceCursor = z.object({ id: idSchema });
/** Clips one admin may open within an hour. */
export const FACE_CLIPS_PER_HOUR = 300;
/** The person's earlier checks shown beside a waiting one. */
const EARLIER_CHECKS = 5;
/** Waiting checks are counted up to this many. */
const WAITING_CAP = 10_000;

function queueFaceOf(app: FastifyInstance, row: AdminQueueFaceRow): AdminQueueFace {
  return {
    id: row.id,
    prompts: row.prompts.map((code) => verificationPrompt.name(code)),
    durationMs: row.durationMs,
    sentAt: wireTime(row.sentAtMs),
    expiresAt: wireTime(row.expiresAtMs),
    photos: row.photos.map((photo) => {
      const url = app.media ? photoVariantUrl(app.media, photo.id, photo.blobVer, 1080) : undefined;
      const thumbUrl = app.media ? photoVariantUrl(app.media, photo.id, photo.blobVer, 320) : undefined;
      return { id: photo.id, position: photo.position, width: photo.width, height: photo.height, ...(url ? { url } : {}), ...(thumbUrl ? { thumbUrl } : {}) };
    }),
    earlier: row.earlier.map((check) => ({
      id: check.id,
      status: verificationStatus.name(check.status),
      ...(check.rejectReason === null ? {} : { reason: verificationRejectReason.nameOrUndefined(check.rejectReason) ?? 'other' }),
      ...(check.sentAtMs === null ? {} : { sentAt: wireTime(check.sentAtMs) }),
      ...(check.decidedAtMs === null ? {} : { decidedAt: wireTime(check.decidedAtMs) }),
    })),
    user: {
      ...userRefOf(app, row.user),
      age: row.user.age,
      gender: row.user.gender === null ? null : (gender.nameOrUndefined(row.user.gender) ?? null),
      country: row.user.country,
      verified: row.user.verified,
    },
  };
}

/** Why a check cannot be looked at or decided any more. */
function refusalOf(outcome: Exclude<FaceDecisionOutcome['outcome'], 'done'>): HttpProblem {
  switch (outcome) {
    case 'missing':
      return new HttpProblem('not_found', { detail: 'No such check.' });
    case 'preparing':
      return adminConflict('processing', 'The clip is still being prepared.');
    case 'decided':
      return adminConflict('already_decided', 'Already decided.');
    case 'expired':
      return adminConflict('check_expired', 'Nobody looked at the clip in time and it is deleted.');
    case 'lapsed':
      return adminConflict('photo_changed', 'The main photo changed since the clip was sent; the check is over.');
  }
}

function outcomeOf(status: number): Exclude<FaceDecisionOutcome['outcome'], 'done' | 'missing'> | null {
  switch (status) {
    case FACE_CHECK_STATUS.review:
      return null;
    case FACE_CHECK_STATUS.started:
      return 'preparing';
    case FACE_CHECK_STATUS.expired:
      return 'expired';
    case FACE_CHECK_STATUS.lapsed:
      return 'lapsed';
    default:
      return 'decided';
  }
}

/** Why `reason` is not one an admin gives: the worker's own word for a file it could not open, which costs the person no start. */
export function faceReasonRefused(reason: VerificationRejectReason): string | null {
  return reason === 'unreadable' ? 'This reason is not one an admin gives.' : null;
}

export async function decideFaceCheck(app: FastifyInstance, request: FastifyRequest, checkId: string, reason: VerificationRejectReason | null): Promise<AdminFaceDecision> {
  const refused = reason === null ? null : faceReasonRefused(reason);
  if (refused !== null) throw fieldInvalid('/reason', 'wrong_reason', refused);
  const yes = reason === null;
  const adminId = adminIdOf(request);
  const ledgerId = await withIdLease(() => app.ids.nextId());
  const outcome = await adminWrite(app, request, async (tx, trail) => {
    const decided = await adminDecideFaceCheck(tx, {
      checkId,
      adminId,
      reason: reason === null ? null : verificationRejectReason.code(reason),
      gift: app.cfg.get().app['profile.face_check'].super_like,
      ledgerId,
    });
    if (decided.outcome === 'done') {
      trail.record({
        action: yes ? 'verification.approve' : 'verification.reject',
        target: 'user',
        targetId: decided.userId,
        detail: { checkId, reason, ...(yes ? { superLike: decided.gift } : {}) },
      });
    } else {
      // Nothing was decided. The refusal is given after the commit: a check found lapsed here stays lapsed.
      trail.unchanged();
    }
    return decided;
  });
  if (outcome.outcome !== 'done') throw refusalOf(outcome.outcome);

  const { userId, gift, held } = outcome;
  const owner = app.publicIds.user.encode(userId);
  const clip = held
    ? 'done'
    : await afterCommit(
        request,
        'face check: clip',
        async () => {
          if (!app.media) throw new Error('storage is not configured');
          const { storage, privateBucket } = app.media;
          await Promise.all([storage.deleteObject(privateBucket, faceCheckClipKey(owner, checkId)), storage.deleteObject(privateBucket, faceCheckUploadKey(owner, checkId))]);
        },
        { checkId },
      );
  const told = await afterCommit(
    request,
    'face check',
    async () => {
      if ((await app.account.changed(userId)) === null) throw new Error('account version not bumped');
      await publishToUser(app, userId, 'profile', { verification: yes ? 'verified' : 'refused' });
    },
    { checkId },
  );
  const push = await afterCommit(
    request,
    'face check: push',
    () => app.jobs.add('push', 'send', jobId('send', 'verification', checkId), { type: 'verification', userId }, { attempts: 3, backoffMs: 5_000 }),
    { checkId },
  );
  const wallet = gift
    ? await afterCommit(
        request,
        'face check: super like',
        async () => {
          const viewStore = await viewStoreOf(app, request, userId);
          await app.store.entitlements.changed(request, userId, viewStore, { publish: viewStore !== 0 });
        },
        { checkId },
      )
    : 'done';
  // An invite may be waiting for this badge.
  if (yes) await queueReferralCheck(app, request.log, userId);
  return {
    check: { id: checkId, status: yes ? 'approved' : 'rejected', ...(reason === null ? {} : { reason }) },
    superLike: gift,
    sideEffects: worst(clip, told, push, wallet),
  };
}

export const adminFaceCheckRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const decideGuard = app.requirePermission('users.verify');

  app.get(
    '/v1/admin/moderation/faces',
    {
      preHandler: app.requirePermission('moderation.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Face checks waiting for a human, oldest first', querystring: adminFaceQueueQuerySchema, response: { 200: adminFaceQueueSchema } },
    },
    async (request) => {
      const { limit, cursor } = request.query;
      const key = readCursorKey(faceCursor, cursor);
      const { rows, waiting, oldestAtMs } = await adminFaceQueue(app.pg, { afterId: key?.id ?? null, limit: limit + 1, earlier: EARLIER_CHECKS, cap: WAITING_CAP });
      return {
        ...pageOf(rows, limit, (row) => queueFaceOf(app, row), (row) => ({ id: row.id })),
        waiting,
        ...(oldestAtMs === null ? {} : { oldestAt: wireTime(oldestAtMs) }),
      };
    },
  );

  app.post(
    '/v1/admin/moderation/faces/:id/clip',
    {
      preHandler: decideGuard,
      // The check and the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "A waiting check's clip (each view is audited)", params: faceParams },
    },
    async (request, reply) => {
      const { id: checkId } = request.params;
      const store = app.media;
      if (!store) throw new HttpProblem('service_unavailable', { detail: 'Clips are not available; try again shortly.', headers: { 'retry-after': '30' } });
      const ticket = await takeAdminLimit(app, request, 'admin_face_clip', FACE_CLIPS_PER_HOUR);
      let shown: Uint8Array | null = null;
      try {
        shown = await adminWrite(app, request, async (tx, trail) => {
          const check = await adminFaceClipOwner(tx, checkId);
          const over = check ? outcomeOf(check.status) : 'missing';
          if (!check || over) throw refusalOf(over ?? 'missing');
          let bytes: Uint8Array | null;
          try {
            bytes = await store.storage.getObject(store.privateBucket, faceCheckClipKey(app.publicIds.user.encode(check.userId), checkId), { maxBytes: FACE_CHECK_CLIP_MAX_BYTES });
          } catch (error) {
            throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
          }
          if (!bytes) throw new HttpProblem('not_found', { detail: 'The clip is not in storage.' });
          trail.record({ action: 'verification.view_clip', target: 'user', targetId: check.userId, detail: { checkId } });
          return bytes;
        });
      } finally {
        // Counted only once committed with its audit row.
        if (!shown) await ticket.refund();
      }
      return reply
        .code(200)
        .header('content-type', 'video/mp4')
        .header('cache-control', 'no-store')
        .header('content-disposition', 'inline')
        .send(Buffer.from(shown.buffer, shown.byteOffset, shown.byteLength));
    },
  );

  app.post(
    '/v1/admin/moderation/faces/:id/approve',
    {
      preHandler: decideGuard,
      // The decision and the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The same person: the badge', params: faceParams, response: { 200: adminFaceDecisionSchema } },
    },
    async (request) => decideFaceCheck(app, request, request.params.id, null),
  );

  app.post(
    '/v1/admin/moderation/faces/:id/reject',
    {
      preHandler: decideGuard,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'No badge this time, with the reason the person reads', params: faceParams, body: adminFaceRejectRequestSchema, response: { 200: adminFaceDecisionSchema } },
    },
    async (request) => decideFaceCheck(app, request, request.params.id, request.body.reason),
  );
};
