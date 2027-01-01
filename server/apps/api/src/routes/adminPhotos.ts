import { adminApprovedPhotos, adminDecidePhoto, adminKeepPhoto, adminPhotoQueue, adminPhotosWaiting, type AdminQueuePhotoRow, type PhotoDecisionOutcome } from '@app/db';
import {
  adminPhotoApproveRequestSchema,
  adminPhotoDecisionSchema,
  adminPhotoQueueQuerySchema,
  adminPhotoQueueSchema,
  adminPhotoRejectRequestSchema,
  gender,
  idSchema,
  photoModFlags,
  photoRejectReason,
  photoStatus,
  wireTime,
  type AdminPhotoDecision,
  type AdminQueuePhoto,
  type PhotoRejectReason,
  type PhotoStatus,
} from '@app/shared';
import { accountJobAttempts, accountJobIds, accountJobNames } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { exactTimeKeySchema, pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, publishToUser, withIdLease, worst } from '../admin/effects.js';
import { englishReason, pictureReasonOffered } from '../admin/reasons.js';
import { personLocale, photoUrls, userRefOf } from '../admin/refs.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from '../services/cfg.js';
import { rejectText } from '../services/me.js';
import { queueReferralCheck } from '../services/referrals.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The photo queue and the decisions on a photo:
 *
 *   GET  /v1/admin/moderation/photos                 waiting for a human, oldest first; ?approvedBefore= photos to look at again
 *   POST /v1/admin/moderation/photos/{id}/approve    { from }
 *   POST /v1/admin/moderation/photos/{id}/reject     { from, reason }
 *
 * A decision is one statement (photo_decide, which also writes the storage
 * ledger's targets of a rejection) and its audit row, about the person
 * (their audit tab shows it). After the commit the storage mirrors get their
 * copies (an approval) or a wake of their deletes (a rejection), the person's own view
 * and card move on, and their app hears `profile` with the photo's state
 * and, when rejected, the reason in their language. Approving a rejected
 * photo and rejecting an approved one are allowed (a report on a live
 * photo). `from` is the status the admin saw: a photo another admin decided
 * meanwhile answers 409 and keeps their decision. Repeating a decision
 * answers the photo as it is and runs the after-commit side again.
 *
 * `approvedBefore` lists the photos approved before a day (after a change of
 * the rules, say) while they stay on their cards. Rejecting one there is a
 * rejection like any; approving with `from: 'approved'` keeps it, which
 * writes only when it was looked at and by whom, so it leaves that list, and
 * tells the person nothing. Its audit row is `photo.keep`: the team's
 * figures count it as a decision and never time it from the upload.
 */

const photoParams = z.object({ id: idSchema });
const photoCursor = z.object({ id: idSchema });
const approvedCursor = z.object({ at: exactTimeKeySchema, id: idSchema });
/** Waiting photos are counted up to this many. */
const WAITING_CAP = 10_000;

/** What a decision asked for beside other parts of a person needs to know: the part is judged only while it still waits. */
export interface DecideOptions {
  /** One already decided, even the same way, is a 409: what another admin did is neither repeated nor counted twice. */
  waitingOnly?: boolean;
}

/** Why `reason` is not one an admin gives a photo now; null: it is. */
export function photoReasonRefused(cfg: ConfigSnapshot, reason: PhotoRejectReason): string | null {
  if (reason === 'unreadable') return 'This reason is set by the automatic checks only.';
  return pictureReasonOffered(cfg, reason) ? null : 'This reason is turned off in the photo rules.';
}

export function modFlagNames(mask: number): string[] {
  return photoModFlags.names.filter((name) => (mask & photoModFlags.code(name)) !== 0);
}

function queuePhotoOf(app: FastifyInstance, row: AdminQueuePhotoRow & { approvedAtMs?: number }): AdminQueuePhoto {
  return {
    id: row.id,
    position: row.position,
    modFlags: modFlagNames(row.modFlags),
    hasFace: row.hasFace,
    width: row.width,
    height: row.height,
    uploadedAt: wireTime(row.uploadedAtMs),
    ...(row.approvedAtMs === undefined ? {} : { approvedAt: wireTime(row.approvedAtMs) }),
    ...photoUrls(app, row.id, row.blobVer),
    user: {
      ...userRefOf(app, row.user),
      age: row.user.age,
      gender: row.user.gender === null ? null : (gender.nameOrUndefined(row.user.gender) ?? null),
      country: row.user.country,
      verified: row.user.verified,
    },
    others: row.others.map((o) => {
      const thumbUrl = o.status === photoStatus.code('processing') ? undefined : photoUrls(app, o.id, o.blobVer).thumbUrl;
      return { id: o.id, status: photoStatus.name(o.status), ...(thumbUrl ? { thumbUrl } : {}) };
    }),
  };
}

function stateOf(state: { status: number; rejectReason?: number | undefined }) {
  const reason = state.rejectReason === undefined ? undefined : (photoRejectReason.nameOrUndefined(state.rejectReason) ?? 'other');
  return { status: photoStatus.name(state.status), ...(reason ? { rejectReason: reason } : {}) };
}

export async function decidePhoto(
  app: FastifyInstance,
  request: FastifyRequest,
  photoId: string,
  reason: PhotoRejectReason | null,
  from: PhotoStatus | undefined,
  { waitingOnly = false }: DecideOptions = {},
): Promise<AdminPhotoDecision> {
  const cfg = app.cfg.get();
  const adminId = adminIdOf(request);
  const reasonCode = reason === null ? null : photoRejectReason.code(reason);
  const refused = reason === null ? null : photoReasonRefused(cfg, reason);
  if (refused !== null) throw fieldInvalid('/reason', 'wrong_reason', refused);
  const actionId = reason === null ? null : await withIdLease(() => app.ids.nextId());
  const outcome = await adminWrite(app, request, async (tx, trail) => {
    const decided = await adminDecidePhoto(tx, {
      photoId,
      adminId,
      approve: reason === null,
      reasonCode,
      actionId,
      reasonText: reasonCode === null ? null : englishReason(cfg, 'photo', reasonCode),
      expect: from === undefined ? null : photoStatus.code(from),
    });
    switch (decided.outcome) {
      case 'missing':
        throw new HttpProblem('not_found', { detail: 'No such photo.' });
      case 'processing':
        throw adminConflict('processing', 'The photo is still being processed.');
      case 'decided_elsewhere':
        // Another admin decided it since this one saw it: nothing is written, their decision stands.
        throw adminConflict('already_decided', 'Already decided.');
      case 'unchanged':
        if (waitingOnly) throw adminConflict('already_decided', 'Already decided.');
        trail.unchanged();
        break;
      case 'decided':
        trail.record({
          action: reason === null ? 'photo.approve' : 'photo.reject',
          target: 'user',
          targetId: decided.userId,
          detail: { photoId, reason, before: stateOf(decided.before), after: stateOf(decided.after), actionId: decided.actionId },
        });
        break;
    }
    return decided;
  });
  if (outcome.outcome !== 'decided' && outcome.outcome !== 'unchanged') throw new Error('unreachable');
  // A repeated decision (unchanged) runs the side again: it is idempotent and repairs one that failed before.
  const current = outcome.outcome === 'decided' ? outcome.after : outcome;
  const after = stateOf(current);
  const storage = outcome.outcome === 'decided' ? await afterCommit(request, 'photo decision: storage', () => storageAfterDecision(app, outcome), { photoId }) : 'done';
  const sideEffects = await afterCommit(
    request,
    'photo decision',
    async () => {
      // The own view is read again and prepared decks build the card again (as the worker's decisions do).
      if ((await app.account.changed(outcome.userId)) === null) throw new Error('account version not bumped');
      await publishToUser(app, outcome.userId, 'profile', {
        photo: {
          id: photoId,
          status: after.status,
          ...(current.status === photoStatus.code('rejected') && current.rejectReason !== undefined
            ? { rejectReason: rejectText(cfg, current.rejectReason, personLocale(outcome.locale)) }
            : {}),
        },
      });
    },
    { photoId },
  );
  // An approved photo may qualify an invited account (best effort: the daily sweep checks it too).
  if (outcome.outcome === 'decided' && current.status === photoStatus.code('approved')) await queueReferralCheck(app, request.log, outcome.userId);
  if (outcome.outcome === 'decided') {
    const decided = { userId: outcome.userId, photoId, approved: current.status === photoStatus.code('approved') };
    await app.jobs
      .add('account', accountJobNames.shown, accountJobIds.shown(decided), decided, { ...accountJobAttempts.shown })
      .catch((error: unknown) => request.log.warn({ err: error }, 'photo decision: the person was not told where they stand'));
  }
  return { photo: { id: photoId, ...after }, sideEffects: worst(sideEffects, storage) };
}

/**
 * An approved photo looked at again and kept: when and by whom, and the
 * audit row. Nothing anybody sees of it changed, so there is nothing to
 * refresh or tell after the commit.
 */
async function keep(app: FastifyInstance, request: FastifyRequest, photoId: string): Promise<AdminPhotoDecision> {
  await adminWrite(app, request, async (tx, trail) => {
    const kept = await adminKeepPhoto(tx, photoId, adminIdOf(request));
    switch (kept.outcome) {
      case 'missing':
        throw new HttpProblem('not_found', { detail: 'No such photo.' });
      case 'processing':
        throw adminConflict('processing', 'The photo is still being processed.');
      case 'decided_elsewhere':
        throw adminConflict('already_decided', 'Already decided.');
      case 'kept':
        trail.record({ action: 'photo.keep', target: 'user', targetId: kept.userId, detail: { photoId } });
        break;
    }
  });
  return { photo: { id: photoId, status: 'approved' }, sideEffects: 'done' };
}

/**
 * The mirrors' side of a decision (the ledger itself rides photo_decide):
 * an approval of a photo the mirrors may not hold yet (a review photo,
 * labelled or not, or a rejected one) queues its copies, delayed past any
 * delete of it in flight; a rejection of a served photo wakes the deletes
 * owed to the mirrors at the end of their grace.
 */
async function storageAfterDecision(app: FastifyInstance, decided: Extract<PhotoDecisionOutcome, { outcome: 'decided' }>): Promise<void> {
  const before = decided.before.status;
  if (decided.after.status === photoStatus.code('approved') && (before === photoStatus.code('review') || before === photoStatus.code('rejected'))) {
    await app.storagePool.queueApprovalCopies(decided.photoId, decided.blobVer);
  } else if (decided.after.status === photoStatus.code('rejected') && (before === photoStatus.code('review') || before === photoStatus.code('approved'))) {
    await app.storagePool.wakeDeletes();
  }
}

export const adminPhotoRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const decideGuard = app.requirePermission('moderation.decide');

  app.get(
    '/v1/admin/moderation/photos',
    {
      preHandler: app.requirePermission('moderation.read'),
      // The list, and how many wait.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Photos waiting for a human, oldest first, or the ones approved before a day', querystring: adminPhotoQueueQuerySchema, response: { 200: adminPhotoQueueSchema } },
    },
    async (request) => {
      const { limit, cursor, approvedBefore } = request.query;
      if (approvedBefore !== undefined) {
        const rows = await adminApprovedPhotos(app.pg, { beforeMs: Date.parse(approvedBefore), after: readCursorKey(approvedCursor, cursor), limit: limit + 1 });
        return pageOf(rows, limit, (row) => queuePhotoOf(app, row), (row) => ({ at: row.approvedAt, id: row.id }));
      }
      const key = readCursorKey(photoCursor, cursor);
      const [rows, waiting] = await Promise.all([adminPhotoQueue(app.pg, { afterId: key?.id ?? null, limit: limit + 1 }), adminPhotosWaiting(app.pg, WAITING_CAP)]);
      return { ...pageOf(rows, limit, (row) => queuePhotoOf(app, row), (row) => ({ id: row.id })), waiting };
    },
  );

  app.post(
    '/v1/admin/moderation/photos/:id/approve',
    {
      preHandler: decideGuard,
      // photo_decide and the audit row; one more only when the mirrors' copies cannot be queued (a full sync walk is then owed).
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Approve a photo, or keep one that is approved', params: photoParams, body: adminPhotoApproveRequestSchema, response: { 200: adminPhotoDecisionSchema } },
    },
    async (request) =>
      request.body.from === 'approved' ? keep(app, request, request.params.id) : decidePhoto(app, request, request.params.id, null, request.body.from),
  );

  app.post(
    '/v1/admin/moderation/photos/:id/reject',
    {
      preHandler: decideGuard,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Reject a photo with the reason the person reads', params: photoParams, body: adminPhotoRejectRequestSchema, response: { 200: adminPhotoDecisionSchema } },
    },
    async (request) => decidePhoto(app, request, request.params.id, request.body.reason, request.body.from),
  );
};
