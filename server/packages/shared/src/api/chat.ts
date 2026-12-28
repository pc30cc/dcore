import { z } from 'zod';
import { requestStatus } from '../codes.js';
import { cursorSchema } from '../pagination.js';
import { conversationSchema, idSchema, messageCautionSchema, messageSchema, publicUidSchema, requestPeerSchema, timeSchema } from './common.js';
import { uploadTargetSchema } from './photos.js';
import { CONTROL_CHARACTERS, conversationParamsSchema } from './social.js';

/**
 * Messages of a conversation (`/v1/conversations/:id/...`) and message
 * requests (`/v1/message-requests`).
 */

/** The longest body `messages.body` holds; `chat.max_body_chars` (app_config) is the limit a send meets. */
export const MESSAGE_BODY_MAX = 4_000;
/** A message request's body, as `message_requests.body` allows. */
export const REQUEST_BODY_MAX = 2_000;
/** A reaction is an emoji (or a short sequence of them). */
export const REACTION_MAX = 16;
/** A GIF is its provider's id. */
export const GIF_ID_MAX = 200;
export const MESSAGES_PAGE_DEFAULT = 50;
export const MESSAGES_PAGE_MAX = 200;

/** The sender's id for one message for its whole life: a resend with the same one never makes a second message. */
export const clientIdSchema = z.uuid();

const storable = (text: string) => !CONTROL_CHARACTERS.test(text);

export const messagesQuerySchema = z
  .object({
    /** An older page: the messages before this id. */
    before: idSchema.optional(),
    /** A catch-up: the messages after this id (the stored `syncCursor`). */
    after: idSchema.optional(),
    limit: z.coerce.number().int().min(1).max(MESSAGES_PAGE_MAX).default(MESSAGES_PAGE_DEFAULT),
  })
  .refine((q) => q.before === undefined || q.after === undefined, { message: 'before and after do not go together', path: ['after'] });
export type MessagesQuery = z.infer<typeof messagesQuerySchema>;

/**
 * A page of a conversation, oldest first. `syncCursor` is the position
 * below which every message is durable: min(the newest id returned, the
 * write-behind watermark - 1). A client stores it (never the newest id it
 * saw) and asks `after=<syncCursor>` next time, so messages that reach the
 * database late are still fetched; repeats are dropped by id.
 */
export const messagesPageSchema = z.object({
  items: z.array(messageSchema),
  hasMore: z.boolean(),
  syncCursor: idSchema,
  readCursors: z.object({
    /** Absent while the reader has read nothing. */
    me: idSchema.optional(),
    /** Only when the reader has read receipts. */
    peer: idSchema.optional(),
  }),
  /** How far the peer's devices received this person's messages; only while the peer shows online. */
  peerDeliveredId: idSchema.optional(),
});
export type MessagesPage = z.infer<typeof messagesPageSchema>;

/** Kinds a client may send. */
export const sendableKindSchema = z.enum(['text', 'gif', 'reaction', 'unsend', 'image', 'voice']);
export type SendableKind = z.infer<typeof sendableKindSchema>;

export const sendMessageSchema = z
  .object({
    clientId: clientIdSchema,
    kind: sendableKindSchema,
    body: z.string().max(MESSAGE_BODY_MAX).refine(storable, { message: 'a message holds no control characters' }).optional(),
    /** The replied message (text), the message reacted to (reaction) or taken back (unsend). */
    refId: idSchema.optional(),
    mediaId: idSchema.optional(),
    /** The token of a `confirm_required` answer: send anyway. */
    confirm: z.string().min(1).max(200).optional(),
    /** A photo the recipient can open once. */
    viewOnce: z.literal(true).optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    switch (m.kind) {
      case 'text':
        if (m.body === undefined || m.body.trim().length === 0) issue('body', 'a text message has a body');
        break;
      case 'gif':
        if (m.body === undefined || !/^[A-Za-z0-9._:/-]{1,200}$/.test(m.body)) issue('body', 'a GIF names its provider id');
        break;
      case 'reaction':
        if (m.refId === undefined) issue('refId', 'a reaction names the message');
        if (m.body !== undefined && [...m.body].length > REACTION_MAX) issue('body', 'a reaction is an emoji');
        break;
      case 'unsend':
        if (m.refId === undefined) issue('refId', 'an unsend names the message');
        if (m.body !== undefined) issue('body', 'an unsend has no body');
        break;
      case 'image':
      case 'voice':
        if (m.mediaId === undefined) issue('mediaId', 'a media message names its upload');
        if (m.body !== undefined) issue('body', 'a media message has no body');
        if (m.refId !== undefined) issue('refId', 'a media message replies to nothing');
        break;
    }
    if (m.viewOnce !== undefined && m.kind !== 'image') issue('viewOnce', 'only a photo is shown once');
  });
export type SendMessage = z.infer<typeof sendMessageSchema>;

// ─── Media messages ───────────────────────────────────────────────────────

/**
 * A voice or photo message: `POST /v1/conversations/:id/media` hands out a
 * presigned PUT for one file (its type, size and, for a recording, length
 * are what the send is held to), the app uploads it, then sends a `voice` or
 * `image` message naming `mediaId`. Its members fetch it through
 * `GET /v1/conversations/:id/media/:mediaId`, a short-lived link; the
 * message itself carries no URL.
 *
 * A photo is checked and re-encoded by the send: turned upright, made to
 * fit {@link IMAGE_MAX_SIDE}, written as WebP without any metadata (no EXIF,
 * so no position), with a blurhash for the bubble while it loads. What the
 * other person fetches is that copy, never the uploaded file.
 */
export const VOICE_MIN_MS = 500;
export const VOICE_MAX_MS = 120_000;
/** Two minutes at up to 128 kbit/s, with the container's own bytes. */
export const VOICE_MAX_BYTES = 2_500_000;
/** The smallest file that can hold half a second of audio and its header. */
export const VOICE_MIN_BYTES = 64;
/** AAC in an MPEG-4 container (`.m4a`) or Opus in Ogg. */
export const voiceMimes = ['audio/mp4', 'audio/ogg'] as const;
export const voiceMimeSchema = z.enum(voiceMimes);
export type VoiceMime = z.infer<typeof voiceMimeSchema>;

/** A photo as the app sends it: already scaled down and compressed, so a few hundred KB. */
export const IMAGE_MAX_BYTES = 4_000_000;
/** The smallest file that can hold a picture and its header. */
export const IMAGE_MIN_BYTES = 128;
/** The long side of what is kept: larger photos are scaled down to fit. */
export const IMAGE_MAX_SIDE = 1600;
/** Neither side of a photo may be shorter than this (a strip of pixels is not a photo). */
export const IMAGE_MIN_SIDE = 16;
export const imageMimes = ['image/jpeg', 'image/webp'] as const;
export const imageMimeSchema = z.enum(imageMimes);
export type ImageMime = z.infer<typeof imageMimeSchema>;

export const chatMediaUploadSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('voice'),
    mime: voiceMimeSchema,
    bytes: z.number().int().min(VOICE_MIN_BYTES).max(VOICE_MAX_BYTES),
    durationMs: z.number().int().min(VOICE_MIN_MS).max(VOICE_MAX_MS),
  }),
  z.object({
    kind: z.literal('image'),
    mime: imageMimeSchema,
    bytes: z.number().int().min(IMAGE_MIN_BYTES).max(IMAGE_MAX_BYTES),
  }),
]);
export type ChatMediaUpload = z.infer<typeof chatMediaUploadSchema>;

export const chatMediaTicketSchema = z.object({
  mediaId: idSchema,
  upload: uploadTargetSchema,
});
export type ChatMediaTicket = z.infer<typeof chatMediaTicketSchema>;

export const chatMediaParamsSchema = conversationParamsSchema.extend({ mediaId: idSchema });

/**
 * `POST /v1/conversations/:id/media/:mediaId/open`: the recipient's one look at a view-once photo, as a
 * {@link chatMediaLinkSchema} valid for {@link VIEW_ONCE_LINK_SECONDS}. A second open answers 410
 * `view_once_opened`; one past the window, 410 `view_once_expired`.
 */
export const VIEW_ONCE_LINK_SECONDS = 60;
/** How long a view-once photo waits to be opened. */
export const VIEW_ONCE_DAYS = 14;

/** Where a member reads a conversation's recording or photo for a few minutes. */
export const chatMediaLinkSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
  expiresAt: timeSchema,
});
export type ChatMediaLink = z.infer<typeof chatMediaLinkSchema>;

/** 201 for a new message, 200 with the same message for a retry with the same client id. */
export const sentMessageSchema = z.object({ message: messageSchema });
export type SentMessage = z.infer<typeof sentMessageSchema>;

export const receiptsSchema = z
  .object({ readUpTo: idSchema.optional(), deliveredUpTo: idSchema.optional() })
  .refine((r) => r.readUpTo !== undefined || r.deliveredUpTo !== undefined, { message: 'a receipt moves at least one pointer', path: ['readUpTo'] });
export type Receipts = z.infer<typeof receiptsSchema>;

export const conversationPatchSchema = z
  .object({ allowCalls: z.boolean().optional(), muted: z.boolean().optional() })
  .refine((p) => p.allowCalls !== undefined || p.muted !== undefined, { message: 'nothing to change', path: ['allowCalls'] });
export type ConversationPatch = z.infer<typeof conversationPatchSchema>;

export const conversationBodySchema = z.object({ conversation: conversationSchema });
export type ConversationBody = z.infer<typeof conversationBodySchema>;

// ─── Message requests ─────────────────────────────────────────────────────

export const requestStatusSchema = requestStatus.schema;

export const messageRequestCreateSchema = z.object({
  to: publicUidSchema,
  body: z
    .string()
    .trim()
    .min(1)
    .max(REQUEST_BODY_MAX)
    .refine(storable, { message: 'a message holds no control characters' }),
  clientId: clientIdSchema,
});
export type MessageRequestCreate = z.infer<typeof messageRequestCreateSchema>;

/** The most texts a sender may add to a request after its body, while it waits. */
export const REQUEST_TEXTS_MAX = 9;

/** One more text in a request that waits for its answer (`POST /v1/message-requests/:id/messages`): a request's body and quota. */
export const messageRequestTextCreateSchema = messageRequestCreateSchema.omit({ to: true });
export type MessageRequestTextCreate = z.infer<typeof messageRequestTextCreateSchema>;

/** A text the sender added after the request's body; `caution` as the request's own (the recipient's side only). */
export const messageRequestTextSchema = z.object({
  id: idSchema,
  body: z.string(),
  caution: messageCautionSchema.optional(),
  at: timeSchema,
});
export type MessageRequestText = z.infer<typeof messageRequestTextSchema>;

/** A request as its sender sees it right after sending. */
export const sentRequestSchema = z.object({
  id: idSchema,
  to: requestPeerSchema,
  body: z.string(),
  /** What was added after the body, oldest first; absent when nothing was. */
  texts: z.array(messageRequestTextSchema).optional(),
  status: requestStatusSchema,
  at: timeSchema,
});
export type SentRequest = z.infer<typeof sentRequestSchema>;

export const sentRequestBodySchema = z.object({ request: sentRequestSchema });

/**
 * A request in a box: `peer` is the other side (the sender in the inbox, the
 * recipient in sent). Only the inbox's sender carries the
 * card's keys of {@link requestPeerSchema}; the sent box's recipient is a
 * plain summary with their presence. A decline is never shown to the sender: it reads as pending, and
 * as expired once a pending request would have expired. `caution` (inbox
 * only) is the body's for its recipient, as a message's: `harsh` for a
 * banned term let through, else the first of money, link, contact the body
 * matches.
 */
export const messageRequestItemSchema = z.object({
  id: idSchema,
  peer: requestPeerSchema,
  body: z.string(),
  /** What the sender added after the body, oldest first; absent when nothing was. */
  texts: z.array(messageRequestTextSchema).optional(),
  status: requestStatusSchema,
  caution: messageCautionSchema.optional(),
  at: timeSchema,
});
export type MessageRequestItem = z.infer<typeof messageRequestItemSchema>;

export const messageRequestsQuerySchema = z.object({
  box: z.enum(['inbox', 'sent']).default('inbox'),
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const messageRequestsPageSchema = z.object({
  items: z.array(messageRequestItemSchema),
  nextCursor: cursorSchema.nullable(),
});
export type MessageRequestsPage = z.infer<typeof messageRequestsPageSchema>;

export const messageRequestParamsSchema = z.object({ id: idSchema });
