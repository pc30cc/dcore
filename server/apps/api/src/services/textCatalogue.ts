import {
  appStores,
  appTextGroups,
  countedName,
  intention,
  isLockedResource,
  locales,
  parseTextKey,
  reportReason,
  supportCategory,
  TEXT_MAX,
  type AppStore,
  type AppTextGroup,
  type Locale,
  type TextCount,
} from '@app/shared';
import { appTextDefault, appTextReach, appTexts, appTextSharedDefault, pushTemplates, pushTextMax, type AppTextEntry, type PushTextKey } from '@app/shared/server';
import {
  deletionReasonLabels,
  faceRejectLabels,
  intentionLabels,
  moderationReasonLabels,
  pausedLabels,
  photoRejectLabels,
  reportReasonLabels,
  supportCategoryLabels,
  textRejectLabels,
  videoRejectLabels,
} from './labels.js';

/**
 * Every text the panel may override, with its defaults: the app's string
 * resources (`appTexts`, generated from the app's sources: `app.<name>`,
 * and `app.<store>.<name>` for one build) and the server's own texts (push
 * templates, the catalogue lists of `GET /v1/config`, the reasons a person
 * reads). Built once per process from code; nothing here reads a database.
 */

type Texts = Readonly<Record<Locale, string>>;

export interface TextEntry {
  /** The key of an override every build (or every person) gets. */
  key: string;
  /** The app's resource name (app texts). */
  name: string | null;
  group: AppTextGroup;
  source: 'app' | 'server';
  /** The only build that has the text. */
  flavor: AppStore | null;
  /** `android`: format specifiers; `template`: `{name}` placeholders. */
  kind: 'android' | 'template';
  max: number;
  /** The default of an override of every build, per language. */
  defaults: Texts;
  /** A build's own default where it differs (a flavor's value). */
  storeDefaults: Partial<Record<AppStore, Texts>>;
  /** The builds that show the text (server texts reach every person, in both). */
  reaches: AppStore[];
  /** Never overridden. */
  locked: boolean;
  /** A sentence with a number: which number it is worded for; null: a text without one. */
  count: TextCount | null;
  /**
   * The languages that never read this text: the words for one (`count`)
   * where the language has the same words for every number, so its sentence
   * stands for one too. Not listed there, and nothing to override.
   */
  unread: readonly Locale[];
}

/** An override key resolved against the catalogue. */
export interface ResolvedText {
  entry: TextEntry;
  /** The build a store variant (`app.<store>.<name>`) is for; null for the shared key. */
  store: AppStore | null;
  /** The builds this key's override reaches. */
  reaches: AppStore[];
  /** The default this override replaces, in English (format checks) and in `locale`. */
  defaultOf(locale: Locale): string;
}

const BOTH: AppStore[] = [...appStores];

function textsOf(fn: (locale: Locale) => string): Texts {
  return Object.fromEntries(locales.map((locale) => [locale, fn(locale)])) as Record<Locale, string>;
}

function appEntry(name: string, entry: AppTextEntry): TextEntry {
  const reaches = appTextReach(entry);
  const storeDefaults: Partial<Record<AppStore, Texts>> = {};
  // A build's own value, where it is not the shared default already (one without a main value shares the first build's).
  const shared = entry.main ?? entry.play ?? entry.bazaar;
  for (const store of appStores) {
    const own = entry[store];
    if (own && own !== shared) storeDefaults[store] = own;
  }
  const sentence = entry.count === 'one' ? appTexts[countedName(name)] : undefined;
  return {
    key: `app.${name}`,
    name,
    group: entry.g,
    source: 'app',
    flavor: reaches.length === 1 ? reaches[0]! : null,
    kind: 'android',
    max: TEXT_MAX.app,
    defaults: textsOf((locale) => appTextSharedDefault(entry, locale)),
    storeDefaults,
    reaches,
    locked: isLockedResource(name),
    count: entry.count ?? null,
    unread: sentence ? locales.filter((locale) => appTextSharedDefault(entry, locale) === appTextSharedDefault(sentence, locale)) : [],
  };
}

function serverEntry(key: string, group: AppTextGroup, defaults: Texts, max: number): TextEntry {
  return { key, name: null, group, source: 'server', flavor: null, kind: 'template', max, defaults, storeDefaults: {}, reaches: BOTH, locked: false, count: null, unread: [] };
}

function labelled(prefix: string, group: AppTextGroup, labels: Readonly<Record<string | number, Texts>>, keys: readonly (string | number)[]): TextEntry[] {
  return keys.flatMap((key) => {
    const texts = labels[key];
    return texts ? [serverEntry(`${prefix}.${key}`, group, texts, TEXT_MAX.label)] : [];
  });
}

function buildEntries(): TextEntry[] {
  const out: TextEntry[] = Object.entries(appTexts).map(([name, entry]) => appEntry(name, entry));
  for (const [key, texts] of Object.entries(pushTemplates)) out.push(serverEntry(key, 'push', texts, pushTextMax(key as PushTextKey)));
  out.push(...labelled('catalog.intention', 'lists', intentionLabels, intention.names));
  out.push(...labelled('catalog.report', 'lists', reportReasonLabels, reportReason.names));
  out.push(...labelled('catalog.deletion', 'lists', deletionReasonLabels, Object.keys(deletionReasonLabels)));
  out.push(...labelled('catalog.support', 'lists', supportCategoryLabels, supportCategory.names));
  out.push(...labelled('photo.reject', 'reasons', photoRejectLabels, Object.keys(photoRejectLabels)));
  out.push(...labelled('video.reject', 'reasons', videoRejectLabels, Object.keys(videoRejectLabels)));
  out.push(...labelled('face.reject', 'reasons', faceRejectLabels, Object.keys(faceRejectLabels)));
  out.push(...labelled('text.reject', 'reasons', textRejectLabels, Object.keys(textRejectLabels)));
  out.push(...labelled('moderation.reason', 'reasons', moderationReasonLabels, Object.keys(moderationReasonLabels)));
  out.push(...labelled('paused', 'general', pausedLabels, Object.keys(pausedLabels)));
  const order = new Map(appTextGroups.map((group, index) => [group, index]));
  return out.sort((a, b) => order.get(a.group)! - order.get(b.group)! || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export class TextCatalogue {
  readonly entries: readonly TextEntry[];
  private readonly byKey: ReadonlyMap<string, TextEntry>;

  constructor(entries: readonly TextEntry[] = buildEntries()) {
    this.entries = entries;
    this.byKey = new Map(entries.map((entry) => [entry.key, entry]));
  }

  get(key: string): TextEntry | undefined {
    return this.byKey.get(key);
  }

  /** The entry an override key belongs to (a store variant resolves to its resource); null for a key the catalogue lacks. */
  resolve(key: string): ResolvedText | null {
    const parsed = parseTextKey(key);
    if (!parsed) return null;
    if (parsed.kind === 'server') {
      const entry = this.byKey.get(key);
      return entry ? { entry, store: null, reaches: entry.reaches, defaultOf: (locale) => entry.defaults[locale] } : null;
    }
    const entry = this.byKey.get(`app.${parsed.name}`);
    if (!entry) return null;
    if (parsed.store === null) return { entry, store: null, reaches: entry.reaches, defaultOf: (locale) => entry.defaults[locale] };
    const store = parsed.store;
    if (!entry.reaches.includes(store)) return null;
    const source = appTexts[parsed.name]!;
    return { entry, store, reaches: [store], defaultOf: (locale) => appTextDefault(source, store, locale) ?? entry.defaults[locale] };
  }
}

/** The process's catalogue (built from code on first use). */
let shared: TextCatalogue | null = null;
export function textCatalogue(): TextCatalogue {
  shared ??= new TextCatalogue();
  return shared;
}
