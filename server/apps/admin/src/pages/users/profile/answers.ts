import type { AdminUserDetails, Locale } from '@app/shared';
import { formatNumber, listOf, localized, regionName } from '@/lib/format';
import { onlyCountry } from '@/lib/market';

export type Answer = AdminUserDetails['fields']['items'][number];

/** An option by its name in the panel's language (its number when the catalogue has no name for it). */
export function optionName(option: { id: number; label: Partial<Record<string, string>> }, locale: Locale): string {
  return localized(option.label, locale, formatNumber(option.id, locale));
}

/** What somebody chose or wrote in a field of their profile, in words. */
export function answerText(answer: Answer, locale: Locale): string {
  if (answer.options !== undefined) return listOf(answer.options.map((option) => optionName(option, locale)), locale);
  if (answer.number !== undefined) return answer.unit === 'cm' ? new Intl.NumberFormat(locale, { style: 'unit', unit: 'centimeter', unitDisplay: 'short' }).format(answer.number) : formatNumber(answer.number, locale);
  if (answer.place !== undefined) return localized(answer.place, locale, '');
  // Only an app for several countries has a field that asks for one.
  if (answer.country !== undefined && onlyCountry === null) return regionName(answer.country, locale);
  return answer.text ?? '';
}
