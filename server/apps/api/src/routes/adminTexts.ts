import { adminDecideTexts, adminTextQueue, adminTextsWaiting, type AdminTextRow, type TextStateSnapshot } from '@app/db';
import {
  adminTextApproveRequestSchema,
  adminTextDecisionSchema,
  adminTextQueueQuerySchema,
  adminTextQueueSchema,
  adminTextRejectRequestSchema,
  publicUidSchema,
  textRejectReason,
  textState,
  wireTime,
  type AdminCaughtTexts,
  type RealtimePayload,
} from '@app/shared';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { badCursor, pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, publishToUser, withIdLease } from '../admin/effects.js';
import { englishReason } from '../admin/reasons.js';
import { noSuchUser, personLocale, readUserParam, textItemOf } from '../admin/refs.js';
import { adminConflict } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from '../services/cfg.js';
import { textRejectText } from '../services/me.js';
import { adminIdOf } from './adminAuth.js';
import type { DecideOptions } from './adminPhotos.js';

/**
 * The text queue and the decisions on a person's texts (about, job title,
 * prompt answers, the opening question), from the queue and the user page:
 *
 *   GET  /v1/admin/moderation/texts                people with a text waiting, by account
 *   POST /v1/admin/moderation/texts/{id}/approve   { version }
 *   POST /v1/admin/moderation/texts/{id}/reject    { version, reason, profile?, prompts?, opener? }
 *
 * `{id}` is the person's public id and `version` the profile version the
 * admin read (a decision on texts they did not see is a 409). A rejection
 * names the parts it rejects (none named: every part that waits); the parts
 * that wait and are not named are approved. The person reads the reason in
 * their language in `GET /v1/me` (the question's in `GET /v1/me/opener`) and
 * the `profile` event.
 *
 * The queue marks the words of the banned list in what waits (`caught`), for
 * the eye of who reads it: nothing is decided by them.
 */

const userParams = z.object({ id: publicUidSchema });
// The queue goes by account: its cursor carries the last person's public id, never their raw id.
const queueCursor = z.object({ u: publicUidSchema });
/** Waiting texts are counted up to this many of each kind. */
const WAITING_CAP = 10_000;

/** The words of the banned list in the texts that wait (undefined: none), each in the scope its text was checked in. */
export function caughtOf(cfg: ConfigSnapshot, row: AdminTextRow): AdminCaughtTexts | undefined {
  const checking = textState.code('checking');
  const marks = (text: string | null, scope: 'about' | 'job' | 'prompts') => (text === null ? [] : cfg.bannedTerms.marks(text, scope));
  const about = row.textState === checking ? marks(row.about, 'about') : [];
  const job = row.textState === checking ? marks(row.job, 'job') : [];
  const prompts = row.prompts.flatMap((prompt) => {
    const ranges = prompt.status === checking ? marks(prompt.answer, 'prompts') : [];
    return ranges.length > 0 ? [{ position: prompt.position, ranges }] : [];
  });
  const opener = row.opener?.status === checking ? marks(row.opener.text, 'prompts') : [];
  if (about.length + job.length + prompts.length + opener.length === 0) return undefined;
  return {
    ...(about.length > 0 ? { about } : {}),
    ...(job.length > 0 ? { job } : {}),
    ...(prompts.length > 0 ? { prompts } : {}),
    ...(opener.length > 0 ? { opener } : {}),
  };
}

/** The `profile` event of a decision: the states after it, and the reason's text in the person's language. */
function profileEvent(cfg: ConfigSnapshot, after: TextStateSnapshot, locale: string): RealtimePayload<'profile'> {
  const lang = personLocale(locale);
  const rejected = textState.code('rejected');
  return {
    textState: textState.name(after.textState),
    ...(after.textState === rejected ? { textRejectReason: textRejectText(cfg, after.textRejectReason, lang) } : {}),
    prompts: after.prompts.map((p) => ({
      position: p.position,
      status: textState.name(p.status),
      ...(p.status === rejected ? { rejectReason: textRejectText(cfg, p.rejectReason, lang) } : {}),
    })),
    ...(after.opener
      ? {
          opener: {
            status: textState.name(after.opener.status),
            ...(after.opener.status === rejected ? { rejectReason: textRejectText(cfg, after.opener.rejectReason, lang) } : {}),
          },
        }
      : {}),
  };
}

/** The states of a person's texts as a decision answers them, from the text view. */
function snapshotOf(texts: AdminTextRow): TextStateSnapshot {
  return {
    textState: texts.textState,
    ...(texts.textRejectReason !== null ? { textRejectReason: texts.textRejectReason } : {}),
    prompts: texts.prompts.map((p) => ({ position: p.position, status: p.status, ...(p.rejectReason !== null ? { rejectReason: p.rejectReason } : {}) })),
    ...(texts.opener ? { opener: { status: texts.opener.status, ...(texts.opener.rejectReason !== null ? { rejectReason: texts.opener.rejectReason } : {}) } } : {}),
  };
}

export async function decideTexts(
  app: FastifyInstance,
  request: Parameters<typeof adminWrite>[1],
  input: { publicUid: string; version: number; reject: null | { reason: number; profile: boolean | null; prompts: number[] | null; opener: boolean | null; bodyPrompts: number[] } },
  { waitingOnly = false }: DecideOptions = {},
) {
  const userId = readUserParam(app, input.publicUid);
  const cfg = app.cfg.get();
  const adminId = adminIdOf(request);
  const actionId = await withIdLease(() => app.ids.nextId());
  const reject = input.reject;
  const result = await adminWrite(app, request, async (tx, trail) => {
    const decided = await adminDecideTexts(tx, {
      userId,
      version: input.version,
      adminId,
      rejectProfile: reject ? reject.profile : false,
      rejectPrompts: reject ? reject.prompts : [],
      rejectOpener: reject ? reject.opener : false,
      reasonCode: reject ? reject.reason : null,
      actionId,
      reasonText: reject ? englishReason(cfg, 'text', reject.reason) : null,
    });
    const outcome = decided.outcome;
    switch (outcome.outcome) {
      case 'missing':
        throw noSuchUser();
      case 'stale':
        throw adminConflict('stale', 'The profile changed; reload it.');
      case 'invalid_part': {
        const errors =
          outcome.part === 'profile'
            ? [{ in: 'body' as const, pointer: '/profile', code: 'not_a_part', message: 'There is no about or job text to reject.' }]
            : outcome.part === 'opener'
              ? [{ in: 'body' as const, pointer: '/opener', code: 'not_a_part', message: 'There is no opening question to reject.' }]
              : (outcome.positions ?? []).map((position) => ({
                  in: 'body' as const,
                  pointer: `/prompts/${Math.max(0, reject?.bodyPrompts.indexOf(position) ?? 0)}`,
                  code: 'not_a_part',
                  message: 'There is no answer at this position.',
                }));
        throw new HttpProblem('field_invalid', { detail: 'A part named is not there.', errors });
      }
      case 'unchanged':
        if (waitingOnly) throw adminConflict('already_decided', 'Already decided.');
        trail.unchanged();
        break;
      case 'decided':
        trail.record({
          action: reject ? 'text.reject' : 'text.approve',
          target: 'user',
          targetId: userId,
          detail: {
            reason: reject ? textRejectReason.name(reject.reason) : null,
            parts: outcome.rejected,
            before: outcome.before,
            after: outcome.after,
            actionId: outcome.actionId,
          },
        });
        break;
    }
    if (!decided.texts) throw noSuchUser();
    return { outcome, texts: decided.texts };
  });
  const outcome = result.outcome;
  if (outcome.outcome !== 'decided' && outcome.outcome !== 'unchanged') throw new Error('unreachable');
  // A repeated decision (unchanged) runs the side again with the texts as they are: it is idempotent, and so
  // repairs a side that failed before (the own view would otherwise be served stale until it expires).
  const after = outcome.outcome === 'decided' ? outcome.after : snapshotOf(result.texts);
  const sideEffects = await afterCommit(
    request,
    'text decision',
    async () => {
      if ((await app.account.changed(userId)) === null) throw new Error('account version not bumped');
      await publishToUser(app, userId, 'profile', profileEvent(cfg, after, outcome.locale));
    },
    { userId: input.publicUid },
  );
  return { texts: textItemOf(app, cfg, result.texts), sideEffects };
}

export const adminTextRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const decideGuard = app.requirePermission('moderation.decide');

  app.get(
    '/v1/admin/moderation/texts',
    {
      preHandler: app.requirePermission('moderation.read'),
      // The page, and how many wait since when.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'People with an about, job, prompt answer or opening question waiting for a human', querystring: adminTextQueueQuerySchema, response: { 200: adminTextQueueSchema } },
    },
    async (request) => {
      const { limit, cursor } = request.query;
      const key = readCursorKey(queueCursor, cursor);
      const after = key ? app.publicIds.user.decodeId(key.u) : null;
      if (key && after === null) throw badCursor();
      const cfg = app.cfg.get();
      const [rows, { waiting, oldestAtMs }] = await Promise.all([adminTextQueue(app.pg, { afterUserId: after, limit: limit + 1 }), adminTextsWaiting(app.pg, WAITING_CAP)]);
      // A person whose profile went in the meantime has no texts to show: the page keeps its place.
      const page = pageOf(rows, limit, (row) => row, (row) => ({ u: app.publicIds.user.encode(row.userId) }));
      const items = page.items.flatMap((row) => {
        if (!row.texts) return [];
        const caught = caughtOf(cfg, row.texts);
        return [{ ...textItemOf(app, cfg, row.texts), ...(caught ? { caught } : {}) }];
      });
      return { items, nextCursor: page.nextCursor, waiting, ...(oldestAtMs === null ? {} : { oldestAt: wireTime(oldestAtMs) }) };
    },
  );

  app.post(
    '/v1/admin/moderation/texts/:id/approve',
    {
      preHandler: decideGuard,
      config: { pgBudget: 2 },
      schema: { tags, summary: "Approve every part of a person's texts that waits", params: userParams, body: adminTextApproveRequestSchema, response: { 200: adminTextDecisionSchema } },
    },
    async (request) => decideTexts(app, request, { publicUid: request.params.id, version: request.body.version, reject: null }),
  );

  app.post(
    '/v1/admin/moderation/texts/:id/reject',
    {
      preHandler: decideGuard,
      config: { pgBudget: 2 },
      schema: { tags, summary: "Reject parts of a person's texts (the rest that waits is approved)", params: userParams, body: adminTextRejectRequestSchema, response: { 200: adminTextDecisionSchema } },
    },
    async (request) => {
      const { version, reason, profile, prompts, opener } = request.body;
      const named = profile !== undefined || prompts !== undefined || opener !== undefined;
      return decideTexts(app, request, {
        publicUid: request.params.id,
        version,
        reject: {
          reason: textRejectReason.code(reason),
          profile: named ? (profile ?? false) : null,
          prompts: named ? (prompts ?? []) : null,
          opener: named ? (opener ?? false) : null,
          bodyPrompts: prompts ?? [],
        },
      });
    },
  );
};
