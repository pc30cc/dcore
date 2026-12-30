import { onlyCountryOf, type Locale } from '@app/shared';
import { deletion, type DeletionStrings } from '../content/deletion';
import { brandConfig } from './brand';

/**
 * The deletion pages' texts for this brand. Where the app is for Iran alone
 * a number is asked for as people write it there (the API takes it so), and
 * no country code is spoken of.
 */
export function deletionStrings(locale: Locale, only: string | null = onlyCountryOf(brandConfig)): DeletionStrings {
  const strings = deletion[locale];
  if (only !== 'IR') return strings;
  return { ...strings, phoneHint: strings.phoneHintIran, errors: { ...strings.errors, phone_invalid: strings.phoneInvalidIran } };
}
