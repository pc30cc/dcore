import { z } from 'zod';
import { entitlementFeatureKeys } from './api/common.js';
import { EMERGENCY_COUNTRY_PATTERN, EMERGENCY_NUMBER_PATTERN, EMERGENCY_NUMBERS_MAX, emergencyKinds } from './api/config.js';
import { originsSettingsSchema } from './api/origins.js';
import { welcomeOverrideSchema } from './brand.js';
import { supportCategory } from './codes.js';
import { CRASH_REPORTS_BOUNDS, CRASH_REPORTS_DEFAULT } from './crash.js';
import { FACE_CHECK_DEFAULT, faceCheckSwitchSchema } from './faceCheck.js';
import { DECK_BOUNDS, DECK_QUALITY_PRIOR_DEFAULT, REFERRAL_LIMITS, SOCIAL_LIMITS, referralItemWords, referralQualifyModes, socialTilesTemplateValid } from './growth.js';
import { HIDDEN_CONTACTS_DEFAULT, hiddenContactsSwitchSchema } from './hiddenContacts.js';
import { localeSchema } from './locale.js';
import { NEWS_BOUNDS, NEWS_SETTINGS_DEFAULT } from './news.js';
import { OPENER_DEFAULT, OPENER_IDEAS_DEFAULT, openerIdeasSchema, openerSwitchSchema } from './opener.js';
import { PHOTO_RULES_DEFAULT, photoRulesSchema } from './photoRules.js';
import { POEMS_DEFAULT, poemsSettingSchema } from './poems.js';
import { PROFILE_LINKS_DEFAULT } from './profileLinks.js';
import { PROFILE_VIDEO_DEFAULT, profileVideoSwitchSchema } from './profileVideo.js';
import { SEASONS_DEFAULT, seasonsSettingSchema } from './seasons.js';
import { uiTemplatesConfigSchema } from './templates.js';

/**
 * The typed keys of `app_config` (panel-editable settings). The database
 * keeps only JSON; every process parses the rows with these schemas when it
 * loads them into memory, so a bad value is refused once, at load time,
 * instead of on a request path. Keys use the SQL store words
 * (`cafe_bazaar`, `google_play`).
 */

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();
const hex32 = z.string().regex(/^[0-9a-f]{64}$/, 'must be 32 bytes in lowercase hex');

const versionPair = z.strictObject({ required: nonNegativeInt, recommended: nonNegativeInt }).refine(
  (v) => v.recommended >= v.required,
  'recommended must not be below required',
);

/** Distance units a country may default to. */
export const distanceUnits = ['km', 'mi'] as const;
export type DistanceUnit = (typeof distanceUnits)[number];

/** The bounds of `chat.nudge` `afterHours`, and the value without a stored row. */
export const NUDGE_AFTER_HOURS = { min: 6, max: 72 } as const;
export const CHAT_NUDGE_DEFAULT = { enabled: true, afterHours: 24 } as const;

/** The bounds of `deck.quick_pass_ms` (0 turns quick passes off), and the value without a stored row. */
export const QUICK_PASS_MS = { min: 0, max: 5_000 } as const;
export const DECK_QUICK_PASS_MS_DEFAULT = 1_500;

/** The bounds of `spam` (the automatic detectors), and the value without a stored row. */
export const SPAM_BOUNDS = {
  likeBurstMinSwipes: { min: 50, max: 2_000 },
  likeBurstRatio: { min: 0.8, max: 1 },
  copiedConversations: { min: 3, max: 50 },
  earlyLinksConversations: { min: 2, max: 20 },
  earlyLinksHours: { min: 1, max: 168 },
  sharedDeviceAccounts: { min: 2, max: 20 },
  sharedDeviceDays: { min: 1, max: 365 },
} as const;
/** `earlyLinks`, `sharedDevice` and `confirmPatterns` also apply to a stored value written without them. */
export const SPAM_DEFAULT = {
  likeBurst: { minSwipes: 200, ratio: 0.95 },
  copied: { conversations: 8 },
  earlyLinks: { conversations: 4, hours: 48 },
  sharedDevice: { accounts: 3, days: 30 },
  autoShadowban: false,
  confirmPatterns: true,
} as const;

/** SMS providers the API can route a number to. */
export const smsProviders = ['kavenegar', 'smsir', 'telnyx', 'fake'] as const;
export type SmsProviderName = (typeof smsProviders)[number];

const e164Prefix = z.string().regex(/^\+[1-9][0-9]{0,5}$/, 'must be + and a country or area prefix');

/**
 * What an Explore tab lists (`explore.tabs`); `visitors` is the profile
 * views list, `collection` this week's collection (`explore.collections`),
 * `birthday` people whose birthday it is today and who show it.
 */
export const exploreKinds = ['top', 'online', 'nearby', 'new', 'goal', 'visitors', 'collection', 'birthday'] as const;
export type ExploreKind = (typeof exploreKinds)[number];
/** Explore tabs the panel may define. */
export const EXPLORE_TABS_MAX = 8;
/** The id of an Explore tab or collection. */
export const EXPLORE_ID_PATTERN = /^[a-z][a-z0-9_]{1,23}$/;
/** An Explore tab's or collection's name, per locale. */
export const EXPLORE_LABEL_MAX = 24;

const exploreLabelSchema = z
  .partialRecord(localeSchema, z.string().trim().min(1).max(EXPLORE_LABEL_MAX))
  .refine((l) => Object.keys(l).length > 0, 'a name in at least one language is needed');

const exploreTabsSchema = z
  .array(
    z.strictObject({
      /** Stable, in the app's request path (`GET /v1/explore/{id}`). */
      id: z.string().regex(EXPLORE_ID_PATTERN, 'must be a short lowercase id'),
      kind: z.enum(exploreKinds),
      /** A goal tab's intention code (profiles.intention: 1 serious, 2 marriage, 3 friendship, 4 not sure); null otherwise. */
      goal: z.number().int().min(1).max(14).nullable(),
      /** The plan feature the tab needs (locked without it), or null for everyone. */
      feature: z.enum(entitlementFeatureKeys).nullable(),
      enabled: z.boolean(),
      /** The tab's name per locale (the app falls back to English, then the first one); a collection tab shows the collection's. */
      label: exploreLabelSchema,
    }),
  )
  .max(EXPLORE_TABS_MAX)
  .refine((tabs) => new Set(tabs.map((t) => t.id)).size === tabs.length, 'a tab id is used twice')
  .refine((tabs) => tabs.every((t) => (t.kind === 'goal') === (t.goal !== null)), 'a goal tab, and only a goal tab, names a goal')
  .refine((tabs) => tabs.filter((t) => t.kind === 'visitors').every((t) => t.feature === 'profile_views'), 'the visitors tab needs profile_views')
  .refine((tabs) => tabs.filter((t) => t.kind === 'collection').length <= 1, 'one collection tab at most');

/** Collections the panel may define, and options one collection may name. */
export const EXPLORE_COLLECTIONS_MAX = 20;
export const EXPLORE_COLLECTION_OPTIONS_MAX = 10;

/**
 * Explore's weekly collections, in order (`exploreCollections.ts` picks the
 * week's): people who chose at least one of `options` in the profile field
 * `field` (a public, not sensitive single or multiple choice field; checked
 * against the catalogue when the panel saves). `from` and `until` bound the
 * days a collection is the week's (inclusive; null: open); a collection
 * with neither takes turns with the others like it, one ISO week each.
 */
const exploreCollectionsSchema = z
  .array(
    z
      .strictObject({
        id: z.string().regex(EXPLORE_ID_PATTERN, 'must be a short lowercase id'),
        enabled: z.boolean(),
        label: exploreLabelSchema,
        field: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'must be a profile field key'),
        options: z
          .array(z.number().int().min(1).max(255))
          .min(1)
          .max(EXPLORE_COLLECTION_OPTIONS_MAX)
          .refine((ids) => new Set(ids).size === ids.length, 'an option is named twice'),
        from: z.iso.date().nullable(),
        until: z.iso.date().nullable(),
      })
      .refine((c) => c.from === null || c.until === null || c.from <= c.until, { message: 'from must not be after until', path: ['until'] }),
  )
  .max(EXPLORE_COLLECTIONS_MAX)
  .refine((list) => new Set(list.map((c) => c.id)).size === list.length, 'a collection id is used twice');

/** Countries the emergency numbers may list. */
export const SAFETY_COUNTRIES_MAX = 60;

const emergencyNumbersSchema = z
  .array(
    z.strictObject({
      kind: z.enum(emergencyKinds),
      number: z.string().regex(EMERGENCY_NUMBER_PATTERN, 'must be 2 to 15 digits, +, * or #'),
    }),
  )
  .min(1)
  .max(EMERGENCY_NUMBERS_MAX);

export const appConfigSchemas = {
  'app.maintenance': z.strictObject({
    enabled: z.boolean(),
    /** The text shown, per locale. */
    message: z.partialRecord(localeSchema, z.string().max(500)),
  }),
  'app.min_version': z.strictObject({ cafe_bazaar: versionPair, google_play: versionPair }),
  'auth.otp': z.strictObject({
    length: z.number().int().min(4).max(8),
    ttl_seconds: z.number().int().min(60).max(900),
    max_attempts: z.number().int().min(1).max(10),
  }),
  'auth.access_token_ttl_seconds': z.number().int().min(60).max(3_600),
  'auth.session_idle_days': z.number().int().min(1).max(365),
  /**
   * Test accounts (store review, QA) that sign in with a fixed code: keyed
   * hashes only, never a number or a code. `label` names it in the panel,
   * `tail` is the number's last two digits, `added_at` when the panel added
   * it (epoch ms); rows written before them have none.
   */
  'auth.review_accounts': z
    .array(
      z.strictObject({
        phone_hash: hex32,
        otp_hash: hex32,
        label: z.string().max(40).optional(),
        tail: z.string().regex(/^[0-9]{2}$/).optional(),
        added_at: nonNegativeInt.optional(),
      }),
    )
    .max(50),
  /**
   * Which SMS providers serve a number, by its longest matching prefix, in
   * order of preference (the next one is tried when one is down). A number
   * no route matches uses `default`; an empty `default` refuses it
   * (`phone_not_allowed`).
   */
  'auth.sms_routing': z
    .strictObject({
      routes: z.array(z.strictObject({ prefix: e164Prefix, providers: z.array(z.enum(smsProviders)).min(1) })).max(300),
      default: z.array(z.enum(smsProviders)),
    })
    .refine((r) => new Set(r.routes.map((route) => route.prefix)).size === r.routes.length, 'a prefix is listed twice'),
  /**
   * OTP pumping caps (fail closed): the resend wait and daily count per
   * number, per IP (an IPv6 /56) per hour, per install per day, and per
   * country prefix per hour (`default` for prefixes not listed).
   */
  'auth.otp_caps': z.strictObject({
    resend_seconds: z.number().int().min(10).max(3_600),
    phone_daily: z.number().int().min(1).max(100),
    ip_hourly: z.number().int().min(1).max(10_000),
    install_daily: z.number().int().min(1).max(100),
    verify_ip_hourly: z.number().int().min(1).max(10_000),
    prefix_hourly: z.record(z.union([z.literal('default'), e164Prefix]), positiveInt).refine(
      (caps) => caps['default'] !== undefined,
      'prefix_hourly needs a default',
    ),
  }),
  'onboarding.waitlist': z.strictObject({ enabled: z.boolean() }),
  /** The text versions a person must have accepted; a higher one asks everyone again. */
  'legal.versions': z.strictObject({ terms: positiveInt, privacy: positiveInt, guidelines: positiveInt }),
  'deck.weights': z.record(z.string().regex(/^[a-z]+$/), z.number().min(0).max(10)),
  'deck.refill': z.strictObject({
    queue_size: positiveInt,
    refill_below: nonNegativeInt,
    fetch_limit: positiveInt,
    max_idle_days: positiveInt,
    idle_steps: z.array(positiveInt).min(1),
    /** The chance (0-1) that a place after the super and priority likers takes the best remaining liker; 0: likers by their score only. */
    liker_chance: z.number().min(0).max(1).default(0),
    /** Swipes a person may receive in a UTC day before refills leave them out (likers and boosted people aside); 0: off. */
    daily_show_cap: z.number().int().min(0).max(100_000).default(0),
  }),
  'deck.pass_return_days': positiveInt,
  /** A pass within this many ms of the card reaching the top is a quick pass (Second Look's quick list); 0: off. */
  'deck.quick_pass_ms': z.number().int().min(QUICK_PASS_MS.min).max(QUICK_PASS_MS.max),
  'likes.window_days': positiveInt,
  'likes.bucket_cap': positiveInt,
  'chat.max_body_chars': z.number().int().min(1).max(10_000),
  /**
   * GIF search: on or off (the config document's `gif.enabled` also needs a
   * GIF provider applied), and the provider calls a UTC day may make; past
   * them only cached answers are served.
   */
  'chat.gif': z.strictObject({ enabled: z.boolean(), dailySearchCap: z.number().int().min(0).max(1_000_000) }),
  /** Days a view-once photo waits to be opened; past them it expires and its file is deleted. */
  'chat.view_once_days': z.number().int().min(1).max(30),
  /**
   * The reminder push of a quiet conversation (`chat/nudge-sweep`): on or
   * off (off: nothing is armed and the sweep drops what it takes), and the
   * hours after a turn or a match before it is due.
   */
  'chat.nudge': z.strictObject({ enabled: z.boolean(), afterHours: z.number().int().min(NUDGE_AFTER_HOURS.min).max(NUDGE_AFTER_HOURS.max) }),
  'requests.resend_after_days': positiveInt,
  'retention.deleted_account_days': z.number().int().min(1).max(365),
  /** Read by nothing: a face check's clip follows `profile.face_check` `keep_days`. */
  'retention.verification_media_days': positiveInt,
  'retention.message_requests_days': positiveInt,
  'retention.unsent_body_hours': positiveInt,
  'retention.report_evidence_days': positiveInt,
  /** Days after an unmatch before its messages, media and calls are purged (the match row stays). */
  'retention.unmatched_messages_days': z.number().int().min(1).max(90),
  'safety.child_safety_contact': z.strictObject({ name: z.string().nullable(), email: z.email().nullable() }),
  /**
   * The safety page's emergency numbers, served as they are (`GET /v1/config`
   * `safety`): by country and, for any country not listed, the fallback.
   */
  'safety.emergency': z.strictObject({
    numbers: z
      .record(z.string().regex(EMERGENCY_COUNTRY_PATTERN, 'must be an ISO 3166-1 alpha-2 code in upper case'), emergencyNumbersSchema)
      .refine((n) => Object.keys(n).length <= SAFETY_COUNTRIES_MAX, `${SAFETY_COUNTRIES_MAX} countries at most`),
    fallback: emergencyNumbersSchema,
  }),
  /**
   * The automatic detectors: a like burst (at least `minSwipes` swipes in
   * one hour, likes at least `ratio` of them), copied messages (one text
   * in `conversations` conversations within a day), early links (links or
   * contacts in `conversations` conversations younger than `hours`, or
   * message requests, within a day) and shared devices (`accounts` accounts
   * made in `days` days on one device key), each filing a report of its
   * own; `autoShadowban` also shadowbans a like burst until its report is
   * decided. `confirmPatterns` asks "are you sure?" before a message of a
   * named pattern is sent (money in any conversation, a link or a contact
   * while it is early), once per pattern and conversation. A value stored
   * without `earlyLinks`, `sharedDevice` or `confirmPatterns` reads them as
   * their defaults.
   */
  spam: z.strictObject({
    likeBurst: z.strictObject({
      minSwipes: z.number().int().min(SPAM_BOUNDS.likeBurstMinSwipes.min).max(SPAM_BOUNDS.likeBurstMinSwipes.max),
      ratio: z.number().min(SPAM_BOUNDS.likeBurstRatio.min).max(SPAM_BOUNDS.likeBurstRatio.max),
    }),
    copied: z.strictObject({
      conversations: z.number().int().min(SPAM_BOUNDS.copiedConversations.min).max(SPAM_BOUNDS.copiedConversations.max),
    }),
    earlyLinks: z
      .strictObject({
        conversations: z.number().int().min(SPAM_BOUNDS.earlyLinksConversations.min).max(SPAM_BOUNDS.earlyLinksConversations.max),
        hours: z.number().int().min(SPAM_BOUNDS.earlyLinksHours.min).max(SPAM_BOUNDS.earlyLinksHours.max),
      })
      .default(() => ({ ...SPAM_DEFAULT.earlyLinks })),
    sharedDevice: z
      .strictObject({
        accounts: z.number().int().min(SPAM_BOUNDS.sharedDeviceAccounts.min).max(SPAM_BOUNDS.sharedDeviceAccounts.max),
        days: z.number().int().min(SPAM_BOUNDS.sharedDeviceDays.min).max(SPAM_BOUNDS.sharedDeviceDays.max),
      })
      .default(() => ({ ...SPAM_DEFAULT.sharedDevice })),
    autoShadowban: z.boolean(),
    confirmPatterns: z.boolean().default(SPAM_DEFAULT.confirmPatterns),
  }),
  'calls.enabled': z.strictObject({ audio: z.boolean(), video: z.boolean() }),
  'billing.cross_store_entitlements': z.boolean(),
  /** The hosts of the signed origins document (`GET /v1/origins`); null until the panel saves them. */
  'origins.hosts': originsSettingsSchema.nullable(),
  /** The panel's overrides of brand.json's `welcome` (texts per locale, colours, picture URLs). */
  'brand.welcome': welcomeOverrideSchema,
  /** The visual templates: the default and the ones offered to people (templates.ts). */
  'ui.templates': uiTemplatesConfigSchema,

  // dashboard

  // content
  /** The Explore tabs in the app's order (a disabled one is not shown). */
  'explore.tabs': exploreTabsSchema,
  /** Explore's weekly collections (a collection tab shows the week's; none: the tab is not shown). */
  'explore.collections': exploreCollectionsSchema,
  /**
   * What a photo may be refused for beyond the fixed reasons (`dress`: the
   * reason of that name, for a profile video too) and how many minutes the
   * oldest photo of the queue may wait before the alert (0: no alert).
   * `dress` off and 120 minutes when no row is stored.
   */
  'photos.rules': photoRulesSchema.strict(),
  /** The opening questions the app offers to start from, in order (`GET /v1/config` `opener.ideas`); the starter ones when no row is stored. */
  'profile.opener_ideas': openerIdeasSchema,
  /** The Persian year in the app: its festivals and its quiet days, each on its own dates (seasons.ts; the first set without a row). */
  'app.seasons': seasonsSettingSchema,
  /** The poems: the day's ghazal of Hafez on Home, and the couplet the two of a match share. */
  'app.poems': poemsSettingSchema,

  // revenue

  // growth
  /** The deck's trial weights, used for the people the `deck.trial` flag is on for; null: no trial. */
  'deck.weights_trial': z.record(z.string().regex(/^[a-z]+$/), z.number().min(0).max(10)).nullable(),
  /**
   * The prior's weight `k` of the like rates the quality job writes (`discovery.quality`, `discovery.giving`, each
   * relative to everyone's rate, 500 at the average): decisions that count as much as everyone's average.
   */
  'deck.quality_prior': z.number().int().min(DECK_BOUNDS.qualityPrior.min).max(DECK_BOUNDS.qualityPrior.max),
  /**
   * Campaign sending rules: local quiet hours (minutes after midnight, start
   * inclusive, end exclusive, both null: none), pushes a minute across
   * sending campaigns, and campaigns started in one UTC day.
   */
  'campaigns.settings': z
    .strictObject({
      quiet_start: z.number().int().min(0).max(1_439).nullable(),
      quiet_end: z.number().int().min(0).max(1_439).nullable(),
      rate_per_minute: z.number().int().min(600).max(20_000),
      max_per_day: z.number().int().min(1).max(20),
    })
    .refine((s) => (s.quiet_start === null) === (s.quiet_end === null), 'quiet_start and quiet_end are set together')
    .refine((s) => s.quiet_start === null || s.quiet_start !== s.quiet_end, 'quiet hours need a length'),
  /**
   * Invites: on or off, when an invited account qualifies, each side's
   * reward, the rewards one inviter may earn in 30 days (past it the invited
   * person still gets theirs), the days after sign-up a code may be claimed
   * and the days a claim waits to qualify before it expires.
   */
  'referral.settings': z.strictObject({
    enabled: z.boolean(),
    qualify: z.enum(referralQualifyModes),
    inviter_reward: z.strictObject({ item: z.enum(referralItemWords), quantity: z.number().int().min(1).max(REFERRAL_LIMITS.quantityMax) }),
    invitee_reward: z.strictObject({ item: z.enum(referralItemWords), quantity: z.number().int().min(1).max(REFERRAL_LIMITS.quantityMax) }),
    cap_per_30_days: z.number().int().min(REFERRAL_LIMITS.capMin).max(REFERRAL_LIMITS.capMax),
    claim_days: z.number().int().min(1).max(REFERRAL_LIMITS.claimDaysMax),
    pending_days: z.number().int().min(1).max(REFERRAL_LIMITS.pendingDaysMax),
  }),
  /**
   * Social mode: on or off, the purposes people pick from (ids 1-15, each
   * with its label per language; a turned-off one is not offered), the
   * map's raster tiles (an https template with `{z}`, `{x}`, `{y}` and
   * optionally `{s}`, its attribution and deepest zoom; null: no map, the
   * list only), the waves one person may send in a UTC day, the radius
   * of the nearby list, and plans (`plans`: the switch, the open plans one
   * host may have at once, the requests to join one person may send in a
   * UTC day; off when not stored).
   */
  'social.settings': z.strictObject({
    enabled: z.boolean(),
    purposes: z
      .array(
        z.strictObject({
          id: z.number().int().min(1).max(SOCIAL_LIMITS.purposesMax),
          enabled: z.boolean(),
          label: z
            .partialRecord(localeSchema, z.string().trim().min(1).max(SOCIAL_LIMITS.labelMax))
            .refine((l) => Object.keys(l).length > 0, 'a purpose needs a label'),
        }),
      )
      .max(SOCIAL_LIMITS.purposesMax)
      .refine((list) => new Set(list.map((p) => p.id)).size === list.length, 'a purpose id is used twice'),
    map: z
      .strictObject({
        tiles: z.string().refine(socialTilesTemplateValid, 'must be an https template with {z}, {x} and {y}'),
        attribution: z.string().trim().min(1).max(SOCIAL_LIMITS.attributionMax),
        max_zoom: z.number().int().min(SOCIAL_LIMITS.maxZoomMin).max(SOCIAL_LIMITS.maxZoomMax),
      })
      .nullable(),
    daily_waves: z.number().int().min(SOCIAL_LIMITS.dailyWavesMin).max(SOCIAL_LIMITS.dailyWavesMax),
    list_radius_km: z.number().int().min(SOCIAL_LIMITS.listRadiusMinKm).max(SOCIAL_LIMITS.listRadiusMaxKm),
    plans: z
      .strictObject({
        enabled: z.boolean(),
        max_open: z.number().int().min(SOCIAL_LIMITS.plansMaxOpenMin).max(SOCIAL_LIMITS.plansMaxOpenMax),
        daily_requests: z.number().int().min(SOCIAL_LIMITS.planRequestsMin).max(SOCIAL_LIMITS.planRequestsMax),
      })
      .default({ enabled: false, max_open: 3, daily_requests: 20 }),
  }),

  // app
  /**
   * Sign-up per country (the account's country, from its location): a
   * country listed with `allowed: false` cannot finish sign-up; one not
   * listed follows `default`. `unit` is the distance unit the app shows to
   * accounts there (`GET /v1/me` `distanceUnit`; kilometres when not
   * listed). `language` is stored and kept on save; nothing reads it yet.
   * The sign-up switch never affects accounts that finished sign-up.
   */
  'signup.countries': z.strictObject({
    default: z.strictObject({ allowed: z.boolean() }),
    countries: z
      .array(
        z.strictObject({
          code: z.string().regex(/^[A-Z]{2}$/, 'must be an ISO 3166-1 alpha-2 code'),
          allowed: z.boolean(),
          unit: z.enum(distanceUnits),
          language: localeSchema.nullable(),
        }),
      )
      .max(300)
      .refine((list) => new Set(list.map((c) => c.code)).size === list.length, 'a country is listed twice'),
  }),
  /**
   * Per-person abuse limits (plan quotas are apart): swipes an hour,
   * message sends a minute and per conversation in 10 seconds, reports a day.
   */
  'limits.rates': z.strictObject({
    swipes_per_hour: positiveInt,
    messages_per_minute: positiveInt,
    messages_per_conversation: positiveInt,
    reports_per_day: positiveInt,
  }),
  /**
   * Hidden from people I know (`GET /v1/config` `hiddenContacts`): off hides
   * it in the app and refuses its routes (whoever is hidden stays hidden);
   * new numbers a person may hide from in a day, and numbers in all.
   */
  'safety.hide': hiddenContactsSwitchSchema.strict(),
  /**
   * The profile links people may set and are shown (`GET /v1/config`
   * `profileLinks`): a kind turned off is refused on write and hidden on
   * every read; the stored values stay. Both on when no row is stored.
   */
  'profile.links': z.strictObject({ instagram: z.boolean(), spotify: z.boolean() }),
  /**
   * A person's opening question (`GET /v1/config` `opener`): off refuses its
   * routes (taking one's own away stays open) and the app hides it
   * everywhere; the stored questions stay. On when no row is stored.
   */
  'profile.opener': openerSwitchSchema.strict(),
  /**
   * The profile's short video (`GET /v1/config` `profileVideo`): off refuses
   * new uploads and hides every video from cards (rows and files stay);
   * `maxSeconds` bounds an upload's length and cuts the re-encoded file.
   */
  'profile.video': profileVideoSwitchSchema.strict(),
  /**
   * The face check (`GET /v1/config` `verification`): off hides it and the
   * "verified only" filter, and its routes answer as ones that do not exist
   * (rows, badges and the clips' deletion stay); `keep_days` after it was
   * sent a clip nobody looked at is deleted; `super_like`: the first yes
   * also brings one.
   */
  'profile.face_check': faceCheckSwitchSchema.strict(),

  // support
  /**
   * Support requests: the hours within which the team owes an answer (by
   * category, else `default_hours`; wall-clock), the days a request waiting
   * for the person stays open without a word from them, and how many open
   * requests one person may have.
   */
  'support.settings': z.strictObject({
    default_hours: z.number().int().min(1).max(168),
    category_hours: z.partialRecord(supportCategory.schema, z.number().int().min(1).max(168)),
    auto_close_days: z.number().int().min(1).max(60),
    max_open: z.number().int().min(1).max(10),
  }),
  /** Days after its closing before a support request and its messages are deleted (never under a legal hold). */
  'retention.support_closed_days': z.number().int().min(30).max(3_650),

  // system
  /**
   * The app's crash reports (`POST /v1/events/crash`, `GET /v1/config`
   * `crashReports`): off refuses them, and the app keeps none. `per_day`:
   * from one address and phone; `keep_days`: how long after its last report
   * a fault stays.
   */
  'crash.reports': z.strictObject({
    enabled: z.boolean(),
    per_day: z.number().int().min(CRASH_REPORTS_BOUNDS.perDay.min).max(CRASH_REPORTS_BOUNDS.perDay.max),
    keep_days: z.number().int().min(CRASH_REPORTS_BOUNDS.keepDays.min).max(CRASH_REPORTS_BOUNDS.keepDays.max),
  }),
  /**
   * News without Google (`GET /v1/devices/current/news`, `GET /v1/config`
   * `news`): off puts nothing by and refuses the asking, and pushes go by
   * FCM alone. `check_minutes`: how often a phone asks; `live`: whether a
   * phone may keep a quiet connection to be told at once (off: it asks now
   * and then like the others).
   */
  'news.settings': z.strictObject({
    enabled: z.boolean(),
    check_minutes: z.number().int().min(NEWS_BOUNDS.checkMinutes.min).max(NEWS_BOUNDS.checkMinutes.max),
    live: z.boolean(),
  }),
} as const;

export type AppConfigKey = keyof typeof appConfigSchemas;

/**
 * Keys a dedicated panel page owns, with its own checks and audit shape;
 * the generic settings route never writes them.
 */
export const dedicatedConfigKeys = [
  'ui.templates',
  'origins.hosts',
  'brand.welcome',
  'support.settings',
  // growth
  'deck.weights',
  'deck.weights_trial',
  'deck.refill',
  'deck.pass_return_days',
  'deck.quality_prior',
  'campaigns.settings',
  'referral.settings',
  'social.settings',
] as const satisfies readonly AppConfigKey[];
export type AppConfigValue<K extends AppConfigKey> = z.output<(typeof appConfigSchemas)[K]>;
export type AppConfig = { [K in AppConfigKey]: AppConfigValue<K> };
export const appConfigKeys = Object.keys(appConfigSchemas) as AppConfigKey[];

/** The value a key takes when app_config holds no row for it (any other key missing is an error). */
export const appConfigFallbacks: { readonly [K in AppConfigKey]?: AppConfigValue<K> } = {
  'safety.hide': HIDDEN_CONTACTS_DEFAULT,
  'profile.links': PROFILE_LINKS_DEFAULT,
  'profile.opener': OPENER_DEFAULT,
  'profile.opener_ideas': [...OPENER_IDEAS_DEFAULT],
  'photos.rules': PHOTO_RULES_DEFAULT,
  'profile.video': PROFILE_VIDEO_DEFAULT,
  'profile.face_check': FACE_CHECK_DEFAULT,
  'chat.nudge': CHAT_NUDGE_DEFAULT,
  spam: SPAM_DEFAULT,
  'deck.quick_pass_ms': DECK_QUICK_PASS_MS_DEFAULT,
  'deck.quality_prior': DECK_QUALITY_PRIOR_DEFAULT,
  'app.seasons': SEASONS_DEFAULT,
  'app.poems': POEMS_DEFAULT,
  // system
  'crash.reports': CRASH_REPORTS_DEFAULT,
  'news.settings': NEWS_SETTINGS_DEFAULT,
};

export function isAppConfigKey(key: string): key is AppConfigKey {
  return Object.hasOwn(appConfigSchemas, key);
}

/** Parses one row's value; throws a zod error naming the key. */
export function parseAppConfigValue<K extends AppConfigKey>(key: K, value: unknown): AppConfigValue<K> {
  const result = appConfigSchemas[key].safeParse(value);
  if (!result.success) {
    throw new Error(`app_config ${key}: ${result.error.issues.map((i) => `${i.path.join('.') || '(value)'} ${i.message}`).join('; ')}`);
  }
  return result.data as AppConfigValue<K>;
}

/**
 * Parses a whole set of rows. Unknown keys are returned apart (a newer panel
 * may write keys this build does not know); a known key that does not parse,
 * or one that is missing without a fallback ({@link appConfigFallbacks}),
 * throws.
 */
export function parseAppConfig(rows: Iterable<{ key: string; value: unknown }>): { config: AppConfig; unknown: string[] } {
  const config: Partial<Record<AppConfigKey, unknown>> = {};
  const unknown: string[] = [];
  for (const { key, value } of rows) {
    if (isAppConfigKey(key)) config[key] = parseAppConfigValue(key, value);
    else unknown.push(key);
  }
  for (const [key, value] of Object.entries(appConfigFallbacks) as [AppConfigKey, unknown][]) {
    if (!(key in config)) config[key] = JSON.parse(JSON.stringify(value)) as unknown;
  }
  const missing = appConfigKeys.filter((key) => !(key in config));
  if (missing.length > 0) throw new Error(`app_config is missing ${missing.join(', ')}`);
  return { config: config as AppConfig, unknown };
}

/** The SMS providers for a number: the longest matching route, else the default. */
export function smsProvidersFor(routing: AppConfig['auth.sms_routing'], e164: string): readonly SmsProviderName[] {
  let best: { prefix: string; providers: readonly SmsProviderName[] } | undefined;
  for (const route of routing.routes) {
    if (e164.startsWith(route.prefix) && (best === undefined || route.prefix.length > best.prefix.length)) best = route;
  }
  return best?.providers ?? routing.default;
}

/** Whether sign-up is open in `country` (an ISO code; unknown: the default). */
export function signupAllowed(setting: AppConfig['signup.countries'], country: string | null | undefined): boolean {
  if (!country) return setting.default.allowed;
  return setting.countries.find((c) => c.code === country)?.allowed ?? setting.default.allowed;
}

/** The distance unit shown to an account in `country`: the listed country's, else kilometres. */
export function distanceUnitOf(setting: AppConfig['signup.countries'], country: string | null | undefined): DistanceUnit {
  if (!country) return 'km';
  return setting.countries.find((c) => c.code === country)?.unit ?? 'km';
}

/** The hourly OTP cap of a number's prefix: the longest listed prefix, else `default`. */
export function otpPrefixCap(caps: AppConfig['auth.otp_caps'], e164: string): { prefix: string; cap: number } {
  let best: { prefix: string; cap: number } | undefined;
  for (const [prefix, cap] of Object.entries(caps.prefix_hourly)) {
    if (prefix === 'default') continue;
    if (e164.startsWith(prefix) && (best === undefined || prefix.length > best.prefix.length)) best = { prefix, cap };
  }
  return best ?? { prefix: 'default', cap: caps.prefix_hourly['default'] ?? 0 };
}
