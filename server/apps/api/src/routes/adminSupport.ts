import {
  adminTicketDetail,
  adminTicketList,
  adminTicketMessages,
  adminTicketReply,
  adminTicketSearch,
  adminTicketStart,
  adminTicketUpdate,
  adminUserTickets,
  type AdminTicketRow,
  type TicketStateRow,
} from '@app/db';
import {
  ADMIN_TICKET_HISTORY_MAX,
  ADMIN_TICKET_MESSAGES_PAGE,
  ADMIN_TICKET_OTHERS_MAX,
  ADMIN_TICKET_SEARCH_MAX,
  adminTicketDetailSchema,
  adminTicketListQuerySchema,
  adminTicketMessagesPageSchema,
  adminTicketMessagesQuerySchema,
  adminTicketPageSchema,
  adminTicketParamsSchema,
  adminTicketReplyResultSchema,
  adminTicketReplySchema,
  adminTicketSearchResultSchema,
  adminTicketSearchSchema,
  adminTicketStartResultSchema,
  adminTicketStartSchema,
  adminTicketUpdateResultSchema,
  adminTicketUpdateSchema,
  encodeCursor,
  idSchema,
  pageQuerySchema,
  publicUidSchema,
  supportCategory,
  supportHoursByCode,
  supportMessageKind,
  supportTicketStatus,
  wireTime,
  type AdminTicketChangedField,
  type AdminTicketDetail,
  type AdminTicketMessagesPage,
  type AdminTicketPage,
  type SideEffects,
} from '@app/shared';
import { jobId } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { exactTimeKeySchema, pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, publishToUser, withIdLease } from '../admin/effects.js';
import { takeAdminLimit } from '../admin/limits.js';
import { lastPurchaseOf, peopleOf } from '../admin/people.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { callerMay, noSuchUser, readUserParam, userReadScope } from '../admin/refs.js';
import { noSuchTicket, TEAM_SUBJECT, ticketHistoryOf, ticketMessageOf, ticketSummaryOf } from '../admin/tickets.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';

/**
 * Support requests in the admin panel:
 *
 *   GET   /v1/admin/tickets?view=&category=&tag=     support.read   the inbox (queue, mine, unassigned, waiting, closed)
 *   POST  /v1/admin/tickets/search                   support.read   requests of people by part of a name (in the body, never an address or a log)
 *   GET   /v1/admin/tickets/{id}                     support.read   a request's page (messages and notes, the person's other requests, history;
 *                                                                   with users.read, who they are at a glance and their last purchase)
 *   GET   /v1/admin/tickets/{id}/messages?cursor=    support.read   older messages and notes
 *   POST  /v1/admin/tickets/{id}/messages            support.write  a reply ({ close: true }: send and close) or an internal note
 *   PATCH /v1/admin/tickets/{id}                     support.write  status, category, assignee, tags ({ rev })
 *   GET   /v1/admin/users/{id}/tickets               support.read   the person's requests on their page
 *   POST  /v1/admin/users/{id}/tickets               support.write  the team writes first: a request that begins with its message
 *
 * Reads are not audited (a request is what the person wrote to the team);
 * each admin reads at most SUPPORT_LIST_PER_MINUTE inbox or user-tab pages
 * and SUPPORT_TICKET_READS_PER_MINUTE request pages or message pages a
 * minute (the route's own counter, per admin).
 * Each write is one statement and its audit row (`ticket.reply`,
 * `ticket.note`, `ticket.update`, `ticket.start`), which names message ids and lengths,
 * never a text. A retried send and close (same client id, same text) whose
 * first attempt left the request open closes it on the current rev with the
 * change statement and its own `ticket.update` row; on an older rev it is
 * `409 ticket_changed` and writes nothing. A retry whose text differs from
 * the one written is answered with that message and changes nothing.
 * After the commit a reply reaches the person: the realtime
 * `support` event and the generic `support` push (never the reply's words);
 * a status change sends the realtime event only. Nothing reaches a person
 * whose account is being deleted or erased. Notes reach nobody.
 */

export const SUPPORT_LIST_PER_MINUTE = 60;
export const SUPPORT_TICKET_READS_PER_MINUTE = 120;
/** People one admin may write to first in an hour: a talk, never a mailing. */
export const TICKET_STARTS_PER_HOUR = 30;

const timeKey = z.object({ at: exactTimeKeySchema, id: idSchema });
const idKey = z.object({ id: idSchema });
const userParams = z.object({ id: publicUidSchema });

/** A person's realtime and pushes stop once they asked to delete their account (sessions are revoked). */
const reachable = (userStatus: number) => userStatus !== 7 && userStatus !== 8;

function stateOf(state: TicketStateRow) {
  return { status: supportTicketStatus.name(state.status), assignee: state.assignee === null ? null : String(state.assignee) };
}

/** The changed fields of a request, before and after, in the audit row's words (assignee as admin id text, tags as ids). */
function changesOf(before: AdminTicketRow, after: AdminTicketRow) {
  const changed: AdminTicketChangedField[] = [];
  const was: Record<string, unknown> = {};
  const now: Record<string, unknown> = {};
  if (before.status !== after.status) {
    changed.push('status');
    was['status'] = supportTicketStatus.name(before.status);
    now['status'] = supportTicketStatus.name(after.status);
  }
  if (before.category !== after.category) {
    changed.push('category');
    was['category'] = supportCategory.nameOrUndefined(before.category) ?? null;
    now['category'] = supportCategory.nameOrUndefined(after.category) ?? null;
  }
  if ((before.assignee?.id ?? null) !== (after.assignee?.id ?? null)) {
    changed.push('assignee');
    was['assignee'] = before.assignee?.id ?? null;
    now['assignee'] = after.assignee?.id ?? null;
  }
  if (before.tags.join(',') !== after.tags.join(',')) {
    changed.push('tags');
    was['tags'] = before.tags;
    now['tags'] = after.tags;
  }
  return { changed, before: was, after: now };
}

async function reachPerson(app: FastifyInstance, request: FastifyRequest, input: { userId: string; ticketId: string; messageId: string | null; atMs: number }): Promise<SideEffects> {
  return afterCommit(
    request,
    'support',
    async () => {
      await publishToUser(app, input.userId, 'support', { ticketId: input.ticketId, at: wireTime(input.atMs), reply: input.messageId !== null });
      if (input.messageId !== null) {
        await app.jobs.add('push', 'send', jobId('send', 'support', input.messageId), { type: 'support', userId: input.userId, ticketId: input.ticketId }, { attempts: 3, backoffMs: 5_000 });
      }
    },
    { ticketId: input.ticketId },
  );
}

export const adminSupportRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('support.read');
  const write = app.requirePermission('support.write');

  app.get(
    '/v1/admin/tickets',
    {
      preHandler: read,
      // No HEAD twin: it would run the same read on a counter of its own.
      exposeHeadRoute: false,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_LIST_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: 'Support requests: needs reply, mine, unassigned, waiting for the person, closed', querystring: adminTicketListQuerySchema, response: { 200: adminTicketPageSchema } },
    },
    async (request, reply): Promise<AdminTicketPage> => {
      const { view, category, tag, cursor, limit } = request.query;
      const key = readCursorKey(timeKey, cursor);
      const rows = await adminTicketList(app.pg, {
        view,
        adminId: adminIdOf(request),
        category: category === undefined ? null : supportCategory.code(category),
        tag: tag ?? null,
        cursor: key,
        limit: limit + 1,
      });
      reply.header('cache-control', 'no-store');
      return pageOf(rows, limit, (row) => ticketSummaryOf(app, row.ticket), (row) => ({ at: row.key, id: row.ticket.id }));
    },
  );

  app.post(
    '/v1/admin/tickets/search',
    {
      preHandler: read,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_LIST_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: 'Support requests of people by part of their name', body: adminTicketSearchSchema, response: { 200: adminTicketSearchResultSchema } },
    },
    async (request, reply) => {
      const rows = await adminTicketSearch(app.pg, { q: request.body.q, limit: ADMIN_TICKET_SEARCH_MAX });
      reply.header('cache-control', 'no-store');
      return { items: rows.map((row) => ticketSummaryOf(app, row)) };
    },
  );

  app.get(
    '/v1/admin/tickets/:id',
    {
      preHandler: read,
      // No HEAD twin: it would run the same read on a counter of its own.
      exposeHeadRoute: false,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_TICKET_READS_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: "A support request's page", params: adminTicketParamsSchema, response: { 200: adminTicketDetailSchema } },
    },
    async (request, reply): Promise<AdminTicketDetail> => {
      const row = await adminTicketDetail(app.pg, request.params.id, {
        messages: ADMIN_TICKET_MESSAGES_PAGE + 1,
        others: ADMIN_TICKET_OTHERS_MAX,
        history: ADMIN_TICKET_HISTORY_MAX,
      });
      if (!row) throw noSuchTicket();
      const messages = row.messages.slice(0, ADMIN_TICKET_MESSAGES_PAGE);
      // What a person's own page shows is shown here to who may open that page.
      const known = row.person.status !== 8 && callerMay(app, request, 'users.read');
      const [person] = known ? await peopleOf(app, request, [row.person], userReadScope(app, request)) : [];
      reply.header('cache-control', 'no-store');
      return {
        ...ticketSummaryOf(app, row.ticket),
        firstResponseAt: row.firstResponseAtMs === null ? null : wireTime(row.firstResponseAtMs),
        messages: messages.map(ticketMessageOf),
        messagesCursor: row.messages.length > ADMIN_TICKET_MESSAGES_PAGE ? encodeCursor({ id: messages.at(-1)!.id }) : null,
        others: row.others.map((o) => ({
          id: o.id,
          category: supportCategory.nameOrUndefined(o.category) ?? 'other',
          subject: o.subject,
          status: supportTicketStatus.name(o.status),
          lastMessageAt: wireTime(o.lastMessageAtMs),
        })),
        history: row.history.map(ticketHistoryOf),
        canReply: row.ticket.user.status !== 8,
        ...(person ? { person, lastPurchase: lastPurchaseOf(row.lastPurchase) } : {}),
      };
    },
  );

  app.get(
    '/v1/admin/tickets/:id/messages',
    {
      preHandler: read,
      // No HEAD twin: it would run the same read on a counter of its own.
      exposeHeadRoute: false,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_TICKET_READS_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: "A support request's older messages and notes", params: adminTicketParamsSchema, querystring: adminTicketMessagesQuerySchema, response: { 200: adminTicketMessagesPageSchema } },
    },
    async (request, reply): Promise<AdminTicketMessagesPage> => {
      const key = readCursorKey(idKey, request.query.cursor);
      const limit = request.query.limit;
      const rows = await adminTicketMessages(app.pg, request.params.id, { beforeId: key?.id ?? null, limit: limit + 1 });
      if (!rows) throw noSuchTicket();
      reply.header('cache-control', 'no-store');
      return pageOf(rows, limit, ticketMessageOf, (row) => ({ id: row.id }));
    },
  );

  app.post(
    '/v1/admin/tickets/:id/messages',
    {
      preHandler: write,
      // The reply statement, the audit row; a retried send and close that closes the request now adds the change statement.
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: 'Reply to a support request (or send and close), or add an internal note',
        params: adminTicketParamsSchema,
        body: adminTicketReplySchema,
        response: { 200: adminTicketReplyResultSchema, 201: adminTicketReplyResultSchema },
      },
    },
    async (request, reply) => {
      const ticketId = request.params.id;
      const body = request.body;
      const kind = supportMessageKind.code(body.kind) as 1 | 2;
      const messageId = await withIdLease(() => app.ids.nextId());
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const result = await adminTicketReply(tx, {
          ticketId,
          messageId,
          adminId: adminIdOf(request),
          kind,
          body: body.body,
          close: body.close,
          rev: body.rev ?? null,
          clientId: body.clientId ?? null,
        });
        switch (result.outcome) {
          case 'missing':
            throw noSuchTicket();
          case 'closed':
            throw adminConflict('ticket_closed', 'This request is closed; reopen it to reply.');
          case 'purged':
            throw adminConflict('account_purged', "The person's account was erased; a reply cannot reach them.");
          case 'changed':
            throw adminConflict('ticket_changed', 'The request changed meanwhile; load it again.');
          case 'raced':
            throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '1' } });
          case 'replay': {
            // A plain retry, a request closed already, or a text that is not the one written (the draft was edited after
            // the first attempt): the first attempt's answer, the request untouched; the edit is a new message, with its close.
            if (!body.close || result.ticket.status === 3 || result.message.body !== body.body) {
              trail.unchanged();
              return { ...result, closedNow: false };
            }
            // A retried send and close of the same text whose first attempt left the request open (a plain send, or an
            // answer that was lost): the request is closed now when the rev is the current one, as PATCH closes it. Open
            // again means the person wrote after that reply: closing would leave their message unanswered.
            if (result.message.kind !== 1 || !result.message.staff || result.ticket.rev !== body.rev || result.ticket.status === supportTicketStatus.code('open')) {
              throw adminConflict('ticket_changed', 'The request changed meanwhile; load it again.');
            }
            const closing = await adminTicketUpdate(tx, {
              ticketId,
              rev: result.ticket.rev,
              status: supportTicketStatus.code('closed'),
              category: null,
              assigneeGiven: false,
              assignee: null,
              tags: null,
              hoursByCode: supportHoursByCode(app.cfg.get().app['support.settings']),
            });
            if (closing.outcome !== 'updated') throw adminConflict('ticket_changed', 'The request changed meanwhile; load it again.');
            trail.record({ action: 'ticket.update', target: 'ticket', targetId: ticketId, detail: changesOf(closing.before, closing.ticket) });
            return { ...result, ticket: closing.ticket, closedNow: true };
          }
          case 'written':
            trail.record(
              kind === 2
                ? { action: 'ticket.note', target: 'ticket', targetId: ticketId, detail: { messageId: result.message.id, chars: [...body.body].length } }
                : {
                    action: 'ticket.reply',
                    target: 'ticket',
                    targetId: ticketId,
                    detail: {
                      messageId: result.message.id,
                      chars: [...body.body].length,
                      before: stateOf(result.before),
                      after: stateOf(result.after),
                      ...(body.close ? { closed: true } : {}),
                    },
                  },
            );
            return { ...result, closedNow: false };
        }
      });
      // A replay tells the person again (the push job's id is the message's, so a push already queued is not sent twice):
      // its answer then says whether they were reached, as the first attempt's would have.
      let sideEffects: SideEffects = 'done';
      if (outcome.message.kind === 1 && outcome.message.staff && reachable(outcome.userStatus)) {
        sideEffects = await reachPerson(app, request, { userId: outcome.userId, ticketId, messageId: outcome.message.id, atMs: outcome.message.atMs });
      }
      // Closed by the retry: the status event, as a change of status sends it.
      if (outcome.closedNow && reachable(outcome.userStatus)) {
        const closed = await reachPerson(app, request, { userId: outcome.userId, ticketId, messageId: null, atMs: Date.now() });
        if (closed === 'failed') sideEffects = 'failed';
      }
      const code = outcome.outcome === 'replay' ? 200 : 201;
      return reply.code(code).send({ ticket: ticketSummaryOf(app, outcome.ticket), message: ticketMessageOf(outcome.message), sideEffects });
    },
  );

  app.patch(
    '/v1/admin/tickets/:id',
    {
      preHandler: write,
      // The change statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "Change a support request's status, category, assignee or tags", params: adminTicketParamsSchema, body: adminTicketUpdateSchema, response: { 200: adminTicketUpdateResultSchema } },
    },
    async (request) => {
      const ticketId = request.params.id;
      const body = request.body;
      const settings = app.cfg.get().app['support.settings'];
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const result = await adminTicketUpdate(tx, {
          ticketId,
          rev: body.rev,
          status: body.status === undefined ? null : supportTicketStatus.code(body.status),
          category: body.category === undefined ? null : supportCategory.code(body.category),
          assigneeGiven: body.assignee !== undefined,
          assignee: body.assignee === undefined || body.assignee === null ? null : Number(body.assignee),
          tags: body.tags ?? null,
          hoursByCode: supportHoursByCode(settings),
        });
        switch (result.outcome) {
          case 'missing':
            throw noSuchTicket();
          case 'changed':
            throw adminConflict('ticket_changed', 'The request changed meanwhile; load it again.');
          case 'unknown_admin':
            throw fieldInvalid('/assignee', 'unknown_admin', 'No such admin, or the account is disabled.');
          case 'bad_tags': {
            const at = (body.tags ?? []).findIndex((tag) => result.tags.includes(tag));
            throw fieldInvalid(`/tags/${Math.max(0, at)}`, 'unknown_tag', 'No such tag, or it is turned off.');
          }
          case 'purged':
            throw adminConflict('account_purged', "The person's account was erased; the request can only be closed.");
          case 'unchanged':
            trail.unchanged();
            return { ...result, statusMoved: false };
          case 'updated': {
            if (result.agentRoles !== null) {
              const allowed = app.adminAuth.roles.allows(result.agentRoles, 'support.write');
              if (allowed === null) throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '2' } });
              // Thrown inside the transaction: the change rolls back with it.
              if (!allowed) throw fieldInvalid('/assignee', 'not_an_agent', 'This admin cannot answer support requests.');
            }
            const change = changesOf(result.before, result.ticket);
            trail.record({ action: 'ticket.update', target: 'ticket', targetId: ticketId, detail: change });
            return { ...result, statusMoved: change.changed.includes('status') };
          }
        }
      });
      let sideEffects: SideEffects = 'done';
      if (outcome.outcome === 'updated' && outcome.statusMoved && reachable(outcome.userStatus)) {
        sideEffects = await reachPerson(app, request, { userId: outcome.userId, ticketId, messageId: null, atMs: Date.now() });
      }
      return { ticket: ticketSummaryOf(app, outcome.ticket), sideEffects };
    },
  );

  app.get(
    '/v1/admin/users/:id/tickets',
    {
      preHandler: read,
      // No HEAD twin: it would run the same read on a counter of its own.
      exposeHeadRoute: false,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_LIST_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: "A person's support requests (the user page's tab)", params: userParams, querystring: pageQuerySchema, response: { 200: adminTicketPageSchema } },
    },
    async (request, reply): Promise<AdminTicketPage> => {
      const userId = readUserParam(app, request.params.id);
      const key = readCursorKey(idKey, request.query.cursor);
      const limit = request.query.limit;
      const rows = await adminUserTickets(app.pg, userId, { beforeId: key?.id ?? null, limit: limit + 1 });
      if (!rows) throw noSuchUser();
      reply.header('cache-control', 'no-store');
      return pageOf(rows, limit, (row) => ticketSummaryOf(app, row), (row) => ({ id: row.id }));
    },
  );

  app.post(
    '/v1/admin/users/:id/tickets',
    {
      preHandler: write,
      // The person's row held (two helpers at once take turns), the request with its first message, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Write to a person first: a support request that begins with the team', params: userParams, body: adminTicketStartSchema, response: { 200: adminTicketStartResultSchema, 201: adminTicketStartResultSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const { body, clientId } = request.body;
      const hour = await takeAdminLimit(app, request, 'ticket-start', TICKET_STARTS_PER_HOUR);
      const [ticketId, messageId] = await withIdLease(() => [app.ids.nextId(), app.ids.nextId()] as const);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const result = await adminTicketStart(tx, { userId, ticketId, messageId, adminId: adminIdOf(request), category: supportCategory.code('other'), subjects: TEAM_SUBJECT, body, clientId });
        switch (result.outcome) {
          case 'missing':
            throw noSuchUser();
          case 'leaving':
            throw adminConflict('account_purged', "The person is deleting their account; a message cannot reach them.");
          case 'open':
            throw adminConflict('ticket_open', 'The person has a request that is not closed; write there.');
          case 'raced':
            throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '1' } });
          case 'replay':
            trail.unchanged();
            return result;
          case 'written':
            trail.record({ action: 'ticket.start', target: 'ticket', targetId: result.ticket.id, detail: { messageId: result.messageId, chars: [...body].length } });
            return result;
        }
      }).catch(async (error: unknown) => {
        // Nothing was written: the hour's count is given back.
        await hour.refund();
        throw error;
      });
      const { ticket } = outcome;
      const sideEffects = await reachPerson(app, request, { userId, ticketId: ticket.id, messageId: outcome.messageId, atMs: ticket.lastMessageAtMs });
      return reply.code(outcome.outcome === 'replay' ? 200 : 201).send({ ticket: ticketSummaryOf(app, ticket), sideEffects });
    },
  );
};
