import { describe, expect, it } from 'vitest';
import {
  SEASONS_DEFAULT,
  configSeasons,
  configSeasonsSchema,
  seasonDays,
  seasonOn,
  seasonsSettingSchema,
  type Season,
  type SeasonsSetting,
} from '../src/index.js';

const named = (id: string) => SEASONS_DEFAULT.list.find((s) => s.id === id)!;
const next = (id: string, today: string) => seasonDays(named(id).when, today, 1)[0];

describe('the days of a season', () => {
  it('finds the festivals of 1405 and 1406', () => {
    expect(next('yalda', '2026-12-30')).toEqual({ from: '2027-12-21', until: '2027-12-21' });
    expect(next('yalda', '2026-12-21')).toEqual({ from: '2026-12-21', until: '2026-12-21' });
    expect(next('love_day', '2026-12-30')).toEqual({ from: '2027-02-18', until: '2027-02-18' });
    expect(next('fire_eve', '2026-12-30')).toEqual({ from: '2027-03-15', until: '2027-03-16' });
    expect(next('nowruz', '2026-12-30')).toEqual({ from: '2027-03-21', until: '2027-04-01' });
    expect(next('nature_day', '2026-12-30')).toEqual({ from: '2027-04-02', until: '2027-04-02' });
    expect(next('mehregan', '2026-12-30')).toEqual({ from: '2027-10-08', until: '2027-10-08' });
  });

  it('keeps a season to its last day, and then names the next year’s', () => {
    expect(next('nowruz', '2027-04-01')).toEqual({ from: '2027-03-21', until: '2027-04-01' });
    expect(next('nowruz', '2027-04-02')?.from).toBe('2028-03-20');
  });

  it('puts the fire eve on the last Tuesday of the Persian year, whatever day the year ends on', () => {
    let today = '2026-01-01';
    for (let i = 0; i < 12; i++) {
      const eve = seasonDays({ kind: 'fire_eve', days: 1 }, today, 1)[0]!.until;
      const newYear = seasonDays({ kind: 'persian', month: 1, day: 1, days: 1 }, eve, 1)[0]!.from;
      expect(new Date(`${eve}T00:00:00Z`).getUTCDay(), eve).toBe(2);
      const left = (Date.parse(newYear) - Date.parse(eve)) / 86_400_000;
      // Its Wednesday is still in the old year, and no other one follows.
      expect(left, eve).toBeGreaterThanOrEqual(2);
      expect(left, eve).toBeLessThanOrEqual(8);
      today = newYear;
    }
  });

  it('counts the moon a day after the calculation, unless the panel moves it', () => {
    expect(next('ashura', '2027-01-01')).toEqual({ from: '2027-06-15', until: '2027-06-16' });
    expect(seasonDays({ kind: 'lunar', month: 1, day: 9, days: 2, shift: 0 }, '2027-01-01', 1)[0]).toEqual({ from: '2027-06-14', until: '2027-06-15' });
  });

  it('gives two times to come, and for fixed dates only what is not over', () => {
    expect(seasonDays({ kind: 'persian', month: 9, day: 30, days: 1 }, '2026-12-22').map((d) => d.from)).toEqual(['2027-12-21', '2028-12-20']);
    const once = { kind: 'dates', from: '2027-01-05', until: '2027-01-09' } as const;
    expect(seasonDays(once, '2027-01-09')).toEqual([{ from: '2027-01-05', until: '2027-01-09' }]);
    expect(seasonDays(once, '2027-01-10')).toEqual([]);
  });

  it('runs over the new year when it is long enough', () => {
    expect(seasonDays({ kind: 'persian', month: 12, day: 25, days: 20 }, '2027-03-25', 1)[0]).toEqual({ from: '2027-03-16', until: '2027-04-04' });
  });
});

describe('the season of a day', () => {
  const on = (day: string, setting: SeasonsSetting = SEASONS_DEFAULT) => seasonOn(setting, day)?.id ?? null;

  it('is the festival on its days and nothing between them', () => {
    expect(on('2026-12-21')).toBe('yalda');
    expect(on('2026-12-30')).toBeNull();
    expect(on('2027-03-16')).toBe('fire_eve');
    expect(on('2027-03-21')).toBe('nowruz');
    expect(on('2027-04-02')).toBe('nature_day');
  });

  it('is the calm one when a day of mourning falls on a festival', () => {
    const both: SeasonsSetting = {
      enabled: true,
      list: [
        { ...named('nowruz') },
        { ...named('ashura'), id: 'quiet', when: { kind: 'dates', from: '2027-03-23', until: '2027-03-23' } },
      ],
    };
    expect(on('2027-03-22', both)).toBe('nowruz');
    expect(on('2027-03-23', both)).toBe('quiet');
  });

  it('is none while the panel has it, or all of them, off', () => {
    expect(on('2027-03-21', { ...SEASONS_DEFAULT, enabled: false })).toBeNull();
    expect(on('2027-03-21', { enabled: true, list: [{ ...named('nowruz'), enabled: false }] })).toBeNull();
  });
});

describe('the setting', () => {
  it('takes its own first set, and refuses what no season can be', () => {
    expect(seasonsSettingSchema.parse(SEASONS_DEFAULT)).toEqual(SEASONS_DEFAULT);
    const bad = (change: Partial<Season>) => seasonsSettingSchema.safeParse({ enabled: true, list: [{ ...named('nowruz'), ...change }] }).success;
    expect(bad({})).toBe(true);
    expect(bad({ id: 'Nowruz' })).toBe(false);
    expect(bad({ name: {} })).toBe(false);
    expect(bad({ lights: ['#fff', '#000000'] as never })).toBe(false);
    expect(bad({ when: { kind: 'persian', month: 12, day: 30, days: 1 } })).toBe(false);
    expect(bad({ when: { kind: 'dates', from: '2027-01-09', until: '2027-01-05' } })).toBe(false);
    expect(bad({ when: { kind: 'dates', from: '2027-01-01', until: '2027-03-05' } })).toBe(false);
    expect(bad({ picture: '/v1/pictures/5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b.webp' })).toBe(true);
    expect(bad({ picture: 'https://example.com/a.webp' })).toBe(false);
    expect(seasonsSettingSchema.safeParse({ enabled: true, list: [named('nowruz'), named('nowruz')] }).success).toBe(false);
  });
});

describe('what the app reads', () => {
  it('has each season’s days and its words in one language', () => {
    const doc = configSeasonsSchema.parse(configSeasons(SEASONS_DEFAULT, 'fa', '2026-12-30'));
    expect(doc.map((s) => s.id)).toEqual(SEASONS_DEFAULT.list.map((s) => s.id));
    const nowruz = doc.find((s) => s.id === 'nowruz')!;
    expect(nowruz).toMatchObject({ mood: 'bright', motif: 'petals', name: 'نوروز', greeting: 'نوروزت مبارک', poem: 'فال نوروزی', lights: ['#2FA36B', '#1C8FA8'] });
    expect(nowruz.questions?.[0]).toBe('نوروز اهل سفری یا دید و بازدید؟');
    expect(nowruz.days).toEqual([
      { from: '2027-03-21', until: '2027-04-01' },
      { from: '2028-03-20', until: '2028-03-31' },
    ]);
    const quiet = doc.find((s) => s.id === 'ashura')!;
    expect(quiet.mood).toBe('calm');
    expect(quiet).not.toHaveProperty('greeting');
    expect(quiet).not.toHaveProperty('poem');
    expect(quiet).not.toHaveProperty('questions');
  });

  it('leaves out what is off, over, or the whole of it', () => {
    const off = SEASONS_DEFAULT.list.map((s) => ({ ...s, enabled: s.id === 'yalda' }));
    expect(configSeasons({ enabled: true, list: off }, 'fa', '2026-12-30').map((s) => s.id)).toEqual(['yalda']);
    expect(configSeasons({ ...SEASONS_DEFAULT, enabled: false }, 'fa', '2026-12-30')).toEqual([]);
    const over = [{ ...named('yalda'), when: { kind: 'dates', from: '2026-12-20', until: '2026-12-21' } as const }];
    expect(configSeasons({ enabled: true, list: over }, 'fa', '2026-12-30')).toEqual([]);
  });

  it('falls back to English, then to the only language there is', () => {
    const list = [{ ...named('yalda'), name: { en: 'Yalda Night', fa: 'شب یلدا' }, greeting: { fa: 'یلدات مبارک' } }];
    expect(configSeasons({ enabled: true, list }, 'tr', '2026-12-30')[0]).toMatchObject({ name: 'Yalda Night', greeting: 'یلدات مبارک' });
  });
});
