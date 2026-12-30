import { z } from 'zod';
import { announcementKind, announcementStatus, campaignSendMode, campaignStatus, gender } from '../codes.js';
import {
  ANNOUNCEMENT_LIMITS,
  CAMPAIGN_CITY_ID_MAX,
  CAMPAIGN_DAY,
  CAMPAIGN_LIMITS,
  CAMPAIGN_RATE,
  DECK_BOUNDS,
  DECK_PREVIEW_TOP,
  deckPreviewDistances,
  campaignLinkTargets,
  countryCodeSchema,
  deckWeightKeys,
  flagRuleNames,
  announcementEvents,
  announcementPlaces,
  announcementPlanFilters,
  wallTimeSchema,
} from '../growth.js';
import { localeSchema } from '../locale.js';
import { pageSchema } from '../pagination.js';
import { adminRefSchema, adminUserRefSchema, sideEffectsSchema } from './adminUsers.js';
import { countrySchema, dateSchema, idSchema, planKeySchema, publicUidSchema, timeSchema } from './common.js';
import { settingsVersionSchema } from './adminSettings.js';

/**
 * The admin panel's growth area: push campaigns (`/v1/admin/campaigns`,
 * `/v1/admin/campaign-settings`), in-app announcements
 * (`/v1/admin/announcements`), feature flags (`/v1/admin/flags`) and the
 * deck's settings and preview (`/v1/admin/deck`). People appear by public id
 * only; no push token, phone or message of anyone is ever on this wire.
 */

const unique = <T>(list: readonly T[]) => new Set(list).size === list.length;
const count = z.number().int().nonnegative();

/**
 * Refused in one line (a campaign's name and push title, a flag's note):
 * control characters, line breaks included, and the invisible format
 * characters (bidi controls, word joiners, the BOM), but never ZWNJ or ZWJ,
 * which Persian words need.
 */
export const GROWTH_LINE_REFUSED = /\p{Cc}|(?![\u200c\u200d])\p{Cf}/u;
/** Refused in a push's text: as {@link GROWTH_LINE_REFUSED}, line breaks allowed. */
export const GROWTH_TEXT_REFUSED = /(?!\n)\p{Cc}|(?![\u200c\u200d])\p{Cf}/u;

function growthLine(max: number, min = 0) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !GROWTH_LINE_REFUSED.test(value), 'one line, no control or format characters');
}

// ─── Campaigns ────────────────────────────────────────────────────────────

/** `push_campaigns.id` is an integer column: ids above its range name no campaign. */
export const CAMPAIGN_ID_MAX = 2_147_483_647;

/** Whether a decimal id can name a campaign (fits the column). */
export function campaignIdFits(id: string): boolean {
  return /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= CAMPAIGN_ID_MAX;
}

/** A campaign id in a cursor. */
export const campaignIdSchema = z.string().refine(campaignIdFits, 'must be a campaign id');

export const campaignStoreSchema = z.enum(['play', 'bazaar']);

export const campaignTextSchema = z.strictObject({
  title: growthLine(CAMPAIGN_LIMITS.titleMax),
  body: z
    .string()
    .trim()
    .max(CAMPAIGN_LIMITS.bodyMax)
    .refine((value) => !GROWTH_TEXT_REFUSED.test(value), 'no control or format characters'),
});
export type CampaignText = z.infer<typeof campaignTextSchema>;
/** A title and text per language; a language left out (or both parts empty) is not sent. */
export const campaignMessageSchema = z.partialRecord(localeSchema, campaignTextSchema);
export type CampaignMessage = z.infer<typeof campaignMessageSchema>;

export const campaignLinkSchema = z.strictObject({
  to: z.enum(campaignLinkTargets),
  /** With `plans`: the plan shown first. */
  plan: planKeySchema.optional(),
});
export type CampaignLinkWire = z.infer<typeof campaignLinkSchema>;

const inactiveDays = z.number().int().min(0).max(CAMPAIGN_LIMITS.inactiveDaysMax).nullable();

/** A city of the bundled table (its GeoNames id). */
export const campaignCityIdSchema = z.number().int().positive().max(CAMPAIGN_CITY_ID_MAX);

/**
 * Who gets it: one store's build, then filters (an empty list is everyone).
 * `cities`: home cities (absent or empty: every city); each in one of
 * `countries` when those are named.
 */
export const campaignAudienceSchema = z.strictObject({
  store: campaignStoreSchema,
  countries: z.array(countryCodeSchema).max(250).refine(unique, 'a country is listed twice'),
  genders: z.array(gender.schema).max(3).refine(unique, 'a gender is listed twice'),
  plans: z.array(planKeySchema).max(20).refine(unique, 'a plan is listed twice'),
  inactiveDays: z.strictObject({ min: inactiveDays, max: inactiveDays }),
  cities: z.array(campaignCityIdSchema).max(CAMPAIGN_LIMITS.citiesMax).refine(unique, 'a city is listed twice').optional(),
});
export type CampaignAudience = z.infer<typeof campaignAudienceSchema>;

/** A city as the panel draws it: its name in the admin's language (else English), its country and, where the table knows one, its province. */
export const campaignCitySchema = z.object({
  id: campaignCityIdSchema,
  name: z.string().min(1),
  country: countrySchema,
  region: z.string().min(1).optional(),
});
export type CampaignCity = z.infer<typeof campaignCitySchema>;

/** `GET /v1/admin/cities`: the audience's city picker (the app's city search: the same table and matching). */
export const adminCitiesQuerySchema = z.object({
  q: z.string().trim().min(1).max(80),
  country: countryCodeSchema.optional(),
});
export type AdminCitiesQuery = z.infer<typeof adminCitiesQuerySchema>;
/** At most 20, best match first. */
export const adminCityListSchema = z.object({ items: z.array(campaignCitySchema) });
export type AdminCityList = z.infer<typeof adminCityListSchema>;

/** `GET /v1/admin/cities/{id}/nearby`: a city of the table by its GeoNames id (one the table does not hold is 404). */
export const adminCityParamsSchema = z.object({ id: idSchema });
/** A nearby place: a city as the picker draws it, with its distance from the city asked (whole km). */
export const adminNearbyCitySchema = campaignCitySchema.extend({ km: z.number().int().min(0).max(CAMPAIGN_LIMITS.nearbyKm) });
export type AdminNearbyCity = z.infer<typeof adminNearbyCitySchema>;
/** The table's other entries of the city's country within `nearbyKm` of its point, nearest first, at most `nearbyMax`. */
export const adminNearbyCityListSchema = z.object({ items: z.array(adminNearbyCitySchema).max(CAMPAIGN_LIMITS.nearbyMax) });
export type AdminNearbyCityList = z.infer<typeof adminNearbyCityListSchema>;

/** When: as soon as scheduled, at an instant, or at a wall time in each person's own zone (their city's, else their country's, else UTC). */
export const campaignTimingSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('now') }),
  z.strictObject({ mode: z.literal('at'), at: timeSchema }),
  z.strictObject({ mode: z.literal('local'), date: dateSchema, time: wallTimeSchema }),
]);
export type CampaignTiming = z.infer<typeof campaignTimingSchema>;

/**
 * Why a scheduled campaign has not started yet although its time came.
 * `paused` (a campaign on its way too): a brake stopped it, and it goes on
 * only when somebody says so on its page, never because the brake opened.
 */
export const campaignHoldSchema = z.enum(['busy', 'daily_limit', 'memory', 'paused']);
export type CampaignHold = z.infer<typeof campaignHoldSchema>;

export const campaignResultsSchema = z.object({
  /** People in the audience when it started. */
  targeted: count,
  noDevice: count,
  noText: count,
  capped: count,
  skipped: count,
  late: count,
  failed: count,
  /** People at least one of whose devices took the push. */
  sent: count,
  devices: count,
  /** People who opened the app from it (approximate). */
  opened: count,
  /** Recipients not active on their send day when it went out. */
  tracked: count,
  /** Of them, people active again within 3 days (from a sample of at most 20,000); null: not measured. */
  returned: count.nullable(),
  /** The figures are kept and will not move again. */
  final: z.boolean(),
});
export type CampaignResults = z.infer<typeof campaignResultsSchema>;

export const adminCampaignSchema = z.object({
  id: idSchema,
  rev: z.number().int().positive(),
  name: z.string(),
  status: campaignStatus.schema,
  message: campaignMessageSchema,
  link: campaignLinkSchema,
  audience: campaignAudienceSchema,
  timing: campaignTimingSchema,
  dailyCap: z.number().int().min(1).max(CAMPAIGN_LIMITS.dailyCapMax),
  ttlHours: z.number().int().min(1).max(CAMPAIGN_LIMITS.ttlHoursMax),
  /** With `audience.cities`: those the table holds, in the same order, named (no search needed to draw them). */
  cities: z.array(campaignCitySchema).optional(),
  createdAt: timeSchema,
  updatedAt: timeSchema,
  /** The first instant a push may go (scheduled campaigns). */
  startsAt: timeSchema.optional(),
  startedAt: timeSchema.optional(),
  finishedAt: timeSchema.optional(),
  cancelledAt: timeSchema.optional(),
  createdBy: adminRefSchema.nullable(),
  updatedBy: adminRefSchema.nullable(),
  cancelledBy: adminRefSchema.nullable().optional(),
  hold: campaignHoldSchema.optional(),
  results: campaignResultsSchema.nullable(),
});
export type AdminCampaign = z.infer<typeof adminCampaignSchema>;

export const adminCampaignSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  status: campaignStatus.schema,
  store: campaignStoreSchema,
  mode: campaignSendMode.schema,
  startsAt: timeSchema.optional(),
  /** A local-time campaign's own date and wall time (each person's zone): `startsAt` is that time at UTC+14. */
  local: z.object({ date: dateSchema, time: wallTimeSchema }).optional(),
  updatedAt: timeSchema,
  /** `paused` only: a brake stopped it, and it waits for somebody. */
  hold: campaignHoldSchema.extract(['paused']).optional(),
  results: z.object({ sent: count, opened: count }).nullable(),
});
export type AdminCampaignSummary = z.infer<typeof adminCampaignSummarySchema>;
export const adminCampaignPageSchema = pageSchema(adminCampaignSummarySchema);

/** `ended`: done, cancelled and failed. */
export const campaignListFilters = ['draft', 'scheduled', 'sending', 'ended'] as const;
export const adminCampaignListQuerySchema = z.object({
  status: z.enum(campaignListFilters).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type AdminCampaignListQuery = z.infer<typeof adminCampaignListQuerySchema>;

export const adminCampaignParamsSchema = z.object({ id: idSchema });

const draftFields = {
  name: growthLine(CAMPAIGN_LIMITS.nameMax, 1),
  message: campaignMessageSchema,
  link: campaignLinkSchema,
  audience: campaignAudienceSchema,
  timing: campaignTimingSchema,
  dailyCap: z.number().int().min(1).max(CAMPAIGN_LIMITS.dailyCapMax),
  ttlHours: z.number().int().min(1).max(CAMPAIGN_LIMITS.ttlHoursMax),
};

/** A new draft (missing fields take their defaults), or a copy of another campaign under a new name. */
export const adminCampaignCreateSchema = z.strictObject({
  name: draftFields.name,
  copyFrom: idSchema.optional(),
  message: draftFields.message.optional(),
  link: draftFields.link.optional(),
  audience: draftFields.audience.optional(),
  timing: draftFields.timing.optional(),
  dailyCap: draftFields.dailyCap.optional(),
  ttlHours: draftFields.ttlHours.optional(),
});
export type AdminCampaignCreate = z.infer<typeof adminCampaignCreateSchema>;

/** A draft's change: the fields sent replace the stored ones. */
export const adminCampaignUpdateSchema = z.strictObject({
  baseRev: z.number().int().positive(),
  name: draftFields.name.optional(),
  message: draftFields.message.optional(),
  link: draftFields.link.optional(),
  audience: draftFields.audience.optional(),
  timing: draftFields.timing.optional(),
  dailyCap: draftFields.dailyCap.optional(),
  ttlHours: draftFields.ttlHours.optional(),
});
export type AdminCampaignUpdate = z.infer<typeof adminCampaignUpdateSchema>;

export const adminCampaignRevSchema = z.strictObject({ baseRev: z.number().int().positive() });

export const adminCampaignResultSchema = z.object({ campaign: adminCampaignSchema, sideEffects: sideEffectsSchema.optional() });

export const adminCampaignAudienceSchema = z.object({
  /** People the campaign would reach now (about, unless `exact`). */
  estimate: count,
  /** Of them, people with a push device of the campaign's store. */
  reachable: count,
  exact: z.boolean(),
  /** Reachable people per language their push would be in (the device's language, else the account's; other languages read English). */
  byLanguage: z.object({ fa: count, en: count, tr: count }),
});
export type AdminCampaignAudience = z.infer<typeof adminCampaignAudienceSchema>;

export const adminCampaignTestSchema = z.strictObject({ user: publicUidSchema });
export const adminCampaignTestResultSchema = z.object({ queued: z.literal(true) });

/**
 * A plan an audience, a destination or a flag can name: its key, names and
 * rank (archived plans left out), for the roles that read campaigns or flags
 * without billing.read.
 */
export const growthPlanChoiceSchema = z.object({
  key: planKeySchema,
  names: z.object({ fa: z.string().optional(), en: z.string().optional(), tr: z.string().optional() }),
  rank: z.number().int(),
});
export type GrowthPlanChoice = z.infer<typeof growthPlanChoiceSchema>;

/** The sending rules of every campaign. */
export const adminCampaignSettingsSchema = z.object({
  version: settingsVersionSchema,
  /** Local hours no campaign push goes in; null: none. */
  quietHours: z.object({ start: wallTimeSchema, end: wallTimeSchema }).nullable(),
  ratePerMinute: z.number().int(),
  maxPerDay: z.number().int(),
  plans: z.array(growthPlanChoiceSchema),
});
export type AdminCampaignSettings = z.infer<typeof adminCampaignSettingsSchema>;
export const adminCampaignSettingsUpdateSchema = z.strictObject({
  baseVersion: settingsVersionSchema,
  quietHours: z.strictObject({ start: wallTimeSchema, end: wallTimeSchema }).nullable(),
  /** Changed only by a role that also holds `config.write`. */
  ratePerMinute: z.number().int().min(CAMPAIGN_RATE.min).max(CAMPAIGN_RATE.max),
  maxPerDay: z.number().int().min(CAMPAIGN_DAY.min).max(CAMPAIGN_DAY.max),
});
export type AdminCampaignSettingsUpdate = z.infer<typeof adminCampaignSettingsUpdateSchema>;

// ─── Announcements ────────────────────────────────────────────────────────

/** An announcement id in a cursor (`announcements.id` is an integer column, as a campaign's). */
export const announcementIdSchema = z.string().refine(campaignIdFits, 'must be an announcement id');

/**
 * A language's texts: a title and a text (line breaks allowed), and the
 * button's label (none: the app shows no button). A language with an empty
 * title and text is left out; an empty label is no button.
 */
export const announcementTextSchema = z.strictObject({
  title: growthLine(ANNOUNCEMENT_LIMITS.titleMax),
  body: z
    .string()
    .trim()
    .max(ANNOUNCEMENT_LIMITS.bodyMax)
    .refine((value) => !GROWTH_TEXT_REFUSED.test(value), 'no control or format characters'),
  action: growthLine(ANNOUNCEMENT_LIMITS.actionMax).optional(),
});
export type AnnouncementText = z.infer<typeof announcementTextSchema>;
/** The texts per language; a language left out is not shown to the people who use the app in it. */
export const announcementTextsSchema = z.partialRecord(localeSchema, announcementTextSchema);
export type AnnouncementTexts = z.infer<typeof announcementTextsSchema>;

const versionCode = z.number().int().min(1).max(2_100_000_000).nullable();

/**
 * Whom the app shows it to: by plan (free: no paid plan; paid: any paid plan)
 * and inclusive version codes (null: no bound); and the pages a banner stands
 * on, each once (absent: ANNOUNCEMENT_PLACES_OWN).
 */
export const announcementAudienceSchema = z.strictObject({
  plans: z.enum(announcementPlanFilters),
  minVersion: versionCode,
  maxVersion: versionCode,
  places: z
    .array(z.enum(announcementPlaces))
    .min(1)
    .refine((places) => new Set(places).size === places.length, 'each page once')
    .optional(),
});
export type AnnouncementAudience = z.infer<typeof announcementAudienceSchema>;

/** About how many people did each (HyperLogLogs), while they are kept. */
export const announcementCountsSchema = z.object(
  Object.fromEntries(announcementEvents.map((event) => [event, count])) as Record<(typeof announcementEvents)[number], typeof count>,
);
export type AnnouncementCounts = z.infer<typeof announcementCountsSchema>;

export const adminAnnouncementSchema = z.object({
  id: idSchema,
  rev: z.number().int().positive(),
  name: z.string(),
  kind: announcementKind.schema,
  status: announcementStatus.schema,
  /** The build that shows it; null: both. */
  store: campaignStoreSchema.nullable(),
  texts: announcementTextsSchema,
  /** Where the button (or a tap on a banner) leads; null: the button closes it. */
  link: campaignLinkSchema.nullable(),
  audience: announcementAudienceSchema,
  startsAt: timeSchema,
  endsAt: timeSchema,
  dismissible: z.boolean(),
  createdAt: timeSchema,
  updatedAt: timeSchema,
  publishedAt: timeSchema.optional(),
  endedAt: timeSchema.optional(),
  createdBy: adminRefSchema.nullable(),
  updatedBy: adminRefSchema.nullable(),
  publishedBy: adminRefSchema.nullable().optional(),
  endedBy: adminRefSchema.nullable().optional(),
  /** Null for a draft, or when the counts cannot be read now. */
  counts: announcementCountsSchema.nullable(),
});
export type AdminAnnouncement = z.infer<typeof adminAnnouncementSchema>;

export const adminAnnouncementSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: announcementKind.schema,
  status: announcementStatus.schema,
  store: campaignStoreSchema.nullable(),
  /** The languages it is written in. */
  languages: z.array(localeSchema),
  startsAt: timeSchema,
  endsAt: timeSchema,
  updatedAt: timeSchema,
});
export type AdminAnnouncementSummary = z.infer<typeof adminAnnouncementSummarySchema>;
export const adminAnnouncementPageSchema = pageSchema(adminAnnouncementSummarySchema);

export const adminAnnouncementListQuerySchema = z.object({
  status: announcementStatus.schema.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type AdminAnnouncementListQuery = z.infer<typeof adminAnnouncementListQuerySchema>;

export const adminAnnouncementParamsSchema = z.object({ id: idSchema });

const announcementFields = {
  name: growthLine(ANNOUNCEMENT_LIMITS.nameMax, 1),
  kind: announcementKind.schema,
  store: campaignStoreSchema.nullable(),
  texts: announcementTextsSchema,
  link: campaignLinkSchema.nullable(),
  audience: announcementAudienceSchema,
  startsAt: timeSchema,
  endsAt: timeSchema,
  dismissible: z.boolean(),
};
const announcementFieldNames = Object.keys(announcementFields).filter((key) => key !== 'name');

/** A new draft: its fields (missing ones take their defaults), or a copy of another announcement under a new name. */
export const adminAnnouncementCreateSchema = z
  .strictObject({
    name: announcementFields.name,
    copyFrom: idSchema.optional(),
    kind: announcementFields.kind.optional(),
    store: announcementFields.store.optional(),
    texts: announcementFields.texts.optional(),
    link: announcementFields.link.optional(),
    audience: announcementFields.audience.optional(),
    startsAt: announcementFields.startsAt.optional(),
    endsAt: announcementFields.endsAt.optional(),
    dismissible: announcementFields.dismissible.optional(),
  })
  .refine((body) => body.copyFrom === undefined || announcementFieldNames.every((key) => !Object.hasOwn(body, key)), {
    message: 'a copy takes a name only',
    path: ['copyFrom'],
  });
export type AdminAnnouncementCreate = z.infer<typeof adminAnnouncementCreateSchema>;

/** A draft's or a published announcement's change at its rev: the fields sent replace the stored ones. */
export const adminAnnouncementUpdateSchema = z.strictObject({
  baseRev: z.number().int().positive(),
  name: announcementFields.name.optional(),
  kind: announcementFields.kind.optional(),
  store: announcementFields.store.optional(),
  texts: announcementFields.texts.optional(),
  link: announcementFields.link.optional(),
  audience: announcementFields.audience.optional(),
  startsAt: announcementFields.startsAt.optional(),
  endsAt: announcementFields.endsAt.optional(),
  dismissible: announcementFields.dismissible.optional(),
});
export type AdminAnnouncementUpdate = z.infer<typeof adminAnnouncementUpdateSchema>;

export const adminAnnouncementRevSchema = z.strictObject({ baseRev: z.number().int().positive() });

export const adminAnnouncementResultSchema = z.object({ announcement: adminAnnouncementSchema, sideEffects: sideEffectsSchema.optional() });

// ─── Flags ────────────────────────────────────────────────────────────────

export const adminFlagRulesSchema = z.strictObject({
  countries: z.array(countryCodeSchema).min(1).max(250).refine(unique, 'a country is listed twice').optional(),
  stores: z.array(campaignStoreSchema).min(1).max(2).refine(unique, 'a store is listed twice').optional(),
  /** Inclusive version codes. */
  minVersion: z.number().int().min(1).max(2_100_000_000).optional(),
  maxVersion: z.number().int().min(1).max(2_100_000_000).optional(),
  plans: z.array(planKeySchema).min(1).max(20).refine(unique, 'a plan is listed twice').optional(),
});
export type AdminFlagRules = z.infer<typeof adminFlagRulesSchema>;

export const flagKeySchema = z.string().regex(/^[a-z][a-z0-9_.]{1,63}$/, 'lowercase letters, digits, dots and _');

export const adminFlagSchema = z.object({
  id: idSchema,
  key: flagKeySchema,
  description: z.string(),
  enabled: z.boolean(),
  percent: z.number().int().min(0).max(100),
  rules: adminFlagRulesSchema,
  rev: z.number().int().positive(),
  /** The server reads it (never sent to the app, never deleted). */
  server: z.boolean(),
  updatedAt: timeSchema,
  updatedBy: adminRefSchema.nullable(),
});
export type AdminFlag = z.infer<typeof adminFlagSchema>;

export const adminFlagListSchema = z.object({
  items: z.array(adminFlagSchema),
  /** The flags the server reads, created or not, with the rules each accepts. */
  catalog: z.array(z.object({ key: flagKeySchema, rules: z.array(z.enum(flagRuleNames)) })),
  /** The plans a rule can name. */
  plans: z.array(growthPlanChoiceSchema),
});
export type AdminFlagList = z.infer<typeof adminFlagListSchema>;

export const adminFlagParamsSchema = z.object({ key: flagKeySchema });
/** Create (no `baseRev`) or replace (`baseRev` of the row read). */
export const adminFlagWriteSchema = z.strictObject({
  baseRev: z.number().int().positive().optional(),
  description: growthLine(200),
  enabled: z.boolean(),
  percent: z.number().int().min(0).max(100),
  rules: adminFlagRulesSchema,
});
export type AdminFlagWrite = z.infer<typeof adminFlagWriteSchema>;
export const adminFlagDeleteSchema = z.strictObject({ baseRev: z.number().int().positive() });
export const adminFlagResultSchema = z.object({ flag: adminFlagSchema, created: z.boolean(), sideEffects: sideEffectsSchema.optional() });

// ─── Deck ─────────────────────────────────────────────────────────────────

const weight = z.number().min(DECK_BOUNDS.weight.min).max(DECK_BOUNDS.weight.max);
export const deckWeightsSchema = z.strictObject(Object.fromEntries(deckWeightKeys.map((key) => [key, weight])) as Record<(typeof deckWeightKeys)[number], typeof weight>);
export type DeckWeightsWire = z.infer<typeof deckWeightsSchema>;

export const deckRefillWireSchema = z.strictObject({
  queueSize: z.number().int(),
  refillBelow: z.number().int(),
  fetchLimit: z.number().int(),
  maxIdleDays: z.number().int(),
  idleSteps: z.array(z.number().int()).max(DECK_BOUNDS.idleStepsMax),
  /** 0-1, two decimals (`DECK_BOUNDS.likerChance`); 0: likers placed by their score only. */
  likerChance: z.number(),
  /** 0 (off) or `DECK_BOUNDS.dailyShowCap`. */
  dailyShowCap: z.number().int(),
});
export type DeckRefillWire = z.infer<typeof deckRefillWireSchema>;

export const adminDeckSettingsSchema = z.object({
  version: settingsVersionSchema,
  weights: deckWeightsSchema,
  /** Used for the people `deck.trial` is on for; null: no trial. */
  trialWeights: deckWeightsSchema.nullable(),
  refill: deckRefillWireSchema,
  passReturnDays: z.number().int(),
  /** `deck.quality_prior` (`DECK_BOUNDS.qualityPrior`): decisions that count as much as everyone's average in the like rates. */
  qualityPrior: z.number().int(),
  defaults: z.object({ weights: deckWeightsSchema, refill: deckRefillWireSchema, passReturnDays: z.number().int(), qualityPrior: z.number().int() }),
  /** The trial's flag as it stands (`exists` false: not created yet). */
  trialFlag: z.object({ key: flagKeySchema, exists: z.boolean(), enabled: z.boolean(), percent: z.number().int() }),
});
export type AdminDeckSettings = z.infer<typeof adminDeckSettingsSchema>;

/** Weights as a save sends them (each checked against `DECK_BOUNDS.weight`: 422 `out_of_range`). */
export const deckWeightsInputSchema = z.strictObject(
  Object.fromEntries(deckWeightKeys.map((key) => [key, z.number()])) as Record<(typeof deckWeightKeys)[number], z.ZodNumber>,
);

export const adminDeckSettingsUpdateSchema = z.strictObject({
  baseVersion: settingsVersionSchema,
  weights: deckWeightsInputSchema,
  trialWeights: deckWeightsInputSchema.nullable(),
  refill: deckRefillWireSchema,
  passReturnDays: z.number().int(),
  qualityPrior: z.number().int(),
});
export type AdminDeckSettingsUpdate = z.infer<typeof adminDeckSettingsUpdateSchema>;

export const adminDeckPreviewRequestSchema = z.strictObject({
  user: publicUidSchema,
  /** Proposed weights shown beside the current ones (unsaved). */
  weights: deckWeightsSchema.optional(),
});
export type AdminDeckPreviewRequest = z.infer<typeof adminDeckPreviewRequestSchema>;

export const deckPreviewIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const adminDeckPreviewStartedSchema = z.object({ previewId: deckPreviewIdSchema, expiresAt: timeSchema });
export const adminDeckPreviewParamsSchema = z.object({ previewId: deckPreviewIdSchema });

/**
 * Each weighted term of a previewed score (load counts against it). The
 * distance term is the band's (at its near edge), null for someone who
 * hides their distance.
 */
export const deckPreviewPartsSchema = z.object({
  ...(Object.fromEntries(deckWeightKeys.map((key) => [key, z.number()])) as Record<Exclude<(typeof deckWeightKeys)[number], 'dist'>, z.ZodNumber>),
  dist: z.number().nullable(),
});
export type DeckPreviewParts = z.infer<typeof deckPreviewPartsSchema>;

export const deckPreviewEntrySchema = z.object({
  user: adminUserRefSchema,
  rank: z.number().int().positive(),
  /** The sum of the parts shown. */
  score: z.number(),
  parts: deckPreviewPartsSchema,
  /**
   * How often the person likes the people they decide on, relative to everyone's rate (`discovery.giving` / 1000,
   * two decimals: 0.5 is exactly the average, and the value of someone with no decision yet): it goes into the
   * `recip` term and is no part of the score of its own; null in a preview worked out before it was kept.
   */
  giving: z.number().min(0).max(1).nullable(),
  /** The distance band (km upper bound, or far); null when unknown or hidden by the person. */
  distance: z.enum(deckPreviewDistances).nullable(),
  boosted: z.boolean(),
});
export type DeckPreviewEntry = z.infer<typeof deckPreviewEntrySchema>;

export const deckPreviewReasons = ['missing', 'status', 'preferences', 'location', 'basics'] as const;

export const adminDeckPreviewSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('not_eligible'), reason: z.enum(deckPreviewReasons) }),
  z.object({ status: z.literal('failed') }),
  z.object({
    status: z.literal('ready'),
    viewer: adminUserRefSchema,
    store: z.enum(['play', 'bazaar', 'none']),
    /** The viewer is on the trial weights (the "current" list uses them). */
    trial: z.boolean(),
    /** Candidates read, dropped as seen, dropped by filters. */
    pool: count,
    seenDropped: count,
    filteredOut: count,
    /** People who liked the viewer: never listed, only counted. */
    likersHidden: count,
    /** Candidates left out because they reached the daily show cap (0 while it is off). */
    capped: count,
    current: z.array(deckPreviewEntrySchema).max(DECK_PREVIEW_TOP),
    proposed: z.array(deckPreviewEntrySchema).max(DECK_PREVIEW_TOP).nullable(),
  }),
]);
export type AdminDeckPreview = z.infer<typeof adminDeckPreviewSchema>;
