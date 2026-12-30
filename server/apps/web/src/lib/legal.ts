import type { Brand, Locale } from '@app/shared';
import { brandConfig } from './brand';
import { SettingsError } from './settings';

/**
 * The day the legal pages came into force (`legal.inForceSince` of
 * brand.json), undefined while they are drafts. A text in force has to name
 * who runs the app and who holds its data, so the day is refused while
 * either is missing: the build stops and says what to write.
 */
export function legalInForceSince(legal: Brand['legal'] = brandConfig.legal): string | undefined {
  if (legal.inForceSince === undefined) return undefined;
  const missing = [...(legal.operator ? [] : ['legal.operator']), ...(legal.processors?.length ? [] : ['legal.processors'])];
  if (missing.length > 0) {
    throw new SettingsError(`brand.json sets legal.inForceSince but not ${missing.join(' and ')}: the legal pages name both before they come into force`);
  }
  return legal.inForceSince;
}

const dateLocales: Readonly<Record<Locale, string>> = { en: 'en-GB', fa: 'fa-IR-u-ca-persian', tr: 'tr-TR' };

/** A day in the page's language, the Persian one by the Iranian calendar. */
export function longDate(locale: Locale, day: string): string {
  return new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}
