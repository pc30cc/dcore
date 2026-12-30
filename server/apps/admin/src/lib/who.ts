import type { AdminLabels, AdminPerson, Locale } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { localized } from './format';

/**
 * Who somebody is, in a few words: enough to tell two people of one name
 * apart. By itself, because the search over the panel says it too and is in
 * the first load.
 */

/** What is said of a person under their name: how old, woman or man. */
export function personFacts(person: Pick<AdminPerson, 'age' | 'gender'>, t: Translate): string[] {
  return [...(person.age ? [t('user.age', { age: person.age })] : []), ...(person.gender ? [t(`gender.${person.gender}` as MessageKey)] : [])];
}

/** A city by its name in the panel's language; null when none is known. */
export function cityName(city: AdminLabels | null | undefined, locale: Locale): string | null {
  return city ? localized(city, locale, '') || null : null;
}
