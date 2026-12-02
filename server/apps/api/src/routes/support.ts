import { supportCloseOwn, supportFile, supportOwnMessages, supportOwnReply, supportOwnTickets } from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  idSchema,
  pageQuerySchema,
  supportCategory,
  supportDueHours,
  supportHoursByCode,
  supportMessageBodySchema,
  supportMessageCreateSchema,
  supportMessagesPageSchema,
  supportMessagesQuerySchema,
  supportTicketBodySchema,
  supportTicketCreateSchema,
  supportTicketParamsSchema,
  supportTicketsPageSchema,
  type SupportMessagesPage,
  type SupportTicketsPage,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withIdLease } from '../admin/effects.js';
import { noSuchTicket, ownMessageOf, ownTicketOf } from '../admin/tickets.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * The person's support requests, in the app (signed-in sessions, suspended
 * and banned ones included; not a deleted account in its grace period):
 *
 *   GET  /v1/support/tickets                    newest filed first (keyset `{ id }`)
 *   POST /v1/support/tickets                    { category, subject?, body, clientId? }
 *   GET  /v1/support/tickets/{id}/messages      newest first; the first page carries the request and marks the team's answers seen
 *   POST /v1/support/tickets/{id}/messages      { body, clientId? }
 *   POST /v1/support/tickets/{id}/close
 *
 * Text only. The team answers as the app's team (`author: 'staff'`, never a
 * name); internal notes never reach these routes. A filing or a message sent
 * again with the same `clientId` answers what was written the first time
 * (200), nothing twice. One statement each; no realtime or push on the
 * person's own writes. At most `support.settings.max_open` requests are
 * open at once (422 `limit_reached` with `limit`), SUPPORT_FILED_PER_DAY
 * filed in 24 hours (429 with Retry-After, counted from the requests filed,
 * so a resend, a refusal or a retry never counts), 30 messages and 30
 * closes an hour. The filing route's own counter (SUPPORT_FILE_CALLS_PER_DAY
 * calls a day) only stops a client that keeps calling.
 */

export const SUPPORT_FILED_PER_DAY = 5;
export const SUPPORT_FILE_CALLS_PER_DAY = 30;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const idCursor = z.object({ id: idSchema });

function readIdCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const key = decodeCursor(idCursor, cursor);
  if (!key) {
    throw new HttpProblem('validation_failed', {
      detail: 'The cursor is not valid.',
      errors: [{ in: 'query', pointer: '/cursor', code: 'invalid', message: 'not a cursor of this list' }],
    });
  }
  return key.id;
}

/** Another write of the same client id was in flight: asking again answers it. */
function raced(): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '1' } });
}

export const supportRoutes: FastifyPluginAsyncZod = async (app) => {
  const signedIn = requireScope(app, app.account, ['full', 'restricted']);
  const tags = ['support'];

  app.get(
    '/v1/support/tickets',
    {
      preHandler: signedIn,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The support requests of this account, newest first', querystring: pageQuerySchema, response: { 200: supportTicketsPageSchema } },
    },
    async (request, reply): Promise<SupportTicketsPage> => {
      const session = sessionOf(app, request);
      const beforeId = readIdCursor(request.query.cursor);
      const limit = request.query.limit;
      const { items: rows, anyUnread } = await scrubbed(() => supportOwnTickets(app.pg, session.userId, { beforeId, limit: limit + 1 }));
      const page = rows.slice(0, limit);
      reply.header('cache-control', 'no-store');
      return {
        items: page.map((row) => ownTicketOf(row)),
        nextCursor: rows.length > limit ? encodeCursor({ id: page.at(-1)!.id }) : null,
        // First page only: an unseen answer past this page keeps the app's dot.
        ...(anyUnread === null ? {} : { anyUnread }),
      };
    },
  );

  app.post(
    '/v1/support/tickets',
    {
      preHandler: signedIn,
      config: { pgBudget: 1, rateLimit: { max: SUPPORT_FILE_CALLS_PER_DAY, timeWindow: DAY_MS } },
      schema: {
        tags,
        summary: 'File a support request (a resend with the same clientId answers the first)',
        body: supportTicketCreateSchema,
        response: { 200: supportTicketBodySchema, 201: supportTicketBodySchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const settings = app.cfg.get().app['support.settings'];
      const { category, subject, body, clientId } = request.body;
      const [ticketId, messageId] = await withIdLease(() => [app.ids.nextId(), app.ids.nextId()] as const);
      const outcome = await scrubbed(() =>
        supportFile(app.pg, {
          userId: session.userId,
          ticketId,
          messageId,
          category: supportCategory.code(category),
          subject: subject ?? null,
          body,
          store: session.storeCode === 1 || session.storeCode === 2 ? session.storeCode : null,
          locale: request.locale,
          dueHours: supportDueHours(settings, category),
          maxOpen: settings.max_open,
          perDay: SUPPORT_FILED_PER_DAY,
          clientId: clientId ?? null,
        }),
      );
      switch (outcome.outcome) {
        case 'created':
          return reply.code(201).send({ ticket: ownTicketOf(outcome.ticket) });
        case 'existing':
          return reply.code(200).send({ ticket: ownTicketOf(outcome.ticket) });
        case 'daily': {
          const retryAfterSeconds = Math.max(1, Math.ceil(outcome.retryAfterMs / 1_000));
          throw new HttpProblem('rate_limited', {
            detail: `At most ${SUPPORT_FILED_PER_DAY} requests can be filed in 24 hours.`,
            retryAfterSeconds,
            headers: { 'retry-after': String(retryAfterSeconds) },
          });
        }
        case 'limit':
          throw new HttpProblem('limit_reached', {
            detail: `At most ${settings.max_open} requests can be open at once.`,
            extensions: { limit: settings.max_open },
          });
        case 'raced':
          throw raced();
      }
    },
  );

  app.get(
    '/v1/support/tickets/:id/messages',
    {
      preHandler: signedIn,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: "A request's messages, newest first; the first page carries the request and marks the team's answers seen",
        params: supportTicketParamsSchema,
        querystring: supportMessagesQuerySchema,
        response: { 200: supportMessagesPageSchema },
      },
    },
    async (request, reply): Promise<SupportMessagesPage> => {
      const session = sessionOf(app, request);
      const beforeId = readIdCursor(request.query.cursor);
      const limit = request.query.limit;
      const page = await scrubbed(() => supportOwnMessages(app.pg, session.userId, request.params.id, { beforeId, limit: limit + 1 }));
      if (!page) throw noSuchTicket();
      const items = page.items.slice(0, limit);
      reply.header('cache-control', 'no-store');
      return {
        items: items.map(ownMessageOf),
        nextCursor: page.items.length > limit ? encodeCursor({ id: items.at(-1)!.id }) : null,
        // Read in the statement that marked it seen: what the person reads now is seen.
        ...(page.ticket ? { ticket: ownTicketOf(page.ticket, { seen: true }) } : {}),
      };
    },
  );

  app.post(
    '/v1/support/tickets/:id/messages',
    {
      preHandler: signedIn,
      config: { pgBudget: 1, rateLimit: { max: 30, timeWindow: HOUR_MS } },
      schema: {
        tags,
        summary: 'Write on a request (a resend with the same clientId answers the first)',
        params: supportTicketParamsSchema,
        body: supportMessageCreateSchema,
        response: { 200: supportMessageBodySchema, 201: supportMessageBodySchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const settings = app.cfg.get().app['support.settings'];
      const messageId = await withIdLease(() => app.ids.nextId());
      const outcome = await scrubbed(() =>
        supportOwnReply(app.pg, {
          userId: session.userId,
          ticketId: request.params.id,
          messageId,
          body: request.body.body,
          clientId: request.body.clientId ?? null,
          hoursByCode: supportHoursByCode(settings),
        }),
      );
      switch (outcome.outcome) {
        case 'missing':
          throw noSuchTicket();
        case 'closed':
          throw new HttpProblem('ticket_closed', { detail: 'This request is closed; a new one can be filed.' });
        case 'sent':
          return reply.code(201).send({ message: ownMessageOf(outcome.message), ticket: ownTicketOf(outcome.ticket) });
        case 'replay':
          return reply.code(200).send({ message: ownMessageOf(outcome.message), ticket: ownTicketOf(outcome.ticket) });
        case 'raced':
          throw raced();
      }
    },
  );

  app.post(
    '/v1/support/tickets/:id/close',
    {
      preHandler: signedIn,
      config: { pgBudget: 1, rateLimit: { max: 30, timeWindow: HOUR_MS } },
      schema: { tags, summary: 'Close a request (one already closed is answered as it is)', params: supportTicketParamsSchema, response: { 200: supportTicketBodySchema } },
    },
    async (request) => {
      const session = sessionOf(app, request);
      const closed = await scrubbed(() => supportCloseOwn(app.pg, session.userId, request.params.id));
      if (!closed) throw noSuchTicket();
      return { ticket: ownTicketOf(closed.ticket) };
    },
  );
};
