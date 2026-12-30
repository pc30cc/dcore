import type { AdminPerson } from '@app/shared';
import type { Translate } from '@/i18n/translate';

/**
 * How long ago something was, as somebody would say it («همین الان»،
 * «دیروز»، «۴ روز پیش»): of a last visit, of a person who waits for an
 * answer. A day begins at midnight in Tehran, wherever the admin reads.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Somebody seen this lately is still here. */
const NOW_MINUTES = 5;
/** Past midnight, an hour before it is still told in hours. */
const NIGHT_HOURS = 8;

const tehranDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayNumber = (at: number) => Math.round(Date.parse(`${tehranDay.format(at)}T00:00:00Z`) / DAY_MS);

function days(count: number, t: Translate): string {
  if (count <= 0) return t('since.today');
  if (count === 1) return t('since.yesterday');
  if (count < 30) return t('since.days', { n: count });
  if (count < 365) return t('since.months', { n: Math.floor(count / 30) });
  return t('since.year');
}

/** Since a moment. */
export function since(at: string, now: number, t: Translate): string {
  const then = Date.parse(at);
  const minutes = Math.floor((now - then) / MINUTE_MS);
  if (minutes < NOW_MINUTES) return t('since.now');
  if (minutes < 60) return t('since.minutes', { n: minutes });
  const passed = dayNumber(now) - dayNumber(then);
  const hours = Math.floor((now - then) / HOUR_MS);
  return passed === 0 || hours < NIGHT_HOURS ? t('since.hours', { n: hours }) : days(passed, t);
}

/** Since a day of which the hour is not known (`YYYY-MM-DD`). */
export function sinceDay(day: string, now: number, t: Translate): string {
  return days(dayNumber(now) - Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS), t);
}

/** When a person was last in the app: by the minute while the server keeps it, then by the day. */
export function lastVisit(person: Pick<AdminPerson, 'lastSeenAt' | 'lastActiveOn'>, now: number, t: Translate): string {
  if (person.lastSeenAt) return since(person.lastSeenAt, now, t);
  return person.lastActiveOn ? sinceDay(person.lastActiveOn, now, t) : t('since.never');
}
