import type { AppStore } from '../../codes.js';
import type { Locale } from '../../locale.js';
import type { AppTextGroup, TextCount } from '../../texts.js';

/** One language's texts of a string resource. */
export type ResourceTexts = Readonly<Record<Locale, string>>;

/**
 * A string resource of the app, as the generator read it: its panel group
 * and its defaults in the main source set and in each store's flavor (a
 * flavor part only where that build has its own value; a resource of one
 * flavor only has no main part).
 */
export interface AppTextEntry {
  g: AppTextGroup;
  /**
   * A sentence with a number (a `<plurals>` of the app): `other` its words
   * for any number, `one` (named `<name>__one`) its words for one, there
   * only where a language words them another way.
   */
  count?: TextCount;
  main?: ResourceTexts;
  play?: ResourceTexts;
  bazaar?: ResourceTexts;
}

/** The builds that show the resource. */
export function appTextReach(entry: AppTextEntry): AppStore[] {
  const out: AppStore[] = [];
  if (entry.main || entry.play) out.push('play');
  if (entry.main || entry.bazaar) out.push('bazaar');
  return out;
}

/** The resource's default in a store's build (its flavor's own value, else the main one); null when that build lacks it. */
export function appTextDefault(entry: AppTextEntry, store: AppStore, locale: Locale): string | null {
  return (entry[store] ?? entry.main)?.[locale] ?? null;
}

/** The default an override of every build replaces: the main one, else the one build's that has it. */
export function appTextSharedDefault(entry: AppTextEntry, locale: Locale): string {
  return (entry.main ?? entry.play ?? entry.bazaar)![locale];
}
