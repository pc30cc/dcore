import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STARTER_INSULT_PLACES, STARTER_REFUSED_PLACES, STARTER_SCAM_PLACES, STARTER_TERMS, adminBannedTermCreateSchema } from '../src/index.js';

const LOCALES = ['fa', 'en', 'tr'] as const;
/** Arabic forms of yeh and kaf (and alef maksura, teh marbuta, heh with yeh): Persian uses U+06CC and U+06A9. */
const ARABIC_FORMS = /[\u0643\u064A\u0649\u0629\u06C0]/;
/** Invisible and direction-control characters; the zero-width non-joiner (U+200C) belongs to Persian words only. */
const INVISIBLE = /[\u200B\u200D-\u200F\u202A-\u202E\u2066-\u2069]/;
const NON_JOINER = '\u200C';
const PERSIAN_LETTERS = /[\u0600-\u06FF]/;
/** A modest list: real words people type, not a dictionary. */
const MAX_TERMS = 200;

describe('the starter terms', () => {
  it('is a modest list of valid create bodies, each word once (its text, match and language)', () => {
    expect(STARTER_TERMS.length).toBeGreaterThan(0);
    expect(STARTER_TERMS.length).toBeLessThanOrEqual(MAX_TERMS);
    for (const term of STARTER_TERMS) {
      expect(() => adminBannedTermCreateSchema.parse(term), term.term).not.toThrow();
      expect(term.term.trim(), term.term).toBe(term.term);
      expect(/\s{2}/.test(term.term), term.term).toBe(false);
    }
    const keys = STARTER_TERMS.map((term) => `${term.term.toLowerCase()}|${term.match}|${term.locale}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('holds insults (asked about in messages, whole word) and scam phrases (flagged in about, prompts and messages) in every language', () => {
    const insults = STARTER_TERMS.filter((term) => term.places === STARTER_INSULT_PLACES);
    const scams = STARTER_TERMS.filter((term) => term.places === STARTER_SCAM_PLACES);
    const refused = STARTER_TERMS.filter((term) => term.places === STARTER_REFUSED_PLACES);
    expect(insults.length + scams.length + refused.length).toBe(STARTER_TERMS.length);
    expect(STARTER_INSULT_PLACES).toEqual({ messages: 'ask' });
    expect(STARTER_SCAM_PLACES).toEqual({ about: 'flag', prompts: 'flag', messages: 'flag' });
    for (const term of insults) expect(term.match, term.term).toBe('word');
    for (const locale of LOCALES) {
      expect(insults.some((term) => term.locale === locale), `insults ${locale}`).toBe(true);
      expect(scams.some((term) => term.locale === locale), `scams ${locale}`).toBe(true);
    }
  });

  it('refuses what the app is not for in everything a profile says, and only asks about it in a message', () => {
    expect(STARTER_REFUSED_PLACES).toEqual({ name: 'refuse', about: 'refuse', prompts: 'refuse', messages: 'ask', job: 'refuse' });
    const refused = STARTER_TERMS.filter((term) => term.places === STARTER_REFUSED_PLACES);
    const words = new Set(refused.map((term) => term.term));
    for (const word of ['صیغه', 'صیغه موقت', 'ازدواج موقت', 'همسریابی', 'همسر موقت', 'متعه', 'شوگر ددی', 'شوگر بیبی', 'شوگر مامی', 'sigheh', 'sighe', 'sugar daddy', 'sugar baby', 'sugar mommy']) {
      expect(words.has(word), word).toBe(true);
    }
    // Ordinary words on their own: never in the list.
    for (const word of ['همسر', 'ازدواج', 'موقت', 'شوگر', 'مامان', 'sugar', 'daddy', 'baby']) expect(words.has(word), word).toBe(false);
    // Persian letters say what the text is; Latin ones do not, so those apply whatever language the app is set to.
    for (const term of refused) expect(term.locale, term.term).toBe(PERSIAN_LETTERS.test(term.term) ? 'fa' : null);
  });

  it('writes Persian with its own letters (or as Finglish), and no invisible character but the non-joiner inside Persian words', () => {
    for (const { term, locale } of STARTER_TERMS) {
      expect(INVISIBLE.test(term), `${locale} ${term}`).toBe(false);
      if (locale === 'fa' && PERSIAN_LETTERS.test(term)) {
        expect(ARABIC_FORMS.test(term), term).toBe(false);
        expect(/[A-Za-z]/.test(term), term).toBe(false);
      } else {
        expect(term.includes(NON_JOINER), `${locale} ${term}`).toBe(false);
        expect(PERSIAN_LETTERS.test(term), `${locale} ${term}`).toBe(false);
      }
    }
    // Matching reads the non-joiner as a space: a word written with one is listed joined too.
    const persian = new Set(STARTER_TERMS.filter((term) => term.locale === 'fa').map((term) => term.term));
    for (const term of persian) if (term.includes(NON_JOINER)) expect(persian.has(term.replaceAll(NON_JOINER, '')), term).toBe(true);
    const folded = STARTER_TERMS.map((term) => `${term.term.replaceAll(NON_JOINER, ' ').toLowerCase()}|${term.locale}`);
    expect(new Set(folded).size).toBe(folded.length);
    // The non-joiner is written as an escape in the source, never as the character.
    const source = readFileSync(new URL('../src/starterTerms.ts', import.meta.url), 'utf8');
    expect(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/.test(source)).toBe(false);
  });
});
