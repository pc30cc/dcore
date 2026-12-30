import {
  ADMIN_CONFIG_BOUNDS,
  distanceUnits,
  EMERGENCY_COUNTRY_PATTERN,
  EMERGENCY_NUMBER_PATTERN,
  EMERGENCY_NUMBERS_MAX,
  locales,
  SPAM_DEFAULT,
  type AppConfig,
  type DistanceUnit,
  type EmergencyKind,
  type FieldIssue,
  type Locale,
} from '@app/shared';
import { useState, type Dispatch, type SetStateAction } from 'react';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { asciiDigits, formatPlain } from './format';
import { fieldMessage } from './problemText';

/**
 * The forms of `/app/config`, one per card: what the inputs hold (numbers
 * as typed, in any digits, redrawn in the panel's digits when its language
 * changes), the value a save sends, the checks the API
 * makes again (bounds, a suggested version not below the required one,
 * legal versions that only go up), and what each change asks the admin to
 * confirm.
 */

export type Stores = 'cafe_bazaar' | 'google_play';
export const versionStores: readonly Stores[] = ['cafe_bazaar', 'google_play'];
/** The panel's store word for each `app.min_version` key. */
export const storeOfVersionKey: Readonly<Record<Stores, 'bazaar' | 'play'>> = {
  cafe_bazaar: 'bazaar',
  google_play: 'play',
};

/** An input for a number typed as text: Latin digits laid out left to right in every language. */
export const numberInput = {
  inputMode: 'numeric',
  dir: 'ltr',
  autoComplete: 'off',
  spellCheck: false,
} as const;

/** A whole number typed in any digits (no sign, no grouping), or null. */
export function typedNumber(value: string): number | null {
  const text = asciiDigits(value.trim());
  return /^\d{1,10}$/.test(text) ? Number(text) : null;
}

/** A number field's text in the panel's digits for `locale`: only the digits change, anything else typed stays. */
export function inDigitsOf(text: string, locale: Locale): string {
  return asciiDigits(text).replace(/[0-9]/g, (digit) => formatPlain(Number(digit), locale));
}

/** Every field of a form of number fields in `locale`'s digits. */
export function fieldsInDigitsOf<K extends string>(form: Readonly<Record<K, string>>, locale: Locale): Record<K, string> {
  return Object.fromEntries(Object.entries<string>(form).map(([name, text]) => [name, inDigitsOf(text, locale)])) as Record<K, string>;
}

/**
 * Keeps a form's numbers in the digits of the panel's language: when the
 * language changes, each setter's form is rewritten by `redigit` (what was
 * typed stays, only its digits change), so the form and the copy Discard
 * goes back to stay comparable. It runs while rendering, so the switch
 * draws the new digits at once.
 */
export function useDigitsFollowLocale<F>(locale: Locale, redigit: (form: F, locale: Locale) => F, ...setters: readonly Dispatch<SetStateAction<F>>[]): void {
  const [drawnIn, setDrawnIn] = useState(locale);
  if (drawnIn !== locale) {
    setDrawnIn(locale);
    for (const set of setters) set((form) => redigit(form, locale));
  }
}

/** A field's problem: a key and its values. */
export interface Problem {
  key: MessageKey;
  values?: Readonly<Record<string, number | string>>;
}
export type Problems = Readonly<Record<string, Problem>>;

/** Problems worded in the panel's language of this render: state keeps them as data, so a change of language redraws them. */
export function wordedProblems(problems: Problems, t: Translate): Record<string, string> {
  return Object.fromEntries(Object.entries(problems).map(([field, problem]) => [field, t(problem.key, problem.values)]));
}

const range = (min: number, max: number): Problem => ({
  key: 'appConfig.error.range',
  values: { min, max },
});

function inRange(problems: Record<string, Problem>, field: string, value: string, min: number, max: number): number | null {
  const n = typedNumber(value);
  if (n === null || n < min || n > max) {
    problems[field] = range(min, max);
    return null;
  }
  return n;
}

// ─── Versions ─────────────────────────────────────────────────────────────

export type VersionsForm = Record<Stores, { required: string; recommended: string }>;

export function versionsFormOf(value: AppConfig['app.min_version'], plain: (n: number) => string): VersionsForm {
  return {
    cafe_bazaar: {
      required: plain(value.cafe_bazaar.required),
      recommended: plain(value.cafe_bazaar.recommended),
    },
    google_play: {
      required: plain(value.google_play.required),
      recommended: plain(value.google_play.recommended),
    },
  };
}

export function versionsInDigitsOf(form: VersionsForm, locale: Locale): VersionsForm {
  return {
    cafe_bazaar: fieldsInDigitsOf(form.cafe_bazaar, locale),
    google_play: fieldsInDigitsOf(form.google_play, locale),
  };
}

export function versionsCheck(form: VersionsForm): {
  value: AppConfig['app.min_version'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const out: Partial<Record<Stores, { required: number; recommended: number }>> = {};
  for (const store of versionStores) {
    const required = inRange(problems, `${store}/required`, form[store].required, 0, ADMIN_CONFIG_BOUNDS.versionCodeMax);
    const recommended = inRange(problems, `${store}/recommended`, form[store].recommended, 0, ADMIN_CONFIG_BOUNDS.versionCodeMax);
    if (required !== null && recommended !== null) {
      if (recommended < required)
        problems[`${store}/recommended`] = {
          key: 'appConfig.error.belowRequired',
        };
      out[store] = { required, recommended };
    }
  }
  if (Object.keys(problems).length > 0 || !out.cafe_bazaar || !out.google_play) return { value: null, problems };
  return {
    value: { cafe_bazaar: out.cafe_bazaar, google_play: out.google_play },
    problems,
  };
}

/** The stores whose required version a save raises, with the new code (each is typed again to confirm). */
export function raisedRequired(before: AppConfig['app.min_version'], after: AppConfig['app.min_version']): { store: Stores; code: number }[] {
  return versionStores.filter((store) => after[store].required > before[store].required).map((store) => ({ store, code: after[store].required }));
}

// ─── Maintenance ──────────────────────────────────────────────────────────

export const MAINTENANCE_MESSAGE_MAX = 500;

export interface MaintenanceForm {
  enabled: boolean;
  message: Record<Locale, string>;
}

export function maintenanceFormOf(value: AppConfig['app.maintenance']): MaintenanceForm {
  return {
    enabled: value.enabled,
    message: {
      fa: value.message.fa ?? '',
      en: value.message.en ?? '',
      tr: value.message.tr ?? '',
    },
  };
}

/** An empty message is left out: the app shows its own text in that language. */
export function maintenanceValue(form: MaintenanceForm): AppConfig['app.maintenance'] {
  const message: Partial<Record<Locale, string>> = {};
  for (const locale of locales) {
    const text = form.message[locale].trim();
    if (text) message[locale] = text;
  }
  return { enabled: form.enabled, message };
}

export function maintenanceProblems(form: MaintenanceForm): Problems {
  const problems: Record<string, Problem> = {};
  for (const locale of locales) {
    if ([...form.message[locale].trim()].length > MAINTENANCE_MESSAGE_MAX)
      problems[`message/${locale}`] = {
        key: 'appConfig.error.tooLong',
        values: { max: MAINTENANCE_MESSAGE_MAX },
      };
  }
  return problems;
}

// ─── Countries ────────────────────────────────────────────────────────────

export const COUNTRIES_MAX = 300;

export interface CountryRow {
  /** Kept across edits so a row keeps its inputs while others are added or removed. */
  rowId: number;
  code: string;
  allowed: boolean;
  unit: DistanceUnit;
  language: Locale | '';
}

export interface CountriesForm {
  defaultAllowed: boolean;
  countries: CountryRow[];
}

export const units: readonly DistanceUnit[] = distanceUnits;

let nextRow = 1;
export const newRowId = () => nextRow++;

export function countriesFormOf(value: AppConfig['signup.countries']): CountriesForm {
  return {
    defaultAllowed: value.default.allowed,
    countries: value.countries.map((c) => ({
      rowId: newRowId(),
      code: c.code,
      allowed: c.allowed,
      unit: c.unit,
      language: c.language ?? '',
    })),
  };
}

/** A code as typed, made the stored form (two upper-case letters). */
export const countryCode = (text: string) => text.trim().toUpperCase();

export function countriesCheck(form: CountriesForm): {
  value: AppConfig['signup.countries'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const seen = new Set<string>();
  form.countries.forEach((row, i) => {
    const code = countryCode(row.code);
    if (!/^[A-Z]{2}$/.test(code))
      problems[`countries/${i}/code`] = {
        key: 'appConfig.countries.error.code',
      };
    else if (seen.has(code))
      problems[`countries/${i}/code`] = {
        key: 'appConfig.countries.error.twice',
      };
    seen.add(code);
  });
  if (Object.keys(problems).length > 0) return { value: null, problems };
  return {
    value: {
      default: { allowed: form.defaultAllowed },
      countries: form.countries.map((row) => ({
        code: countryCode(row.code),
        allowed: row.allowed,
        unit: row.unit,
        language: row.language === '' ? null : row.language,
      })),
    },
    problems,
  };
}

/**
 * What a save closes to new sign-ups that was open: other countries
 * (`default`), and every country, listed before or after, open before and
 * closed after (a removed row falls back to the other countries' setting).
 */
export function closedBySave(before: AppConfig['signup.countries'], after: AppConfig['signup.countries']): { others: boolean; codes: string[] } {
  const open = (setting: AppConfig['signup.countries'], code: string) => setting.countries.find((c) => c.code === code)?.allowed ?? setting.default.allowed;
  const codes = [...new Set([...before.countries.map((c) => c.code), ...after.countries.map((c) => c.code)])];
  return {
    others: before.default.allowed && !after.default.allowed,
    codes: codes.filter((code) => open(before, code) && !open(after, code)),
  };
}

// ─── Emergency numbers ────────────────────────────────────────────────────

export interface EmergencyNumberRow {
  rowId: number;
  kind: EmergencyKind;
  /** As typed, in the panel's digits. */
  number: string;
}

export interface EmergencyCountryRow {
  rowId: number;
  code: string;
  numbers: EmergencyNumberRow[];
}

export interface EmergencyForm {
  countries: EmergencyCountryRow[];
  fallback: EmergencyNumberRow[];
}

type EmergencyNumbers = AppConfig['safety.emergency']['fallback'];

const emergencyRowsOf = (numbers: EmergencyNumbers, locale: Locale): EmergencyNumberRow[] =>
  numbers.map((entry) => ({ rowId: newRowId(), kind: entry.kind, number: inDigitsOf(entry.number, locale) }));

export function emergencyFormOf(value: AppConfig['safety.emergency'], locale: Locale): EmergencyForm {
  return {
    countries: Object.entries(value.numbers).map(([code, numbers]) => ({ rowId: newRowId(), code, numbers: emergencyRowsOf(numbers, locale) })),
    fallback: emergencyRowsOf(value.fallback, locale),
  };
}

export const emergencyNumberRow = (kind: EmergencyKind): EmergencyNumberRow => ({ rowId: newRowId(), kind, number: '' });

export function emergencyInDigitsOf(form: EmergencyForm, locale: Locale): EmergencyForm {
  const redigit = (rows: readonly EmergencyNumberRow[]) => rows.map((row) => ({ ...row, number: inDigitsOf(row.number, locale) }));
  return { countries: form.countries.map((row) => ({ ...row, numbers: redigit(row.numbers) })), fallback: redigit(form.fallback) };
}

/** A number as typed, made the stored form: Latin digits, no spaces. */
const emergencyNumberOf = (text: string) => asciiDigits(text).replace(/\s+/g, '');

const emergencyNumbersOf = (rows: readonly EmergencyNumberRow[]): EmergencyNumbers => rows.map((row) => ({ kind: row.kind, number: emergencyNumberOf(row.number) }));

/** The form as it would be saved, to compare two forms (row ids and digits aside). */
export function emergencyShape(form: EmergencyForm): string {
  return JSON.stringify({
    countries: form.countries.map((row) => [countryCode(row.code), emergencyNumbersOf(row.numbers)]),
    fallback: emergencyNumbersOf(form.fallback),
  });
}

/** Problems at `countries/<row>/code`, `countries/<row>/numbers[/<n>/number]` and `fallback[/<n>/number]`. */
export function emergencyCheck(form: EmergencyForm): {
  value: AppConfig['safety.emergency'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const checkRows = (rows: readonly EmergencyNumberRow[], at: string) => {
    if (rows.length === 0 || rows.length > EMERGENCY_NUMBERS_MAX) problems[at] = { key: 'appConfig.emergency.error.count', values: { max: EMERGENCY_NUMBERS_MAX } };
    rows.forEach((row, n) => {
      if (!EMERGENCY_NUMBER_PATTERN.test(emergencyNumberOf(row.number))) problems[`${at}/${String(n)}/number`] = { key: 'appConfig.emergency.error.number' };
    });
  };
  const seen = new Set<string>();
  form.countries.forEach((row, i) => {
    const code = countryCode(row.code);
    if (!EMERGENCY_COUNTRY_PATTERN.test(code)) problems[`countries/${String(i)}/code`] = { key: 'appConfig.countries.error.code' };
    else if (seen.has(code)) problems[`countries/${String(i)}/code`] = { key: 'appConfig.countries.error.twice' };
    seen.add(code);
    checkRows(row.numbers, `countries/${String(i)}/numbers`);
  });
  checkRows(form.fallback, 'fallback');
  if (Object.keys(problems).length > 0) return { value: null, problems };
  return {
    value: {
      numbers: Object.fromEntries(form.countries.map((row) => [countryCode(row.code), emergencyNumbersOf(row.numbers)])),
      fallback: emergencyNumbersOf(form.fallback),
    },
    problems,
  };
}

/** A refusal's paths under `numbers/<code>` as the form's rows (`countries/<row>/…`); the others as they are. */
export function emergencyServerProblems(problems: Problems, form: EmergencyForm): Problems {
  const out: Record<string, Problem> = {};
  for (const [path, problem] of Object.entries(problems)) {
    const at = /^numbers\/([^/]+)(\/.*)?$/.exec(path);
    const row = at ? form.countries.findIndex((country) => countryCode(country.code) === at[1]) : -1;
    out[at && row >= 0 ? `countries/${String(row)}/numbers${at[2] ?? ''}` : path] = problem;
  }
  return out;
}

// ─── Limits ───────────────────────────────────────────────────────────────

export type LimitName = keyof typeof ADMIN_CONFIG_BOUNDS.limits;
export const limitNames = Object.keys(ADMIN_CONFIG_BOUNDS.limits) as LimitName[];
export type LimitsForm = Record<LimitName, string>;

export function limitsFormOf(value: AppConfig['limits.rates'], plain: (n: number) => string): LimitsForm {
  return Object.fromEntries(limitNames.map((name) => [name, plain(value[name])])) as LimitsForm;
}

export function limitsCheck(form: LimitsForm): {
  value: AppConfig['limits.rates'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const out: Partial<Record<LimitName, number>> = {};
  for (const name of limitNames) {
    const { min, max } = ADMIN_CONFIG_BOUNDS.limits[name];
    const n = inRange(problems, name, form[name], min, max);
    if (n !== null) out[name] = n;
  }
  return Object.keys(problems).length > 0 ? { value: null, problems } : { value: out as AppConfig['limits.rates'], problems };
}

// ─── Hidden from people they know ─────────────────────────────────────────

export const hideLimitNames = ['per_day', 'max'] as const;
export type HideLimitName = (typeof hideLimitNames)[number];

/** `safety.hide` as typed: the switch, the new numbers a day and the numbers in all. */
export interface HideForm extends Record<HideLimitName, string> {
  enabled: boolean;
}

export function hideFormOf(value: AppConfig['safety.hide'], plain: (n: number) => string): HideForm {
  return { enabled: value.enabled, per_day: plain(value.per_day), max: plain(value.max) };
}

export function hideCheck(form: HideForm): { value: AppConfig['safety.hide'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { hiddenContacts } = ADMIN_CONFIG_BOUNDS;
  const perDay = inRange(problems, 'per_day', form.per_day, hiddenContacts.per_day.min, hiddenContacts.per_day.max);
  const max = inRange(problems, 'max', form.max, hiddenContacts.max.min, hiddenContacts.max.max);
  return perDay === null || max === null ? { value: null, problems } : { value: { enabled: form.enabled, per_day: perDay, max }, problems };
}

// ─── GIFs ─────────────────────────────────────────────────────────────────

export interface GifForm {
  enabled: boolean;
  dailySearchCap: string;
}

export function gifFormOf(value: AppConfig['chat.gif'], plain: (n: number) => string): GifForm {
  return { enabled: value.enabled, dailySearchCap: plain(value.dailySearchCap) };
}

export function gifCheck(form: GifForm): {
  value: AppConfig['chat.gif'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.gifDailySearchCap;
  const cap = inRange(problems, 'dailySearchCap', form.dailySearchCap, min, max);
  return cap === null ? { value: null, problems } : { value: { enabled: form.enabled, dailySearchCap: cap }, problems };
}

// ─── View-once photos ─────────────────────────────────────────────────────

/** The days a view-once photo waits to be opened (`chat.view_once_days`), as typed. */
export interface ViewOnceForm {
  days: string;
}

/** The field's name in the card's problems; the API's pointer is the value itself. */
export const VIEW_ONCE_DAYS_FIELD = 'days';

export function viewOnceFormOf(value: AppConfig['chat.view_once_days'], plain: (n: number) => string): ViewOnceForm {
  return { days: plain(value) };
}

export function viewOnceCheck(form: ViewOnceForm): { value: AppConfig['chat.view_once_days'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.viewOnceDays;
  const days = inRange(problems, VIEW_ONCE_DAYS_FIELD, form.days, min, max);
  return { value: days, problems };
}

// ─── Quick passes ─────────────────────────────────────────────────────────

/** `deck.quick_pass_ms` as typed. */
export interface QuickPassForm {
  ms: string;
}

/** The field's name in the card's problems; the API's pointer is the value itself. */
export const QUICK_PASS_MS_FIELD = 'ms';

export function quickPassFormOf(value: AppConfig['deck.quick_pass_ms'], plain: (n: number) => string): QuickPassForm {
  return { ms: plain(value) };
}

export function quickPassCheck(form: QuickPassForm): { value: AppConfig['deck.quick_pass_ms'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.quickPassMs;
  const ms = inRange(problems, QUICK_PASS_MS_FIELD, form.ms, min, max);
  return { value: ms, problems };
}

// ─── Quiet-turn reminders ─────────────────────────────────────────────────

/** `chat.nudge` as typed: the switch and the hours a quiet turn waits. */
export interface NudgeForm {
  enabled: boolean;
  afterHours: string;
}

/** The hours' field name in the card's problems (and the API's pointer under `/value`). */
export const NUDGE_HOURS_FIELD = 'afterHours';

export function nudgeFormOf(value: AppConfig['chat.nudge'], plain: (n: number) => string): NudgeForm {
  return { enabled: value.enabled, afterHours: plain(value.afterHours) };
}

export function nudgeCheck(form: NudgeForm): { value: AppConfig['chat.nudge'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.nudgeAfterHours;
  const hours = inRange(problems, NUDGE_HOURS_FIELD, form.afterHours, min, max);
  return hours === null ? { value: null, problems } : { value: { enabled: form.enabled, afterHours: hours }, problems };
}

// ─── Profile video ────────────────────────────────────────────────────────

/** `profile.video` as typed: the switch and the longest length in seconds. */
export interface ProfileVideoForm {
  enabled: boolean;
  maxSeconds: string;
}

/** The length's field name in the card's problems (and the API's pointer under `/value`). */
export const PROFILE_VIDEO_SECONDS_FIELD = 'maxSeconds';

export function profileVideoFormOf(value: AppConfig['profile.video'], plain: (n: number) => string): ProfileVideoForm {
  return { enabled: value.enabled, maxSeconds: plain(value.maxSeconds) };
}

export function profileVideoCheck(form: ProfileVideoForm): { value: AppConfig['profile.video'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.profileVideoMaxSeconds;
  const seconds = inRange(problems, PROFILE_VIDEO_SECONDS_FIELD, form.maxSeconds, min, max);
  return seconds === null ? { value: null, problems } : { value: { enabled: form.enabled, maxSeconds: seconds }, problems };
}

// ─── Face check ───────────────────────────────────────────────────────────

/** `profile.face_check` as typed: the switch, the days a clip nobody looked at is kept, and the super like of a yes. */
export interface FaceCheckForm {
  enabled: boolean;
  keepDays: string;
  superLike: boolean;
}

/** The days' field name in the card's problems (and the API's pointer under `/value`). */
export const FACE_CHECK_DAYS_FIELD = 'keep_days';

export function faceCheckFormOf(value: AppConfig['profile.face_check'], plain: (n: number) => string): FaceCheckForm {
  return { enabled: value.enabled, keepDays: plain(value.keep_days), superLike: value.super_like };
}

export function faceCheckCheck(form: FaceCheckForm): { value: AppConfig['profile.face_check'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.faceCheckKeepDays;
  const days = inRange(problems, FACE_CHECK_DAYS_FIELD, form.keepDays, min, max);
  return days === null ? { value: null, problems } : { value: { enabled: form.enabled, keep_days: days, super_like: form.superLike }, problems };
}

// ─── Automatic spam detectors ─────────────────────────────────────────────

/**
 * `spam` as typed: the like burst's swipes and share (in percent), the copied-message conversations, the early
 * links' conversations and hours, the shared device's accounts and days, the shadowban switch and the "are you
 * sure?" switch of risky messages.
 */
export interface SpamForm {
  minSwipes: string;
  ratioPercent: string;
  conversations: string;
  earlyConversations: string;
  earlyHours: string;
  sharedAccounts: string;
  sharedDays: string;
  autoShadowban: boolean;
  confirmPatterns: boolean;
}

/**
 * `spam` as stored: a value saved before the early-links and shared-device thresholds or the confirm switch existed
 * has none of them (their defaults apply).
 */
export type StoredSpam = Omit<AppConfig['spam'], 'earlyLinks' | 'sharedDevice' | 'confirmPatterns'> &
  Partial<Pick<AppConfig['spam'], 'earlyLinks' | 'sharedDevice' | 'confirmPatterns'>>;

/** The fields' names in the card's problems (the API's pointers under `/value`). */
export const SPAM_FIELDS = {
  minSwipes: 'likeBurst/minSwipes',
  ratio: 'likeBurst/ratio',
  conversations: 'copied/conversations',
  earlyConversations: 'earlyLinks/conversations',
  earlyHours: 'earlyLinks/hours',
  sharedAccounts: 'sharedDevice/accounts',
  sharedDays: 'sharedDevice/days',
} as const;

/** The like burst's share as the card shows it: a whole percent. */
export const SPAM_RATIO_PERCENT = {
  min: Math.round(ADMIN_CONFIG_BOUNDS.spam.likeBurstRatio.min * 100),
  max: Math.round(ADMIN_CONFIG_BOUNDS.spam.likeBurstRatio.max * 100),
} as const;

/** The bounds of a field the API refused, by its path under `/value` (the share's in percent, as shown). */
export function spamBounds(path: string): { min: number; max: number } | null {
  const bounds = ADMIN_CONFIG_BOUNDS.spam;
  if (path === SPAM_FIELDS.minSwipes) return bounds.likeBurstMinSwipes;
  if (path === SPAM_FIELDS.ratio) return SPAM_RATIO_PERCENT;
  if (path === SPAM_FIELDS.conversations) return bounds.copiedConversations;
  if (path === SPAM_FIELDS.earlyConversations) return bounds.earlyLinksConversations;
  if (path === SPAM_FIELDS.earlyHours) return bounds.earlyLinksHours;
  if (path === SPAM_FIELDS.sharedAccounts) return bounds.sharedDeviceAccounts;
  if (path === SPAM_FIELDS.sharedDays) return bounds.sharedDeviceDays;
  return null;
}

export function spamFormOf(value: StoredSpam, plain: (n: number) => string): SpamForm {
  const earlyLinks = value.earlyLinks ?? SPAM_DEFAULT.earlyLinks;
  const sharedDevice = value.sharedDevice ?? SPAM_DEFAULT.sharedDevice;
  return {
    minSwipes: plain(value.likeBurst.minSwipes),
    ratioPercent: plain(Math.round(value.likeBurst.ratio * 100)),
    conversations: plain(value.copied.conversations),
    earlyConversations: plain(earlyLinks.conversations),
    earlyHours: plain(earlyLinks.hours),
    sharedAccounts: plain(sharedDevice.accounts),
    sharedDays: plain(sharedDevice.days),
    autoShadowban: value.autoShadowban,
    confirmPatterns: value.confirmPatterns ?? SPAM_DEFAULT.confirmPatterns,
  };
}

export const spamInDigitsOf = (form: SpamForm, locale: Locale): SpamForm => ({
  ...form,
  minSwipes: inDigitsOf(form.minSwipes, locale),
  ratioPercent: inDigitsOf(form.ratioPercent, locale),
  conversations: inDigitsOf(form.conversations, locale),
  earlyConversations: inDigitsOf(form.earlyConversations, locale),
  earlyHours: inDigitsOf(form.earlyHours, locale),
  sharedAccounts: inDigitsOf(form.sharedAccounts, locale),
  sharedDays: inDigitsOf(form.sharedDays, locale),
});

/** The value a save sends (every threshold, the defaults of a stored value without some written out); a share left at the stored one's percent keeps the stored share as it is. */
export function spamCheck(form: SpamForm, stored: StoredSpam): { value: AppConfig['spam'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const bounds = ADMIN_CONFIG_BOUNDS.spam;
  const minSwipes = inRange(problems, SPAM_FIELDS.minSwipes, form.minSwipes, bounds.likeBurstMinSwipes.min, bounds.likeBurstMinSwipes.max);
  const percent = inRange(problems, SPAM_FIELDS.ratio, form.ratioPercent, SPAM_RATIO_PERCENT.min, SPAM_RATIO_PERCENT.max);
  const conversations = inRange(problems, SPAM_FIELDS.conversations, form.conversations, bounds.copiedConversations.min, bounds.copiedConversations.max);
  const earlyConversations = inRange(problems, SPAM_FIELDS.earlyConversations, form.earlyConversations, bounds.earlyLinksConversations.min, bounds.earlyLinksConversations.max);
  const earlyHours = inRange(problems, SPAM_FIELDS.earlyHours, form.earlyHours, bounds.earlyLinksHours.min, bounds.earlyLinksHours.max);
  const sharedAccounts = inRange(problems, SPAM_FIELDS.sharedAccounts, form.sharedAccounts, bounds.sharedDeviceAccounts.min, bounds.sharedDeviceAccounts.max);
  const sharedDays = inRange(problems, SPAM_FIELDS.sharedDays, form.sharedDays, bounds.sharedDeviceDays.min, bounds.sharedDeviceDays.max);
  if (
    minSwipes === null ||
    percent === null ||
    conversations === null ||
    earlyConversations === null ||
    earlyHours === null ||
    sharedAccounts === null ||
    sharedDays === null
  ) {
    return { value: null, problems };
  }
  const ratio = percent === Math.round(stored.likeBurst.ratio * 100) ? stored.likeBurst.ratio : percent / 100;
  return {
    value: {
      likeBurst: { minSwipes, ratio },
      copied: { conversations },
      earlyLinks: { conversations: earlyConversations, hours: earlyHours },
      sharedDevice: { accounts: sharedAccounts, days: sharedDays },
      autoShadowban: form.autoShadowban,
      confirmPatterns: form.confirmPatterns,
    },
    problems,
  };
}

// ─── Retention ────────────────────────────────────────────────────────────

export type RetentionKey = keyof typeof ADMIN_CONFIG_BOUNDS.retention;
export const retentionKeys: readonly RetentionKey[] = [
  'retention.deleted_account_days',
  'retention.unmatched_messages_days',
  'retention.message_requests_days',
  'retention.unsent_body_hours',
  'retention.report_evidence_days',
  'retention.support_closed_days',
];
export const retentionUnit = (key: RetentionKey): 'hours' | 'days' => (key === 'retention.unsent_body_hours' ? 'hours' : 'days');

export function retentionCheck(key: RetentionKey, text: string): { value: number | null; problem: Problem | null } {
  const { min, max } = ADMIN_CONFIG_BOUNDS.retention[key];
  const n = typedNumber(text);
  if (n === null || n < min || n > max) return { value: null, problem: range(min, max) };
  return { value: n, problem: null };
}

// ─── Legal ────────────────────────────────────────────────────────────────

export type LegalText = keyof AppConfig['legal.versions'];
export const legalTexts: readonly LegalText[] = ['terms', 'privacy', 'guidelines'];

export interface LegalForm {
  versions: Record<LegalText, string>;
  name: string;
  email: string;
}

export function legalFormOf(versions: AppConfig['legal.versions'], contact: AppConfig['safety.child_safety_contact'], plain: (n: number) => string): LegalForm {
  return {
    versions: {
      terms: plain(versions.terms),
      privacy: plain(versions.privacy),
      guidelines: plain(versions.guidelines),
    },
    name: contact.name ?? '',
    email: contact.email ?? '',
  };
}

/** The version fields in `locale`'s digits; the contact as typed. */
export function legalInDigitsOf(form: LegalForm, locale: Locale): LegalForm {
  return { ...form, versions: fieldsInDigitsOf(form.versions, locale) };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function legalCheck(
  form: LegalForm,
  before: AppConfig['legal.versions'],
): {
  versions: AppConfig['legal.versions'] | null;
  contact: AppConfig['safety.child_safety_contact'] | null;
  problems: Problems;
} {
  const problems: Record<string, Problem> = {};
  const versions: Partial<Record<LegalText, number>> = {};
  for (const text of legalTexts) {
    const n = inRange(problems, `versions/${text}`, form.versions[text], 1, ADMIN_CONFIG_BOUNDS.legalVersionMax);
    if (n === null) continue;
    if (n < before[text]) problems[`versions/${text}`] = { key: 'appConfig.error.lowered' };
    else versions[text] = n;
  }
  const name = form.name.trim();
  const email = form.email.trim();
  if ([...name].length > ADMIN_CONFIG_BOUNDS.contactNameMax)
    problems['contact/name'] = {
      key: 'appConfig.error.tooLong',
      values: { max: ADMIN_CONFIG_BOUNDS.contactNameMax },
    };
  if (email && !EMAIL.test(email)) problems['contact/email'] = { key: 'appConfig.error.email' };
  if (Object.keys(problems).length > 0) return { versions: null, contact: null, problems };
  return {
    versions: versions as AppConfig['legal.versions'],
    contact: { name: name || null, email: email || null },
    problems,
  };
}

/** The texts a save asks everyone to accept again. */
export function raisedTexts(before: AppConfig['legal.versions'], after: AppConfig['legal.versions']): LegalText[] {
  return legalTexts.filter((text) => after[text] > before[text]);
}

// ─── News without Google, crash reports ───────────────────────────────────

/** `news.settings` as typed: the switch, the minutes between two askings, and whether a phone may keep a quiet connection. */
export interface NewsForm {
  enabled: boolean;
  checkMinutes: string;
  live: boolean;
}

/** The minutes' field name in the card's problems (and the API's pointer under `/value`). */
export const NEWS_MINUTES_FIELD = 'check_minutes';

export function newsFormOf(value: AppConfig['news.settings'], plain: (n: number) => string): NewsForm {
  return { enabled: value.enabled, checkMinutes: plain(value.check_minutes), live: value.live };
}

export function newsCheck(form: NewsForm): { value: AppConfig['news.settings'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const { min, max } = ADMIN_CONFIG_BOUNDS.news.checkMinutes;
  const minutes = inRange(problems, NEWS_MINUTES_FIELD, form.checkMinutes, min, max);
  return minutes === null ? { value: null, problems } : { value: { enabled: form.enabled, check_minutes: minutes, live: form.live }, problems };
}

/** `crash.reports` as typed: the switch, a phone's reports a day and the days a fault is kept. */
export interface CrashReportsForm {
  enabled: boolean;
  perDay: string;
  keepDays: string;
}

/** The numbers' field names in the card's problems (and the API's pointers under `/value`). */
export const CRASH_PER_DAY_FIELD = 'per_day';
export const CRASH_KEEP_DAYS_FIELD = 'keep_days';

export function crashReportsFormOf(value: AppConfig['crash.reports'], plain: (n: number) => string): CrashReportsForm {
  return { enabled: value.enabled, perDay: plain(value.per_day), keepDays: plain(value.keep_days) };
}

export function crashReportsCheck(form: CrashReportsForm): { value: AppConfig['crash.reports'] | null; problems: Problems } {
  const problems: Record<string, Problem> = {};
  const bounds = ADMIN_CONFIG_BOUNDS.crashReports;
  const perDay = inRange(problems, CRASH_PER_DAY_FIELD, form.perDay, bounds.perDay.min, bounds.perDay.max);
  const keepDays = inRange(problems, CRASH_KEEP_DAYS_FIELD, form.keepDays, bounds.keepDays.min, bounds.keepDays.max);
  return perDay === null || keepDays === null ? { value: null, problems } : { value: { enabled: form.enabled, per_day: perDay, keep_days: keepDays }, problems };
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/**
 * A refusal's field issues as the card's problems: `/value/<path>` of the
 * key saved, at `prefix` + `<path>` (e.g. `versions/terms`); a bound refused
 * says its range when the card knows it. Problems are data (a key and its
 * numbers), worded when drawn, so they follow a change of the panel's
 * language.
 */
export function serverProblems(issues: readonly FieldIssue[], prefix = '', bounds?: (path: string) => { min: number; max: number } | null): Record<string, Problem> {
  const out: Record<string, Problem> = {};
  for (const issue of issues) {
    const path = issue.pointer.replace(/^\/value\/?/, '');
    const field = `${prefix}${path}`;
    const known = issue.code === 'out_of_range' ? bounds?.(path) : null;
    out[field] = known ? range(known.min, known.max) : (fieldMessage(issue.code, issue.pointer) ?? { key: 'appConfig.error.invalid' });
  }
  return out;
}
