import { locales, onlyCountryOf, storeIds, type Locale, type StoreId } from '@app/shared';
import { brand } from './brand';

/**
 * The market this build is made for: the languages its people read the app
 * in, Persian first, and the stores the app is in (both where the brand
 * names none, as the website reads it), and the countries it is for (all of
 * them where it names none). A form asks for a text once per language, and
 * speaks of stores and countries only where there are several; what is
 * stored in another language, for another store or of another country stays
 * as it is.
 */
const order: readonly Locale[] = ['fa', ...locales.filter((code) => code !== 'fa')];
const written = order.filter((code) => brand.locales.includes(code));
export const textLanguages: readonly Locale[] = written.length > 0 ? written : [brand.defaultLocale];

const named = storeIds.filter((id) => brand.stores[id] !== undefined);
export const stores: readonly StoreId[] = named.length > 0 ? named : storeIds;

/** The one language of the texts, or null where there are several. */
export const onlyLanguage: Locale | null = textLanguages.length === 1 ? textLanguages[0]! : null;
/** The one store, or null where there are several. */
export const onlyStore: StoreId | null = stores.length === 1 ? stores[0]! : null;

/** The one country the app is for, or null: with one a country is never named, and a place is a province or a city of it. */
export const onlyCountry: string | null = onlyCountryOf(brand);
/** How that country's numbers begin, where the panel knows it: every number that signs in is one of them. */
export const homePrefix: string | null = onlyCountry === 'IR' ? '+98' : null;
/** Whether the app is for Iran, alone or among others: its provinces and cities are what a place is chosen from. */
export const inIran: boolean = brand.countries === undefined || brand.countries.includes('IR');
