import { chatEligibility, historyPage, isTransientDatabaseError, messageSender, setConversationFlags } from '@app/db';
import {
  chatMediaFlags,
  GIF_ID_PATTERN,
  idFloor,
  idTime,
  isStorableText,
  VIEW_ONCE_LINK_SECONDS,
  messageKind,
  realtimeEnvelope,
  userChannel,
  type Conversation,
  type PeerPresenceView,
  wireTime,
  type ChatMediaKind,
  type ChatMediaLink,
  type ChatMediaTicket,
  type ChatMediaUpload,
  type Message,
  type MessagesPage,
  type MessagesQuery,
  type SendMessage,
} from '@app/shared';
import {
  audioContainerMatches,
  bumpVersion,
  confirmablePatterns,
  confirmCategoryOf,
  CONFIRMED_PATTERN_TTL_SECONDS,
  copiedTextCounts,
  earlyConversation,
  earlyLinkText,
  hashDomains,
  normaliseCopiedText,
  cachedPlanIds,
  cacheChatState,
  chatJobIds,
  chatKeys,
  chatMediaJobIds,
  chatMediaKey,
  chatMediaKeys,
  CHAT_IMAGE_MAX_BYTES,
  encodeGifBody,
  encodeImageBody,
  encodeVoiceBody,
  FLAG,
  GIF_META_TTL_SECONDS,
  imageFormatOf,
  isVoiceIntent,
  jobId,
  KIND,
  largestIdAt,
  listEffectOf,
  MEDIA_INTENT_TTL_SECONDS,
  MEDIA_LINK_TTL_SECONDS,
  MEDIA_ORPHAN_DELAY_MS,
  MEDIA_SEND_WINDOW_MS,
  MEDIA_SNIFF_BYTES,
  MEDIA_UPLOAD_TTL_SECONDS,
  messageOf,
  messagePushDue,
  moveReceipts,
  noteSeen,
  noteUnsent,
  nudgeDueAt,
  parseCardSource,
  parseGifMeta,
  parseMediaIntent,
  parseMessageEntry,
  parseViewOnceRecord,
  peerSummaryOf,
  randomToken,
  readMessageDurability,
  readOpenChatState,
  readViewOnceMarks,
  receiptAllowed,
  preparePatternText,
  riskyCategoriesOf,
  sendMessage,
  sidesVisible,
  typingAllowed,
  VIEW_ONCE_EXPIRED_MARK,
  VIEW_ONCE_MARK_TTL_SECONDS,
  VIEW_ONCE_RECORD_TTL_SECONDS,
  viewOnceDueMember,
  viewOnceJobIds,
  viewOnceJobNames,
  viewOnceKeys,
  viewOnceOpenedAt,
  writeChangedMatchState,
  type ChatState,
  type ImageIntent,
  type ImageSummary,
  type MediaIntent,
  type MessageRenderContext,
  type PatternText,
  type RiskyCategory,
  type VoiceIntent,
  type SendRecord,
  type StoredMessage,
  type ViewOnceOpenedJob,
  type ViewOnceRecord,
  type VoiceSummary,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import type { AccountView } from './account.js';
import { harshTextOf } from './bannedTerms.js';
import type { ConfigSnapshot } from './cfg.js';
import { ChatImageError, ChatImagePreparer, type PreparedChatImage } from './chatImages.js';
import { ConversationService, laterId } from './conversations.js';
import { shownGifOriginOf } from './gif/index.js';
import { bestPlan, planFeature, planSwitchOn, sessionPlan } from './plans.js';
import type { AppSession } from './session.js';
import { SpamDetectors } from './spam.js';

/**
 * A conversation's messages: send, history, receipts, typing and the
 * conversation's own settings.
 *
 * Sending costs PostgreSQL nothing (docs: chat send, step by step): the
 * conversation's eligibility comes from its cached state (`mt:<m>`, with
 * each side's visibility; a miss costs one primary-key read, kept an hour),
 * banned terms are checked in memory, and one Valkey script does the rest
 * atomically: the client id's record (a retry within 15 minutes gets the
 * same message), the append to `wb:msg` with the pre-minted id, and the list
 * state (newest message, order, the recipient's unread count, versions).
 * Then, when a replica is configured, `WAIT` until the entry is on it; then
 * the message is published to both people's channels (the event id is the
 * message id) and, for news the recipient is not looking at, one push per
 * conversation and recipient per 10 minutes is queued. The worker writes the
 * stream to PostgreSQL in batches.
 *
 * A sender the other person may not see (a shadowban) is answered as usual
 * and sees their message; the other person is never told and never counts
 * it. A conversation whose other person the sender may not see is not
 * found, as in the lists.
 */

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

/** The write-behind margin of the flush watermark (ids minted a moment before their append). */
const WATERMARK_MARGIN_MS = 5_000;
/** The unsend check looks this far around the target's time in the stream. */
const STREAM_SEARCH_MS = 10_000;
const STREAM_SEARCH_COUNT = 5_000;
const CONFIRM_TTL_SECONDS = 600;

/** A question asked before a send (`cnf:`): its token, conversation and category. */
interface Question {
  t: string;
  m: string;
  c: string;
}

/** The stored question, or null when there is none or it cannot be read. */
function questionOf(raw: string | null): Question | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<Question> | null;
    if (typeof value?.t === 'string' && typeof value.m === 'string' && typeof value.c === 'string') return { t: value.t, m: value.m, c: value.c };
  } catch {
    // Not a question written by this version: asked again.
  }
  return null;
}

function unavailable(cause: unknown): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: 'Send the request again in a moment.', headers: { 'retry-after': '2' }, cause });
}

function codePoints(text: string): number {
  return [...text].length;
}

/** The upload a media send names is not there: the app uploads the file again. */
function uploadMissing(message: string): HttpProblem {
  return new HttpProblem('upload_missing', { detail: message, errors: [{ in: 'body', pointer: '/mediaId', code: 'upload_missing', message }] });
}

/** A send naming an upload of the other kind (a photo's for a voice message, or the other way round). */
function wrongMediaKind(message: string): HttpProblem {
  return new HttpProblem('field_invalid', { detail: message, errors: [{ in: 'body', pointer: '/mediaId', code: 'field_invalid', message }] });
}

function voiceSummaryOf(intent: VoiceIntent): VoiceSummary {
  return { mime: intent.mt, durationMs: intent.ms };
}

/**
 * The end of the link a view-once photo's `vo:` mark allows: null when it
 * was never opened; 410 `view_once_opened` once the 60 s after the opening
 * are over, `view_once_expired` for the sweep's mark.
 */
function openedUntil(mark: string | null | undefined, now: number): number | null {
  if (mark === null || mark === undefined) return null;
  const openedAt = mark === VIEW_ONCE_EXPIRED_MARK ? null : viewOnceOpenedAt(mark);
  if (openedAt === null) throw new HttpProblem('view_once_expired');
  const until = openedAt + VIEW_ONCE_LINK_SECONDS * 1_000;
  if (now >= until) throw new HttpProblem('view_once_opened');
  return until;
}

/**
 * Sending a photo, a voice message or a GIF, held to the session's plan
 * (`chat_photos`, `chat_voice`, `chat_gifs`; on unless a plan turns it
 * off): 403 `chat_media_not_allowed` naming the kind. No read while every
 * plan allows it ({@link planSwitchOn}). Checked where the media is made
 * (the upload ticket, a GIF's search and send), after the membership
 * checks; a send naming an upload made while allowed is not checked again.
 */
export async function requireChatMedia(app: FastifyInstance, request: FastifyRequest, cfg: ConfigSnapshot, session: AppSession, kind: ChatMediaKind): Promise<void> {
  const lookup = { cache: app.cache, keys: app.keys, db: app.pg, log: request.log };
  if (await planSwitchOn(lookup, request, cfg, session.userId, session.storeCode, chatMediaFlags[kind])) return;
  throw new HttpProblem('chat_media_not_allowed', { detail: 'Sending this is not part of your plan.', extensions: { kind, reason: 'plan' } });
}

/** The photo preparer of this process (a few photos at a time). */
const chatImages = new ChatImagePreparer();

export interface SentResult {
  message: Message;
  replayed: boolean;
}

export class ChatService {
  private readonly c;

  constructor(
    private readonly app: FastifyInstance,
    private readonly request: FastifyRequest,
  ) {
    this.c = chatKeys(app.keys);
  }

  private get log() {
    return this.request.log;
  }

  private publicUid(userId: string): string {
    return this.app.publicIds.user.encode(userId);
  }

  /**
   * What a message is drawn with: public ids, the media host of GIF files,
   * how view-once photos read (`vo:` marks) and the banned terms a like
   * note's caution is read with ({@link harshTextOf}).
   */
  private renderCtx(marks?: ReadonlyMap<string, string>): MessageRenderContext {
    const cfg = this.app.cfg.peek();
    return {
      publicIds: this.app.publicIds,
      gifOrigin: shownGifOriginOf(this.app),
      viewOnce: { marks, days: cfg?.app['chat.view_once_days'] },
      harsh: harshTextOf(cfg?.bannedTerms, this.request.locale),
    };
  }

  // ─── Eligibility ────────────────────────────────────────────────────────

  /**
   * The conversation's cached state with each side's visibility; read
   * from PostgreSQL (one statement) when it is not cached or its
   * visibility is not known. Null for a conversation that ended: its
   * tombstone (`mte:`, read with the state) wins over any copy of the state,
   * and a state read from PostgreSQL just before the end is not cached
   * (the guarded write refuses it) and not used.
   */
  async state(matchId: string, refresh = false): Promise<ChatState | null> {
    const { app } = this;
    if (!refresh) {
      const cached = await readOpenChatState(app.redis, app.keys, matchId).catch((error: unknown) => {
        throw unavailable(error);
      });
      if (cached.ended) return null;
      if (cached.state && cached.state.vis !== null) return cached.state;
    }
    budget(this.request, 1);
    const row = await chatEligibility(app.pg, matchId);
    if (!row) return null;
    const state: ChatState = { ...row, createdMs: idTime(row.id).getTime(), vis: row.vis };
    if (row.state === 1) {
      const kept = await cacheChatState(app.redis, app.keys, state).catch((error: unknown) => {
        this.log.warn({ err: error }, 'chat: state not cached');
        return 'cached' as const;
      });
      if (kept === 'ended') return null;
    }
    return state;
  }

  /** The conversation if the person is in it, it is active and they may see the other person; else 404. */
  private async member(userId: string, matchId: string): Promise<{ state: ChatState; side: 'lo' | 'hi'; peerId: string; seenByPeer: boolean }> {
    const state = await this.state(matchId);
    if (state?.state !== 1 || (state.lo !== userId && state.hi !== userId)) throw new HttpProblem('not_found');
    const side = state.lo === userId ? 'lo' : 'hi';
    const sides = sidesVisible(state, side);
    if (!sides.peer) throw new HttpProblem('not_found');
    return { state, side, peerId: side === 'lo' ? state.hi : state.lo, seenByPeer: sides.mine };
  }

  /** The caller's own account view (cached; one statement on a miss, which the budget is given only then). */
  private async ownView(userId: string): Promise<AccountView | null> {
    budget(this.request, 1);
    const loaded = await this.app.account.load(userId);
    if (loaded.cached) budget(this.request, -1);
    return loaded.result.kind === 'account' ? loaded.result.view : null;
  }

  // ─── Send ───────────────────────────────────────────────────────────────

  async send(session: AppSession, matchId: string, body: SendMessage): Promise<SentResult> {
    const { app } = this;
    const cfg = app.cfg.get();
    const userId = session.userId;
    // A retry of a message already made gets it back, whatever changed since (a confirm used up, a term added).
    const prior = await app.redis.get(this.c.sendOnce(userId, body.clientId)).catch((error: unknown) => {
      throw unavailable(error);
    });
    if (prior) return this.replay(session, matchId, body.clientId, JSON.parse(prior) as SendRecord);

    const kind = messageKind.code(body.kind);
    let flags = 0;
    let text: string | null = body.body ?? null;
    // The named pattern this send confirmed: once it is sent, its conversation does not ask about it again.
    let confirmed: RiskyCategory | null = null;
    if (kind === KIND.text) {
      text = body.body ?? '';
      if (codePoints(text) > cfg.app['chat.max_body_chars'] || !isStorableText(text, cfg.app['chat.max_body_chars'])) {
        throw new HttpProblem('field_invalid', { detail: `At most ${cfg.app['chat.max_body_chars']} characters.` });
      }
    } else if (kind === KIND.reaction) {
      text = body.body ?? '';
    } else if (kind === KIND.unsend) {
      text = null;
    }
    const member = await this.member(userId, matchId);
    // The text prepared once for the named patterns: the question, the flag and the early-links count read it.
    const patterns = kind === KIND.text && text !== null ? preparePatternText(text) : null;
    // After the membership check: an ended or foreign conversation answers 404, never a question.
    if (kind === KIND.text && text !== null && patterns !== null) {
      const screened = await this.screen(userId, matchId, body.clientId, text, patterns, body.confirm, cfg);
      flags |= screened.flags;
      confirmed = screened.confirmed;
    }
    let refId = body.refId ?? null;
    let withdrawn: string | null = null;
    if (kind === KIND.unsend) {
      const target = await this.checkOwnMessage(matchId, body.refId!, userId);
      if ((target.kind === KIND.voice || target.kind === KIND.image) && target.refId) withdrawn = target.refId;
    }
    let media: { mediaId: string; intent: MediaIntent } | null = null;
    if (kind === KIND.voice) {
      const voice = await this.checkRecording(userId, matchId, body.mediaId!);
      media = voice;
      refId = voice.mediaId;
      text = encodeVoiceBody(voiceSummaryOf(voice.intent));
    } else if (kind === KIND.gif) {
      await requireChatMedia(app, this.request, cfg, session, 'gif');
      text = await this.checkGif(body.body ?? '');
    } else if (kind === KIND.image) {
      const photo = await this.checkPhoto(userId, matchId, body.mediaId!);
      media = photo;
      refId = photo.mediaId;
      if (body.viewOnce === true) flags |= FLAG.viewOnce;
      text = encodeImageBody(body.viewOnce === true ? { ...photo.summary, viewOnce: true } : photo.summary);
    }

    const message: StoredMessage = { id: nextId(app), matchId, senderId: userId, refId, kind, flags, body: text };
    const viewOnce = (flags & FLAG.viewOnce) !== 0 ? refId : null;
    // Before the append: once the message exists, its photo is never served by the media link.
    if (viewOnce) await this.noteViewOnce(viewOnce, { m: matchId, i: message.id, s: userId });
    // The script checks the send against the state just checked here when no copy is cached (one read while a
    // change's fence stands, or a copy that expired since): nothing is read again between the id and its append.
    // A text joins its copied-messages count in the same script (keyed hash of the normalised text), and a text
    // flagged for a link or a contact in a new conversation (the match id carries its time) its early-links count.
    const copiedKey = kind === KIND.text && text !== null && copiedTextCounts(text) ? this.copiedKey(userId, text) : undefined;
    const early = patterns !== null && (flags & FLAG.risky) !== 0 && earlyLinkText(patterns) && earlyConversation(matchId, cfg.app.spam.earlyLinks.hours);
    const outcome = await this.append(member.state, message, body.clientId, member.seenByPeer, nudgeDueAt(cfg.app['chat.nudge'], Date.now()), copiedKey, early);
    if (outcome.outcome === 'replay') {
      // The message kept is the earlier send's: the record names it again (or goes, when that one is no view-once photo).
      if (viewOnce) await this.renoteViewOnce(viewOnce, matchId, userId, message.id, outcome.record);
      return this.replay(session, matchId, body.clientId, outcome.record);
    }
    // Not sent (the conversation ended, or the person left it): nothing is there to open.
    if (outcome.outcome !== 'sent' && viewOnce) await this.forgetViewOnce(viewOnce, matchId, message.id);
    if (outcome.outcome !== 'sent') throw new HttpProblem('not_found');

    if (media) await this.markRecordingSent(media.mediaId, media.intent, message.id);
    if (confirmed !== null) await this.noteConfirmedPattern(userId, matchId, confirmed);
    // A taken-back recording or photo is refused to its link at once (its file goes with the body, later).
    if (withdrawn) await this.withdrawRecording(withdrawn, cfg);
    if (withdrawn) await this.withdrawViewOnce(matchId, withdrawn, body.refId!);
    // Nobody is told of a message its sender took back: a push about it that is still to be sent, or waits for a phone to ask.
    if (kind === KIND.unsend) await noteUnsent(app.redis, app.keys, body.refId!).catch((error: unknown) => this.log.warn({ err: error }, 'unsend: not noted for the pushes'));
    await this.waitForReplica();
    const wire = messageOf(this.renderCtx(), message, { clientId: body.clientId });
    await this.publishMessage(userId, member.peerId, member.seenByPeer, wire);
    if (member.seenByPeer && listEffectOf(kind) === 'news') await this.queuePush(member.state, member.peerId, message, userId);
    if (kind === KIND.unsend) await this.queueUnsendClear(matchId, body.refId!, userId, cfg);
    // A detector's count that failed failed alone: the message is sent.
    if (outcome.detectorError !== undefined) this.log.warn({ err: outcome.detectorError }, 'chat: a detector count failed');
    // Copied messages and early links are looked at only when this send took a count to a new conversation at or
    // past its threshold.
    if (copiedKey !== undefined && text !== null && outcome.copies > 0) await new SpamDetectors(app, this.request).sent(userId, outcome.copies, text);
    if (early && text !== null && outcome.early > 0) await new SpamDetectors(app, this.request).earlyLinks(userId, outcome.early, text);
    await noteSeen(app.cache, app.keys, userId).catch(() => undefined);
    return { message: wire, replayed: false };
  }

  /** The copied-messages key of a text (`sp:cp:<uid>:<hash>`): the keyed hash names it, never the text. */
  private copiedKey(userId: string, text: string): string {
    return this.app.keys.spamCopied(userId, this.app.secrets.hasher.hex(hashDomains.copiedText, normaliseCopiedText(text)).slice(0, 32));
  }

  /**
   * The append, in one script; with `nudgeDueMs` (reminders on) it also moves the quiet-turn reminder to the
   * recipient, with `copiedKey` the text's conversation joins its copied-messages count, and with `early` the
   * sender's early-links count.
   */
  private async append(state: ChatState, message: StoredMessage, clientId: string, deliver: boolean, nudgeDueMs: number | null, copiedKey?: string, early = false) {
    try {
      return await sendMessage(this.app.redis, this.app.keys, state.lo, state.hi, {
        message,
        clientId,
        deliver,
        checked: state,
        nudgeDueMs: nudgeDueMs ?? undefined,
        copiedKey,
        earlyLinks: early,
      });
    } catch (error) {
      throw unavailable(error);
    }
  }

  private async replay(session: AppSession, matchId: string, clientId: string, record: SendRecord): Promise<SentResult> {
    // A client id is one message for its whole life: reused for another conversation, it names nothing there.
    if (record.m !== undefined && record.m !== matchId) {
      throw new HttpProblem('conflict', { detail: 'This clientId belongs to a message of another conversation; use a new one.' });
    }
    const message: StoredMessage = {
      id: record.i,
      matchId,
      senderId: session.userId,
      refId: record.r ?? null,
      kind: record.k,
      flags: record.f,
      body: record.b ?? null,
    };
    return { message: messageOf(this.renderCtx(await this.viewOnceMarks([message])), message, { clientId }), replayed: true };
  }

  /**
   * Banned terms (in memory): severity 3 refuses, 2 lets it through
   * flagged for review (risky and harsh), 1 asks "are you sure?" (category
   * `banned_term`). Otherwise, with `spam.confirmPatterns` on, a named
   * pattern that asks (`confirmablePatterns`: money in any conversation, a
   * link or a contact while the conversation is early, by its id's time)
   * and that the sender has not confirmed in this conversation yet (one
   * read of their `cnfp:` keys, only then) asks with its category (`money`,
   * `links`, `contact`). Asked, the send needs the token of the question
   * (`cnf:<uid>:<clientId>`, 10 minutes): it answers only a question about
   * this conversation and this category, and a resend asked the same gets
   * the same token; a resend in another conversation, or whose text now
   * asks another category, is asked again with a new token. A confirmed
   * term makes the message warned and risky; a confirmed pattern leaves it
   * risky (and harsh with a severity-2 term), so its caution stays the
   * pattern's. Any risky pattern flags the message risky.
   */
  private async screen(
    userId: string,
    matchId: string,
    clientId: string,
    text: string,
    patterns: PatternText,
    confirm: string | undefined,
    cfg: ConfigSnapshot,
  ): Promise<{ flags: number; confirmed: RiskyCategory | null }> {
    const severity = cfg.bannedTerms.severity(text, 'messages', this.request.locale);
    if (severity >= 3) throw new HttpProblem('message_refused');
    const categories = riskyCategoriesOf(patterns);
    let flags = categories.length > 0 ? FLAG.risky : 0;
    if (severity === 2) flags |= FLAG.risky | FLAG.harsh;
    let pattern: RiskyCategory | null = null;
    if (severity !== 1 && cfg.app.spam.confirmPatterns) {
      const asking = confirmablePatterns(categories, earlyConversation(matchId, cfg.app.spam.earlyLinks.hours));
      if (asking.length > 0) pattern = await this.firstUnconfirmed(userId, matchId, asking);
    }
    if (severity !== 1 && pattern === null) return { flags, confirmed: null };
    const category = pattern === null ? 'banned_term' : confirmCategoryOf[pattern];
    const key = this.app.keys.raw('cnf', userId, clientId);
    const issued = questionOf(await this.app.redis.get(key).catch(() => null));
    const same = issued !== null && issued.m === matchId && issued.c === category;
    if (!same || confirm !== issued.t) {
      const question: Question = same ? issued : { t: randomToken(16), m: matchId, c: category };
      await this.app.redis.set(key, JSON.stringify(question), 'EX', CONFIRM_TTL_SECONDS).catch((error: unknown) => {
        throw unavailable(error);
      });
      throw new HttpProblem('confirm_required', { extensions: { confirmToken: question.t, category } });
    }
    if (severity === 1) return { flags: flags | FLAG.warned | FLAG.risky, confirmed: null };
    return { flags: flags | FLAG.risky, confirmed: pattern };
  }

  /**
   * The first of the patterns the sender has not confirmed in the
   * conversation (`cnfp:` keys: one GET, or one MGET for several); a read
   * that fails asks.
   */
  private async firstUnconfirmed(userId: string, matchId: string, patterns: readonly RiskyCategory[]): Promise<RiskyCategory | null> {
    const keys = patterns.map((pattern) => this.c.confirmedPattern(userId, matchId, pattern));
    const marks = await (keys.length === 1 ? this.app.redis.get(keys[0]!).then((mark) => [mark]) : this.app.redis.mget(...keys)).catch(() => patterns.map(() => null));
    return patterns.find((_, i) => marks[i] === null || marks[i] === undefined) ?? null;
  }

  /** A confirmed pattern's mark (30 days); one that cannot be written only means a later message asks again. */
  private async noteConfirmedPattern(userId: string, matchId: string, pattern: RiskyCategory): Promise<void> {
    await this.app.redis.set(this.c.confirmedPattern(userId, matchId, pattern), '1', 'EX', CONFIRMED_PATTERN_TTL_SECONDS).catch((error: unknown) => {
      this.log.warn({ err: error }, 'chat: a confirmed pattern was not noted');
    });
  }

  /**
   * An unsend names a message of its sender. A message a few seconds old
   * may still be in the stream (looked up there first, around its time);
   * an older one is read by its primary key (one statement).
   */
  private async checkOwnMessage(matchId: string, targetId: string, userId: string): Promise<{ kind: number; refId: string | null }> {
    const { app } = this;
    const at = idTime(targetId).getTime();
    let found: { senderId: string; kind: number; refId: string | null } | null = null;
    try {
      const entries = (await app.redis.xrange(app.keys.stream('msg'), String(Math.max(0, at - STREAM_SEARCH_MS)), String(at + STREAM_SEARCH_MS), 'COUNT', STREAM_SEARCH_COUNT)) as [
        string,
        string[],
      ][];
      for (const [, flat] of entries) {
        const fields: Record<string, string> = {};
        for (let i = 0; i + 1 < flat.length; i += 2) fields[flat[i]!] = flat[i + 1]!;
        if (fields['id'] === targetId && fields['m'] === matchId) {
          found = parseMessageEntry(fields);
          break;
        }
      }
    } catch (error) {
      this.log.warn({ err: error }, 'unsend: stream not searched');
    }
    if (found === null) {
      budget(this.request, 1);
      found = await messageSender(app.pg, matchId, targetId);
    }
    if (found?.senderId !== userId) throw new HttpProblem('not_found');
    return { kind: found.kind, refId: found.refId };
  }

  // ─── Recordings and photos ──────────────────────────────────────────────

  private mediaStore() {
    if (!this.app.media) {
      throw new HttpProblem('service_unavailable', { detail: 'Voice and photo messages are not available; try again shortly.', headers: { 'retry-after': '30' } });
    }
    return this.app.media;
  }

  /**
   * A presigned PUT for one recording or photo of this conversation, held
   * to its type, size and (a recording's) length: the send checks the file
   * against them. A file never sent is deleted by `chat/media-orphan`.
   */
  async uploadRecording(session: AppSession, matchId: string, req: ChatMediaUpload): Promise<ChatMediaTicket> {
    const { app } = this;
    const store = this.mediaStore();
    const userId = session.userId;
    await this.member(userId, matchId);
    await requireChatMedia(app, this.request, app.cfg.get(), session, req.kind === 'voice' ? 'voice' : 'photo');
    const mediaId = nextId(app);
    const now = Date.now();
    const intent: MediaIntent =
      req.kind === 'voice'
        ? { u: userId, m: matchId, mt: req.mime, b: req.bytes, ms: req.durationMs, t: now }
        : { u: userId, m: matchId, mt: req.mime, b: req.bytes, t: now };
    await app.redis.set(chatMediaKeys(app.keys).intent(mediaId), JSON.stringify(intent), 'EX', MEDIA_INTENT_TTL_SECONDS).catch((error: unknown) => {
      throw unavailable(error);
    });
    const upload = await store.storage.presignPut({
      bucket: store.privateBucket,
      key: chatMediaKey(matchId, mediaId),
      contentType: req.mime,
      contentLength: req.bytes,
      expiresInSeconds: MEDIA_UPLOAD_TTL_SECONDS,
    });
    await app.jobs
      .add('chat', 'media-orphan', chatMediaJobIds.orphan(mediaId), { matchId, mediaId }, { delayMs: MEDIA_ORPHAN_DELAY_MS, attempts: 5, backoffMs: 60_000 })
      // Not fatal: a file never sent then waits for its conversation's purge.
      .catch((error: unknown) => this.log.error({ err: error, matchId }, 'recording: orphan check not queued'));
    return { mediaId, upload: { url: upload.url, method: 'PUT', headers: upload.headers, expiresAt: wireTime(upload.expiresAt.getTime()) } };
  }

  /**
   * The recording a voice message names: uploaded by the sender for this
   * conversation, not sent yet and within its send window; the stored
   * file has the size announced and starts as its type's container does.
   * A file that is something else is deleted with its intent.
   */
  private async checkRecording(userId: string, matchId: string, mediaId: string): Promise<{ mediaId: string; intent: VoiceIntent }> {
    const { app } = this;
    const store = this.mediaStore();
    const intentKey = chatMediaKeys(app.keys).intent(mediaId);
    const intent = await this.unsentIntent(userId, matchId, mediaId, 'recording');
    if (!isVoiceIntent(intent)) throw wrongMediaKind('This upload is a photo, not a recording.');
    const key = chatMediaKey(matchId, mediaId);
    let head: Uint8Array | null;
    try {
      const info = await store.storage.headObject(store.privateBucket, key);
      if (!info) throw uploadMissing('The recording has not been uploaded yet.');
      head = info.size === intent.b ? await store.storage.getObject(store.privateBucket, key, { firstBytes: MEDIA_SNIFF_BYTES }) : null;
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw unavailable(error);
    }
    if (!head || !audioContainerMatches(intent.mt, head)) {
      await store.storage.deleteObject(store.privateBucket, key).catch((error: unknown) => this.log.warn({ err: error }, 'recording: refused file not deleted'));
      await app.redis.del(intentKey).catch(() => undefined);
      throw new HttpProblem('unsupported_media_type', { detail: 'The file is not a recording of the type announced.' });
    }
    return { mediaId, intent };
  }

  /** The intent of an upload of this sender's, for this conversation, within its send window and not sent yet. */
  private async unsentIntent(userId: string, matchId: string, mediaId: string, what: 'recording' | 'photo'): Promise<MediaIntent> {
    const intent = parseMediaIntent(
      await this.app.redis.get(chatMediaKeys(this.app.keys).intent(mediaId)).catch((error: unknown) => {
        throw unavailable(error);
      }),
    );
    if (intent?.u !== userId || intent.m !== matchId || Date.now() - intent.t > MEDIA_SEND_WINDOW_MS) {
      throw uploadMissing(`Upload the ${what} first (an upload is sent within 100 minutes).`);
    }
    if (intent.s !== undefined) throw new HttpProblem('conflict', { detail: `This ${what} was sent already.` });
    return intent;
  }

  /**
   * The photo a photo message names, checked as a recording is (the
   * sender's, this conversation's, within its window, the size announced,
   * the format its type names), then re-encoded ({@link prepareChatImage}):
   * the copy takes the upload's place, so the other person only ever
   * fetches pixels this server wrote. A file that is not a usable photo is
   * deleted with its intent (415).
   *
   * The intent notes the copy (`p`: its size and summary) before the copy
   * is written, so a send retried after the copy was written finds it and
   * does not prepare it again; a send retried after a failed write still
   * finds the upload (its size) and prepares it again.
   */
  /**
   * A GIF send names an id an answer of `GET /v1/gifs` listed (its meta,
   * kept another 30 days now); the stored body is `<id> <w>x<h>`. Else 422
   * `gif_unknown`.
   */
  private async checkGif(id: string): Promise<string> {
    const unknown = () => new HttpProblem('gif_unknown', { detail: 'This GIF is not one a search listed; search again.', errors: [{ in: 'body', pointer: '/body', code: 'gif_unknown', message: 'not a listed GIF' }] });
    if (!GIF_ID_PATTERN.test(id)) throw unknown();
    let raw: string | null;
    try {
      raw = await this.app.cache.getex(this.app.keys.gifMeta(id), 'EX', GIF_META_TTL_SECONDS);
    } catch (error) {
      throw unavailable(error);
    }
    const meta = parseGifMeta(raw);
    if (!meta) throw unknown();
    return encodeGifBody(id, meta.w, meta.h);
  }

  private async checkPhoto(userId: string, matchId: string, mediaId: string): Promise<{ mediaId: string; intent: ImageIntent; summary: ImageSummary }> {
    const { app } = this;
    const store = this.mediaStore();
    const intentKey = chatMediaKeys(app.keys).intent(mediaId);
    const intent = await this.unsentIntent(userId, matchId, mediaId, 'photo');
    if (isVoiceIntent(intent)) throw wrongMediaKind('This upload is a recording, not a photo.');
    const key = chatMediaKey(matchId, mediaId);
    const refuse = async (detail: string): Promise<never> => {
      await store.storage.deleteObject(store.privateBucket, key).catch((error: unknown) => this.log.warn({ err: error }, 'photo: refused file not deleted'));
      await app.redis.del(intentKey).catch(() => undefined);
      throw new HttpProblem('unsupported_media_type', { detail });
    };
    let bytes: Uint8Array | null = null;
    try {
      const info = await store.storage.headObject(store.privateBucket, key);
      if (!info) throw uploadMissing('The photo has not been uploaded yet.');
      const prepared = intent.p;
      if (prepared?.b === info.size && info.contentType === 'image/webp') {
        return { mediaId, intent, summary: { mime: 'image/webp', width: prepared.w, height: prepared.h, blurhash: prepared.bh } };
      }
      if (info.size === intent.b) bytes = await store.storage.getObject(store.privateBucket, key, { maxBytes: CHAT_IMAGE_MAX_BYTES });
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw unavailable(error);
    }
    if (bytes?.length !== intent.b || imageFormatOf(bytes.subarray(0, 16)) !== intent.mt) {
      return refuse('The file is not a photo of the type announced.');
    }
    let prepared: PreparedChatImage | null;
    try {
      prepared = await chatImages.prepare(bytes);
    } catch (error) {
      if (error instanceof ChatImageError) {
        this.log.info({ reason: error.reason }, 'photo: refused');
        return refuse(error.reason === 'too_small' ? 'The photo is too small.' : error.reason === 'too_large' ? 'The photo is too large.' : 'The file is not a usable photo.');
      }
      throw error;
    }
    if (!prepared) throw new HttpProblem('service_unavailable', { detail: 'Too many photos at once; try again shortly.', headers: { 'retry-after': '5' } });
    const summary: ImageSummary = { mime: prepared.mime, width: prepared.width, height: prepared.height, blurhash: prepared.blurhash };
    const noted: ImageIntent = { ...intent, p: { b: prepared.body.length, w: prepared.width, h: prepared.height, bh: prepared.blurhash } };
    try {
      await app.redis.set(intentKey, JSON.stringify(noted), 'KEEPTTL');
      await store.storage.putObject(store.privateBucket, key, prepared.body, { contentType: 'image/webp' });
    } catch (error) {
      throw unavailable(error);
    }
    return { mediaId, intent: noted, summary };
  }

  private async markRecordingSent(mediaId: string, intent: MediaIntent, messageId: string): Promise<void> {
    await this.app.redis
      .set(chatMediaKeys(this.app.keys).intent(mediaId), JSON.stringify({ ...intent, s: messageId }), 'KEEPTTL')
      // The orphan check also looks for the message before it deletes anything.
      .catch((error: unknown) => this.log.warn({ err: error }, 'recording: not marked sent'));
  }

  private async withdrawRecording(mediaId: string, cfg: ConfigSnapshot): Promise<void> {
    const seconds = cfg.app['retention.unsent_body_hours'] * 3_600 + 86_400;
    await this.app.redis
      .set(chatMediaKeys(this.app.keys).withdrawn(mediaId), '1', 'EX', seconds)
      .catch((error: unknown) => this.log.warn({ err: error }, 'recording: withdrawal not noted (the file goes with the body)'));
  }

  /**
   * A short-lived link to one of the conversation's recordings, for its
   * members while it is active. Refused (404) for a recording taken back,
   * uploaded by the other person and not sent, or a view-once photo (its
   * record: opened only through {@link openViewOnce}).
   */
  async recordingLink(session: AppSession, matchId: string, mediaId: string): Promise<ChatMediaLink> {
    const { app } = this;
    const store = this.mediaStore();
    const userId = session.userId;
    await this.member(userId, matchId);
    const k = chatMediaKeys(app.keys);
    const [rawIntent, withdrawn, viewOnce] = await app.redis.mget(k.intent(mediaId), k.withdrawn(mediaId), viewOnceKeys(app.keys).record(mediaId)).catch((error: unknown) => {
      throw unavailable(error);
    });
    const intent = parseMediaIntent(rawIntent);
    if (withdrawn !== null && withdrawn !== undefined) throw new HttpProblem('not_found');
    if (viewOnce !== null && viewOnce !== undefined) throw new HttpProblem('not_found');
    if (intent && (intent.m !== matchId || (intent.s === undefined && intent.u !== userId))) throw new HttpProblem('not_found');
    const link = await store.storage.presignGet({ bucket: store.privateBucket, key: chatMediaKey(matchId, mediaId), expiresInSeconds: MEDIA_LINK_TTL_SECONDS });
    return { url: link.url, expiresAt: wireTime(link.expiresAt.getTime()) };
  }

  // ─── View-once photos ───────────────────────────────────────────────────

  /**
   * The record a view-once photo is opened by (`vom:<mediaId>`) and its
   * place in the expiry sweep (`vo:due`), written before the append. A
   * send that ends in a replay names the kept message (`stale`: the id this
   * send minted, taken out of the sweep).
   */
  private async noteViewOnce(mediaId: string, record: ViewOnceRecord, stale?: string): Promise<void> {
    const { app } = this;
    const v = viewOnceKeys(app.keys);
    const tx = app.redis
      .multi()
      .set(v.record(mediaId), JSON.stringify(record), 'EX', VIEW_ONCE_RECORD_TTL_SECONDS)
      .zadd(v.due(), idTime(record.i).getTime(), viewOnceDueMember(record.m, mediaId, record.i));
    if (stale) tx.zrem(v.due(), viewOnceDueMember(record.m, mediaId, stale));
    try {
      const replies = await tx.exec();
      const failed = replies?.find(([error]) => error)?.[0];
      if (failed) throw failed;
    } catch (error) {
      throw unavailable(error);
    }
  }

  /** After a replay: the kept message's record, or none when it is not a view-once photo of this upload. */
  private async renoteViewOnce(mediaId: string, matchId: string, senderId: string, minted: string, kept: SendRecord): Promise<void> {
    if (kept.m === matchId && kept.k === KIND.image && kept.r === mediaId && (kept.f & FLAG.viewOnce) !== 0) {
      await this.noteViewOnce(mediaId, { m: matchId, i: kept.i, s: senderId }, minted);
    } else {
      await this.forgetViewOnce(mediaId, matchId, minted);
    }
  }

  /** A record written for a send that made no message. */
  private async forgetViewOnce(mediaId: string, matchId: string, minted: string): Promise<void> {
    const v = viewOnceKeys(this.app.keys);
    await this.app.redis
      .multi()
      .del(v.record(mediaId))
      .zrem(v.due(), viewOnceDueMember(matchId, mediaId, minted))
      .exec()
      .catch((error: unknown) => this.log.warn({ err: error }, 'view-once: record of an unsent photo not removed'));
  }

  /** An unsent view-once photo: its record says so (the open is refused for good) and the sweep forgets it. */
  private async withdrawViewOnce(matchId: string, mediaId: string, messageId: string): Promise<void> {
    const { app } = this;
    const v = viewOnceKeys(app.keys);
    try {
      const record = parseViewOnceRecord(await app.redis.get(v.record(mediaId)));
      if (record?.m !== matchId || record.i !== messageId) return;
      await app.redis
        .multi()
        .set(v.record(mediaId), JSON.stringify({ ...record, u: 1 }), 'KEEPTTL')
        .zrem(v.due(), viewOnceDueMember(matchId, mediaId, messageId))
        .exec();
    } catch (error) {
      // The withdrawal mark (`cmx:`) refuses the open until the file is deleted with the body.
      this.log.warn({ err: error }, 'view-once: unsend not noted');
    }
  }

  /**
   * A view-once photo opened by its recipient (the other member; its
   * sender and anyone else get 404, as for the media link): the first
   * opening sets `vo:<mediaId>` (NX, 30 days) and gets a link valid 60 s;
   * the recipient asking again within those 60 s gets a link that ends at
   * the same moment, later 410 `view_once_opened`. Unopened past
   * `chat.view_once_days`, swept, or with its file gone: 410
   * `view_once_expired`. No statement: the record and the marks are in
   * kv-core. After the first opening (and once the mark is on a replica,
   * where one is configured), both members hear `message_opened` and
   * `chat/view-once` marks the row.
   */
  async openViewOnce(session: AppSession, matchId: string, mediaId: string): Promise<ChatMediaLink> {
    const { app } = this;
    const store = this.mediaStore();
    const userId = session.userId;
    const member = await this.member(userId, matchId);
    const v = viewOnceKeys(app.keys);
    const [rawRecord, withdrawn, mark] = await app.redis.mget(v.record(mediaId), chatMediaKeys(app.keys).withdrawn(mediaId), v.mark(mediaId)).catch((error: unknown) => {
      throw unavailable(error);
    });
    const record = parseViewOnceRecord(rawRecord);
    // Only the other member's photo of this conversation, while it is not taken back.
    if (record?.m !== matchId || record.s !== member.peerId || record.u === 1 || (withdrawn !== null && withdrawn !== undefined)) {
      throw new HttpProblem('not_found');
    }
    const now = Date.now();
    const shown = openedUntil(mark, now);
    if (shown !== null) return this.viewOnceLink(matchId, mediaId, shown, now);
    if (now - idTime(record.i).getTime() >= app.cfg.get().app['chat.view_once_days'] * 86_400_000) throw new HttpProblem('view_once_expired');
    try {
      if (!(await store.storage.headObject(store.privateBucket, chatMediaKey(matchId, mediaId)))) throw new HttpProblem('view_once_expired');
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw unavailable(error);
    }
    const won = await app.redis.set(v.mark(mediaId), String(now), 'EX', VIEW_ONCE_MARK_TTL_SECONDS, 'NX').catch((error: unknown) => {
      throw unavailable(error);
    });
    if (won !== 'OK') {
      // Opened (or swept) a moment ago by another request: its mark decides.
      const current = await app.redis.get(v.mark(mediaId)).catch((error: unknown) => {
        throw unavailable(error);
      });
      const at = Date.now();
      const until = openedUntil(current, at);
      if (until === null) throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '1' } });
      return this.viewOnceLink(matchId, mediaId, until, at);
    }
    const link = await this.viewOnceLink(matchId, mediaId, now + VIEW_ONCE_LINK_SECONDS * 1_000, now);
    await app.redis.zrem(v.due(), viewOnceDueMember(matchId, mediaId, record.i)).catch((error: unknown) => this.log.warn({ err: error }, 'view-once: not taken out of the sweep'));
    await this.waitForReplica();
    try {
      // The list's newest message may be this photo: both lists' versions move.
      await bumpVersion(app.redis, app.keys.conversationVersion(userId));
      if (member.seenByPeer) await bumpVersion(app.redis, app.keys.conversationVersion(member.peerId));
    } catch (error) {
      this.log.warn({ err: error }, 'view-once: list versions not moved');
    }
    await this.publishOpened(userId, member.peerId, member.seenByPeer, matchId, record.i);
    const job: ViewOnceOpenedJob = { matchId, messageId: record.i, mediaId, openedAtMs: now };
    await app.jobs
      .add('chat', viewOnceJobNames.opened, viewOnceJobIds.opened(mediaId), job, { attempts: 10, backoffMs: 30_000 })
      // Not fatal: the mark says opened for 30 days; the file then waits for the conversation's purge.
      .catch((error: unknown) => this.log.error({ err: error, matchId }, 'view-once: opened job not queued'));
    return link;
  }

  /** A presigned GET of the photo that ends at `until` (its own life rounded up to whole seconds). */
  private async viewOnceLink(matchId: string, mediaId: string, until: number, now: number): Promise<ChatMediaLink> {
    const store = this.mediaStore();
    const seconds = Math.max(1, Math.ceil((until - now) / 1_000));
    try {
      const link = await store.storage.presignGet({ bucket: store.privateBucket, key: chatMediaKey(matchId, mediaId), expiresInSeconds: seconds });
      return { url: link.url, expiresAt: wireTime(until) };
    } catch (error) {
      throw unavailable(error);
    }
  }

  /** `message_opened` to both members (the sender only while they may see the opener). */
  private async publishOpened(openerId: string, senderId: string, toSender: boolean, matchId: string, messageId: string): Promise<void> {
    const { app } = this;
    if (!app.realtime) return;
    const channels = (toSender ? [openerId, senderId] : [openerId]).map((id) => userChannel(this.publicUid(id)));
    await app.realtime
      .broadcast(channels, realtimeEnvelope('message_opened', nextId(app), Date.now(), { conversationId: matchId, messageId }))
      .catch((error: unknown) => this.log.warn({ err: error }, 'view-once: opening not published; the history read brings it'));
  }

  /**
   * The `vo:` marks of the view-once photos among these messages whose row
   * does not say yet that they were opened or cleared (one MGET; none
   * without such a photo). Unreadable: none (they read as the row says).
   */
  private async viewOnceMarks(messages: readonly StoredMessage[]): Promise<Map<string, string>> {
    const settled = FLAG.viewOnceOpened | FLAG.viewOnceCleared;
    const ids = messages.filter((m) => m.kind === KIND.image && m.refId && (m.flags & FLAG.viewOnce) !== 0 && (m.flags & settled) === 0).map((m) => m.refId!);
    if (ids.length === 0) return new Map();
    return readViewOnceMarks(this.app.redis, this.app.keys, ids).catch((error: unknown) => {
      this.log.warn({ err: error }, 'view-once: marks not read');
      return new Map<string, string>();
    });
  }

  private async waitForReplica(): Promise<void> {
    const replicas = this.app.config.writeBehind.waitReplicas;
    if (replicas <= 0) return;
    try {
      const acked = await this.app.redis.wait(replicas, this.app.config.writeBehind.waitTimeoutMs);
      // Logged, not failed: the entry is on the primary (AOF every second).
      if (acked < replicas) this.log.warn({ acked, replicas }, 'chat: the stream entry is not on a replica yet');
    } catch (error) {
      this.log.warn({ err: error }, 'chat: WAIT failed');
    }
  }

  private async publishMessage(senderId: string, peerId: string, deliver: boolean, message: Message): Promise<void> {
    const { app } = this;
    if (!app.realtime) return;
    const channels = (deliver ? [senderId, peerId] : [senderId]).map((id) => userChannel(this.publicUid(id)));
    await app.realtime
      .broadcast(channels, realtimeEnvelope('message', message.id, idTime(message.id), message))
      .catch((error: unknown) => this.log.warn({ err: error }, 'chat: message not published; the history read brings it'));
  }

  /**
   * One push per conversation and recipient per 10 minutes, none while the
   * recipient looks at the conversation or muted it. The sender's first
   * name and a preview travel with the job; the push says them only to a
   * recipient who turned previews on.
   */
  private async queuePush(state: ChatState, recipientId: string, message: StoredMessage, senderId: string): Promise<void> {
    const { app } = this;
    const mutedBit = state.lo === recipientId ? 4 : 8;
    if ((state.flags & mutedBit) !== 0) return;
    try {
      if (!(await messagePushDue(app.redis, app.keys, message.matchId, recipientId))) return;
      const view = await this.ownView(senderId).catch(() => null);
      const first = view?.profile?.name.trim().split(/\s+/)[0];
      const preview = message.kind === KIND.text && message.body ? [...message.body].slice(0, 100).join('') : undefined;
      const viewOnce = message.kind === KIND.image && (message.flags & FLAG.viewOnce) !== 0;
      await app.jobs.add(
        'push',
        'send',
        jobId('send', 'message', message.id),
        {
          type: 'message',
          userId: recipientId,
          conversationId: message.matchId,
          messageId: message.id,
          ...(first ? { senderName: first } : {}),
          ...(preview ? { preview } : {}),
          ...(viewOnce ? { viewOnce: true } : {}),
        },
        { attempts: 3, backoffMs: 5_000 },
      );
    } catch (error) {
      this.log.warn({ err: error }, 'chat: message push not queued');
    }
  }

  private async queueUnsendClear(matchId: string, targetId: string, senderId: string, cfg: ConfigSnapshot): Promise<void> {
    const hours = cfg.app['retention.unsent_body_hours'];
    await this.app.jobs
      .add('chat', 'unsend-clear', chatJobIds.unsendClear(matchId, targetId), { matchId, targetId, senderId }, {
        delayMs: hours * 3_600_000,
        attempts: 10,
        backoffMs: 60_000,
      })
      .catch((error: unknown) => this.log.error({ err: error, matchId }, 'unsend: body clear not queued'));
  }

  // ─── History ────────────────────────────────────────────────────────────

  /**
   * One page, with the cursor below which everything is durable. The
   * watermark is read before the page, so every id below it was in
   * PostgreSQL when the page was read.
   */
  async history(session: AppSession, matchId: string, q: MessagesQuery): Promise<{ page: MessagesPage; lagMs: number | null }> {
    const { app } = this;
    const userId = session.userId;
    const durable = await this.durableBelow();
    let page;
    try {
      page = await historyPage(app.pg, { matchId, viewerId: userId, before: q.before, after: q.after, limit: q.limit });
    } catch (error) {
      if (isTransientDatabaseError(error)) throw unavailable(error);
      throw error;
    }
    if (!page.found) throw new HttpProblem('not_found');
    if (page.state !== 1) throw new HttpProblem('conversation_ended');
    if (!page.visible) throw new HttpProblem('not_found');
    const side = page.lo === userId ? 'lo' : 'hi';
    const peerSide = side === 'lo' ? 'hi' : 'lo';

    const [pointers, delivered] = await Promise.all([
      app.redis.hgetall(this.c.readPointers(matchId)).catch((): Record<string, string> => ({})),
      app.redis.hgetall(this.c.delivered(matchId)).catch((): Record<string, string> => ({})),
    ]);
    const pg = { lo: page.loReadId, hi: page.hiReadId };
    const me = laterId(pg[side], pointers[side]);
    const peer = laterId(pg[peerSide], pointers[peerSide]);
    const plan = await sessionPlan({ cache: app.cache, keys: app.keys, db: app.pg, log: this.log }, this.request, app.cfg.get(), userId, session.storeCode);
    const readReceipts = planFeature(plan.plan, 'read_receipts');
    const peerDelivered = laterId(delivered[peerSide], null);

    // A body its sender took back comes without it from the query itself (on any page), until the clear job removes it.
    const ctx = this.renderCtx(await this.viewOnceMarks(page.items));
    const items = page.items.map((m) => messageOf(ctx, m));
    const result: MessagesPage = {
      items,
      hasMore: page.hasMore,
      syncCursor: this.syncCursor(page.items, page.hasMore, q, durable.below),
      readCursors: { ...(me ? { me } : {}), ...(readReceipts && peer ? { peer } : {}) },
      ...(page.peerShowsOnline && peerDelivered ? { peerDeliveredId: peerDelivered } : {}),
    };
    return { page: result, lagMs: durable.lagMs };
  }

  /**
   * The position below which every message is durable: min(the newest id
   * of a full page, the watermark - 1); after a page that is not full,
   * the watermark - 1 itself. Never before the client's own `after`.
   */
  private syncCursor(rows: readonly StoredMessage[], hasMore: boolean, q: MessagesQuery, below: bigint): string {
    const newest = rows.length > 0 ? BigInt(rows.at(-1)!.id) : null;
    let cursor = below - 1n;
    if (newest !== null && (hasMore || q.after === undefined) && newest < cursor) cursor = newest;
    if (q.after !== undefined && BigInt(q.after) > cursor) cursor = BigInt(q.after);
    if (cursor < 1n) cursor = newest ?? 1n;
    return cursor.toString();
  }

  /**
   * The watermark (every id below it is durable) and the write-behind lag
   * it shows. Without one yet (no writer has run since Valkey was emptied)
   * it is the oldest entry still in the stream, or now. Either way it is
   * lowered to the smallest id a direct writer (a like note, a call line)
   * minted and has not made durable yet: the stream's watermark knows
   * nothing of those.
   */
  private async durableBelow(): Promise<{ below: bigint; lagMs: number | null }> {
    const { app } = this;
    const now = Date.now();
    const lowered = (below: bigint, held: bigint | null) => (held !== null && held < below ? held : below);
    try {
      const { watermark: wm, held } = await readMessageDurability(app.redis, app.keys, now);
      if (wm !== null) {
        const at = idTime(wm).getTime() + WATERMARK_MARGIN_MS;
        return { below: lowered(wm, held), lagMs: Math.max(0, now - at) };
      }
      const first = (await app.redis.xrange(app.keys.stream('msg'), '-', '+', 'COUNT', 1)) as [string, string[]][];
      const oldest = first[0] ? Number(first[0][0].split('-')[0]) : now;
      return { below: lowered(idFloor(Math.max(0, oldest - WATERMARK_MARGIN_MS)), held), lagMs: Math.max(0, now - oldest) };
    } catch (error) {
      this.log.warn({ err: error }, 'chat: watermark unreadable');
      return { below: idFloor(now - 10 * 60_000), lagMs: null };
    }
  }

  // ─── Receipts and typing ────────────────────────────────────────────────

  async receipts(session: AppSession, matchId: string, readUpTo: string | undefined, deliveredUpTo: string | undefined): Promise<void> {
    const { app } = this;
    const userId = session.userId;
    const member = await this.member(userId, matchId);
    try {
      const pointers = [...(readUpTo ? (['r'] as const) : []), ...(deliveredUpTo ? (['d'] as const) : [])];
      for (const pointer of pointers) {
        if (!(await receiptAllowed(app.redis, app.keys, userId, matchId, pointer))) {
          throw new HttpProblem('rate_limited', { retryAfterSeconds: 2, headers: { 'retry-after': '2' } });
        }
      }
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw unavailable(error);
    }
    const maxId = largestIdAt(Date.now() + WATERMARK_MARGIN_MS);
    let moved;
    try {
      moved = await moveReceipts(app.redis, app.keys, { matchId, readerId: userId, side: member.side, readUpTo, deliveredUpTo, maxId });
    } catch (error) {
      throw unavailable(error);
    }
    await noteSeen(app.cache, app.keys, userId).catch(() => undefined);
    if (!moved.readMoved && !moved.deliveredMoved) return;
    // Read: the message-push window reopens, so the next message after the person looks away is pushed.
    if (moved.readMoved) await app.redis.del(this.c.messagePush(matchId, userId)).catch(() => undefined);
    // The reader's own devices hear every move.
    if (moved.readMoved) await bumpVersion(app.redis, app.keys.conversationVersion(userId)).catch(() => undefined);
    await this.publishReceipt(userId, matchId, { readUpTo: moved.readMoved, deliveredUpTo: moved.deliveredMoved });
    if (!member.seenByPeer || !app.realtime) return;
    // The other person: a read only when their plan has read receipts, a delivery only while the reader shows online.
    const toPeer: { readUpTo: string | null; deliveredUpTo: string | null } = { readUpTo: null, deliveredUpTo: null };
    if (moved.readMoved && (await this.hasReadReceipts(member.peerId))) toPeer.readUpTo = moved.readMoved;
    if (moved.deliveredMoved) {
      const view = await this.ownView(userId);
      if (view?.profile?.showOnline === true) toPeer.deliveredUpTo = moved.deliveredMoved;
    }
    if (toPeer.readUpTo || toPeer.deliveredUpTo) {
      // Their list shows the pointer too: its version moves, so no 304 is served over it.
      await bumpVersion(app.redis, app.keys.conversationVersion(member.peerId)).catch(() => undefined);
      await this.publishReceipt(member.peerId, matchId, toPeer, userId);
    }
  }

  private async publishReceipt(channelOf: string, matchId: string, p: { readUpTo: string | null; deliveredUpTo: string | null }, by: string = channelOf): Promise<void> {
    const { app } = this;
    if (!app.realtime) return;
    const envelope = realtimeEnvelope('receipt', nextId(app), Date.now(), {
      conversationId: matchId,
      by: this.publicUid(by),
      ...(p.readUpTo ? { readUpTo: p.readUpTo } : {}),
      ...(p.deliveredUpTo ? { deliveredUpTo: p.deliveredUpTo } : {}),
    });
    await app.realtime.publish(userChannel(this.publicUid(channelOf)), envelope).catch((error: unknown) => this.log.warn({ err: error }, 'receipt: not published'));
  }

  /**
   * Whether a person's plan has read receipts, from their cached plans
   * (`ent:<uid>:<store>`, kept by their own requests). Not cached: no (their
   * next conversation read carries the pointer, under their own plan).
   */
  private async hasReadReceipts(userId: string): Promise<boolean> {
    const { app } = this;
    const cfg = app.cfg.get();
    try {
      const values = await app.cache.mget(app.keys.entitlements(userId, 0), app.keys.entitlements(userId, 1), app.keys.entitlements(userId, 2));
      return values.some((raw) => {
        const plans = cachedPlanIds(raw);
        return plans !== null && planFeature(bestPlan(cfg, plans), 'read_receipts');
      });
    } catch {
      return false;
    }
  }

  async typing(session: AppSession, matchId: string): Promise<void> {
    const { app } = this;
    const userId = session.userId;
    let allowed: boolean;
    try {
      allowed = await typingAllowed(app.redis, app.keys, userId);
    } catch (error) {
      throw unavailable(error);
    }
    if (!allowed) throw new HttpProblem('rate_limited', { retryAfterSeconds: 3, headers: { 'retry-after': '3' } });
    const member = await this.member(userId, matchId);
    if (!member.seenByPeer || !app.realtime) return;
    const envelope = realtimeEnvelope('typing', nextId(app), Date.now(), { conversationId: matchId, by: this.publicUid(userId) });
    await app.realtime.publish(userChannel(this.publicUid(member.peerId)), envelope).catch((error: unknown) => this.log.warn({ err: error }, 'typing: not published'));
  }

  /** The peer now, for the thread's header: online, or when they were last seen, and nothing while they hide it. */
  async presence(session: AppSession, matchId: string): Promise<PeerPresenceView> {
    const member = await this.member(session.userId, matchId);
    const lists = new ConversationService(this.app, this.request);
    const peer = (await lists.peerSummaries([member.peerId])).get(member.peerId);
    if (!peer?.showOnline) return {};
    const now = (await lists.presenceOf([member.peerId]))(member.peerId);
    if (now.online) return { online: true };
    return now.lastSeenAt === undefined ? {} : { lastSeenAt: now.lastSeenAt };
  }

  // ─── Settings ───────────────────────────────────────────────────────────

  /**
   * The person's call consent and mute of one conversation (one
   * statement). The conversation's cached state takes the new flags behind a
   * fence (a state read before the change is not cached over it). Their
   * other devices hear `conversation` (updated); the other person hears it
   * only when the call consent changed (the mute is the person's own
   * business) and only while they may see the person (a shadowban, as on
   * every other path).
   */
  async update(session: AppSession, matchId: string, patch: { allowCalls?: boolean | undefined; muted?: boolean | undefined }): Promise<Conversation> {
    const { app } = this;
    const userId = session.userId;
    const row = await setConversationFlags(app.pg, { matchId, userId, allowCalls: patch.allowCalls, muted: patch.muted });
    if (!row) throw new HttpProblem('not_found');
    const card = parseCardSource(row.peerCard);
    if (!card) throw new HttpProblem('not_found');
    const peerId = row.lo === userId ? row.hi : row.lo;
    const state = { id: row.id, lo: row.lo, hi: row.hi, state: row.state, flags: row.flags, source: row.source, createdMs: idTime(row.id).getTime() };
    const callBit = row.lo === userId ? 1 : 2;
    const callsChanged = (row.before & callBit) !== (row.flags & callBit);
    const tellPeer = callsChanged && row.seenByPeer;
    try {
      // Call placement and the push read the flags from this copy; the visibility kept in it stays.
      await writeChangedMatchState(app.redis, app.keys, state, row.before);
      await bumpVersion(app.redis, app.keys.conversationVersion(userId));
      if (tellPeer) await bumpVersion(app.redis, app.keys.conversationVersion(peerId));
    } catch (error) {
      this.log.warn({ err: error }, 'conversation settings: Valkey not updated');
    }
    const lists = new ConversationService(app, this.request);
    const peer = { summary: peerSummaryOf({ publicIds: app.publicIds, media: app.mediaCdn.media }, peerId, card), showOnline: card.so === true };
    await lists.storePeer(peerId, card);
    const tails = await lists.tails(userId, [matchId]);
    const extras = await lists.extras(userId, [peerId], new Map([[peerId, peer]]));
    const mine = lists.render(state, userId, peer, tails.get(matchId), extras(peerId));
    if (app.realtime) {
      await app.realtime
        .publish(userChannel(this.publicUid(userId)), realtimeEnvelope('conversation', nextId(app), Date.now(), { conversation: mine, reason: 'updated' }))
        .catch((error: unknown) => this.log.warn({ err: error }, 'conversation settings: not published'));
      if (tellPeer) await this.publishToPeer(lists, state, peerId, userId);
    }
    return mine;
  }

  /** The other person's own view of the conversation (`conversation`, updated). */
  private async publishToPeer(lists: ConversationService, state: Parameters<ConversationService['render']>[0], peerId: string, userId: string): Promise<void> {
    const { app } = this;
    try {
      const me = (await lists.peerSummaries([userId])).get(userId);
      if (!me) return;
      const tails = await lists.tails(peerId, [state.id]);
      const theirs = lists.render(state, peerId, me, tails.get(state.id), { readReceipts: await this.hasReadReceipts(peerId), online: false, activeRecently: false });
      await app.realtime!.publish(userChannel(this.publicUid(peerId)), realtimeEnvelope('conversation', nextId(app), Date.now(), { conversation: theirs, reason: 'updated' }));
    } catch (error) {
      this.log.warn({ err: error }, 'conversation settings: the other person was not told');
    }
  }
}
