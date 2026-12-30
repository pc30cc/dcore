import type { AccountView, AccountViewResult } from '@app/db';
import {
  accountStatus,
  profileReviewState,
  type ProfileReview,
  appealStatus,
  consentKind,
  distanceUnitOf,
  gender,
  intention,
  legalConsentKinds,
  locationSource,
  maskToCodes,
  moderationKind,
  notifyFlags,
  photoStatus,
  preferenceFlags,
  store as storeCodes,
  textState,
  uiTemplateChoice,
  isServerFlag,
  shownProfileLinks,
  wireTime,
  type AccountLocation,
  type ActiveWithinDays,
  type AppStore,
  type LegalConsentKind,
  type Locale,
  type Me,
  type ModerationAction,
  type NotificationPrefs,
  type OwnProfile,
  type OwnVideo,
  type Preferences,
  type Settings,
} from '@app/shared';
import { flagApplies, placeNameOf } from '@app/shared/server';
import type { ConfigSnapshot } from './cfg.js';
import type { CityIndex } from './cities.js';
import { label, photoRejectLabels, textRejectLabels, videoRejectLabels } from './labels.js';
import { faceCheckOn } from './verification.js';

/**
 * From the cached own-account view (codes, epoch-ms times) to the wire
 * shapes of `GET /v1/me` and the own-profile edits. Everything that depends
 * on the session (store, build), on the request (language) or on the
 * configuration in memory (legal versions, feature flags, labels) is added
 * here, so one cached view serves every session of the account.
 */

/** Signed media links for the account's own photos; absent while storage is not configured. */
export type OwnPhotoUrl = (photo: { id: string; blobVer: number }) => string | undefined;

export interface MeContext {
  publicUid: string;
  billingRef: string;
  /** The session's store (`st`, else `X-Client`). */
  store: AppStore | undefined;
  versionCode: number | undefined;
  locale: Locale;
  cfg: ConfigSnapshot;
  cities: CityIndex;
  photoUrl: OwnPhotoUrl;
  /** A voice prompt's recording, by its media id (absent without a CDN). */
  recordingUrl?: ((mediaId: string) => string | undefined) | undefined;
  /** The profile video's MP4 and poster, by its id (absent without a CDN). */
  videoUrls?: ((videoId: string) => { url: string; posterUrl: string } | undefined) | undefined;
  now?: Date | undefined;
  /** The session's best plan key (`free` when none): read only while an app flag has a plans rule. */
  planKey?: string | undefined;
}

const GENDER_CODES = gender.codes;
const INTENTION_CODES = intention.codes;

export function ageOn(birthDate: string, today: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  const month = today.getUTCMonth() + 1;
  if (month < m || (month === m && today.getUTCDate() < d)) age -= 1;
  return age;
}

function cityRef(cities: CityIndex, id: number | undefined, locale: Locale): { id: number; name: string } | undefined {
  if (id === undefined) return undefined;
  const city = cities.get(id);
  return city ? { id, name: cities.nameOf(city, locale) } : undefined;
}

/**
 * The account's location as `/v1/me` tells it: the home city and country, how
 * the home was set, and a stay that has not ended yet (one past its end is
 * not shown, though the worker may not have cleared it yet).
 */
export function accountLocationOf(loc: NonNullable<AccountView['location']>, cities: CityIndex, locale: Locale, now: number): AccountLocation & { country: string } {
  const homeCity = cityRef(cities, loc.cityId, locale);
  const travelCity = loc.travel && loc.travel.untilMs > now ? cityRef(cities, loc.travel.cityId, locale) : undefined;
  const source = locationSource.nameOrUndefined(loc.source);
  return {
    ...(homeCity ? { city: homeCity } : {}),
    country: loc.country,
    ...(source ? { source } : {}),
    ...(travelCity && loc.travel ? { travel: { city: travelCity, until: wireTime(loc.travel.untilMs) } } : {}),
  };
}

export function rejectText(cfg: ConfigSnapshot, code: number | undefined, locale: Locale): string {
  const strings = cfg.strings.get(locale) ?? {};
  const key = code ?? 0;
  return strings[`photo.reject.${key}`] ?? label(photoRejectLabels[key] ?? photoRejectLabels[0], locale, 'Not approved');
}

/** The text a person reads for a rejected profile video (`video.reject.<code>`). */
export function videoRejectText(cfg: ConfigSnapshot, code: number | undefined, locale: Locale): string {
  const strings = cfg.strings.get(locale) ?? {};
  const key = code !== undefined && Object.hasOwn(videoRejectLabels, code) ? code : 0;
  return strings[`video.reject.${key}`] ?? label(videoRejectLabels[key] ?? videoRejectLabels[0], locale, 'Not approved');
}

/** The account's video as its own view, its completion and its decisions read it. */
export interface OwnVideoSource {
  id: string;
  status: number;
  rejectReason?: number | null | undefined;
  durationMs?: number | null | undefined;
  w?: number | null | undefined;
  h?: number | null | undefined;
  blurhash?: string | null | undefined;
}

/** The own video on the wire: links only while its files exist (waiting or approved). */
export function ownVideoOf(video: OwnVideoSource, ctx: Pick<MeContext, 'cfg' | 'locale' | 'videoUrls'>): OwnVideo {
  const status = photoStatus.name(video.status);
  const urls = status === 'approved' || status === 'review' ? ctx.videoUrls?.(video.id) : undefined;
  const positive = (n: number | null | undefined): n is number => typeof n === 'number' && n > 0;
  return {
    id: video.id,
    status,
    ...(status === 'rejected' ? { rejectReason: videoRejectText(ctx.cfg, video.rejectReason ?? undefined, ctx.locale) } : {}),
    ...(positive(video.durationMs) ? { durationMs: video.durationMs } : {}),
    ...(positive(video.w) && positive(video.h) ? { w: video.w, h: video.h } : {}),
    ...(video.blurhash ? { blurhash: video.blurhash } : {}),
    ...(urls ? { posterUrl: urls.posterUrl, url: urls.url } : {}),
  };
}

/** The text a person reads for a rejected profile text or prompt answer (`text.reject.<code>`). */
export function textRejectText(cfg: ConfigSnapshot, code: number | undefined, locale: Locale): string {
  const strings = cfg.strings.get(locale) ?? {};
  const key = code !== undefined && Object.hasOwn(textRejectLabels, code) ? code : 6;
  return strings[`text.reject.${key}`] ?? label(textRejectLabels[key], locale, 'Not approved');
}

/** What {@link settingsOf} reads: the status and the profile's switches (the account view, or the admin details row). */
type SettingsSource = Pick<AccountView, 'status'> & {
  profile?: Pick<NonNullable<AccountView['profile']>, 'incognito' | 'hideAge' | 'hideDistance' | 'showOnline' | 'acceptCalls' | 'modeMatch' | 'uiTemplate'> & { showBirthday?: boolean | undefined } | undefined;
};

export function settingsOf(view: SettingsSource): Settings {
  const p = view.profile;
  return {
    incognito: p?.incognito ?? false,
    hideAge: p?.hideAge ?? false,
    hideDistance: p?.hideDistance ?? false,
    showOnline: p?.showOnline ?? true,
    showBirthday: p?.showBirthday ?? false,
    acceptCalls: p?.acceptCalls ?? true,
    modeRomance: p?.modeMatch ?? true,
    snoozed: view.status === accountStatus.code('snoozed'),
    template: uiTemplateChoice.nameOrUndefined(p?.uiTemplate) ?? 'default',
  };
}

/** Who the deck shows. "Verified only" is off while the face check is: the deck ignores a stored one then. */
export function preferencesOf(view: Pick<AccountView, 'preferences'>, cfg: Pick<ConfigSnapshot, 'app'>): Preferences | undefined {
  const p = view.preferences;
  if (!p) return undefined;
  const filters: Preferences['filters'] = {};
  for (const [key, value] of Object.entries(p.filters)) {
    if (Array.isArray(value) && value.length > 0 && value.every((v) => Number.isInteger(v))) filters[key] = value as number[];
  }
  return {
    interestedIn: maskToCodes(p.interestedIn, GENDER_CODES).map((code) => gender.name(code)),
    ageMin: p.ageMin,
    ageMax: p.ageMax,
    maxDistanceKm: p.maxDistanceKm,
    wholeCountry: (p.flags & preferenceFlags.code('whole_country')) !== 0,
    verifiedOnly: faceCheckOn(cfg) && (p.flags & preferenceFlags.code('verified_only')) !== 0,
    intents: maskToCodes(p.intents, INTENTION_CODES).map((code) => intention.name(code)),
    filters,
    activeWithinDays: activeWithinDaysOf(p.activeWithin),
  };
}

/** preferences.active_within as the wire says it: 0 (anyone) for none, or a value the column's check would not hold. */
export function activeWithinDaysOf(days: number | null | undefined): ActiveWithinDays {
  return days === 1 || days === 3 || days === 7 ? days : 0;
}

export function notificationsOf(mask: number): NotificationPrefs {
  const on = (name: (typeof notifyFlags.names)[number]) => (mask & notifyFlags.code(name)) !== 0;
  return { messages: on('messages'), matches: on('matches'), likes: on('likes'), calls: on('calls'), offers: on('offers'), previews: on('previews') };
}

/** Completeness 0-100 from what the account has filled in (also written to profiles.completeness). */
export function completenessOf(view: AccountView, cfg: ConfigSnapshot): number {
  const p = view.profile;
  if (!p) return 0;
  let score = 0;
  if (p.name) score += 10;
  if (p.about) score += 15;
  if (p.job) score += 5;
  if (p.intention !== undefined) score += 10;
  const photos = view.photos.filter((ph) => ph.status !== photoStatus.code('rejected')).length;
  score += Math.min(photos, 6) * 5;
  const prompts = view.prompts.filter((pp) => pp.status !== textState.code('rejected')).length;
  score += Math.min(prompts, 3) * 5;
  const active = cfg.fields.filter((f) => f.active);
  if (active.length === 0) score += 15;
  else {
    const answered = new Set(view.fields.map((f) => f.fieldId));
    score += Math.round((15 * active.filter((f) => answered.has(f.id)).length) / active.length);
  }
  return Math.max(0, Math.min(100, score));
}

export function ownProfileOf(view: AccountView, ctx: MeContext): OwnProfile {
  const p = view.profile;
  const now = ctx.now ?? new Date();
  const city = cityRef(ctx.cities, view.location?.travel?.untilMs && view.location.travel.untilMs > now.getTime() ? view.location.travel.cityId : view.location?.cityId, ctx.locale);
  const traveling = view.location?.travel !== undefined && view.location.travel.untilMs > now.getTime();
  // A link turned off in the configuration is hidden, not deleted.
  const links = p ? shownProfileLinks(p, ctx.cfg.app['profile.links']) : undefined;
  return {
    id: ctx.publicUid,
    v: p?.v ?? 1,
    ...(p?.name ? { name: p.name } : {}),
    ...(view.birthDate ? { age: ageOn(view.birthDate, now), birthDate: view.birthDate } : {}),
    ...(view.gender !== undefined ? { gender: gender.name(view.gender) } : {}),
    verified: view.verified,
    ...(p?.intention !== undefined ? { intention: intention.name(p.intention) } : {}),
    ...(p?.job ? { job: p.job } : {}),
    ...(p?.about ? { about: p.about } : {}),
    ...(city ? { city } : {}),
    ...(traveling ? { traveling: true as const } : {}),
    photos: view.photos.map((ph) => {
      const status = photoStatus.name(ph.status);
      const url = status === 'approved' || status === 'review' ? ctx.photoUrl({ id: ph.id, blobVer: ph.blobVer }) : undefined;
      return {
        id: ph.id,
        position: ph.position,
        status,
        ...(status === 'rejected' ? { rejectReason: rejectText(ctx.cfg, ph.rejectReason, ctx.locale) } : {}),
        ...(ph.w !== undefined && ph.h !== undefined && ph.w > 0 && ph.h > 0 ? { w: ph.w, h: ph.h } : {}),
        ...(ph.blurhash ? { blurhash: ph.blurhash } : {}),
        ...(url ? { url } : {}),
      };
    }),
    ...(view.video ? { video: ownVideoOf(view.video, ctx) } : {}),
    textState: textState.name(p?.textState ?? textState.code('checking')),
    ...(p?.textState === textState.code('rejected') ? { textRejectReason: textRejectText(ctx.cfg, p.textRejectReason, ctx.locale) } : {}),
    ...(p?.nameRejectReason !== undefined ? { nameRejectReason: textRejectText(ctx.cfg, p.nameRejectReason, ctx.locale) } : {}),
    prompts: view.prompts.map((pp) => ({
      promptId: pp.promptId,
      position: pp.position,
      ...(pp.answer !== undefined ? { answer: pp.answer } : {}),
      ...(pp.audioMs !== undefined ? { audioMs: pp.audioMs } : {}),
      ...(pp.audioId !== undefined && ctx.recordingUrl?.(pp.audioId) ? { audioUrl: ctx.recordingUrl(pp.audioId)! } : {}),
      status: textState.name(pp.status),
      ...(pp.status === textState.code('rejected') ? { rejectReason: textRejectText(ctx.cfg, pp.rejectReason, ctx.locale) } : {}),
    })),
    fields: view.fields.map((f) => {
      const place = f.text !== undefined && ctx.cfg.fieldsById.get(f.fieldId)?.kind === 'place' ? placeNameOf(f.text, ctx.locale) : null;
      return {
        fieldId: f.fieldId,
        ...(f.option !== undefined ? { option: f.option } : {}),
        ...(f.options !== undefined ? { options: f.options } : {}),
        ...(f.number !== undefined ? { number: f.number } : {}),
        ...(f.text !== undefined ? { text: f.text } : {}),
        ...(place !== null ? { place } : {}),
      };
    }),
    completeness: completenessOf(view, ctx.cfg),
    settings: settingsOf(view),
    ...(links ? { links } : {}),
  };
}

/** The legal texts whose current version the account has not accepted, from the config in memory. */
export function consentsDueOf(view: AccountView, cfg: ConfigSnapshot): LegalConsentKind[] {
  const versions = cfg.app['legal.versions'];
  return legalConsentKinds.filter((kind) => (view.consents[String(consentKind.code(kind))] ?? 0) < versions[kind]);
}

export function moderationActionOf(action: AccountView['moderation'][number]): ModerationAction | undefined {
  const kind = moderationKind.name(action.kind);
  if (kind !== 'warning' && kind !== 'suspension' && kind !== 'ban') return undefined;
  return {
    id: action.id,
    kind,
    reasonText: action.reasonText,
    startsAt: wireTime(action.startsAtMs),
    ...(action.endsAtMs !== undefined ? { endsAt: wireTime(action.endsAtMs) } : {}),
    ...(action.appeal
      ? {
          appeal: {
            id: action.appeal.id,
            status: appealStatus.name(action.appeal.status),
            ...(action.appeal.decisionText ? { decisionText: action.appeal.decisionText } : {}),
          },
        }
      : {}),
  };
}

/**
 * Feature flags for this person: on when enabled, inside the rollout
 * (`hash(flag, user) mod 100 < rollout_pct`) and matching every rule the flag
 * names (countries, stores, lowest and highest version, plans). Flags the
 * server reads itself (`deck.trial`) never reach the app. A plans rule needs
 * the session's plan (`planKey`); without it the flag is off.
 */
export function featureFlagsOf(view: AccountView, userId: string, ctx: Pick<MeContext, 'cfg' | 'store' | 'versionCode' | 'planKey'>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const storeCode = ctx.store ? storeCodes.code(ctx.store) : undefined;
  const country = view.country ?? view.location?.country;
  for (const flag of ctx.cfg.flags) {
    if (isServerFlag(flag.key)) continue;
    out[flag.key] = flagApplies(flag, { userId, country, storeCode, versionCode: ctx.versionCode, planKey: ctx.planKey });
  }
  return out;
}

export function meOf(result: AccountViewResult, userId: string, ctx: MeContext): Me | null {
  if (result.kind === 'missing' || result.kind === 'purged') return null;
  if (result.kind === 'deleted') {
    return { id: ctx.publicUid, status: 'deleted', deletion: { purgeAt: wireTime(result.purgeAtMs) } };
  }
  const view = result.view;
  const preferences = preferencesOf(view, ctx.cfg);
  const loc = view.location;
  const now = (ctx.now ?? new Date()).getTime();
  return {
    id: ctx.publicUid,
    status: accountStatus.name(view.status) as Me['status'],
    onboardingStep: view.onboardingStep,
    ...(ctx.store ? { store: ctx.store } : {}),
    billingRef: ctx.billingRef,
    ...(view.profile ? { profile: ownProfileOf(view, ctx) } : {}),
    ...(preferences ? { preferences } : {}),
    ...(loc ? { location: accountLocationOf(loc, ctx.cities, ctx.locale, now) } : {}),
    notifications: notificationsOf(view.notifyFlags),
    flags: featureFlagsOf(view, userId, ctx),
    moderation: view.moderation.map(moderationActionOf).filter((a): a is ModerationAction => a !== undefined),
    consentsDue: consentsDueOf(view, ctx.cfg),
    ...(view.status === accountStatus.code('pending_review') ? { review: reviewOf(view) } : {}),
    distanceUnit: distanceUnitOf(ctx.cfg.app['signup.countries'], loc?.country ?? view.country),
  };
}

/** The review of a profile waiting (no row: waiting, the first time). */
export function reviewOf(view: Pick<AccountView, 'review'>): ProfileReview {
  const review = view.review;
  if (!review) return { state: 'waiting' };
  const state = profileReviewState.nameOrUndefined(review.state) ?? 'waiting';
  return {
    state,
    ...(state !== 'waiting' && review.message ? { message: review.message } : {}),
    ...(state !== 'waiting' && review.decidedAtMs !== undefined ? { decidedAt: wireTime(review.decidedAtMs) } : {}),
  };
}

/** The ETag of `GET /v1/me`: the account version, the configuration and what the session adds. */
export function meEtag(version: number, ctx: Pick<MeContext, 'cfg' | 'store' | 'versionCode' | 'locale' | 'planKey'>): string {
  // The plan is part of the answer only while a flag has a plans rule (then a purchase moves the tag).
  const plan = ctx.planKey === undefined ? '' : `-p${ctx.planKey}`;
  return `"m${version}-${ctx.cfg.fingerprint}-${ctx.store ?? 'x'}-${ctx.versionCode ?? 0}-${ctx.locale}${plan}"`;
}
