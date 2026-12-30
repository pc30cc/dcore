import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STARTER_FIELDS, STARTER_HEIGHT_KEY, STARTER_PROMPTS, adminFieldCreateSchema, adminPromptCreateSchema } from '../src/index.js';

const LOCALES = ['fa', 'en', 'tr'] as const;
/** About a chip's width. */
const CHIP_MAX = 20;
/** Arabic forms of yeh and kaf (and alef maksura, teh marbuta, heh with yeh): Persian uses U+06CC and U+06A9. */
const ARABIC_FORMS = /[\u0643\u064A\u0649\u0629\u06C0]/;
/** Invisible and direction-control characters; the zero-width non-joiner (U+200C) belongs to Persian words only. */
const INVISIBLE = /[\u200B\u200D-\u200F\u202A-\u202E\u2066-\u2069]/;
const NON_JOINER = '\u200C';

const OPTION_COUNTS: Record<string, number> = {
  education: 6,
  origin: 0,
  languages: 16,
  religion: 10,
  height: 0,
  marital_status: 3,
  kids: 2,
  family_plans: 4,
  migration_plan: 3,
  personality: 3,
  style: 6,
  love_language: 5,
  food: 8,
  interests: 30,
  sports: 15,
  pets: 7,
  birth_month: 12,
};

/** Every text of the list, with where it is. */
function everyText(): { where: string; locale: (typeof LOCALES)[number]; text: string; chip: boolean }[] {
  const all: { where: string; locale: (typeof LOCALES)[number]; text: string; chip: boolean }[] = [];
  for (const field of STARTER_FIELDS) {
    for (const locale of LOCALES) all.push({ where: field.key, locale, text: field.labels[locale], chip: true });
    for (const [n, option] of (field.options ?? []).entries()) {
      for (const locale of LOCALES) all.push({ where: `${field.key} option ${n + 1}`, locale, text: option.labels[locale], chip: true });
    }
  }
  for (const [n, prompt] of STARTER_PROMPTS.entries()) {
    for (const locale of LOCALES) all.push({ where: `prompt ${n + 1}`, locale, text: prompt.texts[locale], chip: false });
  }
  return all;
}

describe('the starter list', () => {
  it('holds the listed fields, in order, each a valid create body of the panel', () => {
    expect(STARTER_FIELDS.map((field) => field.key)).toEqual(Object.keys(OPTION_COUNTS));
    for (const field of STARTER_FIELDS) {
      expect(() => adminFieldCreateSchema.parse(field), field.key).not.toThrow();
      expect(field.options?.length ?? 0, field.key).toBe(OPTION_COUNTS[field.key]);
      if (field.kind === 'multi') expect(field.maxChoices, field.key).toBeLessThanOrEqual(field.options!.length);
    }
  });

  it('has one height filter, under the height key, and filters only where the table allows them', () => {
    expect(STARTER_FIELDS.filter((field) => field.heightFilter)).toEqual([expect.objectContaining({ key: STARTER_HEIGHT_KEY, kind: 'number', unit: 'cm', filterable: true })]);
    for (const field of STARTER_FIELDS.filter((f) => f.filterable)) {
      expect(['single', 'multi'].includes(field.kind) || field.heightFilter, field.key).toBe(true);
      expect(field.public, field.key).not.toBe(false);
    }
    // Nothing sensitive is asked at sign-up, and the height field is never sensitive.
    for (const field of STARTER_FIELDS) {
      expect(field.required ?? false, field.key).toBe(false);
      if (field.heightFilter) expect(field.sensitive ?? false).toBe(false);
    }
    expect(STARTER_FIELDS.filter((field) => field.sensitive).map((field) => field.key)).toEqual(['religion']);
    // Every one is on once added: none is there only to be switched on by somebody.
    expect(STARTER_FIELDS.filter((field) => field.active === false)).toEqual([]);
  });

  it('asks about marital status, where the family is from and plans to move, never about a country, drinking, smoking or cannabis', () => {
    const persian = (key: string) => STARTER_FIELDS.find((field) => field.key === key)!;
    expect(persian('marital_status')).toMatchObject({ kind: 'single', labels: { fa: 'وضعیت تأهل' }, filterable: true });
    expect(persian('marital_status').options!.map((option) => option.labels.fa)).toEqual(['مجرد', 'جدا شده', 'همسرم فوت شده']);
    expect(persian('origin')).toMatchObject({ kind: 'place', labels: { fa: 'اصالتاً اهل' } });
    expect(persian('origin').filterable).toBeUndefined();
    expect(STARTER_FIELDS.filter((field) => field.kind === 'country')).toEqual([]);
    expect(persian('migration_plan')).toMatchObject({ kind: 'single', labels: { fa: 'قصد مهاجرت' }, filterable: true });
    expect(persian('migration_plan').options!.map((option) => option.labels.fa)).toEqual(['می\u200cمونم', 'تو فکرشم', 'دارم می\u200cرم']);
    for (const { where, text } of everyText()) expect(/الکل|سیگار|حشیش|ماریجوانا|alcohol|drink|smok|cannabis|weed|alkol|sigara|kenevir/i.test(text), `${where}: ${text}`).toBe(false);
  });

  it('holds fifteen text prompts and three voice prompts, each a valid create body', () => {
    expect(STARTER_PROMPTS.filter((prompt) => prompt.kind === 'text')).toHaveLength(15);
    expect(STARTER_PROMPTS.filter((prompt) => prompt.kind === 'voice')).toHaveLength(3);
    for (const prompt of STARTER_PROMPTS) expect(() => adminPromptCreateSchema.parse(prompt), prompt.texts.en).not.toThrow();
    for (const locale of LOCALES) expect(new Set(STARTER_PROMPTS.map((prompt) => prompt.texts[locale])).size, locale).toBe(STARTER_PROMPTS.length);
  });

  it('writes every text in Persian, English and Turkish, trimmed, chip-short where it is a label', () => {
    for (const { where, locale, text, chip } of everyText()) {
      expect(text, `${where} ${locale}`).toBeTruthy();
      expect(text.trim(), `${where} ${locale}`).toBe(text);
      if (chip) expect([...text].length, `${where} ${locale}: ${text}`).toBeLessThanOrEqual(CHIP_MAX);
    }
    // Labels are told apart within their field, in each language.
    for (const field of STARTER_FIELDS) {
      for (const locale of LOCALES) {
        const labels = (field.options ?? []).map((option) => option.labels[locale]);
        expect(new Set(labels).size, `${field.key} ${locale}`).toBe(labels.length);
      }
    }
    for (const locale of LOCALES) expect(new Set(STARTER_FIELDS.map((field) => field.labels[locale])).size, locale).toBe(STARTER_FIELDS.length);
  });

  it('speaks Persian as the app does, not as a letter does', () => {
    for (const { where, locale, text } of everyText()) {
      if (locale === 'fa') expect(/(^|\s)(یک|آن|اگر|هستم|هستید)(\s|…|$)|\u200c(کند|شوم|دانی|خوانم|خواهم|آییم)/.test(text), `${where}: ${text}`).toBe(false);
    }
  });

  it('writes Persian with its own letters, and no invisible character but the non-joiner inside Persian words', () => {
    for (const { where, locale, text } of everyText()) {
      expect(INVISIBLE.test(text), `${where} ${locale}`).toBe(false);
      if (locale === 'fa') {
        expect(ARABIC_FORMS.test(text), `${where}: ${text}`).toBe(false);
        expect(/[\u0600-\u06FF]/.test(text), `${where}: ${text}`).toBe(true);
      } else {
        expect(text.includes(NON_JOINER), `${where} ${locale}`).toBe(false);
        expect(/[\u0600-\u06FF]/.test(text), `${where} ${locale}`).toBe(false);
      }
    }
    // The non-joiner is written as an escape in the source, never as the character.
    const source = readFileSync(new URL('../src/starterCatalogue.ts', import.meta.url), 'utf8');
    expect(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/.test(source)).toBe(false);
  });
});
