import { deleteOpener, openerFor, ownOpener, saveOpener, type OpenerRow } from '@app/db';
import { accountStatus, openerRequestSchema, ownOpenerSchema, profileOpenerSchema, profileParamsSchema, textState, type Locale, type OwnOpener } from '@app/shared';
import { holdsContactDetails } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount } from '../services/active.js';
import { textRejectText } from '../services/me.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * The opening question (see the shared `opener` module):
 *
 * - `GET /v1/me/opener` reads the account's own, in any state.
 * - `PUT /v1/me/opener` writes it after the checks of a prompt answer
 *   (`prompts` terms, contact details): refused, approved, or waiting for a
 *   person of the team when a term flags it. The question already there keeps
 *   its state: a rejected one stays rejected.
 * - `DELETE /v1/me/opener` takes it away; allowed while the switch is off.
 * - `GET /v1/profiles/:publicUid/opener` answers somebody else's once it is
 *   approved, for whoever may open their profile (`GET
 *   /v1/profiles/:publicUid`'s rule; a paused account only in an active
 *   conversation); anybody else gets the same `404 not_found` as for an
 *   unknown id.
 *
 * One statement each. Neither the own view nor a card carries the question,
 * so a write leaves both caches alone. While app_config `profile.opener` is
 * off, all but the delete answer 403 `opener_off`.
 */

/** Changes of the question per account and hour. */
export const OPENER_WRITES_PER_HOUR = 30;
/** Other people's questions read per account and hour: twice the profiles an account may open, a chat's and a request's screen each read one. */
export const OPENER_READS_PER_HOUR = 240;

const CHECKING = textState.code('checking');
const APPROVED = textState.code('approved');
const REJECTED = textState.code('rejected');
const SNOOZED = accountStatus.code('snoozed');

function switchedOff(): HttpProblem {
  return new HttpProblem('opener_off', { detail: 'Opening questions are switched off.' });
}

export const openerRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  function assertOn(): void {
    if (!app.cfg.get().app['profile.opener'].enabled) throw switchedOff();
  }

  function answerOf(row: OpenerRow | null, locale: Locale): OwnOpener {
    if (!row) return {};
    return {
      opener: {
        text: row.text,
        status: textState.name(row.status),
        ...(row.status === REJECTED ? { rejectReason: textRejectText(app.cfg.get(), row.rejectReason ?? undefined, locale) } : {}),
      },
    };
  }

  // ─── GET /v1/me/opener ─────────────────────────────────────────────────
  app.get(
    '/v1/me/opener',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags: ['me'], summary: "The account's opening question, in any state", response: { 200: ownOpenerSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      assertOn();
      reply.header('cache-control', 'no-store');
      return answerOf(await ownOpener(app.pg, session.userId), request.locale);
    },
  );

  // ─── PUT /v1/me/opener ─────────────────────────────────────────────────
  app.put(
    '/v1/me/opener',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 1,
        rateLimit: {
          max: OPENER_WRITES_PER_HOUR,
          timeWindow: 3_600_000,
          keyGenerator: (request) => `opener:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: { tags: ['me'], summary: 'Sets the opening question', body: openerRequestSchema, response: { 200: ownOpenerSchema } },
    },
    async (request) => {
      const session = sessionOf(app, request);
      assertOn();
      const { text } = request.body;
      const severity = app.cfg.get().bannedTerms.severity(text, 'prompts', request.locale);
      if (severity >= 3) throw new HttpProblem('text_refused', { detail: 'This question cannot be used.' });
      if (holdsContactDetails(text)) {
        throw new HttpProblem('text_refused', { detail: 'A question cannot hold a link or a contact.', extensions: { reason: 'contact' } });
      }
      const saved = await scrubbed(() => saveOpener(app.pg, session.userId, text, severity >= 2 ? CHECKING : APPROVED));
      if (!saved) {
        const detail = 'Set the name first.';
        throw new HttpProblem('field_invalid', { detail, errors: [{ in: 'body', pointer: '/displayName', code: 'invalid', message: detail }] });
      }
      return answerOf(saved, request.locale);
    },
  );

  // ─── DELETE /v1/me/opener ──────────────────────────────────────────────
  app.delete(
    '/v1/me/opener',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 1,
        rateLimit: {
          max: OPENER_WRITES_PER_HOUR,
          timeWindow: 3_600_000,
          keyGenerator: (request) => `opener-delete:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: { tags: ['me'], summary: 'Takes the opening question away (also while it is switched off)' },
    },
    async (request, reply) => {
      await deleteOpener(app.pg, sessionOf(app, request).userId);
      return reply.code(204).send();
    },
  );

  // ─── GET /v1/profiles/:publicUid/opener ────────────────────────────────
  app.get(
    '/v1/profiles/:publicUid/opener',
    {
      preHandler: fullOnly,
      config: {
        // The rule and the question, in one statement (none for an id that does not decode, or the viewer's own).
        pgBudget: 1,
        rateLimit: {
          max: OPENER_READS_PER_HOUR,
          timeWindow: 3_600_000,
          keyGenerator: (request) => `openers:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['likes'],
        summary: "Somebody else's opening question",
        params: profileParamsSchema,
        response: { 200: profileOpenerSchema },
      },
    },
    async (request, reply) => {
      // A snoozed account keeps its conversations and opens no other profile, so it reads the questions of its matches only.
      const account = await activeAccount(app, request, { allowSnoozed: true });
      assertOn();
      const me = account.session.userId;
      const targetId = app.publicIds.user.decodeId(request.params.publicUid);
      if (targetId === null || targetId === me) throw new HttpProblem('not_found');
      const { visible, text } = await openerFor(app.pg, me, targetId, app.cfg.get().app['likes.window_days'], account.view.status === SNOOZED);
      if (!visible) throw new HttpProblem('not_found');
      reply.header('cache-control', 'no-store');
      return text === null ? {} : { opener: { text } };
    },
  );
};
