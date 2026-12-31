import { z } from 'zod';
import type { accountStatus } from '../codes.js';
import {
  appStores,
  callKind,
  callOutcome,
  gender,
  intention,
  likeKind,
  matchSource,
  messageKind,
  photoStatus,
  textState,
  visibleModerationKinds,
  appealStatus,
  walletItem,
} from '../codes.js';
import { profileLinksSchema } from '../profileLinks.js';
import { templateChoiceSchema } from '../templates.js';

/**
 * The objects many routes share (wire format: JSON, camelCase, lowercase
 * enum strings). Response objects leave out what is unknown instead of
 * sending `null`, unless a field is documented as nullable; requests say
 * "clear this" with an explicit `null` where a route allows it.
 *
 * Ids: a user is only ever named by its {@link publicUidSchema}; every other
 * id is a decimal string (JSON numbers above 2^53 lose precision in
 * JavaScript).
 */

/** A user's public id: base32 (RFC 4648, lowercase, no padding) of a keyed permutation of the user id. */
export const PUBLIC_UID_PATTERN = /^[a-z2-7]{13}$/;
export const publicUidSchema = z.string().regex(PUBLIC_UID_PATTERN, 'must be a public user id');
export type PublicUid = z.infer<typeof publicUidSchema>;

/** Every other id (match, message, photo, call, report, purchase, action): a positive 63-bit integer in decimal. */
export const ID_PATTERN = /^[1-9][0-9]{0,18}$/;
export const idSchema = z
  .string()
  .regex(ID_PATTERN, 'must be a decimal id')
  .refine((value) => value.length < 19 || value <= '9223372036854775807', 'must fit in 63 bits');
export type Id = z.infer<typeof idSchema>;

/** RFC 3339 UTC with milliseconds, `2026-11-06T09:14:03.120Z`. */
export const timeSchema = z.iso.datetime({ offset: false, precision: 3 });
export type Time = z.infer<typeof timeSchema>;

/** Formats a time as the wire wants it. */
export function wireTime(value: Date | number): Time {
  return new Date(value).toISOString();
}

/** A calendar date, `1995-04-02` (the birth date, and nothing else). */
export const dateSchema = z.iso.date();

/** ISO 3166-1 alpha-2, upper case. */
export const countrySchema = z.string().regex(/^[A-Z]{2}$/, 'must be an ISO 3166-1 alpha-2 country code');

export const genderSchema = gender.schema;
export const intentionSchema = intention.schema;
export const appStoreNameSchema = z.enum(appStores);
/** The account states a client is told about (a purged account cannot sign in); a test holds it to the code table. */
export const accountStatusSchema = z.enum([
  'onboarding',
  'pending_review',
  'active',
  'snoozed',
  'suspended',
  'banned',
  'deleted',
] as const satisfies readonly (typeof accountStatus.names)[number][]);
export const photoStatusSchema = photoStatus.schema;
export const textStateSchema = textState.schema;
export const messageKindSchema = messageKind.schema;
export const callKindSchema = callKind.schema;
export const callOutcomeSchema = callOutcome.schema;
export const likeKindSchema = likeKind.schema;
export const conversationSourceSchema = matchSource.schema;
export const walletItemSchema = walletItem.schema;

/** Media and CDN links: https in production; http is accepted for a local development CDN. */
export const httpUrl = z.url({ protocol: /^https?$/ });

/** `true` or absent: flags that are only sent when set. */
const onlyTrue = z.literal(true).optional();

/** An approved photo: signed CDN URL (valid 24 h, aligned to day boundaries), size, blurhash. */
export const photoSchema = z.object({
  id: idSchema,
  w: z.number().int().positive(),
  h: z.number().int().positive(),
  blurhash: z.string().max(64),
  url: httpUrl,
  /** The same picture 640 and 320 pixels wide, where a card carries them: a tile or a face needs no more. */
  small: httpUrl.optional(),
  thumb: httpUrl.optional(),
});
export type Photo = z.infer<typeof photoSchema>;

/**
 * The profile's short video as a card shows it: approved only, and only
 * while the switch is on. `url` (MP4) and `posterUrl` (WebP) are signed like
 * the photo URLs.
 */
export const profileVideoSchema = z.object({
  url: httpUrl,
  posterUrl: httpUrl,
  w: z.number().int().positive(),
  h: z.number().int().positive(),
  durationMs: z.number().int().positive(),
  blurhash: z.string().max(64).optional(),
});
export type ProfileVideo = z.infer<typeof profileVideoSchema>;

export const peerSummarySchema = z.object({
  id: publicUidSchema,
  name: z.string(),
  photo: photoSchema.nullable(),
  verified: z.boolean(),
});
export type PeerSummary = z.infer<typeof peerSummarySchema>;

/** A city of the server's bundled table (GeoNames ids). */
export const citySchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  country: countrySchema.optional(),
  /** Its province, in the reader's language, where the city table knows one. */
  region: z.string().min(1).optional(),
});
export type City = z.infer<typeof citySchema>;

/** A rounded distance between cell centres; below 2 km the floor is shown with `lessThan`. */
export const distanceSchema = z.object({
  km: z.number().int().nonnegative(),
  lessThan: onlyTrue,
});

/**
 * The sender of a message request as the recipient sees them: the summary,
 * plus what the sender's card would show the recipient. `age` and
 * `distance` follow the card's rules (absent when hidden; no distance while
 * either cell is unknown); `superliked` only for a pending super like of the
 * recipient inside the likes window, never for a plain like.
 */
export const requestPeerSchema = peerSummarySchema.extend({
  /** `online` and `lastSeenAt` as in a conversation: only while the person shows them. */
  online: onlyTrue,
  lastSeenAt: timeSchema.optional(),
  age: z.number().int().min(18).optional(),
  distance: distanceSchema.optional(),
  superliked: onlyTrue,
});
export type RequestPeer = z.infer<typeof requestPeerSchema>;

export const profilePromptSchema = z.object({
  promptId: z.number().int().positive(),
  answer: z.string().optional(),
  audioMs: z.number().int().positive().optional(),
  audioUrl: httpUrl.optional(),
});

/** One answered field; which value is set follows the field's kind. */
export const profileFieldValueSchema = z.object({
  fieldId: z.number().int().positive(),
  option: z.number().int().min(1).max(255).optional(),
  options: z.array(z.number().int().min(1).max(255)).optional(),
  number: z.number().int().optional(),
  /** A text field's words, a country field's code, a place field's code (`p:4`, `c:112931`). */
  text: z.string().optional(),
  /** What a place field's code is called, in the reader's language. */
  place: z.string().optional(),
});

/**
 * Someone else's profile. Never contains the birth date, a cell, coordinates,
 * a phone number or anything a moderator has not approved.
 */
export const profileCardSchema = z.object({
  id: publicUidSchema,
  /** The card version: a newer one replaces a cached card. */
  v: z.number().int().positive(),
  name: z.string(),
  age: z.number().int().min(18).optional(),
  gender: genderSchema,
  verified: z.boolean(),
  intention: intentionSchema.optional(),
  job: z.string().optional(),
  about: z.string().optional(),
  city: citySchema.pick({ id: true, name: true }).optional(),
  traveling: onlyTrue,
  distance: distanceSchema.optional(),
  /** It is their birthday today and they show it. The date itself is never sent. */
  birthday: onlyTrue,
  activeRecently: onlyTrue,
  /** Only with the see-likes feature, or when it was a super like. */
  likesYou: onlyTrue,
  superliked: onlyTrue,
  photos: z.array(photoSchema),
  /** Approved and while the switch is on; absent otherwise. */
  video: profileVideoSchema.optional(),
  prompts: z.array(profilePromptSchema),
  fields: z.array(profileFieldValueSchema),
});
export type ProfileCard = z.infer<typeof profileCardSchema>;

/**
 * A card as `GET /v1/profiles/:publicUid` answers it: the card, plus the
 * person's `links` while the viewer and they share an active conversation
 * (only the kinds the configuration has on; absent when none). The lists,
 * the deck and Explore answer {@link profileCardSchema}, which has no
 * `links`: a serializer of theirs drops the key.
 */
export const openedProfileCardSchema = profileCardSchema.extend({
  links: profileLinksSchema.optional(),
});
export type OpenedProfileCard = z.infer<typeof openedProfileCardSchema>;

/**
 * One of the account's own photos, in any state. Size, blurhash and URL are
 * absent while it is processing; `rejectReason` is the text the uploader reads.
 */
export const ownPhotoSchema = z.object({
  id: idSchema,
  position: z.number().int().min(0).max(8),
  status: photoStatusSchema,
  rejectReason: z.string().optional(),
  w: z.number().int().positive().optional(),
  h: z.number().int().positive().optional(),
  blurhash: z.string().max(64).optional(),
  url: httpUrl.optional(),
});
export type OwnPhoto = z.infer<typeof ownPhotoSchema>;

/**
 * The account's own short video, in any state. Length, size and blurhash
 * are absent while it is processing; `url` and `posterUrl` (signed) are
 * present while its files exist (review and approved), never once rejected;
 * `rejectReason` is the text the uploader reads.
 */
export const ownVideoSchema = z.object({
  id: idSchema,
  status: photoStatusSchema,
  rejectReason: z.string().optional(),
  durationMs: z.number().int().positive().optional(),
  w: z.number().int().positive().optional(),
  h: z.number().int().positive().optional(),
  blurhash: z.string().max(64).optional(),
  posterUrl: httpUrl.optional(),
  url: httpUrl.optional(),
});
export type OwnVideo = z.infer<typeof ownVideoSchema>;

export const ownPromptSchema = profilePromptSchema.extend({
  position: z.number().int().min(0).max(2),
  status: textStateSchema,
  /** While `status` is rejected: why, as the person reads it. */
  rejectReason: z.string().optional(),
});

/**
 * The privacy and visibility switches. `modeRomance` is the deck switch
 * (`profiles.mode_match`): off keeps the person out of discovery.
 * `template` is the visual template chosen (`default` follows the panel's).
 */
export const settingsSchema = z.object({
  incognito: z.boolean(),
  hideAge: z.boolean(),
  hideDistance: z.boolean(),
  showOnline: z.boolean(),
  /** Others are told on the day that it is the person's birthday; off until turned on. */
  showBirthday: z.boolean(),
  acceptCalls: z.boolean(),
  modeRomance: z.boolean(),
  snoozed: z.boolean(),
  template: templateChoiceSchema,
});
export type Settings = z.infer<typeof settingsSchema>;

/**
 * The account's own profile: the card without the viewer-relative parts,
 * plus what only its holder sees. Name, gender and birth date are absent
 * until onboarding has set them.
 */
export const ownProfileSchema = z.object({
  id: publicUidSchema,
  v: z.number().int().positive(),
  name: z.string().optional(),
  age: z.number().int().min(18).optional(),
  gender: genderSchema.optional(),
  verified: z.boolean(),
  intention: intentionSchema.optional(),
  job: z.string().optional(),
  about: z.string().optional(),
  city: citySchema.pick({ id: true, name: true }).optional(),
  traveling: onlyTrue,
  activeRecently: onlyTrue,
  photos: z.array(ownPhotoSchema),
  /** Absent when the account has none (whatever the switch). */
  video: ownVideoSchema.optional(),
  textState: textStateSchema,
  /** While `textState` is rejected: why, as the person reads it. */
  textRejectReason: z.string().optional(),
  /** The name was replaced by the team: why, as the person reads it (until they choose another name). */
  nameRejectReason: z.string().optional(),
  prompts: z.array(ownPromptSchema),
  /** Private fields included. */
  fields: z.array(profileFieldValueSchema),
  completeness: z.number().int().min(0).max(100),
  birthDate: dateSchema.optional(),
  settings: settingsSchema,
  /** The stored links of the kinds the configuration has on; absent when none. */
  links: profileLinksSchema.optional(),
});
export type OwnProfile = z.infer<typeof ownProfileSchema>;

/** Advanced filters: a field key to option ids, or a number field's key to `[min, max]`. */
export const filtersSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  z.array(z.number().int()).min(1).max(64),
);

/**
 * The deck's activity window in days (`preferences.active_within`): 1, 3 or
 * 7 bound the refill's idle walk; 0 is no bound of its own (stored as NULL).
 */
export const ACTIVE_WITHIN_DAYS = [0, 1, 3, 7] as const;
export const activeWithinDaysSchema = z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(7)]);
export type ActiveWithinDays = z.infer<typeof activeWithinDaysSchema>;

export const preferencesSchema = z.object({
  interestedIn: z.array(genderSchema).min(1),
  ageMin: z.number().int().min(18).max(99),
  ageMax: z.number().int().min(18).max(99),
  maxDistanceKm: z.number().int().min(1).max(500),
  wholeCountry: z.boolean(),
  verifiedOnly: z.boolean(),
  intents: z.array(intentionSchema),
  filters: filtersSchema,
  activeWithinDays: activeWithinDaysSchema,
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const notificationPrefsSchema = z.object({
  messages: z.boolean(),
  matches: z.boolean(),
  likes: z.boolean(),
  /** The missed-call notification only, never the ring (a match's call consent is what stops calls). */
  calls: z.boolean(),
  offers: z.boolean(),
  /** Message text and names in notifications; off shows generic texts. */
  previews: z.boolean(),
});
export type NotificationPrefs = z.infer<typeof notificationPrefsSchema>;

export const callLineSchema = z.object({
  callId: idSchema,
  kind: callKindSchema,
  outcome: callOutcomeSchema,
  placedAt: timeSchema,
  durationSeconds: z.number().int().nonnegative(),
  caller: publicUidSchema,
});

/**
 * A media message's file. A voice message names its recording (`id`) and is
 * read through its conversation's media link; it carries no `url`.
 */
export const messageMediaSchema = z.object({
  id: idSchema.optional(),
  url: httpUrl.optional(),
  mime: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  w: z.number().int().positive().optional(),
  h: z.number().int().positive().optional(),
  durationMs: z.number().int().positive().optional(),
  blurhash: z.string().max(64).optional(),
  /**
   * A photo shown once: no size or blurhash (they would show the picture), read only through
   * `POST /v1/conversations/:id/media/:mediaId/open` by the recipient, once.
   */
  viewOnce: onlyTrue,
  /** A view-once photo the recipient has opened. */
  opened: onlyTrue,
  /** A view-once photo nobody opened in time; its file is gone. */
  expired: onlyTrue,
});

/**
 * A text's caution for its recipient, worked out on read (a message's
 * `messageOf`, a request's stored flags, a like's comment); clients ignore a
 * value they do not know.
 */
export const messageCautionSchema = z.enum(['harsh', 'money', 'link', 'contact']);
export type MessageCaution = z.infer<typeof messageCautionSchema>;

export const messageSchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  senderId: publicUidSchema,
  /** The sender's own id for the message, so its outbox can match it whichever way it arrives first. */
  clientId: z.string().min(1).max(64).optional(),
  kind: messageKindSchema,
  body: z.string().optional(),
  refId: idSchema.optional(),
  media: messageMediaSchema.optional(),
  call: callLineSchema.optional(),
  /**
   * Only on a text message or a like note whose body is served: `harsh` for
   * a term let through or sent after a warning (flags 128 or 4); else, for a
   * risky one (flag 1), the first of money, link, contact its body matches.
   * A like note stored without those flags is read from its body: harsh for
   * a banned term of the messages scope, else its first risky category.
   */
  caution: messageCautionSchema.optional(),
  at: timeSchema,
});
export type Message = z.infer<typeof messageSchema>;

export const conversationSchema = z.object({
  /** The match id. */
  id: idSchema,
  /**
   * While the peer shows when they are online: `online` now, else `lastSeenAt` (to the minute; absent when it is
   * not known) and `activeRecently` within a day of it.
   */
  peer: peerSummarySchema.extend({ online: onlyTrue, activeRecently: onlyTrue, lastSeenAt: timeSchema.optional() }),
  state: z.enum(['active', 'ended']),
  source: conversationSourceSchema,
  createdAt: timeSchema,
  lastMessage: messageSchema.nullable(),
  unread: z.number().int().nonnegative(),
  /** Absent while the viewer has read nothing. */
  myReadId: idSchema.optional(),
  /** Only when the viewer has read receipts. */
  peerReadId: idSchema.optional(),
  peerDeliveredId: idSchema.optional(),
  callsAllowed: z.object({ me: z.boolean(), peer: z.boolean() }),
  muted: z.boolean(),
});
export type Conversation = z.infer<typeof conversationSchema>;

/** `GET /v1/conversations/:id/presence`: the peer now, for an open thread. Both absent: not shown, or not known. */
export const peerPresenceSchema = z.object({ online: onlyTrue, lastSeenAt: timeSchema.optional() });
export type PeerPresenceView = z.infer<typeof peerPresenceSchema>;

export const callSchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  /**
   * The other person of the call, from the viewer's side (the callee for the caller, the caller for the
   * callee), as the conversation's peer is named. Always sent by this server; optional for one before it.
   */
  peerId: publicUidSchema.optional(),
  kind: callKindSchema,
  role: z.enum(['caller', 'callee']),
  state: z.enum(['ringing', 'connecting', 'active', 'ended', 'missed', 'cancelled']),
  outcome: callOutcomeSchema.optional(),
  placedAt: timeSchema,
  ringExpiresAt: timeSchema,
  rangAt: timeSchema.optional(),
  answeredAt: timeSchema.optional(),
  endedAt: timeSchema.optional(),
  durationSeconds: z.number().int().nonnegative().optional(),
  endReason: z.string().optional(),
});
export type Call = z.infer<typeof callSchema>;

export const callTokenSchema = z.object({
  token: z.string().min(1),
  expiresAt: timeSchema,
  wsUrl: z.url({ protocol: /^wss?$/ }),
  turn: z
    .object({ urls: z.array(z.string().regex(/^turns?:/)).min(1), username: z.string(), credential: z.string() })
    .nullable(),
  icePolicy: z.enum(['all', 'relay']),
  warnings: z.array(z.string()),
});

export const quotaSchema = z.object({
  /** -1 is unlimited. */
  limit: z.number().int().min(-1),
  used: z.number().int().nonnegative(),
  resetsAt: timeSchema,
});

/** Feature keys are the server's (snake_case), as `plan_features` names them. */
export const entitlementFeatureKeys = [
  'see_likes',
  'rewind',
  'read_receipts',
  'incognito',
  'travel_mode',
  'advanced_filters',
  'profile_views',
  'second_look',
  'priority_likes',
] as const;

/** Store product ids: neutral, lowercase, the same in both stores (`sub.plus`, `cons.boost.5`). */
export const productIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._]{0,98}$/, 'must be a store product id');
/** A Play subscription's base plan (`m1`); Cafe Bazaar has none. */
export const basePlanIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'must be a base plan id');

/** A plan key as `plans.key` holds it (its CHECK): `free`, `plus`, `premium` or any plan made in the panel. */
export const PLAN_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const planKeySchema = z.string().regex(PLAN_KEY, 'must be a plan key');

/** What a start of `POST /v1/boosts` runs: a boost (more visible nearby) or a spotlight (first in line nearby). */
export const boostKindSchema = z.enum(['boost', 'spotlight']);
export type BoostKind = z.infer<typeof boostKindSchema>;

export const entitlementsSchema = z.object({
  /** The key of the best plan the session counts (`free` when none); any plan key, not only the seeded ones. */
  plan: planKeySchema,
  planExpiresAt: timeSchema.optional(),
  autoRenew: z.boolean().optional(),
  source: z.enum(['bazaar', 'play', 'grant']).optional(),
  manageUrl: httpUrl.optional(),
  /**
   * The store product of the subscription that gives the plan, only when it
   * was bought in the store of this view (a plan change in the store names
   * it); never another store's product, never for a grant.
   */
  productId: productIdSchema.optional(),
  /** Its Play base plan, with `productId`; absent for Cafe Bazaar. */
  basePlanId: basePlanIdSchema.optional(),
  features: z.object(
    Object.fromEntries(entitlementFeatureKeys.map((key) => [key, z.boolean()])) as Record<
      (typeof entitlementFeatureKeys)[number],
      z.ZodBoolean
    >,
  ),
  quotas: z.object({
    likes: quotaSchema.optional(),
    superlikes: quotaSchema.optional(),
    dm: quotaSchema.optional(),
    boosts: quotaSchema.optional(),
  }),
  /**
   * What the plan lets the session send in a conversation (the plan
   * switches `chat_photos`, `chat_voice`, `chat_gifs`; on unless the plan
   * turns one off). Receiving and viewing are never limited. A client
   * reads a missing object as everything on.
   */
  chatMedia: z.object({ photos: z.boolean(), voice: z.boolean(), gifs: z.boolean() }),
  wallet: z.object({
    superlike: z.number().int().nonnegative(),
    boost: z.number().int().nonnegative(),
    spotlight: z.number().int().nonnegative(),
    dm: z.number().int().nonnegative(),
  }),
  boostEndsAt: timeSchema.optional(),
  /** What runs until `boostEndsAt`; both absent when nothing runs. */
  boostKind: boostKindSchema.optional(),
  /**
   * A plan bought in a store that ended in the last days, while the account
   * is on the free plan: which one and when, and whether it was still set to
   * renew (the store could not take the price, or it was stopped there at the
   * last moment). Never after a refund, a grant's end or a new purchase.
   */
  ended: z.object({ plan: planKeySchema, at: timeSchema, renewing: z.boolean() }).optional(),
});
export type Entitlements = z.infer<typeof entitlementsSchema>;

export const appealSchema = z.object({
  id: idSchema,
  status: appealStatus.schema,
  decisionText: z.string().optional(),
});
export type Appeal = z.infer<typeof appealSchema>;

/**
 * A warning, suspension or ban, with the reason its holder reads, when it
 * was lifted (if it was) and the appeal filed against it. A shadowban is
 * never sent.
 */
export const moderationActionSchema = z.object({
  id: idSchema,
  kind: z.enum(visibleModerationKinds),
  reasonText: z.string().min(1),
  startsAt: timeSchema,
  endsAt: timeSchema.optional(),
  /** When it was lifted (by the team or an overturned appeal); absent while it stands. A lifted action is not in force and takes no appeal. */
  revokedAt: timeSchema.optional(),
  appeal: appealSchema.optional(),
});
export type ModerationAction = z.infer<typeof moderationActionSchema>;

/** An empty body: what a 204 or a request without fields carries. */
export const emptySchema = z.object({}).strict();

/** An installing package's name as Android reports it. */
export const INSTALLER_PATTERN = /^[A-Za-z0-9._]{1,100}$/;
/** One campaign tag of an install referrer (`utm_source`, `utm_medium`, `utm_campaign`). */
export const CAMPAIGN_TAG_PATTERN = /^[A-Za-z0-9._-]{1,40}$/;

/**
 * A value of `pattern`, else absent: the body is never refused for it. The
 * rule is a refinement, not `.regex()`, so the generated document carries no
 * `pattern` that would refuse what the server takes.
 */
const droppedUnless = (pattern: RegExp) =>
  z
    .string()
    .refine((value) => pattern.test(value))
    .optional()
    .catch(undefined);

/** A tag outside {@link CAMPAIGN_TAG_PATTERN} reads as absent: it never refuses the body. */
const campaignTag = droppedUnless(CAMPAIGN_TAG_PATTERN);

/** The campaign tags of the install referrer; a tag outside the rule is dropped, the others kept. */
export const installCampaignSchema = z.object({ source: campaignTag, medium: campaignTag, name: campaignTag });
export type InstallCampaign = z.infer<typeof installCampaignSchema>;

/**
 * The device as sign-in sends it; nothing here names its holder. Unknown
 * keys are stripped. `installer` (the package that installed the app) and
 * `campaign` are optional, and a value outside their rules is dropped (read
 * as absent), never refused: a sign-in never fails on them.
 */
export const deviceInfoSchema = z.object({
  model: z.string().min(1).max(80),
  osVersion: z.string().min(1).max(40),
  appVersion: z.string().min(1).max(40),
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
  installer: droppedUnless(INSTALLER_PATTERN),
  campaign: installCampaignSchema.optional().catch(undefined),
});
