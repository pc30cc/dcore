import { adminBulkState, type AdminBulkStateRow } from '@app/db';
import {
  BULK_USERS_MAX,
  accountStatus,
  adminBulkGiftSchema,
  adminBulkResultSchema,
  adminBulkSchemas,
  moderationReason,
  type AdminBulkItem,
  type AdminBulkKind,
  type AdminBulkOutcome,
  type AdminBulkReasonTexts,
  type AdminBulkResult,
  type AdminPenaltyKind,
  type ModerationReason,
} from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { adminWrite, type AuditTrail } from '../admin/audit.js';
import { withIdLease } from '../admin/effects.js';
import { checkGift, giftAfterCommit, recordGift, type CheckedGift } from '../admin/gifts.js';
import { takeAdminLimit } from '../admin/limits.js';
import { PENALTY_PERMISSION, PENALTY_PG_BUDGET, checkPenaltyEnd, penaltyAfterCommit, recordPenalty } from '../admin/penalties.js';
import { claimRequestOnce, viewStoreOf } from '../admin/purchases.js';
import { englishReason, reasonTextFor } from '../admin/reasons.js';
import { noSuchUser, personLocale, userRefOf } from '../admin/refs.js';
import { SIGN_OUT_PG_BUDGET, recordSignOut, signOutAfterCommit } from '../admin/signOut.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The same action on many chosen people (2 to 50 public ids), each person
 * written exactly as the single route writes them (`recordPenalty`,
 * `recordSignOut`, `recordGift` and their after-commit sides):
 *
 *   POST /v1/admin/users/bulk/{warn,suspend,ban,shadowban}   users.bulk and the penalty's permission
 *   POST /v1/admin/users/bulk/revoke-sessions               users.bulk and users.revoke_sessions
 *   POST /v1/admin/users/bulk/gift                          users.bulk and users.gift; at most GIFT_MAX.chosen a person
 *
 * Each person in the order given, one transaction each: their state read
 * with the row locked, then nothing (`already`: in the state the action
 * would put them in; `missing`: no account, or a deleted one) or the single
 * route's write and audit row, which names the request (`bulkId`), then its
 * after-commit side. A person whose transaction fails is `failed` and the
 * next one is tried. After the last one, the request's own audit row
 * (`user.bulk`: the kind and the count of each outcome) in its own
 * transaction; when that is refused the answer says so
 * (`summaryRecorded: false`) and the people's rows stay.
 *
 * The session must hold the second factor; 10 requests an hour per admin
 * (fails closed); the `requestId` is taken once and given back only when
 * nobody was written, so a request that wrote someone never runs twice
 * (409 `duplicate_request`).
 */

const BULK_LIMIT = 'admin_user_bulk';
const BULK_PER_HOUR = 10;
/** Per person beyond the single route's statements: the state read (1) and a share of the summary row (1). */
const BULK_STATEMENTS_PER_PERSON = 2;

const DELETED = accountStatus.code('deleted');
const SUSPENDED = accountStatus.code('suspended');
const BANNED = accountStatus.code('banned');

/** The summary row's `kind`: the people's audit action without its area. */
const SUMMARY_KIND = {
  warn: 'warn',
  suspend: 'suspend',
  ban: 'ban',
  shadowban: 'shadowban',
  'revoke-sessions': 'revoke_sessions',
  gift: 'gift',
} as const satisfies Record<AdminBulkKind | 'gift', string>;
/** The statements of one gift: at most three and its audit row. */
const GIFT_PG_BUDGET = 4;

type Seen = { row: AdminBulkStateRow | null };
type Step = (userId: string, publicId: string, bulkId: string) => Promise<AdminBulkItem>;

interface BulkPenaltyBody {
  requestId: string;
  users: string[];
  confirm: number;
  reason: ModerationReason;
  reasonTexts?: AdminBulkReasonTexts | undefined;
  note?: string | undefined;
  endsAt?: string | undefined;
}

/** `confirm` is the count the admin typed: it must be the number of people (400 at `/confirm`). */
function checkConfirm(body: { users: readonly string[]; confirm: number }): void {
  if (body.confirm === body.users.length) return;
  throw new HttpProblem('validation_failed', {
    detail: 'The confirmed count is not the number of people.',
    errors: [{ in: 'body', pointer: '/confirm', code: 'confirm_mismatch', message: 'must equal the number of people' }],
  });
}

/** An account a bulk action writes: there, not deleted, not purged. */
function present(state: AdminBulkStateRow | null): state is AdminBulkStateRow {
  return state !== null && state.status < DELETED;
}

/** Whether the person is in the state the penalty would put them in already (a warning never is). */
function alreadyIn(kind: AdminPenaltyKind, state: AdminBulkStateRow): boolean {
  switch (kind) {
    case 'ban':
      return state.status === BANNED;
    case 'suspend':
      return state.status === SUSPENDED || state.status === BANNED;
    case 'shadowban':
      return state.shadowbanned;
    case 'warn':
      return false;
  }
}

/** A step that writes nothing (no audit row is due). */
function nothing(trail: AuditTrail, outcome: 'already' | 'missing'): { outcome: 'already' | 'missing' } {
  trail.unchanged();
  return { outcome };
}

/** The item of a person nothing was written for: `missing` names the id given, the others the person as read. */
function itemOf(app: FastifyInstance, publicId: string, seen: Seen, outcome: Exclude<AdminBulkOutcome, 'done'>): AdminBulkItem {
  return { user: outcome !== 'missing' && seen.row ? userRefOf(app, seen.row.ref) : { id: publicId }, outcome };
}

/** A step that threw: the person's alone (their transaction rolled back), `missing` when no account was found after all. */
function failedItem(app: FastifyInstance, request: FastifyRequest, publicId: string, seen: Seen, error: unknown): AdminBulkItem {
  if (error instanceof HttpProblem && error.code === 'not_found') return itemOf(app, publicId, seen, 'missing');
  request.log.error({ err: error, route: request.routeOptions.url, userId: publicId }, 'bulk action: a person was not written');
  return itemOf(app, publicId, seen, 'failed');
}

/** A penalty for each person, as `POST /users/{id}/{kind}` writes it (no report). */
function penaltyStep(app: FastifyInstance, request: FastifyRequest, kind: AdminPenaltyKind, body: BulkPenaltyBody, endsAt: Date | undefined): Step {
  const cfg = app.cfg.get();
  const reasonCode = moderationReason.code(body.reason);
  // A shadowban is never shown: its stored text is the reason's English label.
  const shadowText = englishReason(cfg, 'moderation', reasonCode);
  const note = body.note ? body.note : undefined;
  const adminId = adminIdOf(request);
  return async (userId, publicId, bulkId) => {
    const seen: Seen = { row: null };
    try {
      const step = await adminWrite(app, request, async (tx, trail) => {
        const state = (seen.row = await adminBulkState(tx, userId));
        if (!present(state)) return nothing(trail, 'missing');
        if (alreadyIn(kind, state)) return nothing(trail, 'already');
        // The message in the person's language, else the reason's own text in it.
        const locale = personLocale(state.locale);
        const reasonText = kind === 'shadowban' ? shadowText : (body.reasonTexts?.[locale] ?? reasonTextFor(cfg, 'moderation', reasonCode, locale));
        const actionId = app.ids.nextId();
        const written = await recordPenalty(tx, trail, { actionId, userId, kind, reason: body.reason, reasonText, note, endsAt, adminId, bulkId });
        return { outcome: 'done' as const, actionId, written };
      });
      if (step.outcome !== 'done') return itemOf(app, publicId, seen, step.outcome);
      const { actionId, written } = step;
      const sideEffects = await penaltyAfterCommit(app, request, written, { actionId, userId, publicId, endsAt });
      return { user: userRefOf(app, written.view), outcome: 'done', actionId, sideEffects };
    } catch (error) {
      return failedItem(app, request, publicId, seen, error);
    }
  };
}

/** A sign-out everywhere for each person, as `POST /users/{id}/revoke-sessions` writes it. */
function signOutStep(app: FastifyInstance, request: FastifyRequest, body: { note?: string | undefined }): Step {
  const note = body.note ? body.note : null;
  const adminId = adminIdOf(request);
  return async (userId, publicId, bulkId) => {
    const seen: Seen = { row: null };
    try {
      const step = await adminWrite(app, request, async (tx, trail) => {
        const state = (seen.row = await adminBulkState(tx, userId));
        if (!present(state)) return nothing(trail, 'missing');
        const actionId = app.ids.nextId();
        const sessionIds = await recordSignOut(tx, trail, { userId, actionId, adminId, note, bulkId });
        // The row is locked: the account read above is there.
        if (sessionIds === null) throw noSuchUser();
        return { outcome: 'done' as const, actionId, sessionIds, state };
      });
      if (step.outcome !== 'done') return itemOf(app, publicId, seen, step.outcome);
      const sideEffects = await signOutAfterCommit(app, request, userId, step.sessionIds, publicId);
      return { user: userRefOf(app, step.state.ref), outcome: 'done', actionId: step.actionId, sessions: step.sessionIds.length, sideEffects };
    } catch (error) {
      return failedItem(app, request, publicId, seen, error);
    }
  };
}

/** The same gift for each person, as `POST /users/{id}/gift` gives it. */
function giftStep(app: FastifyInstance, request: FastifyRequest, gift: CheckedGift, note: string | null): Step {
  const adminId = adminIdOf(request);
  return async (userId, publicId, bulkId) => {
    const seen: Seen = { row: null };
    try {
      const viewStore = await viewStoreOf(app, request, userId);
      const step = await adminWrite(app, request, async (tx, trail) => {
        const state = (seen.row = await adminBulkState(tx, userId));
        if (!present(state)) return nothing(trail, 'missing');
        const actionId = app.ids.nextId();
        const given = await recordGift(tx, trail, gift, { id: actionId, userId, adminId, note, bulkId });
        return { outcome: 'done' as const, actionId, given, state };
      });
      if (step.outcome !== 'done') return itemOf(app, publicId, seen, step.outcome);
      const sideEffects = await giftAfterCommit(app, request, userId, viewStore, step.given);
      return { user: userRefOf(app, step.state.ref), outcome: 'done', actionId: step.actionId, sideEffects };
    } catch (error) {
      return failedItem(app, request, publicId, seen, error);
    }
  };
}

/** The request: its limit, its id taken once, each person's step in order, then the summary row. */
async function runBulk(app: FastifyInstance, request: FastifyRequest, kind: AdminBulkKind | 'gift', body: { requestId: string; users: readonly string[] }, step: Step): Promise<AdminBulkResult> {
  await takeAdminLimit(app, request, BULK_LIMIT, BULK_PER_HOUR);
  const once = await claimRequestOnce(app, request, body.requestId);
  const results: AdminBulkItem[] = [];
  let bulkId: string;
  try {
    bulkId = await withIdLease(() => app.ids.nextId());
    for (const publicId of body.users) {
      const userId = app.publicIds.user.decodeId(publicId);
      results.push(userId === null ? { user: { id: publicId }, outcome: 'missing' } : await step(userId, publicId, bulkId));
    }
  } finally {
    // Nobody written: the request id is free again, so the same request may be sent once more.
    if (!results.some((item) => item.outcome === 'done')) await once.release();
  }
  const counts: Record<AdminBulkOutcome, number> = { done: 0, already: 0, missing: 0, failed: 0 };
  for (const item of results) counts[item.outcome] += 1;
  let summaryRecorded = true;
  try {
    await adminWrite(app, request, async (_tx, trail) => {
      trail.record({ action: 'user.bulk', target: 'user', detail: { bulkId, kind: SUMMARY_KIND[kind], requested: body.users.length, ...counts } });
    });
  } catch (error) {
    // The people's rows are written and stay; the answer says the request's own row is missing.
    request.log.error({ err: error, route: request.routeOptions.url, bulkId }, 'bulk action: the summary row was not written');
    summaryRecorded = false;
  }
  return { bulkId, results, summaryRecorded };
}

export const adminUserBulkRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const bulk = app.requirePermission('users.bulk');

  for (const kind of ['warn', 'suspend', 'ban', 'shadowban'] as const) {
    app.post(
      `/v1/admin/users/bulk/${kind}`,
      {
        preHandler: [bulk, app.requirePermission(PENALTY_PERMISSION[kind]), app.requireMfa],
        config: { pgBudget: BULK_USERS_MAX * (PENALTY_PG_BUDGET + BULK_STATEMENTS_PER_PERSON) },
        schema: {
          tags,
          summary: `${kind === 'warn' ? 'Warn' : kind === 'suspend' ? 'Suspend' : kind === 'ban' ? 'Ban' : 'Shadowban'} several people at once`,
          body: adminBulkSchemas[kind],
          response: { 200: adminBulkResultSchema },
        },
      },
      async (request) => {
        const body = request.body as BulkPenaltyBody;
        checkConfirm(body);
        const endsAt = checkPenaltyEnd(body.endsAt, Date.now());
        return runBulk(app, request, kind, body, penaltyStep(app, request, kind, body, endsAt));
      },
    );
  }

  app.post(
    '/v1/admin/users/bulk/revoke-sessions',
    {
      preHandler: [bulk, app.requirePermission('users.revoke_sessions'), app.requireMfa],
      config: { pgBudget: BULK_USERS_MAX * (SIGN_OUT_PG_BUDGET + BULK_STATEMENTS_PER_PERSON) },
      schema: { tags, summary: 'Sign several people out on every device at once', body: adminBulkSchemas['revoke-sessions'], response: { 200: adminBulkResultSchema } },
    },
    async (request) => {
      const body = request.body;
      checkConfirm(body);
      return runBulk(app, request, 'revoke-sessions', body, signOutStep(app, request, body));
    },
  );

  app.post(
    '/v1/admin/users/bulk/gift',
    {
      preHandler: [bulk, app.requirePermission('users.gift'), app.requireMfa],
      config: { pgBudget: BULK_USERS_MAX * (GIFT_PG_BUDGET + BULK_STATEMENTS_PER_PERSON) },
      schema: { tags, summary: 'Give several people the same gift at once', body: adminBulkGiftSchema, response: { 200: adminBulkResultSchema } },
    },
    async (request) => {
      const body = request.body;
      checkConfirm(body);
      const gift = checkGift(app, 'chosen', body);
      return runBulk(app, request, 'gift', body, giftStep(app, request, gift, body.note ?? null));
    },
  );
};
