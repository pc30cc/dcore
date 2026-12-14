import type { FieldType } from './codes.js';
import type { Locale } from './localeBasics.js';

/**
 * Explore's weekly collection (`explore.collections`): which collection is
 * this week's, and until when. The API, the worker and the panel all decide
 * it with {@link weekCollection}, on calendar days of
 * {@link PLATFORM_TIME_ZONE}.
 *
 * Wall-clock helpers here use the runtime's own zone data (Intl), so they
 * run in browsers as well as in Node.
 */

/** The zone whose calendar days and ISO weeks the collections follow. */
export const PLATFORM_TIME_ZONE = 'Asia/Tehran';

/** What the week's choice reads of a collection. */
export interface CollectionWindow {
  enabled: boolean;
  /** First day (`YYYY-MM-DD`, inclusive), or null: open. */
  from: string | null;
  /** Last day (`YYYY-MM-DD`, inclusive), or null: open. */
  until: string | null;
}

export interface WeekCollection<C> {
  collection: C;
  /** Index in the stored list. */
  index: number;
  /** When it stops being this week's (ms): the next Monday 00:00, or the day after the window's last day when earlier. */
  untilMs: number;
}

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

function wallOf(ms: number, zone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const out: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(ms))) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return { year: out['year']!, month: out['month']!, day: out['day']!, hour: out['hour']!, minute: out['minute']!, second: out['second']! };
}

/** The zone's offset from UTC at `ms`, in ms. */
function offsetMs(ms: number, zone: string): number {
  const p = wallOf(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - (ms - (((ms % 1_000) + 1_000) % 1_000));
}

/** The calendar date of `ms` in `zone` (`YYYY-MM-DD`). */
export function zonedDate(ms: number, zone: string = PLATFORM_TIME_ZONE): string {
  const p = wallOf(ms, zone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * The instant `date` (`YYYY-MM-DD`) starts in `zone`: its first moment (a
 * midnight a clock change skips starts at the end of the gap).
 */
export function zonedDayStart(date: string, zone: string = PLATFORM_TIME_ZONE): number {
  const local = dayNumber(date) * DAY_MS;
  const first = local - offsetMs(local, zone);
  const second = local - offsetMs(first, zone);
  const fits = [first, second].filter((t) => offsetMs(t, zone) === local - t);
  return fits.length > 0 ? Math.min(...fits) : Math.max(first, second);
}

/** Days since 1970-01-01 of a `YYYY-MM-DD` date. */
function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

function dateOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** The date `days` after `date` (`YYYY-MM-DD`). */
export function addDays(date: string, days: number): string {
  return dateOfDay(dayNumber(date) + days);
}

/** Monday 1 to Sunday 7. */
function isoWeekday(day: number): number {
  return ((new Date(day * DAY_MS).getUTCDay() + 6) % 7) + 1;
}

/** The ISO 8601 week number (1 to 53) of a `YYYY-MM-DD` date; the week of its Thursday decides the year. */
export function isoWeekNumber(date: string): number {
  const day = dayNumber(date);
  const thursday = day - isoWeekday(day) + 4;
  const year = new Date(thursday * DAY_MS).getUTCFullYear();
  const firstThursday = Math.floor(Date.UTC(year, 0, 1) / DAY_MS);
  return Math.floor((thursday - firstThursday) / 7) + 1;
}

/** Whether `today` is within the collection's window (each end inclusive; an open end holds every day on its side). */
function windowHolds(c: CollectionWindow, today: string): boolean {
  return (c.from === null || c.from <= today) && (c.until === null || today <= c.until);
}

/**
 * This week's collection at `now`: the first enabled collection, in list
 * order, whose window (at least one end set) holds today; else the enabled
 * collections without a window, by ISO week (`week mod count`, in list
 * order); else none.
 */
export function weekCollection<C extends CollectionWindow>(collections: readonly C[], now: number, zone: string = PLATFORM_TIME_ZONE): WeekCollection<C> | null {
  const today = zonedDate(now, zone);
  const weekEnd = zonedDayStart(addDays(today, 8 - isoWeekday(dayNumber(today))), zone);
  const windowed = collections.findIndex((c) => c.enabled && (c.from !== null || c.until !== null) && windowHolds(c, today));
  if (windowed >= 0) {
    const collection = collections[windowed]!;
    const windowEnd = collection.until === null ? Number.POSITIVE_INFINITY : zonedDayStart(addDays(collection.until, 1), zone);
    return { collection, index: windowed, untilMs: Math.min(weekEnd, windowEnd) };
  }
  const rotating = collections.flatMap((c, index) => (c.enabled && c.from === null && c.until === null ? [index] : []));
  if (rotating.length === 0) return null;
  const index = rotating[isoWeekNumber(today) % rotating.length]!;
  return { collection: collections[index]!, index, untilMs: weekEnd };
}

/** A name per locale: the one in `locale`, else English, else the first one written; `fallback` when none is. */
export function localizedName(names: Partial<Record<Locale, string>>, locale: Locale, fallback: string): string {
  return names[locale] ?? names.en ?? Object.values(names).find((name) => name !== undefined) ?? fallback;
}

/** What makes a collection's field and options usable, as each process sees its catalogue. */
export interface CollectionFieldView {
  kind: FieldType;
  public: boolean;
  sensitive: boolean;
  active: boolean;
  options: readonly { id: number; active: boolean }[];
}

/** Why a field cannot make a collection (null: it can). */
export type CollectionFieldProblem = 'unknown_field' | 'field_not_choice' | 'field_private' | 'field_sensitive' | 'field_off';
/** Why an option cannot be in a collection (null: it can). */
export type CollectionOptionProblem = 'unknown_option' | 'option_off';

/** Whether a field may make a collection: a single or multiple choice field that is on, public and not sensitive. */
export function collectionFieldProblem(field: CollectionFieldView | undefined): CollectionFieldProblem | null {
  if (!field) return 'unknown_field';
  if (field.kind !== 'single' && field.kind !== 'multi') return 'field_not_choice';
  if (!field.public) return 'field_private';
  if (field.sensitive) return 'field_sensitive';
  if (!field.active) return 'field_off';
  return null;
}

/** Whether an option of a (usable) field may be in a collection: it exists and is on. */
export function collectionOptionProblem(field: CollectionFieldView, option: number): CollectionOptionProblem | null {
  const found = field.options.find((o) => o.id === option);
  if (!found) return 'unknown_option';
  return found.active ? null : 'option_off';
}
