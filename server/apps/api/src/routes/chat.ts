import {
  chatMediaLinkSchema,
  chatMediaParamsSchema,
  chatMediaTicketSchema,
  chatMediaUploadSchema,
  conversationParamsSchema,
  conversationPatchSchema,
  conversationSchema,
  messagesPageSchema,
  peerPresenceSchema,
  messagesQuerySchema,
  receiptsSchema,
  sendMessageSchema,
  sentMessageSchema,
} from '@app/shared';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HttpProblem } from '../lib/problem.js';
import { ChatService } from '../services/chat.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * A conversation's messages and settings (a snoozed account keeps its
 * conversations):
 *
 * - `GET /v1/conversations/:id/messages?before=|after=`: a page, oldest
 *   first, with `syncCursor` (below it everything is durable) and the
 *   write-behind lag in `X-Write-Lag-Ms`; one statement (a cold plan one
 *   more). 410 for an ended conversation, 404 for anything else that is not
 *   the person's to read.
 * - `POST /v1/conversations/:id/messages`: no statement (a cold
 *   conversation state one, an unsend of an older message one); 201, or
 *   200 with the same message for a retry with the same client id. 60 a
 *   minute per person, 20 in 10 s per conversation. A GIF on a plan that
 *   turns GIFs off: 403 `chat_media_not_allowed` (a cold plan one more
 *   statement); a photo or voice message naming its upload is not held to
 *   the plan again.
 * - `POST …/receipts`: read and delivered pointers, no statement; one of
 *   each per conversation per 2 s.
 * - `POST …/typing`: no statement; one per 3 s.
 * - `PATCH /v1/conversations/:id`: call consent and mute, one statement.
 * - `POST /v1/conversations/:id/media`: a presigned PUT for a voice
 *   message's recording or a photo, no statement; 30 a minute per person.
 *   403 `chat_media_not_allowed` (`kind` `voice` or `photo`) on a plan that
 *   turns that kind off, before anything is written (a cold plan one
 *   statement).
 * - `GET /v1/conversations/:id/media/:mediaId`: a 10-minute link to one of
 *   the conversation's recordings, no statement; 120 a minute per person.
 *   Never a view-once photo (404).
 * - `POST /v1/conversations/:id/media/:mediaId/open`: a view-once photo,
 *   for its recipient only: a link valid until 60 s after the first
 *   opening, then 410; no statement; 60 a minute per person.
 */

export const WRITE_LAG_HEADER = 'x-write-lag-ms';
const RECORDINGS_PER_MINUTE = 30;
const LINKS_PER_MINUTE = 120;
const OPENS_PER_MINUTE = 60;

/** Sends per person and conversation in one window; the cap is the panel's (limits.rates). */
const PER_CONVERSATION = { windowMs: 10_000 };

/** The panel's per-person limits, the shipped ones until the configuration is loaded. */
function rates(app: FastifyInstance): { messages_per_minute: number; messages_per_conversation: number } {
  return app.cfg.peek()?.app['limits.rates'] ?? { messages_per_minute: 60, messages_per_conversation: 20 };
}

export const chatRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);

  /** Messages per 10 s per person and conversation (20 shipped), counted in Valkey. */
  async function conversationLimit(userId: string, matchId: string): Promise<void> {
    const slot = Math.floor(Date.now() / PER_CONVERSATION.windowMs);
    const key = app.keys.raw('rl', 'msg', userId, matchId, slot);
    let used: number;
    try {
      const replies = await app.redis.multi().incr(key).pexpire(key, PER_CONVERSATION.windowMs * 2).exec();
      used = Number(replies?.[0]?.[1] ?? 0);
    } catch {
      // Valkey is what the send itself needs; its own failure answers then.
      return;
    }
    if (used > rates(app).messages_per_conversation) {
      const retry = Math.max(1, Math.ceil(((slot + 1) * PER_CONVERSATION.windowMs - Date.now()) / 1_000));
      throw new HttpProblem('rate_limited', { retryAfterSeconds: retry, headers: { 'retry-after': String(retry) } });
    }
  }

  app.get(
    '/v1/conversations/:id/messages',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: {
        tags: ['conversations'],
        summary: 'A page of a conversation',
        params: conversationParamsSchema,
        querystring: messagesQuerySchema,
        response: { 200: messagesPageSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const { page, lagMs } = await new ChatService(app, request).history(session, request.params.id, request.query);
      if (lagMs !== null) reply.header(WRITE_LAG_HEADER, String(lagMs));
      reply.header('cache-control', 'private, no-store');
      return page;
    },
  );

  app.post(
    '/v1/conversations/:id/messages',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0, rateLimit: { max: () => rates(app).messages_per_minute, timeWindow: 60_000 } },
      schema: {
        tags: ['conversations'],
        summary: 'Send a message',
        params: conversationParamsSchema,
        body: sendMessageSchema,
        response: { 200: sentMessageSchema, 201: sentMessageSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await conversationLimit(session.userId, request.params.id);
      const sent = await new ChatService(app, request).send(session, request.params.id, request.body);
      return reply.code(sent.replayed ? 200 : 201).send({ message: sent.message });
    },
  );

  app.post(
    '/v1/conversations/:id/receipts',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: {
        tags: ['conversations'],
        summary: 'Read and delivered pointers',
        params: conversationParamsSchema,
        body: receiptsSchema,
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await new ChatService(app, request).receipts(session, request.params.id, request.body.readUpTo, request.body.deliveredUpTo);
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/conversations/:id/typing',
    {
      preHandler: fullOnly,
      config: { pgBudget: 0 },
      schema: { tags: ['conversations'], summary: 'Typing', params: conversationParamsSchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      await new ChatService(app, request).typing(session, request.params.id);
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/conversations/:id/media',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: RECORDINGS_PER_MINUTE,
          timeWindow: 60_000,
          keyGenerator: (request) => `chat-media:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['conversations'],
        summary: 'A presigned upload for a voice or photo message',
        params: conversationParamsSchema,
        body: chatMediaUploadSchema,
        response: { 201: chatMediaTicketSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const ticket = await new ChatService(app, request).uploadRecording(session, request.params.id, request.body);
      return reply.code(201).send(ticket);
    },
  );

  app.get(
    '/v1/conversations/:id/media/:mediaId',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: LINKS_PER_MINUTE,
          timeWindow: 60_000,
          keyGenerator: (request) => `chat-media-link:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['conversations'],
        summary: 'A short-lived link to a recording or photo',
        params: chatMediaParamsSchema,
        response: { 200: chatMediaLinkSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const link = await new ChatService(app, request).recordingLink(session, request.params.id, request.params.mediaId);
      reply.header('cache-control', 'private, no-store');
      return link;
    },
  );

  app.post(
    '/v1/conversations/:id/media/:mediaId/open',
    {
      preHandler: fullOnly,
      config: {
        pgBudget: 0,
        rateLimit: {
          max: OPENS_PER_MINUTE,
          timeWindow: 60_000,
          keyGenerator: (request) => `chat-media-open:${request.principal?.subject ?? request.clientIp ?? request.ip}`,
        },
      },
      schema: {
        tags: ['conversations'],
        summary: 'Open a view-once photo (its recipient, once)',
        params: chatMediaParamsSchema,
        response: { 200: chatMediaLinkSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const link = await new ChatService(app, request).openViewOnce(session, request.params.id, request.params.mediaId);
      reply.header('cache-control', 'private, no-store');
      return link;
    },
  );

  app.get(
    '/v1/conversations/:id/presence',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: {
        tags: ['conversations'],
        summary: 'Whether the other person is online, or when they were last here',
        params: conversationParamsSchema,
        response: { 200: peerPresenceSchema },
      },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const presence = await new ChatService(app, request).presence(session, request.params.id);
      reply.header('cache-control', 'private, no-store');
      return presence;
    },
  );

  app.patch(
    '/v1/conversations/:id',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: {
        tags: ['conversations'],
        summary: 'Call consent and mute',
        params: conversationParamsSchema,
        body: conversationPatchSchema,
        response: { 200: conversationSchema },
      },
    },
    async (request) => {
      const session = sessionOf(app, request);
      return new ChatService(app, request).update(session, request.params.id, request.body);
    },
  );
};
