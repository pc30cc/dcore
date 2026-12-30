import { matchesByIds } from '@app/db';
import { idTime, wireTime, type NewsItem } from '@app/shared';
import {
  cacheMatchState,
  chatKeys,
  countEvents,
  giveNews,
  isRingOn,
  messageAfterUnsent,
  readCall,
  readOpenChatState,
  sidesVisible,
  takeNews,
  type ChatState,
  type WaitingNews,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * What waits for a phone that asks for its news itself (`news:<device id>`,
 * filled by the worker as it pushes): what of it is still of use, handed out
 * oldest first. A push goes to a phone at once and is looked at again only
 * here, as long as a phone took to ask:
 *
 * - a ring only while that call still rings;
 * - a message only while its conversation is open to the person, and they
 *   have not read past it on another phone; one its sender took back only
 *   while a later one waits unread, and then it is about that one;
 * - what else is about a conversation only while that is open;
 * - everything else as it is.
 *
 * What is of no use is dropped, without a word to the phone; a message that
 * went that way before anybody heard of it gives its `push:m:` window back,
 * so the next one is pushed. Valkey only: a conversation whose state is not
 * in its cache is read from PostgreSQL (all of them in one statement), and
 * while that does not answer the news about it waits for the next time.
 * Asking is not reading: no receipt, no unread count and no sign of use
 * moves here.
 */

/** The types about a conversation: once that is over, there is nothing to open. */
const OF_CONVERSATION: ReadonlySet<string> = new Set(['message', 'match', 'nudge', 'call_missed']);

/** `unsent`: of no use, as its sender took it back; `later`: it could not be told. */
type Use = 'yes' | 'no' | 'unsent' | 'later';

function newer(a: string, b: string): boolean {
  return a.length !== b.length ? a.length > b.length : a > b;
}

export async function newsFor(app: FastifyInstance, request: FastifyRequest, userId: string, deviceId: string, after: string | undefined): Promise<NewsItem[]> {
  const { redis, keys } = app;
  const { way, items: waiting } = await takeNews(redis, keys, deviceId, after, Date.now());
  if (waiting.length === 0) return [];
  const uses = await usesOf(app, request, userId, waiting);
  const of = (...some: Use[]) => waiting.filter((_, i) => some.includes(uses[i]!));
  const given = await giveNews(redis, keys, deviceId, of('yes'), of('no', 'unsent'));
  const unheard = of('unsent').filter((item) => !item.given);
  if (unheard.length > 0) {
    await redis
      .del(...unheard.map((item) => chatKeys(keys).messagePush(item.data['conversationId']!, userId)))
      .catch((error: unknown) => request.log.warn({ err: error }, 'news: collapse window not given back'));
  }
  const told = waiting.filter((item) => given.has(item.number));
  const first = told.filter((item) => given.get(item.number)!.first).length;
  if (first > 0 && way !== 'none') {
    countEvents(redis, keys, { [`news_${way}` as const]: first }).catch((error: unknown) => request.log.debug({ err: error }, 'news not counted'));
  }
  return told.map((item) => ({ id: item.id, sentAt: wireTime(item.sentMs), expiresAt: wireTime(item.expiresMs), data: item.data }));
}

async function usesOf(app: FastifyInstance, request: FastifyRequest, userId: string, waiting: readonly WaitingNews[]): Promise<Use[]> {
  const about = waiting.filter((item) => OF_CONVERSATION.has(item.data['type']!));
  const conversations = [...new Set(about.map((item) => item.data['conversationId']!))];
  const messages = waiting.filter((item) => item.data['type'] === 'message').map((item) => item.data['messageId']!);
  const [open, unsent] = await Promise.all([openConversations(app, request, userId, conversations), unsentOf(app, messages)]);
  return Promise.all(
    waiting.map(async (item): Promise<Use> => {
      const { type, conversationId, messageId, callId } = item.data;
      if (type === 'call_incoming') {
        const call = await readCall(app.redis, app.keys, callId!);
        return call !== null && isRingOn(call, Date.now()) ? 'yes' : 'no';
      }
      if (!OF_CONVERSATION.has(type!)) return 'yes';
      const conversation = open.get(conversationId!);
      if (conversation === 'unknown') return 'later';
      if (!conversation) return 'no';
      if (type !== 'message') return 'yes';
      if (unsent.has(messageId!)) {
        const next = await messageAfterUnsent(app.redis, app.keys, { conversationId: conversationId!, messageId: messageId!, ...conversation });
        if (next === null) return 'unsent';
        item.data = { ...item.data, messageId: next, ...(item.plainBody === undefined ? {} : { body: item.plainBody }) };
        return 'yes';
      }
      return conversation.readUpTo !== null && !newer(messageId!, conversation.readUpTo) ? 'no' : 'yes';
    }),
  );
}

/** A conversation that is open to the person: their side of it, and how far they read. */
interface OpenConversation {
  side: 'lo' | 'hi';
  readUpTo: string | null;
}

/** The conversations of `ids` that are open to the person; `unknown` when it could not be read. */
async function openConversations(app: FastifyInstance, request: FastifyRequest, userId: string, ids: readonly string[]): Promise<Map<string, OpenConversation | 'unknown'>> {
  const { redis, keys } = app;
  const out = new Map<string, OpenConversation | 'unknown'>();
  if (ids.length === 0) return out;
  const [states, read] = await Promise.all([
    Promise.all(ids.map((id) => readOpenChatState(redis, keys, id))),
    Promise.all(ids.map((id) => redis.hmget(chatKeys(keys).readPointers(id), 'lo', 'hi'))),
  ]);
  const known = new Map<string, ChatState>();
  states.forEach(({ state }, i) => {
    if (state) known.set(ids[i]!, state);
  });
  const missing = ids.filter((id, i) => !states[i]!.ended && !known.has(id));
  if (missing.length > 0) {
    try {
      for (const row of await matchesByIds(app.pg, missing)) {
        const state: ChatState = { ...row, createdMs: idTime(row.id).getTime(), vis: null };
        const kept = await cacheMatchState(redis, keys, state);
        // The conversation ended after the read.
        if (kept !== 'ended') known.set(row.id, state);
      }
    } catch (error) {
      request.log.warn({ err: error }, 'news: conversations not read');
      for (const id of missing) if (!known.has(id)) out.set(id, 'unknown');
    }
  }
  ids.forEach((id, i) => {
    const state = known.get(id);
    if (state?.state !== 1) return;
    const side = state.lo === userId ? 'lo' : 'hi';
    if (sidesVisible(state, side).peer) out.set(id, { side, readUpTo: read[i]![side === 'lo' ? 0 : 1] ?? null });
  });
  return out;
}

/** Those of `ids` whose sender took them back. */
async function unsentOf(app: FastifyInstance, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const marks = await app.redis.mget(ids.map((id) => app.keys.newsUnsent(id)));
  return new Set(ids.filter((_, i) => marks[i] !== null));
}
