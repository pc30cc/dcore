import { z } from 'zod';
import { localeSchema } from './locale.js';
import { picturePathSchema } from './pictures.js';

/**
 * The Persian year in the app (`app_config` `app.seasons`): each season is
 * data the panel keeps, never a new build. A season has its days, a mood,
 * two lights for the festive ground, something small that moves, its words
 * and a picture. `GET /v1/config` carries every season's coming days
 * already counted ({@link seasonDays}), so a phone without internet starts
 * and ends one by itself.
 *
 * A calm season is for days of mourning: no hearts, no offers, nothing that
 * cheers. It wins over a bright one on the same day.
 */

export const SEASONS_MAX = 24;
/** Characters of a season's name, of the words over Home, of the line under them, of the day's poem's own title, and of a question. */
export const SEASON_TEXT_MAX = { name: 32, greeting: 60, line: 120, poem: 32, question: 120 } as const;
export const SEASON_QUESTIONS_MAX = 6;
export const SEASON_DAYS_MAX = 45;

export const seasonMoods = ['bright', 'calm'] as const;
export type SeasonMood = (typeof seasonMoods)[number];

/** What drifts over a season's ground; the app draws each one itself. */
export const seasonMotifs = ['none', 'petals', 'leaves', 'sparks', 'stars', 'hearts'] as const;
export type SeasonMotif = (typeof seasonMotifs)[number];

/** Days in a month of the Persian calendar; Esfand as in a common year. */
export function persianMonthLength(month: number): number {
  return month <= 6 ? 31 : month <= 11 ? 30 : 29;
}

const month = z.number().int().min(1).max(12);
const length = z.number().int().min(1).max(SEASON_DAYS_MAX);

/**
 * When a season is:
 * - `persian`: every year from a day of the Persian calendar, for `days` days
 *   (it may run over into the next year);
 * - `fire_eve`: every year, the `days` days that end with the last Tuesday
 *   of the Persian year, whose evening is Chaharshanbe-Suri;
 * - `lunar`: every lunar year from a day of the Islamic calendar as it is
 *   calculated, moved by `shift` days: the month begins when the moon is
 *   seen, in Iran most often a day after the calculation;
 * - `dates`: once, from one day to another.
 */
export const seasonWhenSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({ kind: z.literal('persian'), month, day: z.number().int().min(1).max(31), days: length })
    .refine((w) => w.day <= persianMonthLength(w.month), { message: 'the month has no such day', path: ['day'] }),
  z.strictObject({ kind: z.literal('fire_eve'), days: z.number().int().min(1).max(7) }),
  z.strictObject({ kind: z.literal('lunar'), month, day: z.number().int().min(1).max(29), days: length, shift: z.number().int().min(-2).max(2) }),
  z
    .strictObject({ kind: z.literal('dates'), from: z.iso.date(), until: z.iso.date() })
    .refine((w) => w.from <= w.until, { message: 'from must not be after until', path: ['until'] })
    .refine((w) => dayNumber(w.until) - dayNumber(w.from) < SEASON_DAYS_MAX, { message: `${SEASON_DAYS_MAX} days at most`, path: ['until'] }),
]);
export type SeasonWhen = z.infer<typeof seasonWhenSchema>;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be #rrggbb');
const words = (max: number) => z.partialRecord(localeSchema, z.string().trim().min(1).max(max));

export const seasonSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]{1,23}$/, 'must be a short lowercase id'),
  enabled: z.boolean(),
  mood: z.enum(seasonMoods),
  motif: z.enum(seasonMotifs),
  when: seasonWhenSchema,
  /** The two lights of the festive ground; null: the app's own. */
  lights: z.tuple([hex, hex]).nullable(),
  name: words(SEASON_TEXT_MAX.name).refine((n) => Object.keys(n).length > 0, 'a name in at least one language is needed'),
  /** The words over Home; none: Home stays as it is. */
  greeting: words(SEASON_TEXT_MAX.greeting),
  line: words(SEASON_TEXT_MAX.line),
  /** What the day's ghazal is called while it lasts (Yalda has its own); none: as on any day. */
  poem: words(SEASON_TEXT_MAX.poem),
  /** Opening questions the app suggests while it lasts, before its usual ones. */
  questions: z.array(words(SEASON_TEXT_MAX.question).refine((q) => Object.keys(q).length > 0, 'a text in at least one language is needed')).max(SEASON_QUESTIONS_MAX),
  /** Behind the greeting, from the panel's library; null: the lights alone. */
  picture: picturePathSchema.nullable(),
});
export type Season = z.infer<typeof seasonSchema>;

export const seasonsSettingSchema = z.strictObject({
  /** Off: the app has no seasons at all, calm days included. */
  enabled: z.boolean(),
  list: z
    .array(seasonSchema)
    .max(SEASONS_MAX)
    .refine((list) => new Set(list.map((s) => s.id)).size === list.length, 'a season id is used twice'),
});
export type SeasonsSetting = z.infer<typeof seasonsSettingSchema>;

/** A run of days, both ends included. */
export interface DaySpan {
  from: string;
  until: string;
}

const DAY_MS = 86_400_000;

/** Days since 1970-01-01 of a calendar date. */
function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

function isoDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

const calendars = new Map<string, Intl.DateTimeFormat>();

function inCalendar(day: number, calendar: 'persian' | 'islamic-umalqura'): CalendarDay {
  let format = calendars.get(calendar);
  if (!format) {
    format = new Intl.DateTimeFormat(`en-u-ca-${calendar}-nu-latn`, { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
    calendars.set(calendar, format);
  }
  const parts = format.formatToParts(day * DAY_MS);
  const part = (type: string) => Number.parseInt(parts.find((p) => p.type === type)?.value ?? '', 10);
  return { year: part('year'), month: part('month'), day: part('day') };
}

/** The first day after `from` (days since 1970) that is `day` of `month`, a year at most ahead. */
function nextInCalendar(from: number, calendar: 'persian' | 'islamic-umalqura', month: number, day: number): number | null {
  // Whole months are skipped by their shortest length, then it is a walk of days.
  let at = from;
  const last = from + 385;
  while (at <= last) {
    const now = inCalendar(at, calendar);
    if (now.month === month && now.day === day) return at;
    const months = (month - now.month + 12) % 12;
    at += months > 1 ? (months - 1) * 29 : 1;
  }
  return null;
}

/** The last Tuesday of the Persian year whose first day is `newYear`. */
function fireEve(newYear: number): number {
  // Day 0 of 1970 was a Thursday; the Wednesday before the new year, and its eve.
  const lastDay = newYear - 1;
  const wednesday = lastDay - ((((lastDay + 4 - 3) % 7) + 7) % 7);
  return wednesday - 1;
}

/**
 * The next `count` times `when` comes, from the one that is on `today`
 * (`YYYY-MM-DD`) or the first after it.
 */
export function seasonDays(when: SeasonWhen, today: string, count = 2): DaySpan[] {
  const now = dayNumber(today);
  if (when.kind === 'dates') return when.until >= today ? [{ from: when.from, until: when.until }] : [];

  const spans: DaySpan[] = [];
  const add = (from: number, until: number) => {
    if (until >= now && spans.length < count) spans.push({ from: isoDay(from), until: isoDay(until) });
  };
  if (when.kind === 'fire_eve') {
    let at = now - 1;
    while (spans.length < count) {
      const newYear = nextInCalendar(at, 'persian', 1, 1);
      if (newYear === null) break;
      const eve = fireEve(newYear);
      add(eve - when.days + 1, eve);
      at = newYear + 1;
    }
    return spans;
  }
  const calendar = when.kind === 'persian' ? 'persian' : 'islamic-umalqura';
  const shift = when.kind === 'lunar' ? when.shift : 0;
  let at = now - when.days - Math.abs(shift);
  while (spans.length < count) {
    const first = nextInCalendar(at, calendar, when.month, when.day);
    if (first === null) break;
    add(first + shift, first + shift + when.days - 1);
    at = first + 1;
  }
  return spans;
}

/** The season of `today`: the first in the list whose days hold it, a calm one before a bright one; null when there is none. */
export function seasonOn<S extends Pick<Season, 'enabled' | 'mood' | 'when'>>(setting: { enabled: boolean; list: readonly S[] }, today: string): S | null {
  if (!setting.enabled) return null;
  const on = setting.list.filter((s) => s.enabled && seasonDays(s.when, today, 1).some((d) => d.from <= today && today <= d.until));
  return on.find((s) => s.mood === 'calm') ?? on[0] ?? null;
}

// ─── What the app reads ───────────────────────────────────────────────────

/** A season in `GET /v1/config`, its words in the document's language. */
export const configSeasonSchema = z.object({
  id: z.string(),
  mood: z.enum(seasonMoods),
  motif: z.enum(seasonMotifs),
  /** Its coming days, soonest first. */
  days: z.array(z.object({ from: z.iso.date(), until: z.iso.date() })).min(1).max(3),
  lights: z.array(hex).length(2).optional(),
  name: z.string(),
  greeting: z.string().optional(),
  line: z.string().optional(),
  poem: z.string().optional(),
  questions: z.array(z.string()).max(SEASON_QUESTIONS_MAX).optional(),
  picture: picturePathSchema.optional(),
});
export type ConfigSeason = z.infer<typeof configSeasonSchema>;
export const configSeasonsSchema = z.array(configSeasonSchema).max(SEASONS_MAX);

type Words = Partial<Record<z.infer<typeof localeSchema>, string>>;

function inLanguage(texts: Words, locale: keyof Words): string | undefined {
  return texts[locale] ?? texts.en ?? Object.values(texts)[0];
}

/** The seasons a config document carries for `locale`: the enabled ones that still come, in the list's order. */
export function configSeasons(setting: SeasonsSetting, locale: z.infer<typeof localeSchema>, today: string): ConfigSeason[] {
  if (!setting.enabled) return [];
  return setting.list.flatMap((s) => {
    if (!s.enabled) return [];
    const days = seasonDays(s.when, today);
    if (days.length === 0) return [];
    const greeting = inLanguage(s.greeting, locale);
    const line = inLanguage(s.line, locale);
    const poem = inLanguage(s.poem, locale);
    const questions = s.questions.map((q) => inLanguage(q, locale)).filter((q) => q !== undefined);
    return [
      {
        id: s.id,
        mood: s.mood,
        motif: s.motif,
        days,
        ...(s.lights ? { lights: [...s.lights] } : {}),
        name: inLanguage(s.name, locale) ?? s.id,
        ...(greeting ? { greeting } : {}),
        ...(line ? { line } : {}),
        ...(poem ? { poem } : {}),
        ...(questions.length > 0 ? { questions } : {}),
        ...(s.picture ? { picture: s.picture } : {}),
      },
    ];
  });
}

// ─── The first set ────────────────────────────────────────────────────────

type Festival = Pick<Season, 'id' | 'when' | 'name' | 'greeting' | 'line' | 'questions'> & { motif: SeasonMotif; lights: [string, string]; poem?: Words };

const bright = ({ poem = {}, ...festival }: Festival): Season => ({ ...festival, enabled: true, mood: 'bright', poem, picture: null });

const calm = (id: string, when: SeasonWhen, name: Words): Season => ({
  id,
  enabled: true,
  mood: 'calm',
  motif: 'none',
  when,
  lights: null,
  name,
  greeting: {},
  line: {},
  poem: {},
  questions: [],
  picture: null,
});

const lunar = (month: number, day: number, days: number): SeasonWhen => ({ kind: 'lunar', month, day, days, shift: 1 });

/**
 * What applies until the panel saves its own: the year's festivals, and the
 * days of mourning on which the app stays quiet.
 */
export const SEASONS_DEFAULT: SeasonsSetting = {
  enabled: true,
  list: [
    bright({
      id: 'fire_eve',
      when: { kind: 'fire_eve', days: 2 },
      motif: 'sparks',
      lights: ['#F2622E', '#B01E5B'],
      name: { fa: 'چهارشنبه‌سوری', en: 'Chaharshanbe Suri', tr: 'Çarşamba Suri' },
      greeting: { fa: 'زردی من از تو، سرخی تو از من', en: 'My pallor to you, your glow to me', tr: 'Solgunluğum sana, kızıllığın bana' },
      line: { fa: 'امشب گرم‌ترین بهونه‌ست برای یه سلام.', en: 'The warmest night of the year for a hello.', tr: 'Bir selam için yılın en sıcak gecesi.' },
      questions: [
        { fa: 'آجیل چهارشنبه‌سوری: پسته یا بادوم؟', en: 'From tonight’s nuts: pistachio or almond?', tr: 'Bu gecenin çerezinden: fıstık mı, badem mi?' },
        { fa: 'بهترین خاطره‌ات از چهارشنبه‌سوری چیه؟', en: 'What is your best memory of this night?', tr: 'Bu geceyle ilgili en güzel anın ne?' },
      ],
    }),
    bright({
      id: 'nowruz',
      when: { kind: 'persian', month: 1, day: 1, days: 12 },
      motif: 'petals',
      lights: ['#2FA36B', '#1C8FA8'],
      name: { fa: 'نوروز', en: 'Nowruz', tr: 'Nevruz' },
      greeting: { fa: 'نوروزت مبارک', en: 'Happy Nowruz', tr: 'Nevruzun kutlu olsun' },
      line: { fa: 'سال نو، آدمای نو. شاید یکیشون همون باشه.', en: 'A new year, new people. One of them may be the one.', tr: 'Yeni yıl, yeni insanlar. Belki biri odur.' },
      poem: { fa: 'فال نوروزی', en: 'A ghazal for Nowruz', tr: 'Nevruz gazeli' },
      questions: [
        { fa: 'نوروز اهل سفری یا دید و بازدید؟', en: 'Nowruz: a trip, or visiting everyone?', tr: 'Nevruzda gezi mi, ziyaret mi?' },
        { fa: 'عیدی امسالت رو خرج چی می‌کنی؟', en: 'What will you spend this year’s gift money on?', tr: 'Bu yılki bayram harçlığını neye harcayacaksın?' },
        { fa: 'سال نو چی رو می‌خوای عوض کنی؟', en: 'What do you want to change this new year?', tr: 'Yeni yılda neyi değiştirmek istiyorsun?' },
      ],
    }),
    bright({
      id: 'nature_day',
      when: { kind: 'persian', month: 1, day: 13, days: 1 },
      motif: 'petals',
      lights: ['#5DAA3A', '#1F8E7D'],
      name: { fa: 'سیزده‌به‌در', en: 'Sizdah Bedar', tr: 'Sizdah Bedar' },
      greeting: { fa: 'سیزده‌به‌درت سبز', en: 'Happy Nature Day', tr: 'Doğa Günün kutlu olsun' },
      line: { fa: 'سبزه‌ات رو به نیت کی گره می‌زنی؟', en: 'Who is on your mind as you tie the grass?', tr: 'Otu düğümlerken aklında kim var?' },
      questions: [
        { fa: 'سیزده‌به‌در کجا می‌ری؟', en: 'Where are you going today?', tr: 'Bugün nereye gidiyorsun?' },
        { fa: 'جوجه یا کوبیده؟', en: 'Chicken or koobideh on the grill?', tr: 'Mangalda tavuk mu, kebap mı?' },
      ],
    }),
    bright({
      id: 'mehregan',
      when: { kind: 'persian', month: 7, day: 16, days: 1 },
      motif: 'leaves',
      lights: ['#E08A1E', '#B23A48'],
      name: { fa: 'مهرگان', en: 'Mehregan', tr: 'Mihrican' },
      greeting: { fa: 'جشن مهر و دوستی مبارک', en: 'Happy Mehregan', tr: 'Mihrican kutlu olsun' },
      line: { fa: 'روز خوبیه برای یه سلام مهربون.', en: 'A good day for a kind hello.', tr: 'Sıcak bir selam için güzel bir gün.' },
      questions: [{ fa: 'مهربون‌ترین کاری که کسی برات کرده چی بوده؟', en: 'What is the kindest thing anyone did for you?', tr: 'Birinin senin için yaptığı en nazik şey neydi?' }],
    }),
    bright({
      id: 'yalda',
      when: { kind: 'persian', month: 9, day: 30, days: 1 },
      motif: 'stars',
      lights: ['#B3123F', '#4B1D7A'],
      name: { fa: 'شب یلدا', en: 'Yalda Night', tr: 'Yelda Gecesi' },
      greeting: { fa: 'یلدات مبارک', en: 'Happy Yalda', tr: 'Yeldan kutlu olsun' },
      line: { fa: 'بلندترین شب سال، برای یه گفتگوی بلند.', en: 'The longest night, for a long conversation.', tr: 'En uzun gece, uzun bir sohbet için.' },
      poem: { fa: 'فال شب یلدا', en: 'A ghazal for Yalda', tr: 'Yelda gazeli' },
      questions: [
        { fa: 'انار یا هندونه؟', en: 'Pomegranate or watermelon?', tr: 'Nar mı, karpuz mu?' },
        { fa: 'فال یلدات چی اومد؟', en: 'What did Hafez tell you tonight?', tr: 'Hafız bu gece sana ne söyledi?' },
        { fa: 'برای یه شب بلند، کدوم فیلم؟', en: 'One film for a long night?', tr: 'Uzun bir gece için hangi film?' },
      ],
    }),
    bright({
      id: 'love_day',
      when: { kind: 'persian', month: 11, day: 29, days: 1 },
      motif: 'hearts',
      lights: ['#E0457B', '#7B3FE4'],
      name: { fa: 'سپندارمذگان', en: 'Sepandarmazgan', tr: 'Sepandarmazgan' },
      greeting: { fa: 'سپندارمذگان مبارک', en: 'Happy Sepandarmazgan', tr: 'Sepandarmazgan kutlu olsun' },
      line: { fa: 'روز مهر و زمین؛ بهونه‌ی خوبی برای یه حرف قشنگ.', en: 'The day of love and earth: a good reason for a kind word.', tr: 'Sevginin ve toprağın günü: güzel bir söz için iyi bir bahane.' },
      questions: [
        { fa: 'عشق توی نگاه اول رو باور داری؟', en: 'Do you believe in love at first sight?', tr: 'İlk görüşte aşka inanır mısın?' },
        { fa: 'یه قرار ساده و قشنگ از نظر تو چیه؟', en: 'What is a simple, lovely date to you?', tr: 'Sence sade ve güzel bir buluşma nasıldır?' },
      ],
    }),
    calm('ashura', lunar(1, 9, 2), { fa: 'تاسوعا و عاشورا', en: 'Tasua and Ashura', tr: 'Tasua ve Aşure' }),
    calm('arbaeen', lunar(2, 20, 1), { fa: 'اربعین', en: 'Arbaeen', tr: 'Erbain' }),
    calm('safar_end', lunar(2, 28, 2), { fa: 'رحلت پیامبر و شهادت امام رضا', en: 'The last days of Safar', tr: 'Safer ayının son günleri' }),
    calm('fatimiyya', lunar(6, 3, 1), { fa: 'شهادت حضرت فاطمه', en: 'Fatimiyya', tr: 'Fatımiyye' }),
    calm('ramadan_21', lunar(9, 21, 1), { fa: 'شهادت امام علی', en: '21 Ramadan', tr: '21 Ramazan' }),
  ],
};
