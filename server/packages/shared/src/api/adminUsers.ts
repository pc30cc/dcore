import { z } from 'zod';
import type { DistanceUnit } from '../appConfig.js';
import {
  accountStatus,
  appealStatus,
  auditTarget,
  consentKind,
  deletedVia,
  fieldType,
  gender,
  installSource,
  integrity,
  intention,
  ledgerReason,
  locationSource,
  moderationKind,
  moderationReason,
  photoRejectReason,
  photoStatus,
  platform,
  productKind,
  purchaseState,
  reportContext,
  reportReason,
  reportResolution,
  reportStatus,
  revokeReason,
  sessionIntegrity,
  store,
  subscriptionStatus,
  textRejectReason,
  textState,
  walletItem,
} from '../codes.js';
import { localeSchema } from '../locale.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { adminIdSchema } from './admin.js';
import {
  activeWithinDaysSchema,
  countrySchema,
  dateSchema,
  httpUrl,
  idSchema,
  notificationPrefsSchema,
  publicUidSchema,
  settingsSchema,
  timeSchema,
} from './common.js';
import { BULK_USERS_MAX, BULK_USERS_MIN } from './limits.js';

/**
 * The admin panel's user routes (`/v1/admin/users*`, the text decisions of
 * `/v1/admin/moderation/texts/{id}/*`, `/v1/admin/moderation/reasons`).
 *
 * A person is always their public id here (`AdminUserRef.id`), under a
 * neutral member name (`user`, `reported`, `reporter`, `linked`); every
 * other id is a decimal string, admin ids included. Enumerations are the
 * code tables' names, internal ones (a shadowban, a purged account)
 * included: admins see them. The phone number only travels in the answer of
 * `POST /users/{id}/reveal-phone`; search text only in a request body.
 */

// ─── People ───────────────────────────────────────────────────────────────

/** An admin as other answers name them. */
export const adminRefSchema = z.object({ id: adminIdSchema, displayName: z.string() });
export type AdminRef = z.infer<typeof adminRefSchema>;

/** A person: public id, display name (none before onboarding), status and the main approved photo (320 px) when a CDN is configured. */
export const adminUserRefSchema = z.object({
  id: publicUidSchema,
  name: z.string().nullable(),
  status: accountStatus.schema,
  photoUrl: httpUrl.optional(),
});
export type AdminUserRef = z.infer<typeof adminUserRefSchema>;

export const adminUserSummarySchema = adminUserRefSchema.extend({
  shadowbanned: z.boolean(),
  test: z.boolean(),
  verified: z.boolean(),
  country: z.string().nullable(),
  createdAt: timeSchema,
  lastActiveOn: dateSchema.nullable(),
  /** users.locale as stored: the language the person reads their messages in follows its first two letters. */
  locale: z.string(),
});
export type AdminUserSummary = z.infer<typeof adminUserSummarySchema>;

/** A catalogue text in each language it has (a field, an option, a city): the panel shows its own language's. */
export const adminLabelsSchema = z.object({ fa: z.string().optional(), en: z.string().optional(), tr: z.string().optional() });
export type AdminLabels = z.infer<typeof adminLabelsSchema>;

/** A plan's own names, by language. */
const planNamesSchema = z.object({ fa: z.string().optional(), en: z.string().optional(), tr: z.string().optional() });

/** A person as the list and the head of their page show them; the fields added are absent from an API that predates them. */
export const adminPersonSchema = adminUserSummarySchema.extend({
  gender: gender.schema.nullable().optional(),
  age: z.number().int().min(0).max(150).nullable().optional(),
  /** Their home city's names; null: none chosen, or one the city list lacks. */
  city: adminLabelsSchema.nullable().optional(),
  /** The best plan running now, bought or given; null: the free one. `renews`: a store renews it by itself. `names`: for a role that does not read the plans. */
  plan: z.object({ key: z.string(), names: planNamesSchema.optional(), until: timeSchema, renews: z.boolean() }).nullable().optional(),
  /** The minute they were last seen, kept for a while; null: longer ago (`lastActiveOn` has the day). */
  lastSeenAt: timeSchema.nullable().optional(),
});
export type AdminPerson = z.infer<typeof adminPersonSchema>;

/** The states of an account the user list can show alone, each served by its own index. */
export const adminUserFilters = ['pending_review', 'suspended', 'banned', 'shadowbanned', 'test'] as const;
export const adminUserFilterSchema = z.enum(adminUserFilters);
export type AdminUserFilter = z.infer<typeof adminUserFilterSchema>;

/** A city is its GeoNames id. */
const CITY_ID_MAX = 2_147_483_647;
const cityIdSchema = z.number().int().min(1).max(CITY_ID_MAX);

/**
 * What a group of people has in common, each part alone or with the others:
 * a home city, woman or man, `new` (joined this week), `plan` (one runs
 * now), `unliked` (active, joined within five weeks, and nobody has liked
 * them yet) and `complaint` (an open one is about them). Never a name, a
 * number or an id of a person.
 */
export const adminPeopleFilterSchema = z.strictObject({
  city: cityIdSchema.optional(),
  gender: gender.schema.optional(),
  new: z.literal(true).optional(),
  plan: z.literal(true).optional(),
  unliked: z.literal(true).optional(),
  complaint: z.literal(true).optional(),
});
export type AdminPeopleFilter = z.infer<typeof adminPeopleFilterSchema>;

/** A part of a filter in an address: `1`, or left out. */
const asked = z.literal('1').optional();
/** The parts of {@link adminPeopleFilterSchema} as an address carries them. */
export const adminPeopleQuery = {
  city: z.coerce.number().int().min(1).max(CITY_ID_MAX).optional(),
  gender: gender.schema.optional(),
  new: asked,
  plan: asked,
  unliked: asked,
  complaint: asked,
};
/** The filter an address asks for: what is left out is not there. */
export function adminPeopleFilterOf(query: { [K in keyof typeof adminPeopleQuery]?: z.infer<(typeof adminPeopleQuery)[K]> }): AdminPeopleFilter {
  return {
    ...(query.city === undefined ? {} : { city: query.city }),
    ...(query.gender === undefined ? {} : { gender: query.gender }),
    ...(query.new === undefined ? {} : { new: true as const }),
    ...(query.plan === undefined ? {} : { plan: true as const }),
    ...(query.unliked === undefined ? {} : { unliked: true as const }),
    ...(query.complaint === undefined ? {} : { complaint: true as const }),
  };
}

/** The list's address: the filter, and with it one state of the account (`filter`). */
export const adminUserListQuerySchema = pageQuerySchema.extend({ filter: adminUserFilterSchema.optional(), ...adminPeopleQuery });
export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;
export const adminUserListSchema = pageSchema(adminPersonSchema);
export type AdminUserList = z.infer<typeof adminUserListSchema>;

/** `GET /v1/admin/users/cities`: the cities people live in, the fullest first. */
export const adminPeopleCitiesSchema = z.object({ items: z.array(z.object({ id: cityIdSchema, name: adminLabelsSchema, people: z.number().int().min(1) })) });
export type AdminPeopleCities = z.infer<typeof adminPeopleCitiesSchema>;

/**
 * Search text: a public id, a phone number, a store order id, a purchase
 * token or part of a name; with `by: "device"`, a device id (the device's
 * account and every account with a device of the same key).
 */
export const adminUserSearchRequestSchema = z.strictObject({ q: z.string().trim().min(1).max(4_096), by: z.enum(['device']).optional() });
export const adminUserMatchSchema = z.enum(['id', 'phone', 'order', 'token', 'name', 'device']);
export const adminUserSearchResultSchema = z.object({
  items: z.array(
    adminPersonSchema.extend({
      matchedBy: adminUserMatchSchema,
      /** A search by device: the account's device found (the one asked for, or its device of the same key) and its last use. */
      device: z.object({ id: idSchema, lastUsedAt: timeSchema }).optional(),
    }),
  ),
});
export type AdminUserSearchResult = z.infer<typeof adminUserSearchResultSchema>;

// ─── Moderation actions ───────────────────────────────────────────────────

export const adminActionAppealSchema = z.object({
  id: idSchema,
  status: appealStatus.schema,
  body: z.string(),
  decisionText: z.string().nullable(),
  decidedAt: timeSchema.nullable(),
  decidedBy: adminRefSchema.nullable(),
});

/**
 * A moderation record, every kind (a shadowban and internal notes included).
 * `reason` is the code's name in the reason table of its kind
 * (`moderationReason`; `photoRejectReason` for a rejected photo,
 * `textRejectReason` for a rejected text), `other` for an unknown code.
 * `standing`: a warning, suspension, ban or shadowban that is not revoked,
 * has started and has not ended. `admin` null: an automatic rule. A lift's
 * and a device ban's reasonText are internal: empty for a caller without
 * moderation.read.
 */
export const adminActionSchema = z.object({
  id: idSchema,
  kind: moderationKind.schema,
  reason: z.string(),
  reasonText: z.string(),
  note: z.string().nullable(),
  startsAt: timeSchema,
  endsAt: timeSchema.nullable(),
  revokedAt: timeSchema.nullable(),
  admin: adminRefSchema.nullable(),
  revokedBy: adminRefSchema.nullable(),
  reportId: idSchema.nullable(),
  standing: z.boolean(),
  appeal: adminActionAppealSchema.nullable(),
});
export type AdminAction = z.infer<typeof adminActionSchema>;

export const sideEffectsSchema = z.enum(['done', 'failed']);
export type SideEffects = z.infer<typeof sideEffectsSchema>;

// ─── The user page ────────────────────────────────────────────────────────

/** A prompt's question in each language the catalogue has it in. */
export const promptQuestionSchema = z.partialRecord(localeSchema, z.string());

export const adminProfilePromptSchema = z.object({
  position: z.number().int().min(0).max(2),
  promptId: z.number().int(),
  question: promptQuestionSchema,
  /** Null for a voice answer. */
  answer: z.string().nullable(),
  /** A voice answer: its length, and a link to play it (none without a CDN). */
  voice: z.object({ durationMs: z.number().int().min(0), url: z.string().optional() }).optional(),
  status: textState.schema,
  rejectReason: textRejectReason.schema.optional(),
});
export type AdminProfilePrompt = z.infer<typeof adminProfilePromptSchema>;

/** A member's opening question, in any state. */
export const adminProfileOpenerSchema = z.object({
  text: z.string(),
  status: textState.schema,
  rejectReason: textRejectReason.schema.optional(),
});
export type AdminProfileOpener = z.infer<typeof adminProfileOpenerSchema>;

export const adminUserProfileSchema = z.object({
  name: z.string(),
  about: z.string().nullable(),
  job: z.string().nullable(),
  textState: textState.schema,
  textRejectReason: textRejectReason.schema.optional(),
  intention: intention.schema.optional(),
  completeness: z.number().int().min(0).max(100),
  /** profiles.version: the text decisions and the rename send it back. */
  version: z.number().int().positive(),
  prompts: z.array(adminProfilePromptSchema),
  /** Absent: none. */
  opener: adminProfileOpenerSchema.optional(),
  /**
   * The stored links, whatever the configuration shows (null: none): a
   * handle and a `<type>:<id>`, shown as text. Absent from an API that
   * predates them.
   */
  links: z.object({ instagram: z.string().nullable(), spotify: z.string().nullable() }).optional(),
});

export const adminUserDetailSchema = adminPersonSchema.extend({
  locale: z.string(),
  gender: gender.schema.nullable(),
  birthDate: dateSchema.nullable(),
  deletedAt: timeSchema.nullable(),
  /** A deleted account is restorable until then (the purge). */
  purgeAt: timeSchema.nullable(),
  deletedVia: deletedVia.schema.nullable(),
  /** The status a deleted account returns to on a restore. */
  restoreStatus: accountStatus.schema.nullable(),
  onboardingStep: z.number().int(),
  /**
   * Where the install that made the account came from (null: the sign-up
   * named no installer); written once, at sign-up. Absent from an API that
   * predates it.
   */
  installSource: installSource.schema.nullable().optional(),
  /** The install referrer's campaign tags the sign-up sent (null: none); absent from an API that predates them. */
  installCampaign: z.object({ source: z.string().optional(), medium: z.string().optional(), name: z.string().optional() }).nullable().optional(),
  phoneOnFile: z.boolean(),
  googleOnFile: z.boolean(),
  /** An active legal hold names the account. */
  heldNow: z.boolean(),
  profile: adminUserProfileSchema.nullable(),
  /** Warnings, suspensions, bans and shadowbans in effect. */
  standing: z.array(adminActionSchema),
  /** Open reports against the person: at most 20 counted, `more` beyond. */
  openReports: z.object({ count: z.number().int().min(0).max(20), more: z.boolean() }),
});
export type AdminUserDetail = z.infer<typeof adminUserDetailSchema>;

export const adminUserPhotoSchema = z.object({
  id: idSchema,
  position: z.number().int().min(0).max(8),
  status: photoStatus.schema,
  rejectReason: photoRejectReason.schema.optional(),
  /** Automatic labels (`photoModFlags` names). */
  modFlags: z.array(z.string()),
  hasFace: z.boolean().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAt: timeSchema,
  decidedAt: timeSchema.nullable(),
  decidedBy: adminRefSchema.nullable(),
  /** 640 px; absent while processing or without a CDN. */
  url: httpUrl.optional(),
  /** 320 px. */
  thumbUrl: httpUrl.optional(),
});
export const adminUserPhotosSchema = z.object({ items: z.array(adminUserPhotoSchema) });
export type AdminUserPhoto = z.infer<typeof adminUserPhotoSchema>;

/** The account's short video in any state (`GET /v1/admin/users/{id}/video`; `video` null when it has none). */
export const adminUserVideoSchema = z.object({
  id: idSchema,
  status: photoStatus.schema,
  rejectReason: photoRejectReason.schema.optional(),
  /** Automatic labels of its frames (`photoModFlags` names). */
  modFlags: z.array(z.string()),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAt: timeSchema,
  decidedAt: timeSchema.nullable(),
  decidedBy: adminRefSchema.nullable(),
  /** The MP4 and its poster; present while the files exist (review, approved) and a CDN is set. */
  url: httpUrl.optional(),
  posterUrl: httpUrl.optional(),
});
export type AdminUserVideo = z.infer<typeof adminUserVideoSchema>;
export const adminUserVideoBodySchema = z.object({ video: adminUserVideoSchema.nullable() });

/** The automatic detectors that file reports (`reports.evidence.detector`). */
export const spamDetectors = ['like_burst', 'copied_messages', 'early_links', 'shared_device'] as const;
export type SpamDetector = (typeof spamDetectors)[number];
export const spamDetectorSchema = z.enum(spamDetectors);

/**
 * A shared-device report's line (`reports.details`, the server's words,
 * in English): a lower bound, since the read stops at the threshold and
 * counts every account that signed in on the device.
 */
export function sharedDeviceDetails(accounts: number, days: number): string {
  return `shared_device: at least ${accounts} accounts used this device in the last ${days} days`;
}

const SHARED_DEVICE_DETAILS = /^shared_device: at least ([1-9][0-9]{0,5}) accounts used this device in the last ([1-9][0-9]{0,5}) days$/;

/** The numbers of a {@link sharedDeviceDetails} line, or null for any other text. */
export function sharedDeviceCounts(details: string | null | undefined): { accounts: number; days: number } | null {
  const match = details ? SHARED_DEVICE_DETAILS.exec(details) : null;
  return match ? { accounts: Number(match[1]), days: Number(match[2]) } : null;
}

/** A report as the lists show it; `reporter` null: raised by an automatic detector. */
export const adminReportSummarySchema = z.object({
  id: idSchema,
  priority: z.number().int().min(0).max(100),
  reason: reportReason.schema,
  context: reportContext.schema,
  status: reportStatus.schema,
  filedAt: timeSchema,
  reported: adminUserRefSchema,
  reporter: adminUserRefSchema.nullable(),
  assignee: adminRefSchema.nullable(),
  /** `collecting` while the chat evidence waits for the message stream. */
  evidence: z.enum(['complete', 'collecting']),
  /** How a closed report was closed. */
  resolution: reportResolution.schema.optional(),
  resolvedAt: timeSchema.optional(),
  /** Filed with an outside authority (a report_filings row). */
  filed: z.boolean(),
  /** The reporter was sent the outcome when it was closed (reports.reporter_notified). */
  reporterNotified: z.boolean(),
  /** The automatic detector that filed it (`reporter` null), while its evidence is kept. */
  detector: spamDetectorSchema.optional(),
});
export type AdminReportSummary = z.infer<typeof adminReportSummarySchema>;

export const adminUserReportsQuerySchema = pageQuerySchema.extend({ side: z.enum(['received', 'filed']).default('received') });
export const adminReportPageSchema = pageSchema(adminReportSummarySchema);

export const adminActionPageSchema = pageSchema(adminActionSchema);

/** The source of a subscription or balance: a store, or null for admin grants, gifts and rewards. */
const sourceSchema = store.schema.nullable();

/** Money of one currency, in micros as text (no float rounding); `estimated`: some of it is the catalogue's price, not what the store reported. */
export const adminMoneySchema = z.object({ micros: z.string().regex(/^-?[0-9]{1,19}$/, 'must be decimal micros'), currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code'), estimated: z.boolean() });
export type AdminMoney = z.infer<typeof adminMoneySchema>;

/** What a product gives, for words instead of the store's sku: a plan for a period (`P1M`), or so many of an item. */
export const adminProductGivesSchema = z.union([z.object({ plan: z.string(), names: planNamesSchema.optional(), period: z.string().nullable() }), z.object({ item: walletItem.schema, each: z.number().int().min(1) })]);
export type AdminProductGives = z.infer<typeof adminProductGivesSchema>;

export const adminUserPurchasesSchema = z.object({
  subscriptions: z.array(
    z.object({
      store: sourceSchema,
      plan: z.string(),
      status: subscriptionStatus.schema,
      startedAt: timeSchema,
      expiresAt: timeSchema,
      autoRenew: z.boolean(),
    }),
  ),
  /** The newest 50 purchases; never the token or its hash. */
  items: z.array(
    z.object({
      id: idSchema,
      store: store.schema,
      /** The store's sku. */
      productId: z.string(),
      kind: productKind.schema,
      state: purchaseState.schema,
      quantity: z.number().int(),
      purchasedAt: timeSchema,
      expiresAt: timeSchema.nullable(),
      orderId: z.string().nullable(),
      autoRenew: z.boolean().nullable(),
      isTest: z.boolean(),
      region: z.string().nullable(),
      /** Absent from an API that predates it. */
      gives: adminProductGivesSchema.optional(),
      /** What was paid for it, renewals included and refunds taken off; null: nothing yet. Absent from an API that predates it. */
      paid: adminMoneySchema.nullable().optional(),
    }),
  ),
  /** What they have paid in all, per currency (test purchases left out, refunds taken off); absent from an API that predates it. */
  spent: z.array(adminMoneySchema).optional(),
});

export type AdminUserPurchases = z.infer<typeof adminUserPurchasesSchema>;

export const adminLedgerEntrySchema = z.object({
  id: idSchema,
  at: timeSchema,
  item: walletItem.schema,
  store: sourceSchema,
  delta: z.number().int(),
  balanceAfter: z.number().int(),
  reason: ledgerReason.schema,
  admin: adminRefSchema.nullable(),
  /** An admin's note on a gift or a correction (never shown to the person). */
  note: z.string().nullable(),
});
export const adminUserWalletSchema = z.object({
  balances: z.array(z.object({ item: walletItem.schema, store: sourceSchema, balance: z.number().int() })),
  ledger: pageSchema(adminLedgerEntrySchema),
});
export type AdminLedgerEntry = z.infer<typeof adminLedgerEntrySchema>;
export type AdminUserWallet = z.infer<typeof adminUserWalletSchema>;

export const adminUserDevicesSchema = z.object({
  items: z.array(
    z.object({
      id: idSchema,
      platform: platform.schema,
      store: store.schema,
      appVersion: z.number().int(),
      integrity: integrity.schema,
      locale: z.string().nullable(),
      updatedAt: timeSchema,
      disabledAt: timeSchema.nullable(),
      /** Pushes find it: a push token is on file (never the token), or it asks for its news itself. */
      push: z.boolean(),
      /** Other accounts seen on the same device (up to 10). */
      linked: z.array(adminUserRefSchema),
    }),
  ),
});

export type AdminUserDevice = z.infer<typeof adminUserDevicesSchema>['items'][number];

export const adminUserSessionsSchema = z.object({
  items: z.array(
    z.object({
      id: idSchema,
      createdAt: timeSchema,
      refreshedAt: timeSchema,
      expiresAt: timeSchema,
      revokedAt: timeSchema.nullable(),
      revokeReason: revokeReason.schema.nullable(),
      store: store.schema,
      appVersion: z.number().int().nullable(),
      deviceId: idSchema.nullable(),
      /** The device check of the sign-in that made the session; null: none was made (not a phone sign-in, or older). */
      integrity: sessionIntegrity.schema.nullable(),
    }),
  ),
});

export type AdminUserSession = z.infer<typeof adminUserSessionsSchema>['items'][number];

export const adminUserConsentsSchema = z.object({
  items: z.array(
    z.object({
      kind: consentKind.schema,
      version: z.number().int(),
      acceptedAt: timeSchema,
      withdrawnAt: timeSchema.nullable(),
      store: store.schema.nullable(),
    }),
  ),
});

export type AdminUserConsent = z.infer<typeof adminUserConsentsSchema>['items'][number];

/** The stats tab's conversations: the person's newest this many matches made within the last `ADMIN_USER_STATS_DAYS` days. */
export const ADMIN_USER_STATS_MATCHES = 50;
export const ADMIN_USER_STATS_DAYS = 90;

const tally = z.number().int().nonnegative();
const requestTallySchema = z.object({ pending: tally, accepted: tally, declined: tally, expired: tally, withdrawn: tally });

/**
 * A person's figures (`GET /users/{id}/stats`), from stored rows and the
 * quota counters. Counts are whole numbers and the reply rate a share from
 * 0 to 1, unformatted.
 */
export const adminUserStatsSchema = z.object({
  likes: z.object({
    /** Likes received within the last `windowDays` days (`likes.window_days`; no older like is kept), super likes included. */
    received: tally,
    superReceived: tally,
    windowDays: z.number().int().positive(),
    /** Likes counted against today's allowance (UTC day) and super likes against this week's (ISO week); null: the counter could not be read. */
    givenToday: tally.nullable(),
    superGivenThisWeek: tally.nullable(),
  }),
  matches: z.object({
    total: tally,
    active: tally,
    bySource: z.object({ like: tally, superLike: tally, request: tally, itemLike: tally, social: tally }),
    /** Unmatched by the person or by the other one, ended by a block, by a ban or deletion, by an admin. */
    ended: z.object({ byThem: tally, byOther: tally, byBlock: tally, byBanOrDeletion: tally, byAdmin: tally }),
  }),
  /** The requests still stored, by status: decided ones are deleted `keptDays` days after the decision. */
  requests: z.object({ sent: requestTallySchema, received: requestTallySchema, keptDays: z.number().int().positive() }),
  conversations: z.object({
    /** The matches looked at (see `ADMIN_USER_STATS_MATCHES`). */
    matches: tally,
    withMessages: tally,
    bothWrote: tally,
    startedByThem: tally,
    /** Of the matches the other one wrote in first, the share the person wrote in after; null when there is none. */
    replyRate: z.number().min(0).max(1).nullable(),
  }),
});
export type AdminUserStats = z.infer<typeof adminUserStatsSchema>;

/**
 * One audit row. `targetRef` is the row's id (decimal); about a person it is
 * null and `user` carries their public id (a raw user id never travels).
 */
export const auditEntrySchema = z.object({
  id: idSchema,
  at: timeSchema,
  admin: adminRefSchema.nullable(),
  action: z.string(),
  targetType: auditTarget.schema,
  targetRef: z.string().nullable(),
  user: publicUidSchema.optional(),
  ip: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;
export const auditPageSchema = pageSchema(auditEntrySchema);

// ─── Sensitive views and test accounts ────────────────────────────────────

export const adminRevealPhoneSchema = z.object({ phone: z.string() });

export const adminTestAccountRequestSchema = z.strictObject({ test: z.boolean() });
export const adminUserChangeSchema = z.object({ user: adminUserDetailSchema, sideEffects: sideEffectsSchema });

// ─── Penalties ────────────────────────────────────────────────────────────

const reasonText = z.string().trim().min(1).max(1_000);
const note = z.string().trim().max(2_000);

/**
 * Every member a penalty takes; each kind's body is a strict subset of it
 * ({@link adminPenaltySchemas}): a warning has no end, a suspension needs
 * one, a shadowban carries no message (the person is never told).
 */
export const adminPenaltyRequestSchema = z.strictObject({
  reason: moderationReason.schema,
  reasonText: reasonText.optional(),
  note: note.optional(),
  endsAt: timeSchema.optional(),
  reportId: idSchema.optional(),
});
export type AdminPenaltyRequest = z.infer<typeof adminPenaltyRequestSchema>;

export const adminPenaltyKinds = ['warn', 'suspend', 'ban', 'shadowban'] as const;
export type AdminPenaltyKind = (typeof adminPenaltyKinds)[number];

export const adminPenaltySchemas = {
  warn: z.strictObject({ reason: moderationReason.schema, reasonText, note: note.optional(), reportId: idSchema.optional() }),
  suspend: z.strictObject({ reason: moderationReason.schema, reasonText, note: note.optional(), endsAt: timeSchema, reportId: idSchema.optional() }),
  ban: z.strictObject({ reason: moderationReason.schema, reasonText, note: note.optional(), endsAt: timeSchema.optional(), reportId: idSchema.optional() }),
  shadowban: z.strictObject({ reason: moderationReason.schema, note: note.optional(), endsAt: timeSchema.optional(), reportId: idSchema.optional() }),
} as const satisfies Record<AdminPenaltyKind, z.ZodType>;

export { PENALTY_MAX_DAYS } from './limits.js';

/** `deviceBansRemoved` (a lift): the device, phone and Google bans made for the action, removed with it. */
export const adminActionResultSchema = z.object({
  user: adminUserDetailSchema,
  action: adminActionSchema,
  deviceBansRemoved: z.number().int().min(0).optional(),
  sideEffects: sideEffectsSchema,
});

export const adminLiftRequestSchema = z.strictObject({ actionId: idSchema, reasonText: reasonText.optional() });

export const adminRevokeSessionsRequestSchema = z.strictObject({ note: note.optional() });
export const adminRevokeSessionsResultSchema = z.object({ sessions: z.number().int().min(0), sideEffects: sideEffectsSchema });

export const adminDeleteUserRequestSchema = z.strictObject({ note: note.optional() });
export const adminDeleteUserResultSchema = z.object({ user: adminUserDetailSchema, purgeAt: timeSchema, sideEffects: sideEffectsSchema });

// ─── Bulk actions ─────────────────────────────────────────────────────────

export { BULK_USERS_MAX, BULK_USERS_MIN } from './limits.js';

/** What a bulk action does to each chosen person (`POST /v1/admin/users/bulk/{kind}`): a penalty or a sign-out everywhere. */
export const adminBulkKinds = ['warn', 'suspend', 'ban', 'shadowban', 'revoke-sessions'] as const;
export type AdminBulkKind = (typeof adminBulkKinds)[number];

/** The chosen people: public ids, each once, in the order they are written. */
const bulkUsers = z
  .array(publicUidSchema)
  .min(BULK_USERS_MIN)
  .max(BULK_USERS_MAX)
  .refine((list) => new Set(list).size === list.length, 'each person once');

/** The message per language; a person whose language is left out reads the reason's own text in it. */
export const adminBulkReasonTextsSchema = z.strictObject({ fa: reasonText.optional(), en: reasonText.optional(), tr: reasonText.optional() });
export type AdminBulkReasonTexts = z.infer<typeof adminBulkReasonTextsSchema>;

/**
 * Every bulk body names the request once (`requestId`, a retry of a request
 * that wrote someone is refused), the people, and `confirm`: the count the
 * admin typed, which must equal the number of people. A penalty takes what
 * the single route takes, the message per language, and no report.
 */
export const adminBulkBase = { requestId: z.uuid(), users: bulkUsers, confirm: z.number().int() };
const bulkBase = adminBulkBase;

export const adminBulkSchemas = {
  warn: z.strictObject({ ...bulkBase, reason: moderationReason.schema, reasonTexts: adminBulkReasonTextsSchema.optional(), note: note.optional() }),
  suspend: z.strictObject({ ...bulkBase, reason: moderationReason.schema, reasonTexts: adminBulkReasonTextsSchema.optional(), note: note.optional(), endsAt: timeSchema }),
  ban: z.strictObject({ ...bulkBase, reason: moderationReason.schema, reasonTexts: adminBulkReasonTextsSchema.optional(), note: note.optional(), endsAt: timeSchema.optional() }),
  shadowban: z.strictObject({ ...bulkBase, reason: moderationReason.schema, note: note.optional(), endsAt: timeSchema.optional() }),
  'revoke-sessions': z.strictObject({ ...bulkBase, note: note.optional() }),
} as const satisfies Record<AdminBulkKind, z.ZodType>;

/** Each person's outcome: written, already in the state (nothing written), no such account (or deleted), or a write that failed. */
export const adminBulkOutcomes = ['done', 'already', 'missing', 'failed'] as const;
export type AdminBulkOutcome = (typeof adminBulkOutcomes)[number];

export const adminBulkItemSchema = z.object({
  /** The person as read in their transaction; only the public id given for one not read. */
  user: z.union([adminUserRefSchema, z.object({ id: publicUidSchema })]),
  outcome: z.enum(adminBulkOutcomes),
  /** The record written for the person (`done`). */
  actionId: idSchema.optional(),
  /** The sessions a sign-out revoked (`done`). */
  sessions: z.number().int().min(0).optional(),
  sideEffects: sideEffectsSchema.optional(),
});
export type AdminBulkItem = z.infer<typeof adminBulkItemSchema>;

/** The people in the order given; `summaryRecorded` false: the request's own audit row was refused (the people's rows stay). */
export const adminBulkResultSchema = z.object({
  bulkId: idSchema,
  results: z.array(adminBulkItemSchema),
  summaryRecorded: z.boolean(),
});
export type AdminBulkResult = z.infer<typeof adminBulkResultSchema>;

/** `POST /v1/admin/users/{id}/links/clear`: both links removed, with the reason the record keeps. */
export const adminLinksClearRequestSchema = z.strictObject({ reason: textRejectReason.schema });
export type AdminLinksClearRequest = z.infer<typeof adminLinksClearRequestSchema>;

export const adminRenameRequestSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(40),
  reason: textRejectReason.schema,
  version: z.number().int().positive(),
});

/**
 * `PATCH /v1/admin/users/{id}/basics`: a birth date or a gender corrected
 * (at least one), with the reason the record keeps (never shown to the
 * person) and, optionally, the person's support request that asked for it.
 */
export const adminBasicsRequestSchema = z
  .strictObject({
    birthDate: dateSchema.optional(),
    gender: gender.schema.optional(),
    reason: z.string().trim().min(3).max(500),
    ticketId: idSchema.optional(),
  })
  .refine((body) => body.birthDate !== undefined || body.gender !== undefined, 'a birth date or a gender is required');
export type AdminBasicsRequest = z.infer<typeof adminBasicsRequestSchema>;

/** `POST /v1/admin/users/{id}/verified/revoke`: the verified mark taken back, with the reason the record keeps (the person reads it nowhere, and may prove their face again). 409 `not_verified` without one. */
export const adminVerifiedRevokeSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export type AdminVerifiedRevoke = z.infer<typeof adminVerifiedRevokeSchema>;

// ─── Details ──────────────────────────────────────────────────────────────

const labelsSchema = adminLabelsSchema;
const optionLabelSchema = z.object({ id: z.number().int(), label: labelsSchema });

/** Where discovery places the person: a city's names and a country code, never a point or a cell. */
const placeSchema = z.object({ city: labelsSchema.nullable(), country: countrySchema });

/**
 * `GET /v1/admin/users/{id}/details`: what the app sets and the server
 * stores. `preferences` is null before onboarding stored them; `place.travel`
 * only while the stay runs. Private answers and the answers of sensitive
 * fields are in `fields.items` for a role holding moderation.read only, else
 * counted in `fields.hidden`.
 */
export const adminUserDetailsSchema = z.object({
  preferences: z
    .object({
      interestedIn: z.array(gender.schema),
      ageMin: z.number().int(),
      ageMax: z.number().int(),
      maxDistanceKm: z.number().int(),
      wholeCountry: z.boolean(),
      verifiedOnly: z.boolean(),
      intents: z.array(intention.schema),
      activeWithinDays: activeWithinDaysSchema,
      /** The advanced filters: a choice field's options, or a number field's range (with its unit). */
      filters: z.array(
        z.object({
          key: z.string(),
          label: labelsSchema,
          options: z.array(optionLabelSchema).optional(),
          range: z.object({ min: z.number(), max: z.number() }).optional(),
          unit: z.string().optional(),
        }),
      ),
      /** Filters on private or sensitive fields left out without moderation.read (what a person asks for tells their own answer). */
      hiddenFilters: z.number().int().min(0),
    })
    .nullable(),
  place: z.object({
    home: placeSchema.extend({ source: locationSource.schema.nullable() }).nullable(),
    travel: placeSchema.extend({ until: timeSchema }).nullable(),
  }),
  fields: z.object({
    items: z.array(
      z.object({
        id: z.number().int(),
        key: z.string(),
        label: labelsSchema,
        kind: fieldType.schema,
        public: z.boolean(),
        sensitive: z.boolean(),
        /** A choice answer's options; an option the catalogue no longer has is left out. */
        options: z.array(optionLabelSchema).optional(),
        number: z.number().optional(),
        unit: z.string().optional(),
        text: z.string().optional(),
        /** A country answer's code. */
        country: z.string().optional(),
        /** A place answer's province or city; absent for one the city table no longer holds. */
        place: labelsSchema.optional(),
      }),
    ),
    hidden: z.number().int().min(0),
  }),
  settings: settingsSchema.extend({
    notifications: notificationPrefsSchema,
    /** users.locale: the app's language. */
    language: z.string(),
    /** Derived from the account's country (`signup.countries`): the server stores no unit of its own. */
    distanceUnit: z.enum(['km', 'mi'] as const satisfies readonly DistanceUnit[]),
    /** How many phone numbers the person hides from: only the count, for every role (which numbers, or who hides from the person, is told to nobody). */
    hiddenContacts: z.number().int().min(0),
  }),
});
export type AdminUserDetails = z.infer<typeof adminUserDetailsSchema>;

// ─── Data export ──────────────────────────────────────────────────────────

/**
 * `POST /v1/admin/users/{id}/export` (202): the export asked for, or the same
 * one asked within two minutes with the same contents (an admin whose
 * permissions put in other contents gets an export of their own).
 */
export const adminUserExportStartedSchema = z.object({ exportId: idSchema, status: z.literal('pending') });
export type AdminUserExportStarted = z.infer<typeof adminUserExportStartedSchema>;

export const adminUserExportStates = ['none', 'pending', 'ready', 'failed'] as const;
export const adminUserExportStateSchema = z.enum(adminUserExportStates);
export type AdminUserExportState = z.infer<typeof adminUserExportStateSchema>;

/** `GET /v1/admin/users/{id}/export`: `link=true` asks for a download link (signed for a minute, audited). */
export const adminUserExportQuerySchema = z.object({ link: z.enum(['true', 'false']).optional() });

/**
 * `GET /v1/admin/users/{id}/export`: the latest export of the contents the
 * reader's own permissions put in, else the latest of any contents.
 * `none`: none, or its archive is gone; `pending`: being built; `ready`:
 * stored until `expiresAt`, with `url` (valid until `urlExpiresAt`) only when
 * a link was asked for and the reader may open what is in it; `failed`: given
 * up. `requestedBy`: the admin who asked; `messages`, `support` and
 * `reports`: whether the archive holds the person's messages, their support
 * requests and the reports they filed.
 */
export const adminUserExportStatusSchema = z
  .object({
    status: adminUserExportStateSchema,
    exportId: idSchema.optional(),
    requestedAt: timeSchema.optional(),
    requestedBy: adminRefSchema.optional(),
    messages: z.boolean().optional(),
    support: z.boolean().optional(),
    reports: z.boolean().optional(),
    url: httpUrl.optional(),
    urlExpiresAt: timeSchema.optional(),
    expiresAt: timeSchema.optional(),
  })
  .refine((value) => (value.url === undefined) === (value.urlExpiresAt === undefined) && (value.url === undefined || value.status === 'ready'), {
    message: 'url and urlExpiresAt come together, with status ready only',
  })
  .refine((value) => (value.status === 'none') === (value.exportId === undefined) && (value.expiresAt === undefined || value.status === 'ready'), {
    message: 'an export is named unless none; expiresAt only while ready',
  });
export type AdminUserExportStatus = z.infer<typeof adminUserExportStatusSchema>;

// ─── Text decisions ───────────────────────────────────────────────────────

export const adminTextPartSchema = z.object({ text: z.string(), state: textState.schema });

/** A person's texts as a decision sees them: about, job title, prompt answers and the opening question. */
export const adminTextItemSchema = z.object({
  user: adminUserRefSchema,
  version: z.number().int().positive(),
  about: adminTextPartSchema.nullable(),
  job: adminTextPartSchema.nullable(),
  textRejectReason: textRejectReason.schema.optional(),
  prompts: z.array(adminProfilePromptSchema),
  /** Absent: none. */
  opener: adminProfileOpenerSchema.optional(),
});
export type AdminTextItem = z.infer<typeof adminTextItemSchema>;

export const adminTextApproveRequestSchema = z.strictObject({ version: z.number().int().positive() });
/** None of `profile`, `prompts` and `opener`: every part that waits is rejected. Parts not named that wait are approved. */
export const adminTextRejectRequestSchema = z.strictObject({
  version: z.number().int().positive(),
  reason: textRejectReason.schema,
  profile: z.boolean().optional(),
  prompts: z
    .array(z.number().int().min(0).max(2))
    .max(3)
    .refine((list) => new Set(list).size === list.length, 'each position once')
    .optional(),
  opener: z.boolean().optional(),
});
export const adminTextDecisionSchema = z.object({ texts: adminTextItemSchema, sideEffects: sideEffectsSchema });

// ─── Reasons ──────────────────────────────────────────────────────────────

export const reasonTextsSchema = z.object({ en: z.string(), fa: z.string(), tr: z.string() });
const reasonEntry = z.object({ reason: z.string(), texts: reasonTextsSchema });

/** Every reason with the text a person reads in each language (the panel pre-fills the message from it). */
export const adminReasonsSchema = z.object({
  moderation: z.array(reasonEntry),
  photo: z.array(reasonEntry),
  text: z.array(reasonEntry),
  /** app_config `photos.rules`, for reviewers who may not read the settings: whether `dress` is offered, and the oldest photo's longest wait (0: no alert). */
  photoRules: z.object({ dress: z.boolean(), alertMinutes: z.number().int().nonnegative() }),
});
export type AdminReasons = z.infer<typeof adminReasonsSchema>;
