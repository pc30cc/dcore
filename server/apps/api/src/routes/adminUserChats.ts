import { adminChatPassSourceFits, adminChatPassSources, adminChatPassUntil, adminUserChatMedia, adminUserChatPage, adminUserChatRequests, adminUserChats } from '@app/db';
import {
  CHAT_PASS_CLOSED_DAYS,
  CHAT_PASS_MINUTES,
  adminChatListQuerySchema,
  adminChatListSchema,
  adminChatPassRequestSchema,
  adminChatPassSchema,
  adminChatPageQuerySchema,
  adminChatPageSchema,
  adminChatRequestListQuerySchema,
  adminChatRequestListSchema,
  encodeCursor,
  idTime,
  reportReason,
  requestStatus,
  supportCategory,
  wireTime,
  idSchema,
  publicUidSchema,
  type AdminChatList,
  type AdminChatPage,
  type AdminChatPass,
  type AdminChatRequestList,
} from '@app/shared';
import { CHAT_MEDIA_MAX_BYTES, chatMediaKey } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { adminMediaOf, adminMessageOf, chatSummaryOf, heldEntries, lowestId, mergeMessagePage, pendingMessagesOf, type PendingMessages, type StreamReadLimits } from '../admin/chats.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminForbidden, fieldInvalid } from '../admin/problems.js';
import { callerMay, noSuchUser, readUserParam, userReadScope, userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { isOwnerSession } from '../plugins/adminAuth.js';
import { gifOriginOf } from '../services/gif/index.js';
import { adminIdOf } from './adminAuth.js';

/**
 * A person's conversations in the admin panel (users.chats). They are closed
 * until the admin opens them, and opening them leaves a trace:
 *
 *   GET  /v1/admin/users/{id}/chats/pass                until when the caller may read them, and what would open them
 *   POST /v1/admin/users/{id}/chats/pass                opens them for CHAT_PASS_MINUTES: from a complaint about the
 *                                                       person or a support request of theirs, or (the owner's role
 *                                                       alone) with neither
 *   GET  /v1/admin/users/{id}/chats                     newest conversation first; cursor { c: conversation id }
 *   GET  /v1/admin/users/{id}/chats/{conversationId}    a page of messages, newest page first, oldest first in
 *                                                       the page; cursor { m: oldest message id shown, w: the
 *                                                       stream's place }
 *   GET  /v1/admin/users/{id}/chats/{conversationId}/media/{messageId}
 *                                                       the file of a photo or voice message (never a view-once
 *                                                       photo's: its recipient alone opens it, once)
 *   GET  /v1/admin/users/{id}/chat-requests             the message requests the person sent or received,
 *                                                       newest first; cursor { q: request id }
 *
 * The pass is the audit row `user.view_chats` itself (which complaint or
 * request, or that it was the owner), so nobody reads without having left one:
 * every read looks for the caller's own row about this person and is 403
 * `chat_pass_needed` without one of the last CHAT_PASS_MINUTES.
 *
 * The reads themselves write nothing: one statement each besides the
 * pass's, plus read-only Valkey commands (GET of the
 * flush watermark, XREVRANGE of wb:msg above it) for the messages not in
 * PostgreSQL yet, read before the statement: a message the writer stores
 * in between is then in the statement's answer (and counted once, by id),
 * never in neither. No read or delivered pointer, unread count, list
 * state, cache entry, realtime event or job comes from them. Nothing here goes
 * through ChatService or ConversationService, whose reads write state. The
 * request log keeps no read: these routes log at `warn` only (a failure logs
 * its error, never the URL); no message text reaches a log line either.
 *
 * Each admin opens at most CHAT_PASSES_PER_HOUR people's chats an hour (the
 * owner OWNER_CHAT_PASSES_PER_HOUR: the panel opens them as they look), and
 * reads at most CHATS_LIST_PER_MINUTE list pages and
 * CHAT_PAGES_PER_MINUTE message pages a minute (the route's own counter,
 * named by the route pattern and the admin only). No HEAD route is exposed:
 * it would run the same reads on a counter of its own.
 */

export const CHAT_PASSES_PER_HOUR = 30;
export const OWNER_CHAT_PASSES_PER_HOUR = 600;
export const CHATS_LIST_PER_MINUTE = 60;
export const CHAT_REQUESTS_PER_MINUTE = 60;
export const CHAT_PAGES_PER_MINUTE = 120;
/** A page of messages may hold many photos, each a read. */
export const CHAT_MEDIA_PER_MINUTE = 600;

const userParams = z.object({ id: publicUidSchema });
const chatParams = z.object({ id: publicUidSchema, conversationId: idSchema });
const mediaParams = chatParams.extend({ messageId: idSchema });
// Different keys, so a cursor of one route (or of another tab) is a 400 on the other.
const listCursor = z.object({ c: idSchema });
const requestCursor = z.object({ q: idSchema });
const streamId = z.string().regex(/^\d{1,20}-\d{1,20}$/);
/** The next page's bound, and where the stream reads stand (a: the stop; t: the newest entry seen; d: the entries held). */
const pageCursor = z.object({ m: idSchema, w: z.object({ a: streamId.nullable(), t: streamId, d: z.array(streamId).max(32) }).optional() });

/** The next page's cursor: with the stream's place when it fits a cursor, else the bound alone (the next read covers the window again). */
function nextPageCursor(next: string, pending: PendingMessages, conversation: Parameters<typeof heldEntries>[1]): string {
  if (pending.place !== null) {
    const held = heldEntries(pending, conversation, next);
    if (held.length <= 32) {
      try {
        return encodeCursor({ m: next, w: { a: pending.place.stop, t: pending.place.top, d: held } });
      } catch {
        // Too long for a cursor: the bound alone.
      }
    }
  }
  return encodeCursor({ m: next });
}

const noSuchConversation = () => new HttpProblem('not_found', { detail: 'No such conversation.' });

/** How many complaints and requests the door shows. */
const PASS_SOURCES = 5;

/** 403 `chat_pass_needed` unless the caller opened this person's chats within the last minutes. */
async function requireChatPass(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<void> {
  if ((await adminChatPassUntil(app.pg, adminIdOf(request), userId, CHAT_PASS_MINUTES)) !== null) return;
  throw adminForbidden('chat_pass_needed', 'Open this person’s chats first: from a complaint about them, a support request of theirs, or as the owner.');
}

/** Until when the caller may read them, and what would open them: only what their role may see. */
async function chatPassOf(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<AdminChatPass> {
  const { found, value } = await adminChatPassSources(app.pg, userId, { closedDays: CHAT_PASS_CLOSED_DAYS, limit: PASS_SOURCES });
  if (!found) throw noSuchUser();
  const until = await adminChatPassUntil(app.pg, adminIdOf(request), userId, CHAT_PASS_MINUTES);
  const reports = callerMay(app, request, 'reports.read') ? value.reports : [];
  const tickets = callerMay(app, request, 'support.read') ? value.tickets : [];
  return {
    until: until === null ? null : wireTime(until),
    reports: reports.map((r) => ({ id: r.id, reason: reportReason.nameOrUndefined(r.code) ?? 'other', at: wireTime(r.atMs), open: r.open })),
    tickets: tickets.map((t) => ({ id: t.id, category: supportCategory.nameOrUndefined(t.code) ?? 'other', at: wireTime(t.atMs), open: t.open })),
    mayWrite: isOwnerSession(request.principal?.kind === 'admin' ? request.principal.roles : []),
  };
}

export interface AdminUserChatRoutesOptions {
  /** The stream read's limits (tests; read on every request). */
  stream?: Partial<StreamReadLimits> | undefined;
}

export const adminUserChatRoutes: FastifyPluginAsyncZod<AdminUserChatRoutesOptions> = async (app, routeOptions) => {
  const tags = ['admin'];
  const chats = app.requirePermission('users.chats');
  const options = () => ({ unmatchedDays: app.cfg.get().app['retention.unmatched_messages_days'], nowMs: Date.now() });
  const limits = () => routeOptions.stream ?? {};

  app.get(
    '/v1/admin/users/:id/chats/pass',
    {
      preHandler: chats,
      exposeHeadRoute: false,
      logLevel: 'warn',
      config: { pgBudget: 2 },
      schema: { tags, summary: "Until when the caller may read a person's chats, and what would open them", params: userParams, response: { 200: adminChatPassSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return chatPassOf(app, request, readUserParam(app, request.params.id));
    },
  );

  app.post(
    '/v1/admin/users/:id/chats/pass',
    {
      preHandler: chats,
      logLevel: 'warn',
      // What opens them (1), the audit row that is the pass (1), and the door read again (2).
      config: { pgBudget: 4 },
      schema: { tags, summary: "Open a person's chats to the caller for a while (audited)", params: userParams, body: adminChatPassRequestSchema, response: { 201: adminChatPassSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const body = request.body;
      const isOwner = isOwnerSession(request.principal?.kind === 'admin' ? request.principal.roles : []);
      if (body.why === 'reason' && !isOwner) {
        throw adminForbidden('owner_only', 'Only the owner may open chats without a complaint or a request.');
      }
      // A complaint or a request opens them for a role that reads those, as the door shows them.
      if (body.why !== 'reason' && !callerMay(app, request, body.why === 'report' ? 'reports.read' : 'support.read')) {
        throw adminForbidden('role', 'Your role does not read what would open these chats.');
      }
      const ticket = await takeAdminLimit(app, request, 'chat-pass', isOwner ? OWNER_CHAT_PASSES_PER_HOUR : CHAT_PASSES_PER_HOUR);
      try {
        await adminWrite(app, request, async (tx, trail) => {
          if (body.why === 'reason') {
            if (!(await adminChatPassSources(tx, userId, { closedDays: 0, limit: 1 })).found) throw noSuchUser();
            trail.record({ action: 'user.view_chats', target: 'user', targetId: userId, detail: body.note === undefined ? { why: 'owner' } : { why: 'reason', note: body.note } });
            return;
          }
          const fits = await adminChatPassSourceFits(tx, userId, { kind: body.why, id: body.ref }, CHAT_PASS_CLOSED_DAYS);
          if (fits === 'missing') {
            throw body.why === 'report'
              ? fieldInvalid('/ref', 'not_their_report', 'No complaint about this person has this id.')
              : fieldInvalid('/ref', 'not_their_ticket', 'No request this person made has this id.');
          }
          if (fits === 'closed') throw fieldInvalid('/ref', 'closed_long_ago', 'It was closed too long ago to open chats.');
          trail.record({ action: 'user.view_chats', target: 'user', targetId: userId, detail: { why: body.why, [body.why === 'report' ? 'reportId' : 'ticketId']: body.ref } });
        });
      } catch (error) {
        await ticket.refund();
        throw error;
      }
      reply.code(201);
      reply.header('cache-control', 'no-store');
      return chatPassOf(app, request, userId);
    },
  );

  app.get(
    '/v1/admin/users/:id/chats',
    {
      preHandler: chats,
      exposeHeadRoute: false,
      logLevel: 'warn',
      config: { pgBudget: 2, rateLimit: { max: CHATS_LIST_PER_MINUTE, timeWindow: 60_000 } },
      schema: {
        tags,
        summary: 'Every conversation of a person, newest first (read only)',
        params: userParams,
        querystring: adminChatListQuerySchema,
        response: { 200: adminChatListSchema },
      },
    },
    async (request, reply): Promise<AdminChatList> => {
      const userId = readUserParam(app, request.params.id);
      await requireChatPass(app, request, userId);
      const { limit, cursor } = request.query;
      const beforeId = readCursorKey(listCursor, cursor)?.c ?? null;
      // The person's conversations are known only after the statement: every conversation's entries (ids and kinds).
      const pending = await pendingMessagesOf(app, request.log, { matchIds: null }, limits());
      const since = lowestId([...pending.byMatch.values()].flat());
      const { found, value } = await adminUserChats(app.pg, userId, { beforeId, limit: limit + 1, since });
      if (!found) throw noSuchUser();
      const scope = userReadScope(app, request);
      const settings = { ...options(), streamComplete: pending.read === 'complete', reports: callerMay(app, request, 'reports.read') };
      reply.header('cache-control', 'no-store');
      return {
        ...pageOf(
          value,
          limit,
          (row) => chatSummaryOf(app, row, pending.byMatch.get(row.id) ?? [], scope, settings),
          (row) => ({ c: row.id }),
        ),
        streamComplete: pending.read === 'complete',
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/chats/:conversationId',
    {
      preHandler: chats,
      exposeHeadRoute: false,
      logLevel: 'warn',
      config: { pgBudget: 2, rateLimit: { max: CHAT_PAGES_PER_MINUTE, timeWindow: 60_000 } },
      schema: {
        tags,
        summary: "A page of one of a person's conversations, newest page first (read only)",
        params: chatParams,
        querystring: adminChatPageQuerySchema,
        response: { 200: adminChatPageSchema },
      },
    },
    async (request, reply): Promise<AdminChatPage> => {
      const userId = readUserParam(app, request.params.id);
      const conversationId = request.params.conversationId;
      await requireChatPass(app, request, userId);
      const { limit, cursor } = request.query;
      const key = readCursorKey(pageCursor, cursor);
      const beforeId = key?.m ?? null;
      const resume = key?.w ? { stop: key.w.a, top: key.w.t, held: key.w.d } : null;
      // The stream before the database: an entry stored and trimmed in between is in the statement's answer.
      const pending = await pendingMessagesOf(app, request.log, { matchIds: new Set([conversationId]), before: beforeId, resume }, limits());
      const ofConversation = pending.byMatch.get(conversationId) ?? [];
      const page = await adminUserChatPage(app.pg, { userId, conversationId, beforeId, limit: limit + 1, since: lowestId(ofConversation) });
      if (!page.found) throw noSuchUser();
      if (!page.matched) throw noSuchConversation();
      const scope = userReadScope(app, request);
      const merged = mergeMessagePage(page.rows, ofConversation, { before: beforeId, limit, cutAt: pending.cutAt, unsends: pending.unsends });
      reply.header('cache-control', 'no-store');
      return {
        conversation: page.conversation ? chatSummaryOf(app, page.conversation, ofConversation, scope, { ...options(), streamComplete: pending.read === 'complete', reports: callerMay(app, request, 'reports.read') }) : null,
        items: merged.rows.map((row) => adminMessageOf(row, userId, scope, page.shadows, gifOriginOf(app))),
        nextCursor: merged.next === null ? null : nextPageCursor(merged.next, pending, ofConversation),
        stream: pending.read,
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/chats/:conversationId/media/:messageId',
    {
      preHandler: chats,
      exposeHeadRoute: false,
      logLevel: 'warn',
      config: { pgBudget: 2, rateLimit: { max: CHAT_MEDIA_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: "The file of a photo or voice message of one of a person's conversations (read only)", params: mediaParams },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const { conversationId, messageId } = request.params;
      await requireChatPass(app, request, userId);
      const found = await adminUserChatMedia(app.pg, { userId, conversationId, messageId });
      if (!found.matched) throw noSuchConversation();
      // Sent a moment ago and not stored yet: still in the stream.
      const message = found.stored ?? (await pendingMessagesOf(app, request.log, { matchIds: new Set([conversationId]) }, limits())).byMatch.get(conversationId)?.find((m) => m.id === messageId);
      const media = message ? adminMediaOf(message) : null;
      const gone = () => new HttpProblem('not_found', { detail: 'This message has no file to show.' });
      if (!media) throw gone();
      const store = app.media;
      if (!store) throw new HttpProblem('service_unavailable', { detail: 'Files are not available; try again shortly.', headers: { 'retry-after': '30' } });
      let bytes: Uint8Array | null;
      try {
        bytes = await store.storage.getObject(store.privateBucket, chatMediaKey(conversationId, media.mediaId), { maxBytes: CHAT_MEDIA_MAX_BYTES });
      } catch (error) {
        throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
      }
      if (!bytes) throw gone();
      return reply
        .header('content-type', media.mime)
        .header('cache-control', 'no-store')
        .header('content-disposition', 'inline')
        .send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    },
  );

  app.get(
    '/v1/admin/users/:id/chat-requests',
    {
      preHandler: chats,
      exposeHeadRoute: false,
      logLevel: 'warn',
      config: { pgBudget: 2, rateLimit: { max: CHAT_REQUESTS_PER_MINUTE, timeWindow: 60_000 } },
      schema: {
        tags,
        summary: 'Every message request a person sent or received, newest first (read only)',
        params: userParams,
        querystring: adminChatRequestListQuerySchema,
        response: { 200: adminChatRequestListSchema },
      },
    },
    async (request, reply): Promise<AdminChatRequestList> => {
      const userId = readUserParam(app, request.params.id);
      await requireChatPass(app, request, userId);
      const { limit, cursor } = request.query;
      const beforeId = readCursorKey(requestCursor, cursor)?.q ?? null;
      const { found, value } = await adminUserChatRequests(app.pg, userId, { beforeId, limit: limit + 1 });
      if (!found) throw noSuchUser();
      reply.header('cache-control', 'no-store');
      return pageOf(
        value,
        limit,
        (row) => ({
          id: row.id,
          direction: row.direction === 1 ? 'sent' : 'received',
          other: userRefOf(app, row.other),
          status: requestStatus.name(row.status),
          sentAt: wireTime(idTime(row.id)),
          decidedAt: row.decidedAtMs === null ? null : wireTime(row.decidedAtMs),
          body: row.body,
          conversationId: row.matchId,
        }),
        (row) => ({ q: row.id }),
      );
    },
  );
};
