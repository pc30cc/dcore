import { adminDecideVideo, adminUserVideo, adminVideoQueue, adminVideosWaiting, type AdminQueueVideoRow } from '@app/db';
import {
  adminUserVideoBodySchema,
  adminVideoApproveRequestSchema,
  adminVideoDecisionSchema,
  adminVideoQueueQuerySchema,
  adminVideoQueueSchema,
  adminVideoRejectRequestSchema,
  gender,
  idSchema,
  photoModFlags,
  photoRejectReason,
  photoStatus,
  publicUidSchema,
  wireTime,
  type AdminQueueVideo,
  type AdminVideoDecision,
  type PhotoRejectReason,
  type PhotoStatus,
} from '@app/shared';
import { profileVideoJobIds, profileVideoUrls } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, publishToUser, worst } from '../admin/effects.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { pictureReasonOffered } from '../admin/reasons.js';
import { adminRefOf, noSuchUser, personLocale, readUserParam, userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from '../services/cfg.js';
import { videoRejectText } from '../services/me.js';
import { adminIdOf } from './adminAuth.js';
import type { DecideOptions } from './adminPhotos.js';

/**
 * The profile video queue and the decisions on a video, with the same
 * permissions and audit as the photo decisions:
 *
 *   GET  /v1/admin/moderation/videos                 waiting for a human, oldest first
 *   POST /v1/admin/moderation/videos/{id}/approve    { from }
 *   POST /v1/admin/moderation/videos/{id}/reject     { from, reason }
 *   GET  /v1/admin/users/{id}/video                  the person's video in any state
 *
 * A decision is one statement and its audit row, about the person. After
 * the commit a rejected video's files are swept (the row stays for its
 * reason), the person's own view and card move on, and their app hears
 * `profile` with the video's state and, when rejected, the reason in their
 * language. Rejecting an approved video is allowed (a report); approving a
 * rejected one is not, its files are gone (409 `files_gone`). `from` is the
 * status the admin saw: a video another admin decided meanwhile answers 409
 * and keeps their decision. Repeating a decision answers the video as it is
 * and runs the after-commit side again.
 */

const videoParams = z.object({ id: idSchema });
const userParams = z.object({ id: publicUidSchema });
const videoCursor = z.object({ id: idSchema });
/** Waiting videos are counted up to this many. */
const WAITING_CAP = 10_000;
/** Reasons only the automatic checks set, or that a video never has. */
const NOT_AN_ADMIN_REASON: ReadonlySet<PhotoRejectReason> = new Set(['unreadable', 'no_face']);

/** Why `reason` is not one an admin gives a video now; null: it is. */
export function videoReasonRefused(cfg: ConfigSnapshot, reason: PhotoRejectReason): string | null {
  if (NOT_AN_ADMIN_REASON.has(reason)) return 'This reason is not one an admin gives a video.';
  return pictureReasonOffered(cfg, reason) ? null : 'This reason is turned off in the photo rules.';
}

function modFlagNames(mask: number): string[] {
  return photoModFlags.names.filter((name) => (mask & photoModFlags.code(name)) !== 0);
}

export function videoUrlsOf(app: FastifyInstance, userId: string, videoId: string): { url?: string; posterUrl?: string } {
  return profileVideoUrls(app.media, app.publicIds.user.encode(userId), videoId) ?? {};
}

function queueVideoOf(app: FastifyInstance, row: AdminQueueVideoRow): AdminQueueVideo {
  return {
    id: row.id,
    modFlags: modFlagNames(row.modFlags),
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    uploadedAt: wireTime(row.uploadedAtMs),
    ...videoUrlsOf(app, row.user.id, row.id),
    user: {
      ...userRefOf(app, row.user),
      age: row.user.age,
      gender: row.user.gender === null ? null : (gender.nameOrUndefined(row.user.gender) ?? null),
      country: row.user.country,
      verified: row.user.verified,
    },
  };
}

function stateOf(state: { status: number; rejectReason?: number | undefined }) {
  const reason = state.rejectReason === undefined ? undefined : (photoRejectReason.nameOrUndefined(state.rejectReason) ?? 'other');
  return { status: photoStatus.name(state.status), ...(reason ? { rejectReason: reason } : {}) };
}

export async function decideVideo(
  app: FastifyInstance,
  request: FastifyRequest,
  videoId: string,
  reason: PhotoRejectReason | null,
  from: PhotoStatus | undefined,
  { waitingOnly = false }: DecideOptions = {},
): Promise<AdminVideoDecision> {
  const cfg = app.cfg.get();
  const adminId = adminIdOf(request);
  const refused = reason === null ? null : videoReasonRefused(cfg, reason);
  if (refused !== null) throw fieldInvalid('/reason', 'wrong_reason', refused);
  const outcome = await adminWrite(app, request, async (tx, trail) => {
    const decided = await adminDecideVideo(tx, {
      videoId,
      adminId,
      approve: reason === null,
      reasonCode: reason === null ? null : photoRejectReason.code(reason),
      expect: from === undefined ? null : photoStatus.code(from),
    });
    switch (decided.outcome) {
      case 'missing':
        throw new HttpProblem('not_found', { detail: 'No such video.' });
      case 'processing':
        throw adminConflict('processing', 'The video is still being processed.');
      case 'decided_elsewhere':
        throw adminConflict('already_decided', 'Already decided.');
      case 'rejected':
        throw adminConflict('files_gone', 'The video was rejected and its files are gone.');
      case 'unchanged':
        if (waitingOnly) throw adminConflict('already_decided', 'Already decided.');
        trail.unchanged();
        break;
      case 'decided':
        trail.record({
          action: reason === null ? 'video.approve' : 'video.reject',
          target: 'user',
          targetId: decided.userId,
          detail: { videoId, reason, before: stateOf(decided.before), after: stateOf(decided.after) },
        });
        break;
    }
    return decided;
  });
  if (outcome.outcome !== 'decided' && outcome.outcome !== 'unchanged') throw new Error('unreachable');
  const current = outcome.outcome === 'decided' ? outcome.after : outcome;
  const after = stateOf(current);
  const rejected = current.status === photoStatus.code('rejected');
  // A rejected video's files go now (the sweep keeps them while a legal hold names the account).
  const sweep = rejected
    ? await afterCommit(
        request,
        'video decision: sweep',
        () => app.jobs.add('video', 'video-sweep', profileVideoJobIds.sweep(videoId, 'rejected'), { userId: outcome.userId, videoId, reason: 'rejected' }, { attempts: 10, backoffMs: 60_000 }),
        { videoId },
      )
    : 'done';
  const sideEffects = await afterCommit(
    request,
    'video decision',
    async () => {
      if ((await app.account.changed(outcome.userId)) === null) throw new Error('account version not bumped');
      await publishToUser(app, outcome.userId, 'profile', {
        video: {
          id: videoId,
          status: after.status,
          ...(rejected ? { rejectReason: videoRejectText(cfg, current.rejectReason, personLocale(outcome.locale)) } : {}),
        },
      });
    },
    { videoId },
  );
  return { video: { id: videoId, ...after }, sideEffects: worst(sideEffects, sweep) };
}

export const adminVideoRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const decideGuard = app.requirePermission('moderation.decide');

  app.get(
    '/v1/admin/moderation/videos',
    {
      preHandler: app.requirePermission('moderation.read'),
      // The list, and how many wait.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Profile videos waiting for a human, oldest first', querystring: adminVideoQueueQuerySchema, response: { 200: adminVideoQueueSchema } },
    },
    async (request) => {
      const { limit, cursor } = request.query;
      const key = readCursorKey(videoCursor, cursor);
      const [rows, waiting] = await Promise.all([adminVideoQueue(app.pg, { afterId: key?.id ?? null, limit: limit + 1 }), adminVideosWaiting(app.pg, WAITING_CAP)]);
      return { ...pageOf(rows, limit, (row) => queueVideoOf(app, row), (row) => ({ id: row.id })), waiting };
    },
  );

  app.post(
    '/v1/admin/moderation/videos/:id/approve',
    {
      preHandler: decideGuard,
      // The decision and the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Approve a profile video', params: videoParams, body: adminVideoApproveRequestSchema, response: { 200: adminVideoDecisionSchema } },
    },
    async (request) => decideVideo(app, request, request.params.id, null, request.body.from),
  );

  app.post(
    '/v1/admin/moderation/videos/:id/reject',
    {
      preHandler: decideGuard,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Reject a profile video with the reason the person reads', params: videoParams, body: adminVideoRejectRequestSchema, response: { 200: adminVideoDecisionSchema } },
    },
    async (request) => decideVideo(app, request, request.params.id, request.body.reason, request.body.from),
  );

  app.get(
    '/v1/admin/users/:id/video',
    {
      preHandler: app.requirePermission('users.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's profile video, in any state", params: userParams, response: { 200: adminUserVideoBodySchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserVideo(app.pg, userId);
      if (!found) throw noSuchUser();
      if (!value) return { video: null };
      const status = photoStatus.name(value.status);
      const rejectReason = status === 'rejected' && value.rejectReason !== null ? (photoRejectReason.nameOrUndefined(value.rejectReason) ?? 'other') : undefined;
      return {
        video: {
          id: value.id,
          status,
          ...(rejectReason ? { rejectReason } : {}),
          modFlags: modFlagNames(value.modFlags),
          durationMs: value.durationMs,
          width: value.width,
          height: value.height,
          uploadedAt: wireTime(value.uploadedAtMs),
          decidedAt: value.decidedAtMs === null ? null : wireTime(value.decidedAtMs),
          decidedBy: adminRefOf(value.decidedBy),
          ...(status === 'review' || status === 'approved' ? videoUrlsOf(app, userId, value.id) : {}),
        },
      };
    },
  );
};
