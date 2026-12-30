import { describe, expect, it } from 'vitest';
import type { MessageKey } from '../src/i18n/messages';
import { translate, type TranslateValues } from '../src/i18n/translate';
import { dayHead, howLong, lastVisit, since, sinceDay } from '../src/lib/when';

/** How long ago something was, in words: the minutes, the hours, then the days as Tehran counts them. */

const t = (key: MessageKey, values?: TranslateValues) => translate('en', key, values);
const fa = (key: MessageKey, values?: TranslateValues) => translate('fa', key, values);
/** Tehran is three and a half hours before UTC: noon there. */
const NOON = Date.parse('2026-12-10T08:30:00.000Z');
const ago = (minutes: number, now = NOON) => new Date(now - minutes * 60_000).toISOString();

describe('since', () => {
  it('goes from now through the minutes and the hours to yesterday, days, months and a year', () => {
    const says = (minutes: number) => since(ago(minutes), NOON, t);
    expect([0, 4, 5, 59, 60, 11 * 60 + 59].map(says)).toEqual(['Just now', 'Just now', '5 minutes ago', '59 minutes ago', '1 hour ago', '11 hours ago']);
    const DAY = 24 * 60;
    expect([DAY, 2 * DAY, 29 * DAY, 30 * DAY, 200 * DAY, 400 * DAY].map(says)).toEqual(['Yesterday', '2 days ago', '29 days ago', '1 month ago', '6 months ago', 'More than a year ago']);
    // A clock a little ahead of the server's is no riddle.
    expect(since(ago(-3), NOON, t)).toBe('Just now');
  });

  it('begins a day at midnight in Tehran, and still tells a night in hours', () => {
    // 01:00 in Tehran: two hours before is yesterday's date, and «two hours ago» to everybody awake.
    const night = Date.parse('2026-12-09T21:30:00.000Z');
    expect(since(ago(120, night), night, t)).toBe('2 hours ago');
    // Nine hours before one in the morning is yesterday afternoon.
    expect(since(ago(9 * 60, night), night, t)).toBe('Yesterday');
    // The same nine hours at noon are of today.
    expect(since(ago(9 * 60), NOON, t)).toBe('9 hours ago');
  });

  it('reads in Persian, with Persian digits', () => {
    expect([10, 180, 26 * 60, 5 * 24 * 60].map((minutes) => since(ago(minutes), NOON, fa))).toEqual(['۱۰ دقیقه پیش', '۳ ساعت پیش', 'دیروز', '۵ روز پیش']);
  });
});

describe('a last visit', () => {
  it('is told by the minute while the server keeps it, then by the day, and says when there was none', () => {
    expect(lastVisit({ lastSeenAt: ago(12), lastActiveOn: '2026-12-01' }, NOON, t)).toBe('12 minutes ago');
    expect(lastVisit({ lastActiveOn: '2026-12-10' }, NOON, t)).toBe('Today');
    expect(lastVisit({ lastSeenAt: null, lastActiveOn: '2026-12-09' }, NOON, t)).toBe('Yesterday');
    expect(lastVisit({ lastSeenAt: null, lastActiveOn: null }, NOON, t)).toBe('Not yet');
    expect(sinceDay('2026-12-03', NOON, fa)).toBe('۷ روز پیش');
  });
});

describe('the day over the messages of a talk', () => {
  it('is today, yesterday, or its date, as Tehran’s days go', () => {
    expect(dayHead(ago(60), NOON, t, 'en')).toBe('Today');
    // Eleven at night in Tehran the day before, thirteen hours ago.
    expect(dayHead(ago(13 * 60), NOON, t, 'en')).toBe('Yesterday');
    expect(dayHead(ago(3 * 24 * 60), NOON, fa, 'fa')).toMatch(/^۱۶ آذر/);
  });
});

describe('how long somebody has waited', () => {
  it('is said in its one largest part, never as nothing', () => {
    const HOUR = 3_600_000;
    expect([1_000, 40 * 60_000, 16.9 * HOUR, 24 * HOUR, 80 * HOUR].map((ms) => howLong(ms, 'en'))).toEqual(['1 minute', '40 minutes', '16 hours', '1 day', '3 days']);
    expect([40 * 60_000, 16 * HOUR, 80 * HOUR].map((ms) => howLong(ms, 'fa'))).toEqual(['۴۰ دقیقه', '۱۶ ساعت', '۳ روز']);
  });
});
