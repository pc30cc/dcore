import {
  adminClearProfileLinks,
  adminRenameUser,
  adminReportTarget,
  adminRevokeModeration,
  adminSealedPhone,
  adminSetTestAccount,
  adminTakeVerifiedMark,
  adminUserBasics,
  adminUserView,
  deleteAccount,
  type AdminUserDetailRow,
  type DeletionOutcome,
  type ModerationEffect,
} from '@app/db';
import {
  accountStatus,
  adminActionResultSchema,
  adminBasicsRequestSchema,
  adminDeleteUserRequestSchema,
  adminDeleteUserResultSchema,
  adminLiftRequestSchema,
  adminLinksClearRequestSchema,
  adminPenaltySchemas,
  adminRenameRequestSchema,
  adminRevealPhoneSchema,
  adminRevokeSessionsRequestSchema,
  adminRevokeSessionsResultSchema,
  adminTestAccountRequestSchema,
  adminUserChangeSchema,
  adminVerifiedRevokeSchema,
  gender as genderCodes,
  idTime,
  moderationKind,
  moderationReason,
  publicUidSchema,
  textRejectReason,
  wireTime,
  type ModerationReason,
} from '@app/shared';
import { announceTestAccount, dropConversationVisibility, markHiddenFromDecks, recheckConversationLists } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminModeration, afterCommit, publishToUser, withIdLease } from '../admin/effects.js';
import { PENALTY_PERMISSION, PENALTY_PG_BUDGET, checkPenaltyEnd, penaltyAfterCommit, recordPenalty } from '../admin/penalties.js';
import { SIGN_OUT_PG_BUDGET, recordSignOut, signOutAfterCommit } from '../admin/signOut.js';
import { englishReason } from '../admin/reasons.js';
import { accountStateOf as stateOf, actionOf, callerMay, noSuchUser, personLocale, readUserParam, removedBanAuditOf, userDetailOf, userReadScope } from '../admin/refs.js';
import { scrubbed } from '../lib/dbErrors.js';
import { adminConflict, adminForbidden, fieldInvalid } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';
import { adminDeleteAndFinish } from '../services/deletion.js';
import { ageOn, textRejectText } from '../services/me.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The admin panel's writes on a person, each one transaction with its audit
 * row (`adminWrite`), the Valkey and realtime side after the commit
 * (`afterCommit`, `sideEffects` in the answer):
 *
 *   POST  /v1/admin/users/{id}/reveal-phone      the number, audited (users.view_phone; 20/h per admin)
 *   POST  /v1/admin/users/{id}/test-account      { test } (owner only)
 *   POST  /v1/admin/users/{id}/{warn,suspend,ban,shadowban}
 *   POST  /v1/admin/users/{id}/lift              { actionId, reasonText? }
 *   POST  /v1/admin/users/{id}/revoke-sessions   signed out everywhere
 *   POST  /v1/admin/users/{id}/delete            as an app deletion (restorable in the grace)
 *   PATCH /v1/admin/users/{id}/profile           a new display name, with the reason
 *   PATCH /v1/admin/users/{id}/basics            a birth date or gender corrected, with the reason (20/h per admin)
 *   POST  /v1/admin/users/{id}/links/clear       both profile links removed, with the reason
 *   POST  /v1/admin/users/{id}/verified/revoke   the verified mark taken back, with the reason (users.verify)
 *
 * What the person sees: a warning, suspension or ban carries the message the
 * admin wrote (in the person's language, pre-filled by the panel) and can be
 * appealed in the app; a shadowban is never shown to them anywhere.
 */

const userParams = z.object({ id: publicUidSchema });
const REVEAL_PER_HOUR = 20;
const BASICS_LIMIT = 'admin_user_basics';
const BASICS_PER_HOUR = 20;
const BIRTH_DATE_MIN = '1900-01-01';

function sameState(effect: Pick<ModerationEffect, 'before' | 'after'>): boolean {
  return effect.before.status === effect.after.status && effect.before.shadowbanned === effect.after.shadowbanned;
}

function viewOrMissing(view: AdminUserDetailRow | null): AdminUserDetailRow {
  if (!view) throw noSuchUser();
  return view;
}

/** Bumps the own-account version (and marks the card); a version that could not be written is a failed side. */
async function accountChanged(app: FastifyInstance, userId: string, card = true): Promise<void> {
  if ((await app.account.changed(userId, undefined, { card })) === null) throw new Error('account version not bumped');
}

/** Opens the sealed number, after the commit (a refused audit row never reveals); a value that does not open is a 500, logged. */
function openPhone(app: FastifyInstance, request: FastifyRequest, sealed: Buffer): string {
  try {
    return app.secrets.sealer.openText(sealed, 'auth_identities.subject_enc');
  } catch (error) {
    request.log.error({ err: error }, 'reveal phone: the sealed number does not open');
    throw new HttpProblem('internal', { detail: 'The number could not be read.' });
  }
}

export const adminUserActionRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];

  app.post(
    '/v1/admin/users/:id/reveal-phone',
    {
      preHandler: app.requirePermission('users.view_phone'),
      config: { pgBudget: 2 },
      schema: { tags, summary: "A person's phone number (each view is audited)", params: userParams, response: { 200: adminRevealPhoneSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      await takeAdminLimit(app, request, 'admin_reveal_phone', REVEAL_PER_HOUR);
      const sealed = await adminWrite(app, request, async (tx, trail) => {
        const enc = await adminSealedPhone(tx, userId);
        if (!enc) throw new HttpProblem('not_found', { detail: 'No phone number on file.' });
        trail.record({ action: 'user.view_phone', target: 'user', targetId: userId, detail: {} });
        return enc;
      });
      const phone = openPhone(app, request, sealed);
      reply.header('cache-control', 'no-store');
      return { phone };
    },
  );

  app.post(
    '/v1/admin/users/:id/test-account',
    {
      preHandler: app.requirePermission('users.test_account'),
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Make a person a test account, or a regular one again', params: userParams, body: adminTestAccountRequestSchema, response: { 200: adminUserChangeSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const test = request.body.test;
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const result = await adminSetTestAccount(tx, userId, test);
        if (!result.found || !result.view) throw noSuchUser();
        if (!result.changed) trail.unchanged();
        else trail.record({ action: 'user.test_account', target: 'user', targetId: userId, detail: { before: { test: result.before }, after: { test } } });
        return result;
      });
      const view = viewOrMissing(outcome.view);
      // Every step is idempotent: a repeated call (unchanged) runs it again, so it repairs a side that failed before.
      const sideEffects = await afterCommit(
          request,
          'test account',
          async () => {
            await accountChanged(app, userId);
            // The dashboard's figures follow at once (stats:testids, and stats:testv for the worker's set).
            await announceTestAccount(app.redis, app.keys, userId, test);
            // A test account sees and is seen by test accounts only: out of every prepared deck, its own deck built again.
            if (test) await markHiddenFromDecks(app.redis, app.keys, [userId], Date.now());
            await app.cache.del(app.keys.deckQueue(userId), app.keys.deckMeta(userId));
            await recheckConversationLists({ redis: app.redis, cache: app.cache, keys: app.keys }, outcome.peers);
            await dropConversationVisibility(app.redis, app.keys, userId);
          },
          { userId: request.params.id },
        );
      return { user: userDetailOf(app, app.cfg.get(), { ...view, test }, userReadScope(app, request)), sideEffects };
    },
  );

  for (const kind of ['warn', 'suspend', 'ban', 'shadowban'] as const) {
    app.post(
      `/v1/admin/users/:id/${kind}`,
      {
        preHandler: app.requirePermission(PENALTY_PERMISSION[kind]),
        config: { pgBudget: PENALTY_PG_BUDGET },
        schema: {
          tags,
          summary: `${kind === 'warn' ? 'Warn' : kind === 'suspend' ? 'Suspend' : kind === 'ban' ? 'Ban' : 'Shadowban'} a person`,
          params: userParams,
          body: adminPenaltySchemas[kind],
          response: { 200: adminActionResultSchema },
        },
      },
      async (request) => {
        const userId = readUserParam(app, request.params.id);
        const body = request.body as { reason: ModerationReason; reasonText?: string; note?: string; endsAt?: string; reportId?: string };
        const cfg = app.cfg.get();
        const endsAt = checkPenaltyEnd(body.endsAt, Date.now());
        const reasonCode = moderationReason.code(body.reason);
        // A shadowban is never shown: its stored text is the reason's English label.
        const reasonText = kind === 'shadowban' ? englishReason(cfg, 'moderation', reasonCode) : (body.reasonText ?? '');
        const note = body.note ? body.note : undefined;
        const adminId = adminIdOf(request);
        const actionId = await withIdLease(() => app.ids.nextId());
        const result = await adminWrite(app, request, async (tx, trail) => {
          if (body.reportId !== undefined) {
            const target = await adminReportTarget(tx, body.reportId);
            if (target === null) throw fieldInvalid('/reportId', 'unknown_report', 'No such report.');
            if (target !== userId) throw fieldInvalid('/reportId', 'not_this_user', 'The report is about someone else.');
          }
          return recordPenalty(tx, trail, { actionId, userId, kind, reason: body.reason, reasonText, note, endsAt, adminId, reportId: body.reportId });
        });
        const sideEffects = await penaltyAfterCommit(app, request, result, { actionId, userId, publicId: request.params.id, endsAt });
        return { user: userDetailOf(app, cfg, result.view, userReadScope(app, request)), action: actionOf(result.action, userReadScope(app, request)), sideEffects };
      },
    );
  }

  app.post(
    '/v1/admin/users/:id/lift',
    {
      preHandler: app.requirePermission('users.lift'),
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Lift a warning, suspension, ban or shadowban before its end', params: userParams, body: adminLiftRequestSchema, response: { 200: adminActionResultSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { actionId, reasonText } = request.body;
      const adminId = adminIdOf(request);
      const scope = userReadScope(app, request);
      const liftId = await withIdLease(() => app.ids.nextId());
      const result = await adminWrite(app, request, async (tx, trail) => {
        const written = await adminRevokeModeration(tx, actionId, liftId, { adminId, reasonText });
        const outcome = written.outcome;
        // A shadowban is not there for a caller who may not see shadowbans: the transaction rolls back.
        if (outcome.outcome !== 'revoked' || outcome.userId !== userId || !written.view || !written.action || (outcome.kind === 4 && !scope.shadow)) {
          throw new HttpProblem('not_found', { detail: 'No such action on this person.' });
        }
        // The bans made for the action go with it, each with its row.
        for (const ban of outcome.deviceBans) trail.record(removedBanAuditOf(app, userId, actionId, ban, 'lift'));
        if (outcome.already && sameState(outcome) && outcome.deviceBans.length === 0) {
          trail.unchanged();
          return { outcome, view: written.view, action: written.action, changed: false };
        }
        // A lift record is written for a suspension or a ban only.
        const lifted = !outcome.already && (outcome.kind === 2 || outcome.kind === 3);
        trail.record({
          action: 'user.lift',
          target: 'user',
          targetId: userId,
          detail: {
            actionId,
            kind: moderationKind.name(outcome.kind),
            liftId: lifted ? liftId : null,
            reasonText: reasonText ?? null,
            before: stateOf(outcome.before),
            after: stateOf(outcome.after),
            deviceBansRemoved: outcome.deviceBans.length,
          },
        });
        return { outcome, view: written.view, action: written.action, changed: true };
      });
      let sideEffects: 'done' | 'failed';
      if (result.changed) {
        // A lifted suspension or ban always reaches the person (own view version, `account` with revokedAt), also when
        // another one keeps the status where it was: GET /v1/me lists those in force. A lifted warning is in no cached
        // view (their history reads it revoked): they hear of it only when their account moved.
        const quiet = result.outcome.kind === 1 && sameState(result.outcome);
        const effect = quiet ? { ...result.outcome, action: null } : result.outcome;
        sideEffects = await afterCommit(request, 'moderation effects', () => adminModeration(app).effects(effect), { userId: request.params.id, actionId });
      } else {
        // Lifted before: the own view is read again (it repairs a lift whose side failed).
        sideEffects = await afterCommit(request, 'account version', () => accountChanged(app, userId, false), { userId: request.params.id, actionId });
      }
      return {
        user: userDetailOf(app, app.cfg.get(), result.view, scope),
        action: actionOf(result.action, scope),
        deviceBansRemoved: result.outcome.deviceBans.length,
        sideEffects,
      };
    },
  );

  app.post(
    '/v1/admin/users/:id/revoke-sessions',
    {
      preHandler: app.requirePermission('users.revoke_sessions'),
      config: { pgBudget: SIGN_OUT_PG_BUDGET },
      schema: { tags, summary: 'Sign a person out on every device', params: userParams, body: adminRevokeSessionsRequestSchema, response: { 200: adminRevokeSessionsResultSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const note = request.body.note ? request.body.note : null;
      const adminId = adminIdOf(request);
      const actionId = await withIdLease(() => app.ids.nextId());
      const sessionIds = await adminWrite(app, request, async (tx, trail) => {
        const revoked = await recordSignOut(tx, trail, { userId, actionId, adminId, note });
        if (revoked === null) throw noSuchUser();
        return revoked;
      });
      const sideEffects = await signOutAfterCommit(app, request, userId, sessionIds, request.params.id);
      return { sessions: sessionIds.length, sideEffects };
    },
  );

  app.post(
    '/v1/admin/users/:id/delete',
    {
      preHandler: app.requirePermission('users.delete'),
      config: { pgBudget: 3 },
      schema: { tags, summary: "Delete a person's account (restorable in the grace, as an app deletion)", params: userParams, body: adminDeleteUserRequestSchema, response: { 200: adminDeleteUserResultSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const note = request.body.note ? request.body.note : null;
      const { outcome, view } = await adminWrite(app, request, async (tx, trail) => {
        const deleted: DeletionOutcome = await scrubbed(() => deleteAccount(tx, { userId }, 3));
        if (deleted.kind === 'none') throw noSuchUser();
        const done = deleted;
        const after = viewOrMissing(await adminUserView(tx, userId));
        if (deleted.kind === 'already') {
          trail.unchanged();
        } else {
          trail.record({
            action: 'user.delete',
            target: 'user',
            targetId: userId,
            detail: {
              before: { status: after.restoreStatus === null ? null : accountStatus.name(after.restoreStatus) },
              after: { status: 'deleted' },
              purgeAt: wireTime(deleted.purgeAtMs),
              note,
            },
          });
        }
        return { outcome: done, view: after };
      });
      const sideEffects = await afterCommit(
        request,
        'deletion steps',
        async () => {
          if ((await adminDeleteAndFinish(app, request, outcome)) === 'failed') throw new Error('deletion steps not taken');
        },
        { userId: request.params.id },
      );
      return { user: userDetailOf(app, app.cfg.get(), view, userReadScope(app, request)), purgeAt: wireTime(outcome.purgeAtMs), sideEffects };
    },
  );

  app.patch(
    '/v1/admin/users/:id/profile',
    {
      preHandler: app.requirePermission('users.edit'),
      config: { pgBudget: 2 },
      schema: { tags, summary: "Replace a person's display name (with the reason)", params: userParams, body: adminRenameRequestSchema, response: { 200: adminUserChangeSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { displayName, reason, version } = request.body;
      const cfg = app.cfg.get();
      const refused = () => fieldInvalid('/displayName', 'name_refused', 'This name cannot be used.');
      // Terms of every language refuse at once; one of a language only for a person writing in it (known once the row is read).
      if (cfg.bannedTerms.severity(displayName, 'name', null) >= 2) throw refused();
      const reasonCode = textRejectReason.code(reason);
      const adminId = adminIdOf(request);
      const actionId = await withIdLease(() => app.ids.nextId());
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const renamed = await adminRenameUser(tx, { userId, version, displayName, reasonCode, reasonText: englishReason(cfg, 'text', reasonCode), actionId, adminId });
        if (renamed.outcome === 'missing') throw noSuchUser();
        if (renamed.outcome === 'stale') throw adminConflict('stale', 'The profile changed; reload it.');
        // Thrown inside the transaction: the rename and its record roll back.
        if (renamed.outcome === 'renamed' && cfg.bannedTerms.severity(displayName, 'name', renamed.view.locale) >= 2) throw refused();
        if (renamed.outcome === 'unchanged') trail.unchanged();
        // Never the names themselves: the old one is often contact details, and audit rows outlive the account.
        else trail.record({ action: 'user.rename', target: 'user', targetId: userId, detail: { before: { length: [...renamed.before].length }, reason, actionId } });
        return renamed;
      });
      let view = outcome.view;
      if (outcome.outcome === 'renamed') {
        view = { ...view, name: displayName, profile: view.profile ? { ...view.profile, name: displayName, version: outcome.version } : null };
      }
      // The person reads the new name with its reason in their language (GET /v1/me and the `profile` event). A
      // repeated rename (unchanged) reads the own view again, which repairs a version bump that failed before.
      const renamedNow = outcome.outcome === 'renamed';
      const sideEffects = await afterCommit(
        request,
        'rename',
        async () => {
          await accountChanged(app, userId, renamedNow);
          if (renamedNow) await publishToUser(app, userId, 'profile', { name: displayName, nameRejectReason: textRejectText(cfg, reasonCode, personLocale(view.locale)) });
        },
        { userId: request.params.id },
      );
      return { user: userDetailOf(app, cfg, view, userReadScope(app, request)), sideEffects };
    },
  );

  app.patch(
    '/v1/admin/users/:id/basics',
    {
      preHandler: app.requirePermission('users.basics'),
      // The correction with the view (1), the audit row (1).
      config: { pgBudget: 2 },
      schema: {
        tags,
        summary: "Correct a person's birth date or gender (with the reason)",
        params: userParams,
        body: adminBasicsRequestSchema,
        response: { 200: adminUserChangeSchema },
      },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { birthDate, reason } = request.body;
      const genderCode = request.body.gender === undefined ? null : genderCodes.code(request.body.gender);
      const ticketId = request.body.ticketId ?? null;
      // Naming a request is reading it: without support.read the answer would tell whether a request is this person's.
      if (ticketId !== null && !callerMay(app, request, 'support.read')) {
        throw adminForbidden('role', 'Naming a support request needs support.read.', { permissions: ['support.read'] });
      }
      if (birthDate !== undefined) {
        // users_birth_date_sane, and users_adult (18 at the account's creation) with today's age.
        if (birthDate < BIRTH_DATE_MIN) throw fieldInvalid('/birthDate', 'invalid', 'A birth date is 1900-01-01 or later.');
        if (ageOn(birthDate, idTime(userId)) < 18 || ageOn(birthDate, new Date()) < 18) {
          throw fieldInvalid('/birthDate', 'under_age', "The person would be under 18 at the account's creation or today.");
        }
      }
      const ticket = await takeAdminLimit(app, request, BASICS_LIMIT, BASICS_PER_HOUR);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const written = await adminUserBasics(tx, { userId, birthDate: birthDate ?? null, gender: genderCode, ticketId });
        if (written.outcome === 'missing') throw noSuchUser();
        if (written.outcome === 'not_editable') throw adminConflict('account_not_editable', 'Only an account past onboarding and not deleted is corrected.');
        if (written.outcome === 'not_their_ticket') throw fieldInvalid('/ticketId', 'not_their_ticket', 'Not a support request of this person.');
        if (written.outcome === 'unchanged') {
          trail.unchanged();
        } else {
          // Audit rows outlive the account: which values changed, and a birth date only as the age it gives
          // today (whole years), never the dates or the gender themselves; the reason (internal) and the request.
          const changed: ('birthDate' | 'gender')[] = [];
          const ages: { ageBefore?: number | null; ageAfter?: number } = {};
          if (birthDate !== undefined && birthDate !== written.before.birthDate) {
            changed.push('birthDate');
            const today = new Date();
            ages.ageBefore = written.before.birthDate === null ? null : ageOn(written.before.birthDate, today);
            ages.ageAfter = ageOn(birthDate, today);
          }
          if (request.body.gender !== undefined && genderCode !== written.before.gender) changed.push('gender');
          trail.record({ action: 'user.basics', target: 'user', targetId: userId, detail: { changed, ...ages, reason, ticketId } });
        }
        return written;
      }).catch(async (error: unknown) => {
        // A refused or failed correction does not count against the admin's hour.
        await ticket.refund();
        throw error;
      });
      let view = outcome.view;
      const changedNow = outcome.outcome === 'changed';
      if (changedNow) {
        // The view was read in the write's statement, before the triggers on users: the new values, and the card's version they moved.
        view = {
          ...view,
          birthDate: birthDate ?? view.birthDate,
          gender: genderCode ?? view.gender,
          profile: view.profile ? { ...view.profile, version: view.profile.version + 1 } : null,
        };
      }
      // The person is not messaged (support answers in the request). Their own view and card move, and their deck
      // is built again under the new age and gender; others' prepared decks take the new card at their next refill.
      // A repeated correction (unchanged) runs both again, which repairs a side that failed before.
      const sideEffects = await afterCommit(
        request,
        'basics',
        async () => {
          await accountChanged(app, userId);
          await app.cache.del(app.keys.deckQueue(userId), app.keys.deckMeta(userId));
        },
        { userId: request.params.id },
      );
      return { user: userDetailOf(app, app.cfg.get(), view, userReadScope(app, request)), sideEffects };
    },
  );

  app.post(
    '/v1/admin/users/:id/links/clear',
    {
      preHandler: app.requirePermission('users.edit'),
      // The clearing with its record and the view (1), the audit row (1).
      config: { pgBudget: 2 },
      schema: {
        tags,
        summary: "Remove a person's profile links (with the reason)",
        params: userParams,
        body: adminLinksClearRequestSchema,
        response: { 200: adminUserChangeSchema },
      },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { reason } = request.body;
      const cfg = app.cfg.get();
      const reasonCode = textRejectReason.code(reason);
      const adminId = adminIdOf(request);
      const actionId = await withIdLease(() => app.ids.nextId());
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const cleared = await adminClearProfileLinks(tx, { userId, reasonCode, reasonText: englishReason(cfg, 'text', reasonCode), actionId, adminId });
        if (cleared.outcome === 'missing') throw noSuchUser();
        if (cleared.outcome === 'unchanged') trail.unchanged();
        // Which were set, never the values: audit rows outlive the account.
        else trail.record({ action: 'profile.links_clear', target: 'user', targetId: userId, detail: { before: cleared.before, reason, actionId } });
        return cleared;
      });
      const view: AdminUserDetailRow = outcome.view.profile ? { ...outcome.view, profile: { ...outcome.view.profile, instagram: null, spotify: null } } : outcome.view;
      // The links are not on the card: only the own view is read again. A repeated clear (unchanged) bumps it too,
      // which repairs a bump that failed before.
      const sideEffects = await afterCommit(request, 'profile links', async () => accountChanged(app, userId, false), { userId: request.params.id });
      return { user: userDetailOf(app, cfg, view, userReadScope(app, request)), sideEffects };
    },
  );

  app.post(
    '/v1/admin/users/:id/verified/revoke',
    {
      preHandler: app.requirePermission('users.verify'),
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Take a person’s verified mark back (they may prove their face again)', params: userParams, body: adminVerifiedRevokeSchema, response: { 200: adminUserChangeSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { reason } = request.body;
      const actionId = await withIdLease(() => app.ids.nextId());
      const view = await adminWrite(app, request, async (tx, trail) => {
        const out = await adminTakeVerifiedMark(tx, { userId, actionId, adminId: adminIdOf(request), reasonText: reason });
        if (out.outcome === 'missing') throw noSuchUser();
        if (out.outcome === 'not_verified') throw adminConflict('not_verified', 'This person has no verified mark.');
        trail.record({ action: 'verification.revoke', target: 'user', targetId: userId, detail: { actionId, reason, before: { verified: true }, after: { verified: false } } });
        return out.view;
      });
      const sideEffects = await afterCommit(
        request,
        'verified mark',
        async () => {
          await accountChanged(app, userId);
          await publishToUser(app, userId, 'profile', { verification: 'none' });
        },
        { userId: request.params.id },
      );
      return { user: userDetailOf(app, app.cfg.get(), view, userReadScope(app, request)), sideEffects };
    },
  );
};
