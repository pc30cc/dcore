import { z } from 'zod';
import { CRASH_REPORTS_DEFAULT } from '../crash.js';
import { NEWS_SETTINGS_DEFAULT } from '../news.js';
import { ANNOUNCEMENT_LIMITS, announcementPlaces, announcementPlanFilters } from '../growth.js';
import { HIDDEN_CONTACTS_DEFAULT } from '../hiddenContacts.js';
import { localeSchema } from '../locale.js';
import { OPENER_IDEAS_COUNT, OPENER_MAX, openerSwitchSchema } from '../opener.js';
import { POEMS_DEFAULT } from '../poems.js';
import { pausedParts } from '../problem.js';
import { profileLinksSwitchSchema } from '../profileLinks.js';
import { PROFILE_VIDEO_DEFAULT, profileVideoSwitchSchema } from '../profileVideo.js';
import { configSeasonsSchema } from '../seasons.js';
import { templateIdSchema } from '../templates.js';
import { campaignLinkSchema } from './adminGrowth.js';
import { appStoreNameSchema, httpUrl, timeSchema } from './common.js';
import { controlValueSchema } from './controlValue.js';
import { gifConfigSchema } from './gif.js';
import { socialConfigSchema } from './socialMode.js';

/**
 * `GET /v1/config?store=&locale=`: what every client reads before anyone
 * signs in. Cacheable at the edge (ETag = `cfg:v`), so it carries nothing per
 * user; per-user switches are `GET /v1/me` `flags`.
 */
export const configQuerySchema = z.object({
  store: appStoreNameSchema,
  locale: localeSchema,
});
export type ConfigQuery = z.infer<typeof configQuerySchema>;

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const themedColor = z.object({ light: hexColor, dark: hexColor });

/** The legal text versions a person must have accepted (app_config `legal.versions`). */
export const legalVersionsSchema = z.object({
  terms: z.number().int().positive(),
  privacy: z.number().int().positive(),
  guidelines: z.number().int().positive(),
});
export type LegalVersions = z.infer<typeof legalVersionsSchema>;

export const fieldDefSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  label: z.string(),
  kind: z.enum(['single', 'multi', 'text', 'number', 'country', 'place']),
  /** The offered options, in order (turned-off ones are left out; answers that hold one keep it). */
  options: z.array(z.object({ id: z.number().int().min(1).max(255), label: z.string() })).optional(),
  /** A number field's range (both or neither). */
  min: z.number().int().optional(),
  max: z.number().int().optional(),
  /** A number field's unit (`cm`), shown in the app's own words. */
  unit: z.string().optional(),
  /** At most this many options of a multiple-choice field. */
  maxChoices: z.number().int().min(1).max(30).optional(),
  /** Shown to its holder only. */
  private: z.boolean(),
  /** Usable as a deck filter. */
  filterable: z.boolean(),
  /** As a filter, it needs a plan with advanced filters; a free filter works on every plan. */
  premium: z.boolean(),
  /** A special category: stored only with the `sensitive_fields` consent. */
  sensitive: z.boolean(),
  /** Must be answered before the profile counts as complete. */
  required: z.boolean(),
});
export type FieldDef = z.infer<typeof fieldDefSchema>;

export const promptDefSchema = z.object({
  id: z.number().int().positive(),
  text: z.string(),
  /** `voice` for a prompt answered with a recording. */
  category: z.string().optional(),
});

/** A labelled choice from a catalogue list (intentions, report reasons, deletion reasons). */
export const catalogEntrySchema = z.object({ key: z.string().min(1), label: z.string() });

/**
 * The signed-out welcome, in the requested locale only: the panel's text
 * when it set one, else brand.json's (`{appName}` and the headline's
 * `*emphasis*` left for the app). A missing text falls back, in the app, to
 * the brand's default locale and then to its own strings. `images` are the
 * panel's picture URLs; empty: the pictures the app ships.
 */
export const welcomeConfigSchema = z.object({
  eyebrow: z.string().min(1).max(60).optional(),
  headline: z.string().min(1).max(160).optional(),
  subtitle: z.string().min(1).max(400).optional(),
  gradient: z.object({ top: hexColor, middle: hexColor, bottom: hexColor }).optional(),
  images: z.array(z.url({ protocol: /^https$/ })).max(16),
});
export type WelcomeConfig = z.infer<typeof welcomeConfigSchema>;

/**
 * The visual templates the panel offers, in display order, and its default
 * (always among them). Ids are strings: an app shows a template it does not
 * ship as the default, and the default it does not ship as `neon`.
 */
export const uiConfigSchema = z
  .object({
    defaultTemplate: templateIdSchema,
    templates: z.array(templateIdSchema).min(1),
  })
  .refine((ui) => ui.templates.includes(ui.defaultTemplate), { message: 'templates must hold defaultTemplate', path: ['templates'] });
export type UiConfig = z.infer<typeof uiConfigSchema>;

/**
 * A banner or a dialog the panel published, in the requested locale only
 * (one without a text in it is left out: no fallback to another language),
 * for the store in the query (or both). The app shows it between `startsAt`
 * and `endsAt` by its own clock, to the plans in `plans` (free: no paid
 * plan; paid: any paid plan) and to version codes within `minVersion` and
 * `maxVersion` (inclusive; absent: no bound). A banner stands on the pages in
 * `places` (absent: Discover), closed on one it is closed on all. `action` is
 * the button's label (absent: no button); `link` is where it, or a tap on a
 * banner, leads (absent: the button closes it).
 */
export const configAnnouncementSchema = z.object({
  id: z.number().int().positive(),
  kind: z.enum(['banner', 'dialog']),
  title: z.string().min(1).max(ANNOUNCEMENT_LIMITS.titleMax),
  body: z.string().min(1).max(ANNOUNCEMENT_LIMITS.bodyMax),
  action: z.string().min(1).max(ANNOUNCEMENT_LIMITS.actionMax).optional(),
  link: campaignLinkSchema.optional(),
  startsAt: timeSchema,
  endsAt: timeSchema,
  /** A banner the person may close (a dialog always closes). */
  dismissible: z.boolean(),
  plans: z.enum(announcementPlanFilters),
  minVersion: z.number().int().positive().optional(),
  maxVersion: z.number().int().positive().optional(),
  places: z.array(z.enum(announcementPlaces)).min(1).optional(),
});
export type ConfigAnnouncement = z.infer<typeof configAnnouncementSchema>;

/** What an emergency number reaches (the app names each kind in its own strings). */
export const emergencyKinds = ['emergency', 'police', 'ambulance', 'fire', 'helpline'] as const;
export type EmergencyKind = (typeof emergencyKinds)[number];

/** Numbers a country (or the fallback) lists, at most. */
export const EMERGENCY_NUMBERS_MAX = 4;

/** A number as a phone's dialer takes it: 2 to 15 digits, `+`, `*` or `#`. */
export const EMERGENCY_NUMBER_PATTERN = /^[0-9+*#]{2,15}$/;
/** A country of the emergency numbers: ISO 3166-1 alpha-2, upper case. */
export const EMERGENCY_COUNTRY_PATTERN = /^[A-Z]{2}$/;

/** One number to call. */
export const emergencyNumberSchema = z.object({
  kind: z.enum(emergencyKinds),
  number: z.string().regex(EMERGENCY_NUMBER_PATTERN, 'must be 2 to 15 digits, +, * or #'),
});
export type EmergencyNumber = z.infer<typeof emergencyNumberSchema>;

const emergencyNumbersSchema = z.array(emergencyNumberSchema).min(1).max(EMERGENCY_NUMBERS_MAX);

/**
 * The safety page's emergency numbers: by country (ISO 3166-1 alpha-2,
 * upper case; the app picks the phone's country) and the ones used in any
 * country not listed.
 */
export const safetyConfigSchema = z.object({
  numbers: z.record(z.string().regex(EMERGENCY_COUNTRY_PATTERN, 'must be an ISO 3166-1 alpha-2 code in upper case'), emergencyNumbersSchema),
  fallback: emergencyNumbersSchema,
});
export type SafetyConfig = z.infer<typeof safetyConfigSchema>;

export const configSchema = z.object({
  /** The document's version counter (`cfg:v`). */
  v: z.number().int().nonnegative(),
  /** What `{appName}` stands for. */
  appName: z.string().min(1),
  colors: z.object({ brand: themedColor, onBrand: themedColor }).optional(),
  legal: z.object({
    privacyUrl: httpUrl,
    termsUrl: httpUrl,
    guidelinesUrl: httpUrl,
    childSafetyUrl: httpUrl,
    deleteAccountUrl: httpUrl,
    supportEmail: z.email(),
    versions: legalVersionsSchema,
  }),
  /** Plan key (`plus`, `premium`) to its name in the requested language. */
  planNames: z.record(z.string(), z.string()),
  /** Version codes of the store in the query: below `required` the app cannot be used. */
  minVersion: z.object({ required: z.number().int().nonnegative(), recommended: z.number().int().nonnegative() }),
  /** `until`: when the app opens again by itself, so that a closed page can say it and open; absent: nobody said when. */
  maintenance: z.object({ enabled: z.boolean(), message: z.string().optional(), until: timeSchema.optional() }),
  /**
   * What the team closed for a while: the sentence for it (absent: the app
   * has its own) and the moment it opens again by itself (absent: nobody
   * said when). Absent: nothing is closed. The routes refuse it with
   * `paused` whatever a copy of this document says.
   */
  paused: z.array(z.object({ part: z.enum(pausedParts), text: z.string().min(1).optional(), until: timeSchema.optional() })).optional(),
  auth: z.object({
    otpLength: z.number().int().min(4).max(8),
    methods: z.array(z.enum(['phone', 'google'])).min(1),
  }),
  catalog: z.object({
    fields: z.array(fieldDefSchema),
    prompts: z.array(promptDefSchema),
    intentions: z.array(catalogEntrySchema),
    reportReasons: z.array(catalogEntrySchema),
    deletionReasons: z.array(catalogEntrySchema),
    /** What a support request may be about, in code order. */
    supportCategories: z.array(catalogEntrySchema),
  }),
  limits: z.object({
    photosMax: z.number().int().positive(),
    photosMin: z.number().int().nonnegative(),
    promptsMax: z.number().int().nonnegative(),
    aboutMax: z.number().int().positive(),
    messageMax: z.number().int().positive(),
    commentMax: z.number().int().positive(),
    /** A pass within this many ms of the card reaching the top is sent as quick; 0: none is. */
    quickPassMs: z.number().int().nonnegative(),
  }),
  calls: z.object({ audio: z.boolean(), video: z.boolean() }),
  /**
   * The panel's overrides of the app's own strings, this locale and this
   * store's build only, by resource name (the store's own variant over the
   * shared one). Consent, legal, deletion and payment texts are never among them.
   */
  strings: z.record(z.string(), z.string()),
  /** Absent when neither brand.json nor the panel sets a welcome. */
  welcome: welcomeConfigSchema.optional(),
  ui: uiConfigSchema,
  /** Published announcements not past their end (at most 10), newest start first. */
  announcements: z.array(configAnnouncementSchema).max(ANNOUNCEMENT_LIMITS.liveMax),
  /** Invites (`GET /v1/me/referral`); off when the document predates them. */
  referral: z.object({ enabled: z.boolean() }).default({ enabled: false }),
  /** Social mode (`/v1/me/social`, `/v1/social/*`); off when the document predates it. */
  social: socialConfigSchema.default({ enabled: false, purposes: [], map: null }),
  /** GIF search (`GET /v1/gifs`, `kind: "gif"` messages); off when the document predates it. */
  gif: gifConfigSchema.default({ enabled: false }),
  /**
   * The face check (app_config `profile.face_check`, `/v1/me/verification`).
   * While it is off the app shows neither the check nor the badge, and the
   * verified-profiles-only filter is not offered: `PATCH /v1/me/preferences`
   * stores `verifiedOnly` false whatever it is sent, and a stored one narrows
   * nothing. Off when the document predates it.
   */
  verification: z.object({ enabled: z.boolean() }).default({ enabled: false }),
  /** The safety page's emergency numbers (app_config `safety.emergency`), the same for everyone. */
  safety: safetyConfigSchema,
  /**
   * Hidden from people I know (app_config `safety.hide`, `/v1/me/hidden-contacts`):
   * new numbers a person may hide from in a day, and numbers in all. Off
   * when the document predates it.
   */
  hiddenContacts: z
    .object({ enabled: z.boolean(), perDay: z.number().int().positive(), max: z.number().int().positive() })
    .default({ enabled: false, perDay: HIDDEN_CONTACTS_DEFAULT.per_day, max: HIDDEN_CONTACTS_DEFAULT.max }),
  /** Which profile links people may set and see (app_config `profile.links`); a kind turned off is hidden everywhere. */
  profileLinks: profileLinksSwitchSchema,
  /**
   * The opening question (app_config `profile.opener`; `/v1/me/opener`): its
   * longest length in characters and the questions the app offers to start
   * from, in this language (none while it is off). Off when the document
   * predates it.
   */
  opener: openerSwitchSchema
    .extend({ maxLength: z.number().int().positive(), ideas: z.array(z.string().min(1)).max(OPENER_IDEAS_COUNT.max) })
    .default({ enabled: false, maxLength: OPENER_MAX, ideas: [] }),
  /** The profile's short video (app_config `profile.video`); off when the document predates it. */
  profileVideo: profileVideoSwitchSchema.default({ ...PROFILE_VIDEO_DEFAULT }),
  /**
   * Crash reports (`POST /v1/events/crash`): while on, the app sends what it
   * kept, at most `perDay` a day; while off it keeps and sends none. Off when
   * the document predates them.
   */
  crashReports: z.object({ enabled: z.boolean(), perDay: z.number().int().positive() }).default({ enabled: false, perDay: CRASH_REPORTS_DEFAULT.per_day }),
  /**
   * News without Google (`GET /v1/devices/current/news`): while on, a phone
   * may ask for its news every `checkMinutes`; `live`: it may also keep a
   * quiet connection to be told at once (false whenever `enabled` is). Off
   * when the document predates them.
   */
  news: z
    .object({ enabled: z.boolean(), checkMinutes: z.number().int().positive(), live: z.boolean() })
    .default({ enabled: false, checkMinutes: NEWS_SETTINGS_DEFAULT.check_minutes, live: false }),
  /** The seasons still to come, each with its days (app_config `app.seasons`); none when the document predates them. */
  seasons: configSeasonsSchema.default([]),
  /** Where the poems the app carries are shown (app_config `app.poems`); everywhere when the document predates it. */
  poems: z.object({ daily: z.boolean(), couplet: z.boolean() }).default({ ...POEMS_DEFAULT }),
  /**
   * What the control centre says about the app's order, buttons, pictures and
   * ways, by the control's id (`../controls.ts`): every one, also those left
   * as the app has them, but for a picture or sentences that are the app's
   * own. The app reads each on its own and passes over what it does not know.
   */
  controls: z.record(z.string(), controlValueSchema).default({}),
});
export type Config = z.infer<typeof configSchema>;
