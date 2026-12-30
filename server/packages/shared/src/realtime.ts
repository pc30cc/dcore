import { z } from 'zod';
import { messageRequestTextSchema } from './api/chat.js';
import {
  callSchema,
  conversationSchema,
  entitlementsSchema,
  idSchema,
  likeKindSchema,
  messageCautionSchema,
  messageSchema,
  moderationActionSchema,
  peerSummarySchema,
  photoStatusSchema,
  publicUidSchema,
  requestPeerSchema,
  textStateSchema,
  timeSchema,
} from './api/common.js';
import { accountStatusSchema } from './api/common.js';
import { profileReviewSchema } from './api/me.js';
import { faceCheckStateSchema } from './faceCheck.js';

/**
 * Realtime events on a user's personal channel (`user:#<publicUid>`).
 *
 *     { "t": "message", "v": 1, "id": "1287390234923417600", "at": "2026-11-06T09:14:03.120Z", "d": { … } }
 *
 * `id` is the event's own id (the message id for `message`): the Centrifugo
 * idempotency key and the client's dedupe key. An event is published after
 * the change is durable. Events both people of a pair receive are broadcast
 * with identical data, so they carry only what the peer may see: never
 * moderation flags, scores, report state, devices, locations, raw ids,
 * e-mails or phone numbers.
 */

export const ENVELOPE_VERSION = 1;

/** The payload (`d`) of each event type. */
export const realtimePayloads = {
  /** To both members. The receiver writes it locally; no re-read. */
  message: messageSchema,
  /** `readUpTo` reaches the peer only with read receipts; `deliveredUpTo` only when the reader shows online. */
  receipt: z.object({
    conversationId: idSchema,
    by: publicUidSchema,
    readUpTo: idSchema.optional(),
    deliveredUpTo: idSchema.optional(),
  }),
  /** To the peer, not kept in history; shown for 5 s. */
  typing: z.object({ conversationId: idSchema, by: publicUidSchema }),
  conversation: z.object({ conversation: conversationSchema, reason: z.enum(['matched', 'accepted', 'updated']) }),
  /** Unmatch, block, ban and deletion look the same. */
  conversation_end: z.object({ conversationId: idSchema }),
  /** To both members: the recipient opened a view-once photo (its bubble now reads "opened"). */
  message_opened: z.object({ conversationId: idSchema, messageId: idSchema }),
  /** `from` only with see_likes, or for a super like. */
  like: z.object({ total: z.number().int().nonnegative(), kind: likeKindSchema, from: peerSummarySchema.optional() }),
  /** `from`, `texts` and `caution` as the inbox shows them; sent again, whole, for each text added to the request. */
  request: z.object({
    request: z.object({ id: idSchema, from: requestPeerSchema, body: z.string(), texts: z.array(messageRequestTextSchema).optional(), caution: messageCautionSchema.optional(), at: timeSchema }),
  }),
  /** Every state move of a call, to both. */
  call: callSchema,
  /**
   * The entitlements as a session of one store build sees them (`store`;
   * absent for a view of no store). A device of the other build treats the
   * event as a hint and reads `GET /v1/me/entitlements` again.
   */
  entitlement: entitlementsSchema.extend({ store: z.enum(['play', 'bazaar']).optional() }),
  /** Moderation results of the person's own profile. */
  profile: z.object({
    photo: z.object({ id: idSchema, status: photoStatusSchema, rejectReason: z.string().optional() }).optional(),
    /** The profile video's outcome: the same shape as `photo`. */
    video: z.object({ id: idSchema, status: photoStatusSchema, rejectReason: z.string().optional() }).optional(),
    textState: textStateSchema.optional(),
    /** While `textState` is rejected: why, in the person's language. */
    textRejectReason: z.string().optional(),
    /** The team replaced the display name (`name`): why, in the person's language. */
    name: z.string().optional(),
    nameRejectReason: z.string().optional(),
    /** The opening question's outcome (its text is in `GET /v1/me/opener`). */
    opener: z.object({ status: textStateSchema, rejectReason: z.string().optional() }).optional(),
    prompts: z
      .array(z.object({ position: z.number().int().min(0).max(2), status: textStateSchema, rejectReason: z.string().optional() }))
      .optional(),
    /** Where the face check stands now, in the words of `GET /v1/me/verification` (which holds the reason of a no). */
    verification: faceCheckStateSchema.optional(),
    /** The team decided on a profile waiting for review: what to change, or why it was not accepted. */
    review: profileReviewSchema.optional(),
  }),
  /**
   * The account's state moved: the client refreshes `GET /v1/me`. `moderation`
   * is the action behind the move.
   */
  account: z.object({
    status: accountStatusSchema,
    moderation: moderationActionSchema.optional(),
    export: z.object({ url: z.url({ protocol: /^https?$/ }), expiresAt: timeSchema }).optional(),
  }),
  /** A request of the person's moved: `reply` when the team answered it (the app's unread dot), false for a status change alone. */
  support: z.object({ ticketId: idSchema, at: timeSchema, reply: z.boolean() }),
  /** Broadcast by the worker after a config change. */
  config: z.object({ v: z.number().int().nonnegative() }),
  /**
   * On `news:#<publicUid>` alone, to a phone's quiet connection: a push waits
   * for it (`id` is the push's own); it asks `GET /v1/devices/current/news`.
   */
  news: z.object({}),
} as const;

export type RealtimeEventType = keyof typeof realtimePayloads;
export const realtimeEventTypes = Object.keys(realtimePayloads) as RealtimeEventType[];
export type RealtimePayload<T extends RealtimeEventType> = z.infer<(typeof realtimePayloads)[T]>;

/** Events that are not kept in the channel history (Centrifugo `skip_history`). */
export const ephemeralEventTypes: ReadonlySet<RealtimeEventType> = new Set(['typing', 'news']);

export interface RealtimeEnvelope<T extends RealtimeEventType = RealtimeEventType> {
  t: T;
  v: typeof ENVELOPE_VERSION;
  id: string;
  at: string;
  d: RealtimePayload<T>;
}

const envelopeBase = z.object({
  v: z.literal(ENVELOPE_VERSION),
  id: idSchema,
  at: timeSchema,
});

/** One schema per event type, discriminated on `t`. */
export const realtimeEnvelopeSchema = z.discriminatedUnion(
  't',
  realtimeEventTypes.map((t) => envelopeBase.extend({ t: z.literal(t), d: realtimePayloads[t] })) as unknown as [
    z.ZodObject,
    ...z.ZodObject[],
  ],
);

/**
 * Builds an envelope, validating the payload against its schema, so a
 * publisher cannot send a field the contract does not have (zod strips
 * unknown keys; a missing or wrong field throws).
 */
export function realtimeEnvelope<T extends RealtimeEventType>(
  t: T,
  id: string,
  at: Date | number,
  d: z.input<(typeof realtimePayloads)[T]>,
): RealtimeEnvelope<T> {
  const payload = realtimePayloads[t].parse(d) as RealtimePayload<T>;
  return { t, v: ENVELOPE_VERSION, id: idSchema.parse(id), at: new Date(at).toISOString(), d: payload };
}
