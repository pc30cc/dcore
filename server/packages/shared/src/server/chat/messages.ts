import { messageSchema, wireTime, type Message } from '../../api/common.js';
import { MESSAGE_BODY_MAX, VIEW_ONCE_DAYS } from '../../api/chat.js';
import { isStorableText } from '../../api/social.js';
import { messageFlags, messageKind } from '../../codes.js';
import { callLineOf, decodeCallLineBody } from '../calls/callLine.js';
import { cautionOf } from './cautions.js';
import { decodeGifBody, gifMediaUrl } from './gif.js';
import { decodeImageBody, decodeVoiceBody } from './media.js';
import { idTime } from '../../ids.js';
import type { PublicIds } from '../ids/publicId.js';
import { StreamEntryError } from '../social/streams.js';

/**
 * Messages as they are stored (the `messages` row, a `wb:msg` entry) and as
 * they are sent (the wire `Message`), and the `wb:msg` entry codec.
 *
 * A `wb:msg` entry carries `id`, `m` (match), `s` (sender), `k` (kind code),
 * `r` (ref id or empty), `f` (flags) and, only when the message has one,
 * `b` (the body; an empty body is a removed reaction). Ids are raw decimal
 * ids. The main stream is never trimmed by length: the writer trims it by
 * MINID once its rows are durable.
 */

const ID = /^[1-9][0-9]{0,18}$/;

export const KIND = {
  text: messageKind.code('text'),
  image: messageKind.code('image'),
  voice: messageKind.code('voice'),
  gif: messageKind.code('gif'),
  call: messageKind.code('call'),
  likeNote: messageKind.code('like_note'),
  reaction: messageKind.code('reaction'),
  unsend: messageKind.code('unsend'),
} as const;

export const FLAG = {
  risky: messageFlags.code('risky'),
  hidden: messageFlags.code('hidden'),
  warned: messageFlags.code('warned'),
  bodyRemoved: messageFlags.code('body_removed'),
  viewOnce: messageFlags.code('view_once'),
  viewOnceOpened: messageFlags.code('view_once_opened'),
  viewOnceCleared: messageFlags.code('view_once_cleared'),
  harsh: messageFlags.code('harsh'),
} as const;

/** One message as the database row holds it (ids as decimal strings). */
export interface StoredMessage {
  id: string;
  matchId: string;
  senderId: string;
  refId: string | null;
  kind: number;
  flags: number;
  body: string | null;
}

/** What a stored message changes in the conversation list: its preview, order and unread count, or nothing. */
export type ListEffect = 'news' | 'reaction' | 'unsend';

export function listEffectOf(kind: number): ListEffect {
  if (kind === KIND.reaction) return 'reaction';
  if (kind === KIND.unsend) return 'unsend';
  return 'news';
}

// ─── wb:msg entries ───────────────────────────────────────────────────────

export function messageEntryFields(m: StoredMessage): string[] {
  const fields = ['id', m.id, 'm', m.matchId, 's', m.senderId, 'k', String(m.kind), 'r', m.refId ?? '', 'f', String(m.flags)];
  if (m.body !== null) fields.push('b', m.body);
  return fields;
}

function idField(fields: Record<string, string>, name: string): string {
  const value = fields[name];
  if (value === undefined || !ID.test(value)) throw new StreamEntryError('wb:msg', name);
  return value;
}

/**
 * A `wb:msg` entry; a malformed one throws {@link StreamEntryError} (the
 * writer dead-letters it). Entries come only from the send script, whose
 * inputs the API validated, so a malformed entry is a bug, never user data
 * that could be fixed by dropping a field.
 */
export function parseMessageEntry(fields: Record<string, string>): StoredMessage {
  const kind = Number(fields['k']);
  if (!Number.isInteger(kind) || kind < 1 || kind > 8) throw new StreamEntryError('wb:msg', 'k');
  const flags = Number(fields['f'] ?? '0');
  if (!Number.isInteger(flags) || flags < 0 || flags > 255) throw new StreamEntryError('wb:msg', 'f');
  const ref = fields['r'];
  if (ref !== undefined && ref !== '' && !ID.test(ref)) throw new StreamEntryError('wb:msg', 'r');
  const body = fields['b'] ?? null;
  if (body !== null && !isStorableText(body, MESSAGE_BODY_MAX)) throw new StreamEntryError('wb:msg', 'b');
  const m: StoredMessage = {
    id: idField(fields, 'id'),
    matchId: idField(fields, 'm'),
    senderId: idField(fields, 's'),
    refId: ref ? ref : null,
    kind,
    flags,
    body,
  };
  // The table's own checks, so one entry never fails a whole batch.
  const needsRef: readonly number[] = [KIND.image, KIND.voice, KIND.call, KIND.reaction, KIND.unsend];
  const needsBody: readonly number[] = [KIND.text, KIND.gif, KIND.likeNote, KIND.reaction];
  if (needsRef.includes(kind) && m.refId === null) {
    throw new StreamEntryError('wb:msg', 'r');
  }
  if (needsBody.includes(kind) && body === null && (flags & FLAG.bodyRemoved) === 0) {
    throw new StreamEntryError('wb:msg', 'b');
  }
  return m;
}

// ─── The wire ─────────────────────────────────────────────────────────────

export interface MessageRenderContext {
  publicIds: Pick<PublicIds, 'user'>;
  /** The media origin GIF files are served from (`https://host`); absent or null: a GIF carries its id only. */
  gifOrigin?: string | null | undefined;
  /** How view-once photos read; absent: the row's own marks, `VIEW_ONCE_DAYS` and the clock. */
  viewOnce?: ViewOnceRead | undefined;
  /**
   * Whether a text holds a banned term of the messages scope, for a like
   * note's caution worked out on read ({@link cautionOf}); absent: only its
   * risky patterns count.
   */
  harsh?: ((text: string) => boolean) | undefined;
}

// ─── View-once photos ─────────────────────────────────────────────────────

/** The `vo:<mediaId>` value the expiry sweep writes (an opening writes its time in ms). */
export const VIEW_ONCE_EXPIRED_MARK = 'x';

export interface ViewOnceRead {
  /** `vo:<mediaId>` values read for these messages, by media id (absent: none read). */
  marks?: ReadonlyMap<string, string> | undefined;
  /** `chat.view_once_days`. */
  days?: number | undefined;
  /** The clock, ms. */
  now?: number | undefined;
  /** The messages are the list's copies (`lm:`), which keep no photo's body: the flag alone says view-once. */
  listCopy?: boolean | undefined;
}

/** Whether a stored message is a view-once photo: flag 16, or `"vo":1` in its body. */
export function isViewOnce(m: Pick<StoredMessage, 'kind' | 'flags' | 'body'>): boolean {
  if (m.kind !== KIND.image) return false;
  return (m.flags & FLAG.viewOnce) !== 0 || decodeImageBody(m.body)?.viewOnce === true;
}

export type ViewOnceState = 'new' | 'opened' | 'expired';

/** The opening time a `vo:` value records, or null (none, or the sweep's mark). */
export function viewOnceOpenedAt(mark: string | null | undefined): number | null {
  if (!mark || !/^[1-9][0-9]{0,15}$/.test(mark)) return null;
  return Number(mark);
}

/**
 * Where a view-once photo stands. Opened: flag 32, or a `vo:` mark holding
 * a time. Expired: never opened, and swept (flag 64 or the `x` mark) or
 * older than `chat.view_once_days`.
 */
export function viewOnceStateOf(m: Pick<StoredMessage, 'id' | 'flags' | 'refId'>, read: ViewOnceRead = {}): ViewOnceState {
  const mark = m.refId ? read.marks?.get(m.refId) : undefined;
  if ((m.flags & FLAG.viewOnceOpened) !== 0 || viewOnceOpenedAt(mark) !== null) return 'opened';
  if ((m.flags & FLAG.viewOnceCleared) !== 0 || mark === VIEW_ONCE_EXPIRED_MARK) return 'expired';
  const days = read.days ?? VIEW_ONCE_DAYS;
  const now = read.now ?? Date.now();
  return now - idTime(m.id).getTime() >= days * 86_400_000 ? 'expired' : 'new';
}

/**
 * A stored message as either member reads it. A message hidden by
 * moderation, or whose body was removed after an unsend, keeps no text; a
 * call line becomes its `call` part; a text message or a like note may
 * carry a `caution` ({@link cautionOf}, from its flags and the body given
 * here).
 */
export function messageOf(ctx: MessageRenderContext, m: StoredMessage, extra: { clientId?: string | undefined } = {}): Message {
  const kind = messageKind.name(m.kind);
  const at = wireTime(idTime(m.id));
  const message: Message = {
    id: m.id,
    conversationId: m.matchId,
    senderId: ctx.publicIds.user.encode(m.senderId),
    kind,
    at,
  };
  if (extra.clientId) message.clientId = extra.clientId;
  if (m.refId) message.refId = m.refId;
  const hidden = (m.flags & (FLAG.hidden | FLAG.bodyRemoved)) !== 0;
  if (m.kind === KIND.call) {
    // The call line's summary (the calls module writes it); a body that is not one shows as a plain call line.
    const line = decodeCallLineBody(m.body);
    if (line && m.refId) message.call = callLineOf(m.refId, line, message.senderId);
  } else if (m.kind === KIND.voice) {
    // The recording is named by `media.id` (the row's ref), never as a reply; a removed one has no media.
    delete message.refId;
    const voice = hidden ? null : decodeVoiceBody(m.body);
    if (voice && m.refId) message.media = { id: m.refId, mime: voice.mime, durationMs: voice.durationMs };
  } else if (m.kind === KIND.image) {
    // The photo is named by `media.id` (the row's ref), never as a reply; a removed one has no media.
    delete message.refId;
    const image = hidden ? null : decodeImageBody(m.body);
    // A history page gives a taken-back photo without its body (no media), a list's copy never has one.
    if (!hidden && m.refId && isViewOnce(m) && (image !== null || ctx.viewOnce?.listCopy === true)) {
      // Its size and placeholder stay on the server; the file is opened once, through its own route.
      const state = viewOnceStateOf(m, ctx.viewOnce);
      message.media = { id: m.refId, mime: 'image/webp', viewOnce: true };
      if (state === 'opened') message.media.opened = true;
      if (state === 'expired') message.media.expired = true;
    } else if (image && m.refId) {
      message.media = { id: m.refId, mime: image.mime, w: image.width, h: image.height, blurhash: image.blurhash };
    }
  } else if (m.kind === KIND.gif) {
    // The body is the id; the file is the media host's (`/gif/<id>/anim`), sized by the stored `<w>x<h>`.
    // A body sent before ids were checked is shown as it was stored.
    const gif = hidden ? null : decodeGifBody(m.body);
    if (gif) {
      message.body = gif.id;
      if (ctx.gifOrigin) {
        const size = gif.w !== undefined && gif.h !== undefined ? { w: gif.w, h: gif.h } : {};
        message.media = { url: gifMediaUrl(ctx.gifOrigin, gif.id, 'anim'), mime: 'image/webp', ...size };
      }
    } else if (!hidden && m.body !== null) {
      message.body = m.body;
    }
  } else if (!hidden && m.body !== null) {
    message.body = m.body;
  }
  const caution = cautionOf(m, ctx.harsh);
  if (caution) message.caution = caution;
  return messageSchema.parse(message);
}

/** The list preview of a body: its first 64 code points. */
export const PREVIEW_CHARS = 64;

export function previewOf(m: Pick<StoredMessage, 'kind' | 'body'>): string {
  // A recording's summary is not text: the list names the kind.
  if (m.body === null || m.kind === KIND.voice || m.kind === KIND.image) return '';
  // A call line's summary is short and the list renders it whole; so is a GIF's `<id> <w>x<h>`, which the list's media needs.
  if (m.kind === KIND.call || m.kind === KIND.gif) return m.body;
  const chars = [...m.body];
  return chars.length <= PREVIEW_CHARS ? m.body : chars.slice(0, PREVIEW_CHARS).join('');
}
