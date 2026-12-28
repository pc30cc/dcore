import { PLATFORM_TIME_ZONE } from './exploreCollections.js';

/**
 * Whose birthday it is: a birthday is kept in the Persian calendar, on the
 * platform's day (Tehran). The Gregorian anniversary differs from it by a
 * day or two in some years, so the date is turned into month and day first.
 */

const formats = new Map<string, Intl.DateTimeFormat>();

/** Month and day of an instant in the Persian calendar. */
function persianDay(ms: number, zone: string): { month: number; day: number } {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { timeZone: zone, month: 'numeric', day: 'numeric' });
    formats.set(zone, format);
  }
  const parts = format.formatToParts(ms);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { month: part('month'), day: part('day') };
}

/** Whether `now` is the birthday of someone born on `birthDate` (`YYYY-MM-DD`); 30 Esfand is kept on the 29th in a year without it. */
export function isBirthday(birthDate: string, now: number, zone: string = PLATFORM_TIME_ZONE): boolean {
  const bornMs = Date.parse(`${birthDate}T12:00:00Z`);
  if (Number.isNaN(bornMs)) return false;
  const born = persianDay(bornMs, 'UTC');
  const today = persianDay(now, zone);
  if (born.month === today.month && born.day === today.day) return true;
  if (born.month !== 12 || born.day !== 30 || today.month !== 12 || today.day !== 29) return false;
  return persianDay(now + 86_400_000, zone).month === 1;
}
