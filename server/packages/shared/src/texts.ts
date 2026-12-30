import { appStores, type AppStore } from './codes.js';
import { placeholders } from './locale.js';

/**
 * The texts the admin panel may override (`i18n_strings`, brand 0), the
 * rules an override must keep, and the names of the keys. Shared by the API
 * (which refuses a bad override), the panel (inline errors) and the app's
 * contract (`GET /v1/config` `strings`).
 *
 * Keys:
 * - `app.<name>`: the app's string resource `<name>`, in every build that has it.
 *   A sentence with a number has its words for any number there, and those for
 *   one under `app.<name>__one` where the language words them another way.
 * - `app.<store>.<name>`: the same resource in that store's build only; it wins over `app.<name>` there.
 * - `push.*`, `catalog.*`, `photo.reject.*`, `video.reject.*`, `face.reject.*`, `text.reject.*`, `moderation.reason.*`, `paused.*`: the server's own texts.
 */

/** The groups the panel files texts under (app strings by their resource file, server texts by kind). */
export const appTextGroups = [
  'general',
  'auth',
  'onboarding',
  'deck',
  'chat',
  'calls',
  'account',
  'paywall',
  'ui',
  'notifications',
  'store',
  'support',
  'poem',
  'verify',
  'hide',
  'hints',
  'invite',
  'places',
  'social',
  'push',
  'lists',
  'reasons',
] as const;
export type AppTextGroup = (typeof appTextGroups)[number];

/** How long an override may be, by what it is. */
export const TEXT_MAX = { app: 1_000, pushTitle: 120, pushBody: 300, label: 200 } as const;

/** Any override key the panel addresses (`app.deck_empty_title`, `app.play.store_name`, `push.match.title`). */
export const TEXT_KEY_PATTERN = /^[a-z][a-zA-Z0-9_.]{1,127}$/;
/** An Android string resource name. */
export const RESOURCE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,99}$/;

export function appTextKey(name: string, store?: AppStore): string {
  return store ? `app.${store}.${name}` : `app.${name}`;
}

export type ParsedTextKey = { kind: 'app'; name: string; store: AppStore | null } | { kind: 'server'; key: string };

/** What a key names; null for a key that is neither an app key nor one of the server's namespaces. */
export function parseTextKey(key: string): ParsedTextKey | null {
  if (!TEXT_KEY_PATTERN.test(key)) return null;
  const parts = key.split('.');
  if (parts[0] === 'app') {
    if (parts.length === 2 && RESOURCE_NAME_PATTERN.test(parts[1]!)) return { kind: 'app', name: parts[1]!, store: null };
    if (parts.length === 3 && (appStores as readonly string[]).includes(parts[1]!) && RESOURCE_NAME_PATTERN.test(parts[2]!)) {
      return { kind: 'app', name: parts[2]!, store: parts[1] as AppStore };
    }
    return null;
  }
  return serverTextPrefixes.some((prefix) => key.startsWith(prefix)) ? { kind: 'server', key } : null;
}

/** The namespaces of the server's own texts. */
export const serverTextPrefixes = ['push.', 'catalog.', 'photo.reject.', 'video.reject.', 'face.reject.', 'text.reject.', 'moderation.reason.', 'paused.'] as const;

/**
 * Texts the panel never overrides: what people accept or rely on when they
 * consent, confirm their age, delete or restore their account or pay (the
 * privacy notice, the legal links, the birthday confirmation, the deletion
 * and restore screens, the subscription terms, renewal lines and the price
 * on a buy button, the guidelines a person agrees to). They are shown
 * locked, a write is refused (422 `text_locked`) and an override found in
 * the database is never served. Matched on the resource name. The Offers
 * switch and its line are the marketing consent's words: locked too.
 */
export const lockedTextKeys = {
  prefixes: ['privacy_', 'auth_legal_', 'legal_', 'delete_', 'restore_', 'paywall_renew_', 'onboarding_rule', 'onboarding_birthday_confirm_'],
  names: [
    'paywall_terms',
    'paywall_privacy',
    'paywall_cta',
    'packs_terms',
    'packs_buy',
    'packs_buy_store_price',
    'restricted_billing',
    'settings_terms',
    'settings_privacy_policy',
    'settings_delete',
    'manage_subscription',
    // How long a subscription on sale lasts.
    'paywall_months',
    'paywall_weeks',
    // The marketing consent switch in the notification settings. Its supporting
    // line is a notification channel text, which the catalogue never offers.
    'settings_notifications_offers',
  ],
} as const;

/** Whether the panel may not override this key (any store variant of a locked resource included). */
export function isLockedText(key: string): boolean {
  const parsed = parseTextKey(key);
  return parsed?.kind === 'app' && isLockedResource(parsed.name);
}

export function isLockedResource(name: string): boolean {
  return (lockedTextKeys.names as readonly string[]).includes(countedName(name)) || lockedTextKeys.prefixes.some((prefix) => name.startsWith(prefix));
}

/** Which number a sentence with a number is worded for: any (`other`), or one where a language words that another way. */
export const textCounts = ['other', 'one'] as const;
export type TextCount = (typeof textCounts)[number];

/** What follows a sentence's name in the name of its words for one (`paywall_likes__one`). */
export const ONE_SUFFIX = '__one';

/** The sentence a text belongs to: itself, but for the words for one, which belong to the sentence. */
export function countedName(name: string): string {
  return name.endsWith(ONE_SUFFIX) ? name.slice(0, -ONE_SUFFIX.length) : name;
}

// ─── Store names in a text ────────────────────────────────────────────────

/**
 * Names and links of app stores, by store; `other` covers every market this
 * product is not sold in. A text a build shows may name that build's store
 * only, so a text that reaches both builds names none.
 */
const STORE_MENTIONS: Readonly<Record<AppStore | 'other', readonly RegExp[]>> = {
  play: [/google[\s‌-]*play/i, /play[\s‌-]*store/i, /play\.google\.com/i, /گوگل[\s‌]*پلی/u, /پلی[\s‌]*استور/u, /market:\/\//i],
  bazaar: [/caf[eé][\s‌-]*bazaar/i, /cafebazaar/i, /کافه[\s‌]*بازار/u, /bazaar:\/\//i],
  other: [
    /myket/i,
    /مایکت/u,
    /app[\s‌-]*store/i,
    /اپ[\s‌]*استور/u,
    /apps\.apple\.com/i,
    /itms-apps:\/\//i,
    /app[\s‌-]*gallery/i,
    /galaxy[\s‌-]*store/i,
    /aptoide/i,
    /f-?droid/i,
  ],
};

/**
 * Format and default-ignorable characters (zero-width spaces and joiners,
 * the soft hyphen, word joiners, bidi controls, the BOM, ZWNJ included): a
 * name split by one still reads as the name, so they are dropped before
 * names are looked for.
 */
// The class lists lone combining marks (U+034F, the Khmer vowels, the variation selectors) on purpose.
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\p{Cf}\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0]/gu;

/** The stores a text names (`other`: a market of neither build), read without invisible characters and in compatibility form. */
export function storesNamed(text: string): Set<AppStore | 'other'> {
  const seen = text.normalize('NFKC').replace(INVISIBLE, '');
  const found = new Set<AppStore | 'other'>();
  for (const [store, patterns] of Object.entries(STORE_MENTIONS) as [AppStore | 'other', readonly RegExp[]][]) {
    if (patterns.some((pattern) => pattern.test(seen))) found.add(store);
  }
  return found;
}

/**
 * Whether a text that reaches `reaches` (the builds that show it) names a
 * store it may not: any store when it reaches both, the other store or any
 * other market when it reaches one.
 */
export function namesForeignStore(text: string, reaches: readonly AppStore[]): boolean {
  for (const store of storesNamed(text)) {
    if (store === 'other') return true;
    if (reaches.length !== 1 || reaches[0] !== store) return true;
  }
  return false;
}

// ─── Format specifiers ───────────────────────────────────────────────────

export interface FormatSpec {
  /** 1-based argument position. */
  index: number;
  conversion: 's' | 'd';
}

/**
 * The Android format specifiers of a text (`%1$s`, `%2$d`, `%s`, `%d`;
 * `%%` is a literal), arguments numbered by position; null when a `%`
 * starts anything else, or when positional and ordinary specifiers are mixed.
 */
export function formatSpecs(text: string): FormatSpec[] | null {
  const out: FormatSpec[] = [];
  let ordinary = 0;
  let positional = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '%') continue;
    const rest = text.slice(i + 1);
    if (rest.startsWith('%')) {
      i += 1;
      continue;
    }
    const match = /^(?:([1-9][0-9]?)\$)?([sd])/.exec(rest);
    if (!match) return null;
    if (match[1] !== undefined) {
      positional += 1;
      out.push({ index: Number(match[1]), conversion: match[2] as 's' | 'd' });
    } else {
      ordinary += 1;
      out.push({ index: ordinary, conversion: match[2] as 's' | 'd' });
    }
    i += match[0].length;
  }
  if (positional > 0 && ordinary > 0) return null;
  return out;
}

/** Whether every specifier of `value` takes an argument `base` supplies, as the same conversion. */
export function specsFit(value: readonly FormatSpec[], base: readonly FormatSpec[]): boolean {
  const offered = new Map(base.map((spec) => [spec.index, spec.conversion]));
  return value.every((spec) => offered.get(spec.index) === spec.conversion);
}

/** Whether `value` says every number `base` says (a sentence with a number is its number: how many a pack holds, how many people like you). */
export function specsKept(value: readonly FormatSpec[], base: readonly FormatSpec[]): boolean {
  const said = new Set(value.map((spec) => spec.index));
  return base.every((spec) => said.has(spec.index));
}

export const textIssueCodes = ['empty', 'too_long', 'control_chars', 'same_as_default', 'format_invalid', 'number_missing', 'placeholder_unknown', 'store_named'] as const;
export type TextIssueCode = (typeof textIssueCodes)[number];

export interface OverrideCheck {
  /** The text the override replaces (English for app strings: every translation keeps its specifiers). */
  defaultText: string;
  /** The default in the override's own language (what "same as the default" compares with). */
  localeDefault?: string | undefined;
  value: string;
  /** `android`: a string resource (format specifiers); `template`: a server text with `{name}` placeholders. */
  kind: 'android' | 'template';
  max: number;
  /** The builds that show the text (store names are checked against them); omitted: not checked. */
  reaches?: readonly AppStore[] | undefined;
  /** A sentence with a number (`AppTextEntry.count`): it keeps every number of its default. */
  counted?: boolean | undefined;
}

/**
 * Characters an override may not hold: C0 and C1 controls (but the line
 * feed), the line and paragraph separators, zero-width spaces and word
 * joiners (U+200B, U+2060-2064), the bidi embeddings, overrides and
 * isolates (U+202A-202E, U+2066-2069) and the BOM. ZWNJ (U+200C) and the
 * LRM/RLM marks (U+200E, U+200F), which Persian text needs, are allowed.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

/** Whether an override may be stored (and used): the first rule it breaks, if any. */
export function checkOverride(input: OverrideCheck): { ok: true } | { ok: false; code: TextIssueCode } {
  const { value } = input;
  if (value.trim().length === 0) return { ok: false, code: 'empty' };
  if ([...value].length > input.max) return { ok: false, code: 'too_long' };
  if (CONTROL.test(value)) return { ok: false, code: 'control_chars' };
  if (value === (input.localeDefault ?? input.defaultText)) return { ok: false, code: 'same_as_default' };
  if (input.kind === 'android') {
    const own = formatSpecs(value);
    const base = formatSpecs(input.defaultText);
    if (own === null || base === null || !specsFit(own, base)) return { ok: false, code: 'format_invalid' };
    if (input.counted && !specsKept(own, base)) return { ok: false, code: 'number_missing' };
  } else {
    // A server text fills only the placeholders its default has.
    const allowed = new Set(placeholders(input.defaultText));
    if (placeholders(value).some((name) => !allowed.has(name))) return { ok: false, code: 'placeholder_unknown' };
  }
  if (input.reaches && namesForeignStore(value, input.reaches)) return { ok: false, code: 'store_named' };
  return { ok: true };
}

/**
 * Whether a stored override can be used in place of a resource (the app's
 * own check, and the server's when it serves one): its specifiers fit the
 * default's, no control characters, within the length; a sentence with a
 * number (`counted`) still says it.
 */
export function overrideFits(value: string, defaultText: string, max: number, counted = false): boolean {
  if (value.trim().length === 0 || [...value].length > max || CONTROL.test(value)) return false;
  const own = formatSpecs(value);
  const base = formatSpecs(defaultText);
  return own !== null && base !== null && specsFit(own, base) && (!counted || specsKept(own, base));
}

/** The same for a server template: only its default's `{name}` placeholders. */
export function templateFits(value: string, defaultText: string, max: number): boolean {
  if (value.trim().length === 0 || [...value].length > max || CONTROL.test(value)) return false;
  const allowed = new Set(placeholders(defaultText));
  return placeholders(value).every((name) => allowed.has(name));
}

/** What a text keeps of its default: its specifiers and placeholders, for the panel's chips. */
export function keptParts(text: string, kind: 'android' | 'template'): string[] {
  const parts = new Set<string>();
  if (kind === 'android') {
    for (const match of text.matchAll(/%(?:[1-9][0-9]?\$)?[sd]/g)) parts.add(match[0]);
  } else {
    for (const name of placeholders(text)) parts.add(`{${name}}`);
  }
  if (text.includes('{appName}')) parts.add('{appName}');
  return [...parts];
}
