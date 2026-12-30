import { z } from 'zod';
import { appStores, type AppStore, type WalletItem } from './codes.js';
import { locales, type Locale } from './locale.js';
import { campaignOpenSigSchema } from './push.js';
import { namesForeignStore, storesNamed } from './texts.js';

/**
 * The growth area's shared rules: push campaigns (who gets them, where a
 * tap leads, the limits of a text), in-app announcements, feature flags
 * (keys, rules, the flags the server itself reads) and the deck's scoring
 * weights. Isomorphic: the API, the worker and the panel read the same
 * constants.
 */

// ─── Countries ────────────────────────────────────────────────────────────

/** ISO 3166-1 alpha-2 codes (the panel names them with `Intl.DisplayNames`). */
export const countryCodes = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY', 'BZ',
  'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ',
  'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR',
  'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY',
  'HK', 'HM', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM', 'JO', 'JP',
  'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY',
  'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ',
  'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM',
  'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ',
  'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ',
  'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'XK', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
] as const;
export type CountryCode = (typeof countryCodes)[number];
export const countryCodeSchema = z.enum(countryCodes);

// ─── Deck weights ─────────────────────────────────────────────────────────

/** The deck's scoring terms (docs/10), in the panel's order. */
export const deckWeightKeys = ['dist', 'active', 'comp', 'recip', 'pref', 'new', 'verif', 'load', 'boost', 'shuffle'] as const;
export type DeckWeightKey = (typeof deckWeightKeys)[number];
export type DeckWeightSet = Record<DeckWeightKey, number>;

/** The weights a key missing from `deck.weights` takes (the seeded row has eight; boost and shuffle are code defaults). */
export const DECK_WEIGHT_DEFAULTS: Readonly<DeckWeightSet> = {
  dist: 1,
  active: 1,
  comp: 0.5,
  recip: 1,
  pref: 0.5,
  new: 0.3,
  verif: 0.3,
  load: 0.5,
  boost: 2,
  shuffle: 0.6,
};

export const DECK_REFILL_DEFAULTS = {
  queue_size: 200,
  refill_below: 30,
  fetch_limit: 600,
  max_idle_days: 45,
  idle_steps: [3, 14],
  liker_chance: 0,
  daily_show_cap: 0,
} as const;
export const DECK_PASS_RETURN_DEFAULT = 30;
/**
 * `deck.quality_prior`: how many decisions count as much as everyone's
 * average in a person's like rates (the prior's weight `k`), the value
 * without a stored row.
 */
export const DECK_QUALITY_PRIOR_DEFAULT = 20;

/** What the panel may set (422 `out_of_range` outside). */
export const DECK_BOUNDS = {
  weight: { min: 0, max: 10 },
  queueSize: { min: 50, max: 500 },
  refillBelow: { min: 0, max: 499 },
  fetchLimit: { min: 100, max: 3_000 },
  maxIdleDays: { min: 1, max: 365 },
  idleStepsMax: 5,
  passReturnDays: { min: 1, max: 365 },
  /** The chance a place takes the best remaining liker (two decimals). */
  likerChance: { min: 0, max: 1 },
  /** A day's shows before a person is left out of refills; 0 (off) is also allowed. */
  dailyShowCap: { min: 20, max: 100_000 },
  /** `deck.quality_prior` (a whole number). */
  qualityPrior: { min: 1, max: 1_000 },
} as const;

/** The flag that puts a viewer on the trial weights (`deck.weights_trial`). */
export const DECK_TRIAL_FLAG = 'deck.trial';
/** Cards each list of a deck preview shows. */
export const DECK_PREVIEW_TOP = 30;
/** Deck previews one admin may open in an hour. */
export const DECK_PREVIEWS_PER_HOUR = 30;
/** How long a preview's result is kept for the admin who asked (seconds). */
export const DECK_PREVIEW_TTL_SECONDS = 600;
/** A preview's distances as bands (upper bounds in km; `far` beyond the last). */
export const deckPreviewDistances = ['5', '10', '25', '50', '100', 'far'] as const;
export type DeckPreviewDistance = (typeof deckPreviewDistances)[number];

/** The band of a distance between cells (null when unknown). */
export function deckPreviewDistanceOf(km: number | null): DeckPreviewDistance | null {
  if (km === null || !Number.isFinite(km)) return null;
  for (const band of deckPreviewDistances) if (band !== 'far' && km < Number(band)) return band;
  return 'far';
}

/**
 * The near edge of a band in km (its lower bound; `far` starts at the last
 * bound). A preview's distance term is computed there, so it tells no more
 * than the band does.
 */
export function deckPreviewBandNearKm(band: DeckPreviewDistance): number {
  const i = deckPreviewDistances.indexOf(band);
  return i <= 0 ? 0 : Number(deckPreviewDistances[i - 1]);
}

/** Every weight, missing ones from the defaults; unknown keys dropped. */
export function deckWeightsOf(stored: Readonly<Record<string, number>> | null | undefined): DeckWeightSet {
  const out = { ...DECK_WEIGHT_DEFAULTS };
  if (stored) for (const key of deckWeightKeys) if (typeof stored[key] === 'number') out[key] = stored[key];
  return out;
}

// ─── Feature flags ────────────────────────────────────────────────────────

/** A flag key (the table's CHECK). */
export const FLAG_KEY = /^[a-z][a-z0-9_.]{1,63}$/;
/** The most flags the table holds (a trigger refuses the next). */
export const MAX_FLAGS = 200;

/** The rules a flag may carry. */
export const flagRuleNames = ['countries', 'stores', 'versions', 'plans'] as const;
export type FlagRuleName = (typeof flagRuleNames)[number];

/**
 * Flags the server reads itself: never sent to the app, never deleted
 * (turned off instead), and only the rules the server can evaluate (it has
 * no app version).
 */
export const serverFlagCatalog: Readonly<Record<string, { rules: readonly FlagRuleName[] }>> = {
  [DECK_TRIAL_FLAG]: { rules: ['countries', 'stores', 'plans'] },
};

export function isServerFlag(key: string): boolean {
  return Object.hasOwn(serverFlagCatalog, key);
}

/**
 * A flag key reaches every app (`GET /v1/me`), so it stays neutral: it may
 * not name an app store or another market (read with dots and underscores
 * as spaces), nor carry the bazaar build's own store key as one of its words.
 */
export function flagKeyNamesStore(key: string): boolean {
  if (key.split(/[._]/).includes('bazaar')) return true;
  return storesNamed(key.replaceAll(/[._]/g, ' ')).size > 0 || storesNamed(key.replaceAll(/[._]/g, '')).size > 0;
}

/** `feature_flags.rules` as stored (codes; unknown members ignored, a `platforms` member written before included). */
export const flagRulesStoredSchema = z.object({
  countries: z.array(z.string()).optional(),
  stores: z.array(z.number().int()).optional(),
  min_version: z.number().int().optional(),
  max_version: z.number().int().optional(),
  plans: z.array(z.string()).optional(),
});
export type FlagRulesStored = z.infer<typeof flagRulesStoredSchema>;

/** The stored rules, read leniently: a member of the wrong shape counts as absent. */
export function flagRulesOf(rules: unknown): FlagRulesStored {
  if (rules === null || typeof rules !== 'object' || Array.isArray(rules)) return {};
  const r = rules as Record<string, unknown>;
  const out: FlagRulesStored = {};
  const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v) : undefined);
  const ints = (v: unknown) => (Array.isArray(v) && v.every((x) => Number.isInteger(x)) ? (v as number[]) : undefined);
  const countries = strings(r['countries']);
  if (countries) out.countries = countries;
  const stores = ints(r['stores']);
  if (stores) out.stores = stores;
  if (Number.isInteger(r['min_version'])) out.min_version = r['min_version'] as number;
  if (Number.isInteger(r['max_version'])) out.max_version = r['max_version'] as number;
  const plans = strings(r['plans']);
  if (plans) out.plans = plans;
  return out;
}

// ─── Campaigns ────────────────────────────────────────────────────────────

/** Where a campaign push opens the app (a closed set the app parses; anything else opens Discover). */
export const campaignLinkTargets = ['discover', 'likes', 'chats', 'profile', 'profile_edit', 'plans'] as const;
export type CampaignLinkTarget = (typeof campaignLinkTargets)[number];

const LINK_PATHS: Readonly<Record<CampaignLinkTarget, string>> = {
  discover: '/',
  likes: '/likes',
  chats: '/chats',
  profile: '/profile',
  profile_edit: '/profile/edit',
  plans: '/store',
};

const PLAN_IN_LINK = /^[a-z][a-z0-9_]{1,31}$/;

export interface CampaignLink {
  to: CampaignLinkTarget;
  /** With `plans` only: the plan shown first. */
  plan?: string | undefined;
}

/** The in-app path a push carries (`deeplink`). */
export function campaignDeeplink(link: CampaignLink): string {
  const path = LINK_PATHS[link.to];
  return link.to === 'plans' && link.plan && PLAN_IN_LINK.test(link.plan) ? `${path}?plan=${link.plan}` : path;
}

/**
 * `POST /v1/campaigns/{id}/opened`: the open proof of the push the app opened (its `openSig`). The open counts
 * only when the proof is the signed-in person's for that campaign; the answer is 204 either way.
 */
export const campaignOpenedBodySchema = z.strictObject({ openSig: campaignOpenSigSchema });
export type CampaignOpenedBody = z.infer<typeof campaignOpenedBodySchema>;

/** The destination of a stored path; an unknown one is Discover (as the app reads it). */
export function campaignLinkOf(deeplink: string): CampaignLink {
  const [path = '/', query = ''] = deeplink.split('?', 2);
  const to = (Object.keys(LINK_PATHS) as CampaignLinkTarget[]).find((target) => LINK_PATHS[target] === path) ?? 'discover';
  if (to !== 'plans') return { to };
  const plan = new URLSearchParams(query).get('plan');
  return plan && PLAN_IN_LINK.test(plan) ? { to, plan } : { to };
}

export const CAMPAIGN_LIMITS = {
  nameMax: 120,
  titleMax: 65,
  bodyMax: 240,
  dailyCapMax: 10,
  ttlHoursMax: 72,
  /** A campaign is scheduled at most this many days ahead. */
  scheduleDays: 30,
  /** A campaign sent "at" a time is scheduled at least this far ahead (ms). */
  leadMs: 60_000,
  inactiveDaysMax: 3_650,
  /** Campaigns sending at once (later ones wait). */
  sendingMax: 3,
  /** Recipients sampled to measure who came back (the rest is extrapolated). */
  trackedSample: 20_000,
  /** Test sends one admin may make in an hour. */
  testsPerHour: 20,
  /** Audience estimates one admin may ask in an hour. */
  estimatesPerHour: 30,
  /** Opted-in accounts the estimate reads one by one before it samples. */
  estimateExactMax: 20_000,
  /** Home cities an audience may name (GeoNames ids of the bundled table). */
  citiesMax: 50,
  /** City searches of the audience's picker one admin may make in a minute (its nearby reads count in the same limit). */
  citySearchesPerMinute: 60,
  /** A city's nearby places: the table's other entries of its country within this distance of its point (km). */
  nearbyKm: 30,
  /** A city's nearby places answered at most, nearest first. */
  nearbyMax: 40,
} as const;

/** The largest GeoNames id a stored segment may hold (`user_locations.home_city_id` is an integer column). */
export const CAMPAIGN_CITY_ID_MAX = 2_147_483_647;

/** Pushes a minute across sending campaigns (`campaigns.settings.rate_per_minute`); changed with `config.write` only. */
export const CAMPAIGN_RATE = { default: 5_000, min: 600, max: 20_000 } as const;
/** Campaigns that may start in one UTC day (`campaigns.settings.max_per_day`). */
export const CAMPAIGN_DAY = { default: 3, min: 1, max: 20 } as const;
/** The tick starts no campaign while kv-core uses more than this share of its memory. */
export const CAMPAIGN_MEMORY_SHARE = 0.6;

/** The version of the marketing consent the app's Offers switch records (kind `marketing_push`). */
export const MARKETING_CONSENT_VERSION = 1;

/** A wall time `HH:MM`. */
export const wallTimeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'must be HH:MM');

/** Minutes after midnight of `HH:MM`. */
export function minuteOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

/** `HH:MM` of minutes after midnight. */
export function wallTime(minute: number): string {
  const m = ((minute % 1_440) + 1_440) % 1_440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Whether a minute of the day falls in a quiet window (`start` inclusive, `end` exclusive; it may cross midnight). */
export function inQuietWindow(minute: number, quiet: { start: number; end: number } | null): boolean {
  if (!quiet || quiet.start === quiet.end) return false;
  return quiet.start < quiet.end ? minute >= quiet.start && minute < quiet.end : minute >= quiet.start || minute < quiet.end;
}

/**
 * `push_campaigns.segment` as stored: the store (one per campaign: a text
 * may name its own store only), and filters where an absent or empty list
 * means everyone.
 */
export const campaignSegmentStoredSchema = z.object({
  store: z.number().int().min(1).max(2),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).optional(),
  genders: z.array(z.number().int().min(1).max(3)).optional(),
  plans: z.array(z.string()).optional(),
  inactive_min: z.number().int().nonnegative().nullable().optional(),
  inactive_max: z.number().int().nonnegative().nullable().optional(),
  /** Home cities (`user_locations.home_city_id`), sorted. */
  cities: z.array(z.number().int().positive().max(CAMPAIGN_CITY_ID_MAX)).optional(),
});
export type CampaignSegmentStored = z.infer<typeof campaignSegmentStoredSchema>;

/** `push_campaigns.message`: a title and text per language. */
export const campaignMessageStoredSchema = z.partialRecord(z.enum(locales), z.object({ title: z.string(), body: z.string() }));
export type CampaignMessageStored = z.infer<typeof campaignMessageStoredSchema>;

/** The languages a message can be sent in (both parts written). */
export function campaignLanguages(message: CampaignMessageStored): Locale[] {
  return locales.filter((locale) => {
    const text = message[locale];
    return text !== undefined && text.title.trim() !== '' && text.body.trim() !== '';
  });
}

/** Whether a campaign text names a store its audience's build may not show (a campaign reaches one store). */
export function campaignTextNamesStore(text: string, store: AppStore): boolean {
  for (const named of storesNamed(text)) if (named !== store) return true;
  return false;
}


/** A segment as the campaign functions take it (null: no filter). */
export interface CampaignSegmentArgs {
  store: number;
  countries: string[] | null;
  genders: number[] | null;
  plans: string[] | null;
  inactiveMin: number | null;
  inactiveMax: number | null;
  /** Home cities: the walk, the estimate and the send-time check keep only people whose home city is one of them. */
  cities: number[] | null;
}

/**
 * The stored segment as the campaign functions' arguments (an empty list is
 * no filter); null when it does not parse, so a sender fails closed instead
 * of reaching everyone of a store.
 */
export function campaignSegmentArgs(segment: unknown): CampaignSegmentArgs | null {
  const parsed = campaignSegmentStoredSchema.safeParse(segment);
  if (!parsed.success) return null;
  const s = parsed.data;
  const list = <T>(v: T[] | undefined) => (v && v.length > 0 ? v : null);
  return {
    store: s.store,
    countries: list(s.countries),
    genders: list(s.genders),
    plans: list(s.plans),
    inactiveMin: s.inactive_min ?? null,
    inactiveMax: s.inactive_max ?? null,
    cities: list(s.cities),
  };
}

// ─── Announcements ────────────────────────────────────────────────────────

export const ANNOUNCEMENT_LIMITS = {
  nameMax: 80,
  titleMax: 60,
  bodyMax: 400,
  actionMax: 24,
  /** The end comes at most this many days after the start. */
  spanDays: 90,
  /** Published announcements not past their end at once (a trigger refuses the next). */
  liveMax: 10,
  /** The per-event counts are kept this many days after the end. */
  countsDays: 30,
} as const;

/** Whom an announcement is for: everyone, people without a paid plan, people with one. */
export const announcementPlanFilters = ['any', 'free', 'paid'] as const;
export type AnnouncementPlanFilter = (typeof announcementPlanFilters)[number];

/**
 * The pages a banner may stand on: at the head of Home, of Discover, of the
 * likes and of the chats. One that names none stands on Discover. A dialog
 * stands on no page.
 */
export const announcementPlaces = ['home', 'discover', 'likes', 'chats'] as const;
export type AnnouncementPlace = (typeof announcementPlaces)[number];
/** Where a banner stands when it does not say. */
export const ANNOUNCEMENT_PLACES_OWN: readonly AnnouncementPlace[] = ['discover'];

/** What the app reports of an announcement it showed. */
export const announcementEvents = ['shown', 'tapped', 'dismissed'] as const;
export type AnnouncementEvent = (typeof announcementEvents)[number];

/**
 * `POST /v1/announcements/{id}/events`: the app showed an announcement, or
 * the person tapped or closed it. Counted only for an announcement in the
 * live list; the answer is 204 either way.
 */
export const announcementEventBodySchema = z.strictObject({ event: z.enum(announcementEvents) });
export type AnnouncementEventBody = z.infer<typeof announcementEventBodySchema>;

/** `announcements.texts` as stored: a title, a text and an optional button label per language. */
export const announcementTextsStoredSchema = z.partialRecord(
  z.enum(locales),
  z.object({ title: z.string(), body: z.string(), action: z.string().optional() }),
);
export type AnnouncementTextsStored = z.infer<typeof announcementTextsStoredSchema>;

/** `announcements.audience` as stored: to whom (inclusive version codes; null: no bound), and a banner's pages (absent: ANNOUNCEMENT_PLACES_OWN). */
export const announcementAudienceStoredSchema = z.object({
  plans: z.enum(announcementPlanFilters),
  minVersion: z.number().int().nullable(),
  maxVersion: z.number().int().nullable(),
  places: z.array(z.enum(announcementPlaces)).min(1).optional(),
});
export type AnnouncementAudienceStored = z.infer<typeof announcementAudienceStoredSchema>;

/** The languages an announcement is shown in (a title and a text written). */
export function announcementLanguages(texts: AnnouncementTextsStored): Locale[] {
  return locales.filter((locale) => {
    const text = texts[locale];
    return text !== undefined && text.title.trim() !== '' && text.body.trim() !== '';
  });
}

/**
 * Whether an announcement's text names a store its builds may not show: one
 * store's announcement may name that store only, one for both stores none.
 */
export function announcementTextNamesStore(text: string, store: AppStore | null): boolean {
  return namesForeignStore(text, store === null ? appStores : [store]);
}

// ─── Referrals ────────────────────────────────────────────────────────────

/** The wallet items an invite may give, as `referral.settings` stores them (the SQL words of `walletItem`). */
export const referralItemWords = ['super_like', 'boost', 'spotlight', 'direct_message'] as const;
export type ReferralItemWord = (typeof referralItemWords)[number];

const ITEM_OF_WORD: Readonly<Record<ReferralItemWord, WalletItem>> = {
  super_like: 'superlike',
  boost: 'boost',
  spotlight: 'spotlight',
  direct_message: 'dm',
};

/** The wallet item (its wire name) of a stored item word. */
export function referralItemOf(word: ReferralItemWord): WalletItem {
  return ITEM_OF_WORD[word];
}

/** The stored item word of a wallet item. */
export function referralWordOf(item: WalletItem): ReferralItemWord {
  return referralItemWords.find((word) => ITEM_OF_WORD[word] === item)!;
}

/**
 * When an invited account qualifies: `approved`, active with its first photo
 * approved; `verified`, face-verified as well (refused by the panel while
 * the face check is off).
 */
export const referralQualifyModes = ['approved', 'verified'] as const;
export type ReferralQualifyMode = (typeof referralQualifyModes)[number];

export const REFERRAL_LIMITS = {
  /** A reward and how many of it. */
  quantityMax: 10,
  /** Rewards one inviter may earn in {@link REFERRAL_LIMITS.capWindowDays} days. */
  capMin: 1,
  capMax: 100,
  capWindowDays: 30,
  /** Days after sign-up a code may be claimed. */
  claimDaysMax: 30,
  /** Days a claim waits to qualify before it expires. */
  pendingDaysMax: 90,
  /** A claim from a device the inviter used within these days earns the inviter nothing. */
  sameDeviceDays: 90,
  /** Claims one account may try an hour. */
  claimsPerHour: 10,
  /** The longest range the panel's counts read. */
  statsMaxDays: 92,
  /** Inviters the panel's top list shows. */
  topInviters: 20,
} as const;

// ─── Social mode ──────────────────────────────────────────────────────────

export const SOCIAL_LIMITS = {
  /** Purposes the catalogue may hold (ids 1-15: a bit each in `social_profiles.purposes`). */
  purposesMax: 15,
  /** A purpose's label in one language. */
  labelMax: 40,
  /** The map's attribution line. */
  attributionMax: 200,
  /** The tiles template's length. */
  tilesMax: 500,
  maxZoomMin: 10,
  maxZoomMax: 19,
  dailyWavesMin: 1,
  dailyWavesMax: 500,
  listRadiusMinKm: 5,
  listRadiusMaxKm: 100,
  /** Map cells one answer carries at most (the most populated). */
  mapCells: 400,
  /** Map requests one account may make a minute. */
  mapPerMinute: 60,
  /** The longest range the panel's counts read (the day counters live 100 days). */
  statsMaxDays: 92,
  /** Open plans one host may have at once. */
  plansMaxOpenMin: 1,
  plansMaxOpenMax: 20,
  /** Requests to join a plan one person may send in a UTC day. */
  planRequestsMin: 1,
  planRequestsMax: 500,
  /** A plan ends this long after its start (the maint sweep writes it; every read treats it so before). */
  planEndHours: 6,
  /** Ended, cancelled and removed plans are deleted this long after their end. */
  planKeepDays: 30,
  /** Plans one person's `mine` lists at most, hosting and joined each. */
  plansMineMax: 50,
} as const;

/** A tiles template: https, `{z}`, `{x}` and `{y}` once each at most, `{s}` optional, no other placeholder, no spaces or quotes. */
export function socialTilesTemplateValid(template: string): boolean {
  if (template.length > SOCIAL_LIMITS.tilesMax || !/^https:\/\/[^\s"'<>\\]+$/.test(template)) return false;
  let host: string;
  try {
    host = new URL(template.replaceAll('{s}', 'a').replace(/\{[xyz]\}/g, '0')).hostname;
  } catch {
    return false;
  }
  if (!host || host.includes('{')) return false;
  const placeholders = template.match(/\{[^}]*\}/g) ?? [];
  if (placeholders.some((p) => !['{z}', '{x}', '{y}', '{s}'].includes(p))) return false;
  return ['{z}', '{x}', '{y}'].every((p) => placeholders.filter((q) => q === p).length === 1);
}

/** The bit of a purpose id in `social_profiles.purposes` (id 1 is bit 0). */
export function socialPurposeBit(id: number): number {
  if (!Number.isInteger(id) || id < 1 || id > SOCIAL_LIMITS.purposesMax) throw new RangeError('a purpose id is 1 to 15');
  return 1 << (id - 1);
}

/** Purpose ids of a stored bit set, ascending. */
export function socialPurposeIds(bits: number): number[] {
  const out: number[] = [];
  for (let id = 1; id <= SOCIAL_LIMITS.purposesMax; id += 1) if ((bits & (1 << (id - 1))) !== 0) out.push(id);
  return out;
}

/** The bit set of purpose ids. */
export function socialPurposeBits(ids: readonly number[]): number {
  return ids.reduce((bits, id) => bits | socialPurposeBit(id), 0);
}

/**
 * The key of one social list of a viewer (`soc:<uid>:<key>`): the cell
 * asked for (`near` without one) and the purpose (0 for every purpose). The
 * API reads it and the deck worker's `social` job writes it.
 */
export function socialListKey(cell: string | undefined, purpose: number | undefined): string {
  return `${cell ?? 'near'}.${purpose ?? 0}`;
}

/** The key of a viewer's plans list (`soc:<uid>:plans:<purpose|all>`), read by the API and written by the deck worker's `social` job. */
export function socialPlansListKey(purpose: number | undefined): string {
  return `plans:${purpose ?? 'all'}`;
}
