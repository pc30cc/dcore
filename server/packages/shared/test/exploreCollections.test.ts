import { describe, expect, it } from 'vitest';
import { appConfigSchemas } from '../src/appConfig.js';
import { configSchema, safetyConfigSchema } from '../src/api/config.js';
import { exploreTabSchema } from '../src/api/explore.js';
import {
  PLATFORM_TIME_ZONE,
  addDays,
  collectionFieldProblem,
  collectionOptionProblem,
  isoWeekNumber,
  localizedName,
  weekCollection,
  zonedDate,
  zonedDayStart,
  type CollectionFieldView,
} from '../src/exploreCollections.js';

type Collection = { id: string; enabled: boolean; from: string | null; until: string | null };

const c = (id: string, from: string | null = null, until: string | null = null, enabled = true): Collection => ({ id, enabled, from, until });

/** Noon in Tehran of a date (UTC+3:30, no daylight saving since 2022). */
const noon = (date: string) => Date.parse(`${date}T08:30:00.000Z`);

describe('ISO weeks', () => {
  it('numbers weeks by their Thursday, 53 in a long year', () => {
    expect(isoWeekNumber('2026-01-01')).toBe(1);
    expect(isoWeekNumber('2026-12-11')).toBe(50);
    // 2026 starts on a Thursday: it has 53 weeks, and its last week runs into 2027.
    expect(isoWeekNumber('2026-12-31')).toBe(53);
    expect(isoWeekNumber('2027-01-03')).toBe(53);
    expect(isoWeekNumber('2027-01-04')).toBe(1);
    // A year starting on a Friday puts its first days in the previous year's last week.
    expect(isoWeekNumber('2021-01-01')).toBe(53);
    expect(isoWeekNumber('2021-01-04')).toBe(1);
    expect(isoWeekNumber('2024-12-30')).toBe(1);
  });

  it('takes dates and day starts in the platform zone', () => {
    expect(PLATFORM_TIME_ZONE).toBe('Asia/Tehran');
    // 21:00 UTC is already the next day in Tehran.
    expect(zonedDate(Date.parse('2026-12-13T21:00:00Z'))).toBe('2026-12-14');
    expect(zonedDate(Date.parse('2026-12-13T20:29:59Z'))).toBe('2026-12-13');
    expect(new Date(zonedDayStart('2026-12-14')).toISOString()).toBe('2026-12-13T20:30:00.000Z');
    expect(new Date(zonedDayStart('2026-03-08', 'America/New_York')).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe("this week's collection", () => {
  it('picks the first enabled collection whose window holds today, until the end of the week or of its window', () => {
    const list = [c('off', '2026-12-01', '2026-12-31', false), c('rotating'), c('later', '2026-12-20', null), c('now', '2026-12-10', '2026-12-12'), c('also', null, '2026-12-31')];
    const week = weekCollection(list, noon('2026-12-11'))!;
    expect(week.collection.id).toBe('now');
    expect(week.index).toBe(3);
    // The window ends on Saturday, before the week does.
    expect(new Date(week.untilMs).toISOString()).toBe('2026-12-12T20:30:00.000Z');
    // Sunday: "now" is over, "also" (open start) holds until the week ends.
    const sunday = weekCollection(list, noon('2026-12-13'))!;
    expect(sunday.collection.id).toBe('also');
    expect(new Date(sunday.untilMs).toISOString()).toBe('2026-12-13T20:30:00.000Z');
    // An open end holds every later day.
    expect(weekCollection([c('later', '2026-12-20', null)], noon('2027-03-01'))!.collection.id).toBe('later');
    expect(weekCollection([c('later', '2026-12-20', null)], noon('2026-12-19'))).toBeNull();
    // The first and last days count (dates in Tehran).
    expect(weekCollection([c('day', '2026-12-14', '2026-12-14')], Date.parse('2026-12-13T20:30:00Z'))!.collection.id).toBe('day');
    expect(weekCollection([c('day', '2026-12-14', '2026-12-14')], Date.parse('2026-12-13T20:29:59Z'))).toBeNull();
    expect(new Date(weekCollection([c('day', '2026-12-14', '2026-12-14')], noon('2026-12-14'))!.untilMs).toISOString()).toBe('2026-12-14T20:30:00.000Z');
  });

  it('rotates the collections without a window by ISO week, in list order', () => {
    const list = [c('a'), c('off', null, null, false), c('b'), c('c'), c('past', '2026-01-01', '2026-01-31')];
    // Week 50: 50 mod 3 = 2.
    expect(weekCollection(list, noon('2026-12-11'))!.collection.id).toBe('c');
    // Week 51 (Monday 2026-12-14): 51 mod 3 = 0.
    const next = weekCollection(list, noon('2026-12-14'))!;
    expect(next.collection.id).toBe('a');
    expect(next.index).toBe(0);
    expect(new Date(next.untilMs).toISOString()).toBe('2026-12-20T20:30:00.000Z');
    // Week 53 then week 1.
    expect(weekCollection(list, noon('2026-12-31'))!.collection.id).toBe('c');
    expect(weekCollection(list, noon('2027-01-04'))!.collection.id).toBe('b');
    expect(weekCollection([c('only')], noon('2027-01-04'))!.collection.id).toBe('only');
  });

  it('has none when nothing is enabled, nothing holds today and nothing rotates', () => {
    expect(weekCollection([], noon('2026-12-11'))).toBeNull();
    expect(weekCollection([c('off', null, null, false)], noon('2026-12-11'))).toBeNull();
    expect(weekCollection([c('past', '2026-01-01', '2026-01-31'), c('future', '2027-01-01', null)], noon('2026-12-11'))).toBeNull();
  });
});

describe('collection names and fields', () => {
  it('names a collection in the language asked, else English, else the first one written', () => {
    expect(localizedName({ fa: 'اهل سفر', en: 'Travellers' }, 'fa', 'x')).toBe('اهل سفر');
    expect(localizedName({ fa: 'اهل سفر', en: 'Travellers' }, 'tr', 'x')).toBe('Travellers');
    expect(localizedName({ fa: 'اهل سفر' }, 'tr', 'x')).toBe('اهل سفر');
    expect(localizedName({}, 'en', 'x')).toBe('x');
  });

  it('takes a public, not sensitive choice field that is on, and options that exist and are on', () => {
    const field: CollectionFieldView = { kind: 'multi', public: true, sensitive: false, active: true, options: [{ id: 1, active: true }, { id: 2, active: false }] };
    expect(collectionFieldProblem(field)).toBeNull();
    expect(collectionFieldProblem({ ...field, kind: 'single' })).toBeNull();
    expect(collectionFieldProblem(undefined)).toBe('unknown_field');
    expect(collectionFieldProblem({ ...field, kind: 'text' })).toBe('field_not_choice');
    expect(collectionFieldProblem({ ...field, kind: 'number' })).toBe('field_not_choice');
    expect(collectionFieldProblem({ ...field, public: false })).toBe('field_private');
    expect(collectionFieldProblem({ ...field, sensitive: true })).toBe('field_sensitive');
    expect(collectionFieldProblem({ ...field, active: false })).toBe('field_off');
    expect(collectionOptionProblem(field, 1)).toBeNull();
    expect(collectionOptionProblem(field, 2)).toBe('option_off');
    expect(collectionOptionProblem(field, 3)).toBe('unknown_option');
  });
});

describe('the stored collections and tabs', () => {
  const collections = appConfigSchemas['explore.collections'];
  const travel = { id: 'travel', enabled: true, label: { fa: 'اهل سفر', en: 'Travellers' }, field: 'interests', options: [3, 7], from: null, until: null };

  it('takes up to 20 collections with unique ids, a name, 1-10 unique options and a window in order', () => {
    expect(collections.parse([])).toEqual([]);
    expect(collections.parse([travel, { ...travel, id: 'cook', from: '2026-12-20', until: '2026-12-20' }])).toHaveLength(2);
    expect(collections.safeParse([travel, travel]).success).toBe(false);
    expect(collections.safeParse(Array.from({ length: 21 }, (_, i) => ({ ...travel, id: `c_${String(i)}` }))).success).toBe(false);
    expect(collections.safeParse([{ ...travel, id: 'X' }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, label: {} }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, label: { en: 'x'.repeat(25) } }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, options: [] }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, options: [3, 3] }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, options: Array.from({ length: 11 }, (_, i) => i + 1) }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, field: 'Bad key' }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, from: '2026-12-21', until: '2026-12-20' }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, from: '2026-02-30' }]).success).toBe(false);
    expect(collections.safeParse([{ ...travel, extra: 1 }]).success).toBe(false);
  });

  it('allows one collection tab, without a goal', () => {
    const tabs = appConfigSchemas['explore.tabs'];
    const tab = { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'This week' } };
    expect(tabs.safeParse([tab]).success).toBe(true);
    expect(tabs.safeParse([tab, { ...tab, id: 'weekly2' }]).success).toBe(false);
    expect(tabs.safeParse([{ ...tab, goal: 2 }]).success).toBe(false);
    expect(exploreTabSchema.parse({ id: 'weekly', kind: 'collection', label: 'Travellers', until: '2026-12-13T20:30:00.000Z' }).until).toBe('2026-12-13T20:30:00.000Z');
  });
});

describe('the emergency numbers', () => {
  const stored = appConfigSchemas['safety.emergency'];
  const value = {
    numbers: {
      IR: [
        { kind: 'police', number: '110' },
        { kind: 'ambulance', number: '115' },
        { kind: 'fire', number: '125' },
      ],
      TR: [{ kind: 'emergency', number: '112' }],
    },
    fallback: [{ kind: 'emergency', number: '112' }],
  };

  it('takes numbers of 2 to 15 digits, +, * or #, one to four per upper-case country and in the fallback', () => {
    expect(stored.parse(value)).toEqual(value);
    expect(safetyConfigSchema.parse(value)).toEqual(value);
    for (const number of ['+98110', '*123#', '12', '1'.repeat(15)]) expect(stored.safeParse({ ...value, fallback: [{ kind: 'helpline', number }] }).success, number).toBe(true);
    for (const number of ['1', '1'.repeat(16), '11 2', '11-2', '١١٢', '']) expect(stored.safeParse({ ...value, fallback: [{ kind: 'emergency', number }] }).success, number).toBe(false);
    expect(stored.safeParse({ ...value, fallback: [] }).success).toBe(false);
    expect(stored.safeParse({ ...value, fallback: Array.from({ length: 5 }, () => ({ kind: 'emergency', number: '112' })) }).success).toBe(false);
    expect(stored.safeParse({ ...value, numbers: { ir: value.numbers.IR } }).success).toBe(false);
    expect(stored.safeParse({ ...value, numbers: { IRN: value.numbers.IR } }).success).toBe(false);
    expect(stored.safeParse({ ...value, numbers: { IR: [] } }).success).toBe(false);
    expect(stored.safeParse({ ...value, fallback: [{ kind: 'doctor', number: '112' }] }).success).toBe(false);
    expect(stored.safeParse({ ...value, fallback: [{ kind: 'emergency', number: '112', extra: true }] }).success).toBe(false);
  });

  it('lists 60 countries at most', () => {
    const codes = Array.from({ length: 61 }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
    const of = (n: number) => ({ ...value, numbers: Object.fromEntries(codes.slice(0, n).map((code) => [code, value.fallback])) });
    expect(stored.safeParse(of(60)).success).toBe(true);
    expect(stored.safeParse(of(61)).success).toBe(false);
  });

  it('is always in the config document', () => {
    expect(configSchema.shape.safety).toBe(safetyConfigSchema);
    expect(configSchema.shape.safety.safeParse(undefined).success).toBe(false);
  });
});
