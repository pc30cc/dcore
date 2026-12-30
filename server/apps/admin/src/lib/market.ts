import { locales, storeIds, type Locale, type StoreId } from '@app/shared';
import { brand } from './brand';

/**
 * The market this build is made for: the languages its people read the app
 * in, Persian first, and the stores the app is in (both where the brand
 * names none, as the website reads it). A form asks for a text once per
 * language and speaks of stores only where there are several; what is stored
 * in another language, or for another store, stays as it is.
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
