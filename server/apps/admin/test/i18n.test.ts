import { locales, type Locale } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { latestSwitch } from '../src/i18n/loaded';
import { messages, type MessageKey } from '../src/i18n/messages';
import { formatMessage, placeholderNames, pluralParts, translate } from '../src/i18n/translate';
import { formatCount } from '../src/lib/stats';

describe('admin strings', () => {
  const keys = Object.keys(messages.en) as MessageKey[];

  it('has every string in every locale, with the same placeholders', () => {
    for (const locale of locales) {
      expect(Object.keys(messages[locale]).sort()).toEqual([...keys].sort());
      for (const key of keys) {
        expect(messages[locale][key].trim(), `${locale}:${key}`).not.toBe('');
        expect(placeholderNames(messages[locale][key]), `${locale}:${key}`).toEqual(placeholderNames(messages.en[key]));
      }
    }
  });

  it('fills the brand name and values', () => {
    expect(translate('en', 'app.title', {}, 'Acme')).toBe('Acme Admin');
    expect(translate('fa', 'palette.found', { count: 3 })).toContain('۳');
    expect(translate('en', 'palette.found', { count: 3 })).toContain('3');
  });

  it('holds no word of the placeholder pages (every page of the navigation is built)', () => {
    for (const locale of locales) {
      for (const key of ['nav.soon', 'nav.content', 'nav.growth', 'nav.brand', 'section.pending.title', 'section.pending.body']) {
        expect(Object.hasOwn(messages[locale], key), `${locale}:${key}`).toBe(false);
      }
    }
  });

  it('writes a number placeholder in the language’s digits, without grouping', () => {
    expect(translate('fa', 'form.counter', { count: 53, max: 1000 })).toBe('۵۳/۱۰۰۰');
    expect(translate('en', 'form.counter', { count: 53, max: 1000 })).toBe('53/1000');
    expect(translate('fa', 'texts.part.prompt', { n: 2 })).toBe('پرسش ۲');
  });
});

describe('plurals', () => {
  it('picks the branch of the count, in English', () => {
    expect(translate('en', 'roles.signOut', { count: 1 })).toBe('Saving signs out 1 admin who holds this role.');
    expect(translate('en', 'roles.signOut', { count: 3 })).toBe('Saving signs out 3 admins who hold this role.');
    expect(translate('en', 'roles.signOut', { count: 0 })).toBe('Saving signs out 0 admins who hold this role.');
    expect(translate('en', 'login.error.codeLeft', { count: 1 })).toBe('Wrong code. 1 attempt left before the account locks for 15 minutes.');
    // Two choices in one sentence, each by its own value.
    expect(translate('en', 'audit.export.limit', { count: 20, minutes: 1 })).toBe('At most 20 exports an hour. Try again in 1 minute.');
  });

  it('reads the count from a value already written as text (grouping, any digits)', () => {
    expect(translate('en', 'plans.before.held', { count: '1' })).toBe('1 person still has it');
    expect(translate('en', 'plans.before.held', { count: '1,204' })).toBe('1,204 people still have it');
    expect(translate('en', 'stats.cohort.base', { count: '\u20681\u2069' })).toBe('of \u20681\u2069 sign-up');
    expect(formatMessage('{n, plural, one {# day} other {# days}}', 'en', { n: '—' })).toBe('— days');
  });

  it('takes a compact figure ("1M") as many, never as one (review r1)', () => {
    const sub = (superlikes: number, passes: number) => translate('en', 'stats.engagement.likesSub', { superlikes: formatCount(superlikes, 'en'), passes: formatCount(passes, 'en') });
    expect(sub(1_000_000, 1_000)).toBe('1M super likes · 1,000 passes');
    expect(sub(1_049_999, 1)).toBe('1M super likes · 1 pass');
    expect(sub(10_400, 999_999)).toBe('10.4K super likes · 1M passes');
  });

  it('takes an exact choice first, the language’s own category next, and writes # in its digits', () => {
    const days = '{n, plural, =0 {today} one {# day} other {# days}}';
    expect(formatMessage(days, 'en', { n: 0 })).toBe('today');
    expect(formatMessage(days, 'en', { n: 1 })).toBe('1 day');
    expect(formatMessage(days, 'fa', { n: 12 })).toBe('۱۲ days');
    expect(formatMessage('{count, plural, one {# of {total}} other {# of {total} in all}}', 'en', { count: 2, total: 5 })).toBe('2 of 5 in all');
  });

  it('keeps Turkish counts without plural choices, and a Persian one is for the verb only (neither inflects a noun after a number)', () => {
    const chosen = (locale: 'fa' | 'tr') => (Object.keys(messages[locale]) as MessageKey[]).flatMap((key) => pluralParts(messages[locale][key]).plurals.map((plural) => [key, plural.branches] as const));
    expect(chosen('tr')).toEqual([]);
    // «۱ نفر … دارد», «۹ نفر … دارند»: the number and its noun stand the same in both.
    for (const [key, branches] of chosen('fa')) {
      expect(Object.keys(branches), key).toEqual(['one', 'other']);
      const [one, many] = [branches['one']!, branches['other']!].map((branch) => /# \p{L}+/u.exec(branch)?.[0]);
      expect(one, key).toBeTruthy();
      expect(one, key).toBe(many);
      expect(branches['one'], key).not.toBe(branches['other']);
    }
    expect(translate('tr', 'roles.signOut', { count: 1 })).toContain('1 yönetici');
    expect(translate('fa', 'roles.signOut', { count: 3 })).toContain('۳');
  });
});

// ─── Counts in English ─────────────────────────────────────────────────────

/** Placeholders that hold a count. */
const COUNTED = new Set(['count', 'n', 'total', 'max', 'min', 'minutes', 'days', 'years', 'superlikes', 'passes', 'digits']);

/** Words after a count that read the same for one ("3 of 5", "from 1 to 10", "picture 2 up"); a count with "+" is always more than one. */
const SAME_AFTER = new Set(['and', 'or', 'of', 'to', 'in', 'on', 'an', 'up', 'down']);

/**
 * English values whose count is followed by a word that does not change
 * for one (reviewed): "1 urgent", "1 over 24 h", "1 behind", "1 starting", "1 older", "1 d".
 */
const SAME_FOR_ONE: readonly MessageKey[] = [
  'frame.waiting',
  'frame.waiting.urgent',
  'dashboard.review.urgent',
  'dashboard.review.overdue',
  'stats.revenue.renewingCount',
  'stats.revenue.endedCount',
  'storage.summary.behind',
  'storage.summary.off',
  'storage.summary.starting',
  'providers.applied.older',
  'grantDialog.daysQuick',
  'jobs.dead.deleted',
  'queue.undo.more',
];

/** The counts of a template written before a word without a plural choice: `{count} admins`. */
function bareCounts(template: string): string[] {
  const { outside } = pluralParts(template);
  return [...outside.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\} ([A-Za-z][\w-]*)/g)]
    .filter(([, name, word]) => COUNTED.has(name!) && !SAME_AFTER.has(word!))
    .map(([match]) => match);
}

describe('counts in English', () => {
  const keys = Object.keys(messages.en) as MessageKey[];

  it('choose a plural form before a word, but for a short reviewed list', () => {
    const bare = keys.filter((key) => bareCounts(messages.en[key]).length > 0);
    expect(bare.filter((key) => !SAME_FOR_ONE.includes(key))).toEqual([]);
    // The list holds only what is still written that way.
    expect(SAME_FOR_ONE.filter((key) => !bare.includes(key))).toEqual([]);
  });

  it('give every plural choice a "one" and an "other" branch, each writing the count', () => {
    for (const key of keys) {
      for (const plural of pluralParts(messages.en[key]).plurals) {
        expect(Object.keys(plural.branches).sort(), key).toEqual(expect.arrayContaining(['one', 'other']));
        for (const [selector, branch] of Object.entries(plural.branches)) if (!selector.startsWith('=')) expect(branch, `${key} ${selector}`).toContain('#');
      }
    }
  });

  it('would catch a count written before a noun (the check itself)', () => {
    expect(bareCounts('Signs out {count} admins')).toEqual(['{count} admins']);
    expect(bareCounts('{count, plural, one {# admin} other {# admins}}')).toEqual([]);
    expect(bareCounts('Between {min} and {max}.')).toEqual([]);
    expect(bareCounts('Sections found: {count}')).toEqual([]);
    expect(bareCounts('{name} admins')).toEqual([]);
  });
});

describe('the language switch', () => {
  it('shows only the latest choice when a slower language arrives after it (review r1)', async () => {
    const loads = new Map<Locale, { resolve: () => void; reject: () => void }>();
    const loaded = new Set<Locale>(['fa']);
    const shown: Locale[] = [];
    const load = (locale: Locale) =>
      new Promise<void>((resolve, reject) => {
        loads.set(locale, { resolve: () => (loaded.add(locale), resolve()), reject: () => reject(new Error('offline')) });
      });
    const switchTo = latestSwitch((locale) => shown.push(locale), load, (locale) => loaded.has(locale));
    switchTo('tr');
    switchTo('fa');
    expect(shown).toEqual(['fa']);
    loads.get('tr')!.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(shown).toEqual(['fa']);
    // Chosen again once in: shown at once. A failed load shows nothing; choosing it again tries again.
    switchTo('tr');
    expect(shown).toEqual(['fa', 'tr']);
    switchTo('en');
    loads.get('en')!.reject();
    await Promise.resolve();
    await Promise.resolve();
    expect(shown).toEqual(['fa', 'tr']);
    switchTo('en');
    loads.get('en')!.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(shown).toEqual(['fa', 'tr', 'en']);
  });
});
