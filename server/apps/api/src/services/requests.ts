import { acceptMessageRequest, declineMessageRequest, requestBox, requestSender, sendMessageRequest, withdrawMessageRequest } from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  idTime,
  requestStatus,
  userChannel,
  realtimeEnvelope,
  wireTime,
  type Conversation,
  type MessageCaution,
  type MessageRequestCreate,
  type MessageRequestsPage,
  type RequestPeer,
  type SentRequest,
} from '@app/shared';
import {
  announceMatch,
  cautionOf,
  chatKeys,
  earlyLinkText,
  holdDirectWrites,
  isoWeek,
  jobId,
  keepSentRequest,
  KIND,
  largestIdAt,
  messageOf,
  moveReceipts,
  noteMessage,
  parseCardSource,
  peerSummaryOf,
  preparePatternText,
  releaseDirectWrites,
  SEND_RECORD_TTL_SECONDS,
  textCautionOf,
  unaskedFlagsOf,
  useCounter,
  utcDay,
  type CardSource,
  type EntitlementBase,
  type PeerRenderContext,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import type { ActiveAccount } from './active.js';
import { cardAge, cardDistance } from './cards.js';
import { ConversationService, type ListedPeer } from './conversations.js';
import { gifOriginOf } from './gif/index.js';
import { planLimit, sessionPlan } from './plans.js';
import { SpamDetectors } from './spam.js';

/**
 * Message requests (`/v1/message-requests`): a first message to someone not
 * matched yet.
 *
 * Sending: the day's free requests (plan `daily_dm`, -1 unlimited), then
 * the week's gift (`weekly_dm_gift`), then the wallet's direct messages,
 * in Valkey counters; never more than 100 a day whatever is paid. One
 * statement (`message_request_send()`) checks and writes, the wallet's use
 * included; a refusal gives the counted quota back. A request sent again
 * with the same client id within 15 minutes gets the same answer. The
 * recipient hears `request` and gets a push, unless they may not see the
 * sender (it then waits unseen, as in the inbox). The event's sender is the
 * inbox's: one read once the send has committed (`requestSender()`), never
 * inside the send's statement; that read checks the visibility again, and a
 * sender hidden from the recipient meanwhile sends no event. A text with a
 * link or a contact adds its target to the sender's early-links count in the
 * step that keeps the retry record (no statement).
 *
 * The body is screened as a message is, without a question: a banned term
 * of the messages scope of severity 3 refuses it, 1 or 2 stores it risky and
 * harsh, a risky pattern risky ({@link unaskedFlagsOf}); the flags are
 * stored with the request and give its `caution` to the recipient (the inbox,
 * the `request` event) and to the first message of an accept.
 *
 * The inbox shows each sender with what their card would show the
 * recipient: the age and the rounded distance by the card's own rules
 * ({@link cardAge}, {@link cardDistance}), and `superliked` for a pending
 * super like; the sent box and the send's answer show plain summaries.
 *
 * A decline is never revealed: the sender's box shows it as pending, then
 * as expired; a new request to the same person is answered as for a
 * pending one until `requests.resend_after_days` passed.
 *
 * Accepting makes the conversation (one statement: the match under the
 * pair's lock, the request, its body as the first message), announces it
 * like a match, and sends both people their own view of it.
 */

export const REQUESTS_DAILY_CAP = 100;
const DAY_MS = 86_400_000;

const cursorSchema = z.object({ i: z.string().regex(/^[1-9][0-9]{0,18}$/) });

function nextUtcMidnight(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

/**
 * A request body's caution for its recipient, from the flags it was screened with (as a text message's). A
 * request stored before its flags were kept (flags 0) is worked out from its body's patterns (no banned term:
 * that would need the matcher's terms at the send).
 */
function requestCautionOf(flags: number, body: string): MessageCaution | undefined {
  if (flags === 0) return textCautionOf(body);
  return cautionOf({ kind: KIND.text, flags, body });
}

/** A request's sender as the recipient sees them: the summary, the card's age and distance, and a pending super like. */
function requestPeerOf(
  ctx: PeerRenderContext,
  senderId: string,
  card: CardSource,
  extras: { distanceM: number | null; superliked: boolean },
): RequestPeer {
  const age = cardAge(card);
  const distance = cardDistance(card, extras.distanceM === null ? null : extras.distanceM / 1_000);
  return {
    ...peerSummaryOf(ctx, senderId, card),
    ...(age !== undefined ? { age } : {}),
    ...(distance ? { distance } : {}),
    ...(extras.superliked ? { superliked: true as const } : {}),
  };
}

export class RequestService {
  constructor(
    private readonly app: FastifyInstance,
    private readonly request: FastifyRequest,
  ) {}

  private get log() {
    return this.request.log;
  }

  private render() {
    return { publicIds: this.app.publicIds, media: this.app.media };
  }

  async send(account: ActiveAccount, body: MessageRequestCreate): Promise<{ request: SentRequest; replayed: boolean }> {
    const { app } = this;
    const cfg = app.cfg.get();
    const userId = account.session.userId;
    const targetId = app.publicIds.user.decodeId(body.to);
    if (targetId === null || targetId === userId) throw new HttpProblem('not_found');
    const onceKey = chatKeys(app.keys).requestOnce(userId, body.clientId);
    const prior = await app.redis.get(onceKey);
    if (prior) {
      const request = JSON.parse(prior) as SentRequest;
      // A client id is one request for its whole life: reused for someone else, it is refused.
      if (request.to.id !== body.to) throw new HttpProblem('conflict', { detail: 'This clientId belongs to a request to someone else; use a new one.' });
      return { request, replayed: true };
    }
    if (body.body.length > cfg.app['chat.max_body_chars'] && [...body.body].length > cfg.app['chat.max_body_chars']) {
      throw new HttpProblem('field_invalid', { detail: `At most ${cfg.app['chat.max_body_chars']} characters.` });
    }
    const severity = cfg.bannedTerms.severity(body.body, 'messages', this.request.locale);
    if (severity >= 3) throw new HttpProblem('message_refused');
    const patterns = preparePatternText(body.body);
    const flags = unaskedFlagsOf(severity, patterns);

    const now = Date.now();
    const day = utcDay(now);
    const keys = {
      cap: app.keys.quota('dmcap', userId, day),
      daily: app.keys.quota('dm', userId, day),
      gift: app.keys.quota('dmg', userId, isoWeek(now)),
    };
    // The hard cap counts every request that goes through, paid or not.
    const cap = await useCounter(app.redis, keys.cap, REQUESTS_DAILY_CAP, 2 * 86_400);
    if (!cap.allowed) {
      const retry = Math.ceil((nextUtcMidnight(now) - now) / 1_000);
      throw new HttpProblem('rate_limited', { retryAfterSeconds: retry, headers: { 'retry-after': String(retry) } });
    }
    const counted: string[] = [keys.cap];
    let pay = false;
    let base: EntitlementBase | null = null;
    if (!account.test) {
      const plan = await sessionPlan({ cache: app.cache, keys: app.keys, db: app.pg, log: this.log }, this.request, cfg, userId, account.session.storeCode);
      base = plan.base;
      const daily = await useCounter(app.redis, keys.daily, planLimit(plan.plan, 'daily_dm'), 2 * 86_400);
      if (daily.allowed) counted.push(keys.daily);
      else {
        const gift = await useCounter(app.redis, keys.gift, planLimit(plan.plan, 'weekly_dm_gift'), 8 * 86_400);
        if (gift.allowed) counted.push(keys.gift);
        else pay = true;
      }
    }
    const giveBack = async () => {
      await Promise.all(counted.map((key) => useCounter(app.redis, key, -1, 1, -1).catch(() => undefined)));
    };

    const requestId = nextId(app);
    const ledgerId = nextId(app);
    let outcome;
    try {
      outcome = await sendMessageRequest(app.pg, {
        requestId,
        fromId: userId,
        toId: targetId,
        body: body.body,
        resendAfterDays: cfg.app['requests.resend_after_days'],
        pay,
        ledgerId,
        store: account.session.storeCode ?? 0,
        crossStore: cfg.app['billing.cross_store_entitlements'],
        flags,
      });
    } catch (error) {
      await giveBack();
      throw error;
    }
    if (outcome.outcome !== 'sent') {
      await giveBack();
      if (outcome.outcome === 'already_matched') throw new HttpProblem('already_matched');
      if (outcome.outcome === 'already_requested') throw new HttpProblem('already_requested');
      if (outcome.outcome === 'no_balance') {
        throw new HttpProblem('quota_exceeded', { extensions: { feature: 'dm', resetsAt: wireTime(nextUtcMidnight(now)), canBuy: true } });
      }
      throw new HttpProblem('not_found');
    }
    if (outcome.paid) await app.store.entitlements.walletMoved(this.request, userId, base, 'dm', -1);
    const toCard = parseCardSource(outcome.toCard);
    if (!toCard) throw new HttpProblem('not_found');
    const sent: SentRequest = {
      id: requestId,
      to: peerSummaryOf(this.render(), targetId, toCard),
      body: body.body,
      status: 'pending',
      at: wireTime(idTime(requestId)),
    };
    // The record and, for a text with a link or a contact (never a test account's), the target joining the
    // sender's early-links count: one step. A failure is logged; the request is sent.
    const early = !account.test && earlyLinkText(patterns);
    const earlyCount = await keepSentRequest(app.redis, app.keys, { key: onceKey, value: JSON.stringify(sent), ttlSeconds: SEND_RECORD_TTL_SECONDS }, early ? { userId, targetId } : undefined).catch(
      (error: unknown) => {
        this.log.warn({ err: error }, 'request: record or early-links count not kept');
        return 0;
      },
    );
    if (outcome.told) await this.tell(userId, targetId, sent, flags, cfg.app['likes.window_days']);
    // Early links are looked at only when this request took the count to a new target at or past the threshold.
    if (earlyCount > 0) await new SpamDetectors(app, this.request).earlyLinks(userId, earlyCount, body.body);
    return { request: sent, replayed: false };
  }

  /**
   * The recipient hears `request` (the sender as the inbox shows them: one
   * statement) and gets a push. The read checks the visibility again (a block,
   * ban or deletion may have landed since the send committed): a sender the
   * recipient may no longer see sends no event at all, as their inbox no
   * longer lists the request.
   */
  private async tell(userId: string, targetId: string, sent: SentRequest, flags: number, likesWindowDays: number): Promise<void> {
    const { app } = this;
    if (app.realtime) {
      try {
        budget(this.request, 1);
        const sender = await requestSender(app.pg, userId, targetId, likesWindowDays);
        const card = sender.visible ? parseCardSource(sender.card) : null;
        if (card) {
          const caution = requestCautionOf(flags, sent.body);
          await app.realtime.publish(
            userChannel(app.publicIds.user.encode(targetId)),
            realtimeEnvelope('request', sent.id, Date.now(), {
              request: { id: sent.id, from: requestPeerOf(this.render(), userId, card, sender), body: sent.body, ...(caution ? { caution } : {}), at: sent.at },
            }),
          );
        }
      } catch (error) {
        this.log.warn({ err: error }, 'request: not published');
      }
    }
    await app.jobs
      .add('push', 'send', jobId('send', 'request', sent.id), { type: 'request', userId: targetId, requestId: sent.id }, { attempts: 3, backoffMs: 5_000 })
      .catch((error: unknown) => this.log.warn({ err: error }, 'request: push not queued'));
  }

  async box(userId: string, box: 'inbox' | 'sent', limit: number, cursor: string | undefined): Promise<MessageRequestsPage> {
    const { app } = this;
    let before: string | null = null;
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursorSchema, cursor);
      if (!decoded) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      before = decoded.i;
    }
    const rows = await requestBox(app.pg, userId, box, limit, before, app.cfg.get().app['likes.window_days']);
    // Paged on the rows scanned: a hidden sender (a block, a shadowban) shortens the page, never ends the box.
    const page = rows.slice(0, limit);
    const items: MessageRequestsPage['items'] = [];
    for (const row of page) {
      const card = row.visible ? parseCardSource(row.peerCard) : null;
      if (!card) continue;
      const caution = box === 'inbox' ? requestCautionOf(row.flags, row.body) : undefined;
      items.push({
        id: row.id,
        peer: box === 'inbox' ? requestPeerOf(this.render(), row.peerId, card, row) : peerSummaryOf(this.render(), row.peerId, card),
        body: row.body,
        status: requestStatus.name(row.status),
        ...(caution ? { caution } : {}),
        at: wireTime(idTime(row.id)),
      });
    }
    const last = page.at(-1);
    return { items, nextCursor: rows.length > limit && last ? encodeCursor({ i: last.id }) : null };
  }

  async accept(account: ActiveAccount, requestId: string): Promise<Conversation> {
    const { app } = this;
    const userId = account.session.userId;
    const matchId = nextId(app);
    const messageId = nextId(app);
    // The first message is written directly, not through the stream: no sync cursor passes it before it is durable.
    await holdDirectWrites(app.redis, app.keys, [messageId]).catch((error: unknown) => this.log.warn({ err: error }, 'request accept: first message not held'));
    let outcome;
    try {
      outcome = await acceptMessageRequest(app.pg, requestId, userId, matchId, messageId);
    } finally {
      await releaseDirectWrites(app.redis, app.keys, [messageId]).catch((error: unknown) => this.log.warn({ err: error }, 'request accept: hold not released (it runs out)'));
    }
    if (outcome.outcome !== 'accepted') throw new HttpProblem('not_found');
    const m = outcome.match;
    const state = { id: m.id, lo: m.lo, hi: m.hi, state: m.state, flags: m.flags, source: m.source, createdMs: idTime(m.id).getTime() };
    const fromId = outcome.fromId;
    // No first message to show: an accept repeated after it worked, whose message is not stored.
    const first = outcome.messageId ? { id: outcome.messageId, matchId: m.id, senderId: fromId, refId: null, kind: KIND.text, flags: outcome.flags, body: outcome.body } : null;
    let announced = true;
    try {
      announced = await announceMatch(app.redis, app.keys, state);
      if (announced && first) {
        await noteMessage(app.redis, app.keys, { message: first, lo: m.lo, hi: m.hi, unreadFor: null });
        // The person who accepted has read it.
        await moveReceipts(app.redis, app.keys, {
          matchId: m.id,
          readerId: userId,
          side: m.lo === userId ? 'lo' : 'hi',
          readUpTo: first.id,
          maxId: largestIdAt(Date.now() + 5_000),
        });
      }
    } catch (error) {
      this.log.warn({ err: error }, 'request accept: lists not updated; they correct themselves on the next read');
    }
    if (!announced) throw new HttpProblem('not_found');

    const cards = { [m.lo]: parseCardSource(outcome.loCard), [m.hi]: parseCardSource(outcome.hiCard) };
    const lists = new ConversationService(app, this.request);
    const viewOf = async (viewer: string): Promise<Conversation | null> => {
      const peerId = viewer === m.lo ? m.hi : m.lo;
      const card = cards[peerId];
      if (!card) return null;
      await lists.storePeer(peerId, card);
      const peer: ListedPeer = { summary: peerSummaryOf(this.render(), peerId, card), showOnline: card.so === true };
      const tails = await lists.tails(viewer, [m.id]);
      return lists.render(state, viewer, peer, tails.get(m.id), { readReceipts: false, online: false, activeRecently: false });
    };
    const mine = await viewOf(userId);
    if (!mine) throw new HttpProblem('not_found');
    const theirs = await viewOf(fromId);
    if (app.realtime) {
      try {
        // Each event its own id (the idempotency and dedupe key): an accept into a conversation that exists already must
        // not reuse the id its match or a first accept was published under.
        await app.realtime.publish(userChannel(app.publicIds.user.encode(userId)), realtimeEnvelope('conversation', nextId(app), Date.now(), { conversation: mine, reason: 'accepted' }));
        if (theirs) {
          await app.realtime.publish(userChannel(app.publicIds.user.encode(fromId)), realtimeEnvelope('conversation', nextId(app), Date.now(), { conversation: theirs, reason: 'accepted' }));
        }
        if (first) {
          await app.realtime.broadcast(
            [userId, fromId].map((uid) => userChannel(app.publicIds.user.encode(uid))),
            realtimeEnvelope('message', first.id, idTime(first.id), messageOf({ publicIds: app.publicIds, gifOrigin: gifOriginOf(app) }, first)),
          );
        }
      } catch (error) {
        this.log.warn({ err: error }, 'request accept: not published');
      }
    }
    // The requester hears of the new conversation like of a match.
    const name = cards[userId]?.name.trim().split(/\s+/)[0];
    await app.jobs
      .add('push', 'send', jobId('send', 'match', m.id, fromId), { type: 'match', userId: fromId, conversationId: m.id, ...(name ? { peerName: name } : {}) }, { attempts: 3, backoffMs: 5_000 })
      .catch((error: unknown) => this.log.warn({ err: error }, 'request accept: push not queued'));
    return mine;
  }

  async decline(userId: string, requestId: string): Promise<void> {
    await declineMessageRequest(this.app.pg, requestId, userId);
  }

  async withdraw(userId: string, requestId: string): Promise<void> {
    await withdrawMessageRequest(this.app.pg, requestId, userId);
  }
}
