import { PLATFORM_TIME_ZONE, addDays, zonedDate, type Locale } from '@app/shared';
import type { Translate } from '@/i18n/translate';
import { factsOf } from './format';

/**
 * Moments as the control centre says them, beside today («فردا ساعت ۹:۰۰»):
 * by Tehran's clock and calendar wherever the panel is read, because the
 * days of the app are Tehran's.
 */

/** The time of day in Tehran («۱۷:۲۰»). */
export function clockText(ms: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: PLATFORM_TIME_ZONE }).format(ms);
}

/** The day in Tehran («۱۱ دی», with its year when that is not this one). */
export function dayText(ms: number, nowMs: number, locale: Locale): string {
  const year = (at: number) => new Intl.DateTimeFormat(locale, { year: 'numeric', timeZone: PLATFORM_TIME_ZONE }).format(at);
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...(year(ms) !== year(nowMs) && { year: 'numeric' }), timeZone: PLATFORM_TIME_ZONE }).format(ms);
}

/** Which day a moment is, seen from today. */
export function dayBeside(ms: number, nowMs: number): 'today' | 'yesterday' | 'tomorrow' | null {
  const day = zonedDate(ms);
  const today = zonedDate(nowMs);
  if (day === today) return 'today';
  if (day === addDays(today, 1)) return 'tomorrow';
  return day === addDays(today, -1) ? 'yesterday' : null;
}

/** A moment in full: «امروز ساعت ۱۷:۲۰», «فردا ساعت ۹:۰۰», «۱۱ دی ساعت ۹:۰۰». */
export function momentText(t: Translate, ms: number, nowMs: number, locale: Locale): string {
  const time = clockText(ms, locale);
  const beside = dayBeside(ms, nowMs);
  return beside === null ? t('moment.day', { day: dayText(ms, nowMs, locale), time }) : t(`moment.${beside}`, { time });
}

/** A day as the heading of what happened in it: «امروز», «دیروز», «شنبه، ۵ دی». */
export function dayHeading(t: Translate, ms: number, nowMs: number, locale: Locale): string {
  const beside = dayBeside(ms, nowMs);
  if (beside === 'today' || beside === 'yesterday') return t(`changes.day.${beside}`);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: PLATFORM_TIME_ZONE }).format(ms);
  return factsOf([weekday, dayText(ms, nowMs, locale)], locale);
}
