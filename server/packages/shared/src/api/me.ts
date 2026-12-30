import { z } from 'zod';
import { distanceUnits } from '../appConfig.js';
import { consentKind, legalConsentKinds, profileReviewState, verificationPrompt, verificationRejectReason } from '../codes.js';
import { FACE_CHECK_PROMPTS, faceCheckStateSchema } from '../faceCheck.js';
import { PROFILE_VIDEO_MAX_BYTES, PROFILE_VIDEO_MAX_SECONDS, PROFILE_VIDEO_MIN_MS, profileVideoMaxMs } from '../profileVideo.js';
import {
  accountStatusSchema,
  appStoreNameSchema,
  citySchema,
  countrySchema,
  dateSchema,
  filtersSchema,
  genderSchema,
  idSchema,
  intentionSchema,
  moderationActionSchema,
  notificationPrefsSchema,
  ownProfileSchema,
  ownVideoSchema,
  preferencesSchema,
  publicUidSchema,
  settingsSchema,
  timeSchema,
} from './common.js';
import { authUserSchema } from './auth.js';
import { VOICE_MIN_BYTES, voiceMimeSchema } from './chat.js';
import { uploadTargetSchema } from './photos.js';

/** The account itself: `/v1/me` and the own-profile edits. */

export const legalConsentKindSchema = z.enum(legalConsentKinds);
export const consentKindSchema = consentKind.schema;

/** Where the account is, as far as anyone is told: a city and a country, never a position. */
export const accountLocationSchema = z.object({
  city: citySchema.pick({ id: true, name: true }).optional(),
  country: countrySchema.optional(),
  /** How the home location was last set: a GPS fix, a city picked by hand, or the network's country. */
  source: z.enum(['gps', 'city', 'network']).optional(),
  travel: z.object({ city: citySchema.pick({ id: true, name: true }), until: timeSchema }).optional(),
});
export type AccountLocation = z.infer<typeof accountLocationSchema>;

/**
 * The review of a new profile while the account waits (`pending_review`):
 * `waiting` (nothing to do), `needs_changes` (the team's message says what
 * to change; the person edits and sends it again with
 * `POST /v1/me/review/resubmit`) or `rejected` (the message says why).
 * `message` is the team's text in the person's language.
 */
export const profileReviewSchema = z.object({
  state: profileReviewState.schema,
  message: z.string().min(1).optional(),
  decidedAt: timeSchema.optional(),
});
export type ProfileReview = z.infer<typeof profileReviewSchema>;

/**
 * `GET /v1/me` (restricted sessions included). A deleted account in its
 * grace period gets the minimal form: `id`, `status` and `deletion`.
 * `moderation` holds the suspensions and bans in effect now (never a
 * warning, an ended or a lifted action: those are in GET /v1/me/moderation);
 * a shadowban never appears.
 */
export const meSchema = z.object({
  id: publicUidSchema,
  status: accountStatusSchema,
  onboardingStep: z.number().int().min(0).max(50).optional(),
  /** The store of the session (`st`), which entitlements follow. */
  store: appStoreNameSchema.optional(),
  /** What purchases are bound to (Play `obfuscatedAccountId`, Bazaar developer payload). */
  billingRef: publicUidSchema.optional(),
  /** Absent until onboarding has created the profile. */
  profile: ownProfileSchema.optional(),
  preferences: preferencesSchema.optional(),
  location: accountLocationSchema.optional(),
  notifications: notificationPrefsSchema.optional(),
  flags: z.record(z.string(), z.boolean()).optional(),
  moderation: z.array(moderationActionSchema).optional(),
  deletion: z.object({ purgeAt: timeSchema }).optional(),
  /** Legal texts whose current version (`legal.versions`) the person has not accepted. */
  consentsDue: z.array(legalConsentKindSchema).optional(),
  /** While the account waits for its review (`pending_review`). */
  review: profileReviewSchema.optional(),
  /** The unit distances are shown in: the account's country's (`signup.countries`), else `km`. Absent for a deleted account. */
  distanceUnit: z.enum(distanceUnits).optional(),
});
export type Me = z.infer<typeof meSchema>;

/** `POST /v1/me/review/resubmit`: the profile is sent for review again after `needs_changes`. */
export const reviewResubmitSchema = z.object({ review: profileReviewSchema });

/** `PUT /v1/me/basics`, once, during onboarding. */
export const basicsRequestSchema = z.object({
  birthDate: dateSchema,
  gender: genderSchema,
  /**
   * The text versions the person was shown and accepted. The guidelines may
   * be accepted later, on their own step (`PUT /v1/me/consents/guidelines`).
   */
  consents: z.object({
    terms: z.number().int().positive(),
    privacy: z.number().int().positive(),
    guidelines: z.number().int().positive().optional(),
  }),
});
export type BasicsRequest = z.infer<typeof basicsRequestSchema>;

/** A consent as `GET /v1/me/consents` lists it. */
export const consentRecordSchema = z.object({
  kind: consentKindSchema,
  version: z.number().int().positive(),
  acceptedAt: timeSchema,
  withdrawnAt: timeSchema.optional(),
});
export const consentListSchema = z.object({ consents: z.array(consentRecordSchema) });
export const consentParamsSchema = z.object({ kind: consentKindSchema });
export const consentUpdateSchema = z.object({ version: z.number().int().positive(), accepted: z.boolean() });

/** A field edit; with no value set the answer is removed. */
export const fieldEditSchema = z.object({
  fieldId: z.number().int().positive(),
  option: z.number().int().min(1).max(255).optional(),
  options: z.array(z.number().int().min(1).max(255)).max(32).optional(),
  number: z.number().int().optional(),
  text: z.string().max(200).nullable().optional(),
});

/**
 * A voice prompt's recording: `POST /v1/me/prompts/voice` hands out a
 * presigned PUT for one file (its type, size and length are what the
 * profile edit is held to), the app uploads it, then sets the prompt with
 * `audio: { mediaId }`. It waits for a moderator before other people hear it.
 */
export const VOICE_PROMPT_MIN_MS = 1_000;
export const VOICE_PROMPT_MAX_MS = 30_000;
/** Thirty seconds at up to 128 kbit/s, with the container's own bytes. */
export const VOICE_PROMPT_MAX_BYTES = 640_000;

export const voicePromptUploadSchema = z.object({
  mime: voiceMimeSchema,
  bytes: z.number().int().min(VOICE_MIN_BYTES).max(VOICE_PROMPT_MAX_BYTES),
  durationMs: z.number().int().min(VOICE_PROMPT_MIN_MS).max(VOICE_PROMPT_MAX_MS),
});
export type VoicePromptUpload = z.infer<typeof voicePromptUploadSchema>;

export const voicePromptTicketSchema = z.object({
  mediaId: idSchema,
  upload: uploadTargetSchema,
});
export type VoicePromptTicket = z.infer<typeof voicePromptTicketSchema>;

/**
 * The profile's short video: `POST /v1/me/video` hands out a presigned PUT
 * for one MP4 (its size and declared length bound what the server takes;
 * the length's upper end follows the switch's `maxSeconds`, see
 * {@link profileVideoMaxMs}), the app uploads it, then
 * `POST /v1/me/video/:videoId/complete` replaces the account's video with it
 * and queues its processing.
 */
export const profileVideoUploadSchema = z.object({
  mime: z.literal('video/mp4'),
  bytes: z.number().int().min(1).max(PROFILE_VIDEO_MAX_BYTES),
  durationMs: z
    .number()
    .int()
    .min(PROFILE_VIDEO_MIN_MS)
    .max(profileVideoMaxMs(PROFILE_VIDEO_MAX_SECONDS.max)),
});
export type ProfileVideoUpload = z.infer<typeof profileVideoUploadSchema>;

export const profileVideoTicketSchema = z.object({
  videoId: idSchema,
  upload: uploadTargetSchema,
});
export type ProfileVideoTicket = z.infer<typeof profileVideoTicketSchema>;

export const profileVideoParamsSchema = z.object({ videoId: idSchema });

export const profileVideoCompletedSchema = z.object({ video: ownVideoSchema });
export type ProfileVideoCompleted = z.infer<typeof profileVideoCompletedSchema>;

/**
 * The face check: `POST /v1/me/verification` picks two movements; the app
 * films the face making them in this order, asks
 * `POST /v1/me/verification/:checkId/upload` for a presigned PUT of the clip
 * (one MP4, its size announced and signed), uploads it, then
 * `POST /v1/me/verification/:checkId/submit` sends it to the team. A new
 * start takes the place of one not sent yet.
 */
export const verificationTicketSchema = z.object({
  checkId: idSchema,
  prompts: z.array(verificationPrompt.schema).length(FACE_CHECK_PROMPTS),
  /** Until when the clip may be sent. */
  expiresAt: timeSchema,
});
export type VerificationTicket = z.infer<typeof verificationTicketSchema>;

export const verificationParamsSchema = z.object({ checkId: idSchema });

/** The clip's exact size; more than `FACE_CHECK_MAX_BYTES` is answered 413. */
export const verificationUploadSchema = z.object({ bytes: z.number().int().positive() });
export type VerificationUpload = z.infer<typeof verificationUploadSchema>;

export const verificationUploadTicketSchema = z.object({ upload: uploadTargetSchema });
export type VerificationUploadTicket = z.infer<typeof verificationUploadTicketSchema>;

/** `GET /v1/me/verification` and the answer of a submit: where the check stands. */
export const verificationSchema = z.object({
  state: faceCheckStateSchema,
  /** The check of `started` and `pending`. */
  checkId: idSchema.optional(),
  /** `started`: until when its clip may be sent. */
  expiresAt: timeSchema.optional(),
  /** `pending` and `refused`: when the clip was sent. */
  sentAt: timeSchema.optional(),
  /** `verified`, `refused` and `lapsed`: since when. */
  decidedAt: timeSchema.optional(),
  /** `none` after a clip nobody looked at in time: when it was given up (and deleted). */
  expiredAt: timeSchema.optional(),
  /** `refused`: why, as a word and in the person's language. */
  reason: verificationRejectReason.schema.optional(),
  reasonText: z.string().min(1).optional(),
  /** The starts of a day are used: when the next check may be started. Absent: now (`pending` and `verified` need none). */
  nextStartAt: timeSchema.optional(),
  /** Whether a yes would also bring a super like (once in the account's life). */
  superLike: z.boolean(),
});
export type Verification = z.infer<typeof verificationSchema>;

/**
 * A prompt in a position: a text prompt takes `answer`, a voice prompt
 * `audio` (an uploaded recording); `answer: null` removes the prompt from
 * that position.
 */
export const promptEditSchema = z
  .object({
    position: z.number().int().min(0).max(2),
    promptId: z.number().int().positive(),
    answer: z.string().min(1).max(300).nullable().optional(),
    audio: z.object({ mediaId: idSchema }).optional(),
  })
  .refine((e) => (e.answer === undefined) !== (e.audio === undefined), { message: 'an answer or a recording, not both', path: ['answer'] });

/**
 * The links of a profile edit, each as typed (a handle, `@handle`, an
 * address or a `spotify:` URI): `null` removes that one, an absent key
 * leaves it as it is. The server keeps the reduced form (`profileLinks`),
 * and answers 422 `field_invalid` at `/links/<kind>` for anything else or
 * for a kind the configuration has off.
 */
export const profileLinksPatchSchema = z.object({
  instagram: z.string().nullable().optional(),
  spotify: z.string().nullable().optional(),
});
export type ProfileLinksPatch = z.infer<typeof profileLinksPatchSchema>;

/** `PATCH /v1/me/profile`: only the fields present change. */
export const profilePatchSchema = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  about: z.string().max(500).nullable().optional(),
  jobTitle: z.string().max(80).nullable().optional(),
  intention: intentionSchema.nullable().optional(),
  /** The deck switch (`profiles.mode_match`). */
  modeRomance: z.boolean().optional(),
  onboardingStep: z.number().int().min(0).max(50).optional(),
  fields: z.array(fieldEditSchema).max(64).optional(),
  prompts: z.array(promptEditSchema).max(3).optional(),
  links: profileLinksPatchSchema.optional(),
});
export type ProfilePatch = z.infer<typeof profilePatchSchema>;

/** `PATCH /v1/me/preferences`; `filters` needs advanced_filters. */
export const preferencesPatchSchema = preferencesSchema
  .partial()
  .extend({ filters: filtersSchema.optional() })
  .refine((p) => p.ageMin === undefined || p.ageMax === undefined || p.ageMin <= p.ageMax, {
    message: 'ageMin must not be above ageMax',
    path: ['ageMin'],
  });
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;

/** `PATCH /v1/me/settings`; incognito needs its feature, snoozed pauses discovery. */
export const settingsPatchSchema = settingsSchema.partial();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/**
 * `PATCH /v1/me/notifications`. Never `offers`: that switch is the marketing
 * consent's (`PUT /v1/me/consents/marketing_push` writes both in one
 * statement), so the body is strict and a key it does not name is a 400.
 */
export const notificationPrefsPatchSchema = notificationPrefsSchema.omit({ offers: true }).partial().strict();

/**
 * `PUT /v1/me/location`. The position becomes an H3 r7 cell in memory and
 * is never stored or logged. A city picked by hand (`source: "city"`) is
 * sent as its `cityId`, without a position.
 */
export const locationUpdateSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    accuracyM: z.number().int().nonnegative().max(1_000_000).optional(),
    source: z.enum(['gps', 'city', 'network']),
    cityId: z.number().int().positive().optional(),
  })
  .superRefine((body, ctx) => {
    const hasPosition = body.lat !== undefined && body.lng !== undefined;
    if ((body.lat === undefined) !== (body.lng === undefined)) {
      ctx.addIssue({ code: 'custom', path: [body.lat === undefined ? 'lat' : 'lng'], message: 'lat and lng go together' });
    }
    if (body.source === 'city' && body.cityId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['cityId'], message: 'a city location needs cityId' });
    }
    if (body.source !== 'city' && !hasPosition) {
      ctx.addIssue({ code: 'custom', path: ['lat'], message: 'a gps or network location needs lat and lng' });
    }
  });
export type LocationUpdate = z.infer<typeof locationUpdateSchema>;

export const locationResultSchema = z.object({
  city: citySchema.pick({ id: true, name: true }).optional(),
  country: countrySchema,
});

/** How long a stay may last, and the length the app offers first. */
export const TRAVEL_MAX_DAYS = 14;
export const TRAVEL_DEFAULT_DAYS = 7;

/**
 * `PUT /v1/me/travel` (the `travel_mode` plan feature): until the stay ends,
 * the account is placed at the city's centre for the deck and for everyone
 * else's, and its card says it is travelling there. `days` from now, 1 to
 * {@link TRAVEL_MAX_DAYS} ({@link TRAVEL_DEFAULT_DAYS} when absent). A new
 * stay replaces the running one; `DELETE /v1/me/travel` ends it.
 */
export const travelUpdateSchema = z
  .object({
    cityId: z.number().int().positive(),
    days: z.number().int().min(1).max(TRAVEL_MAX_DAYS).optional(),
  })
  .strict();
export type TravelUpdate = z.infer<typeof travelUpdateSchema>;

/** The answer of `PUT` and `DELETE /v1/me/travel`: the account's location as `/v1/me` now tells it. */
export const travelResultSchema = accountLocationSchema.extend({ country: countrySchema });

export const citiesQuerySchema = z.object({
  q: z.string().trim().min(1).max(80),
  country: countrySchema.optional(),
});
export const cityListSchema = z.object({ items: z.array(citySchema) });

/**
 * `GET /v1/me/moderation`: `active`, the suspensions and bans in effect now;
 * `history`, the rest, newest first (warnings, ended actions, and lifted ones
 * carrying `revokedAt`). Shadowbans never appear.
 */
export const moderationHistorySchema = z.object({
  active: z.array(moderationActionSchema),
  history: z.array(moderationActionSchema),
});

/** `POST /v1/appeals`. */
export const appealRequestSchema = z.object({
  /** The moderation action appealed against. */
  actionId: idSchema,
  body: z.string().trim().min(1).max(2000),
});
export const appealBodySchema = z.object({ appeal: moderationActionSchema.shape.appeal.unwrap() });

/** `POST /v1/me/restore` (restore scope). */
export const restoredAccountSchema = z.object({ user: authUserSchema });
