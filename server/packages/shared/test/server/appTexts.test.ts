import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appTextGroups, countedName, formatSpecs, isLockedResource, lockedTextKeys, locales, ONE_SUFFIX, RESOURCE_NAME_PATTERN, TEXT_MAX } from '../../src/index.js';
import { appTextDefault, appTextReach, appTexts, appTextSharedDefault, pushTemplates, pushTextKeys, pushTextMax } from '../../src/server/index.js';

/**
 * The app's texts as the server knows them (`appTexts.generated.ts`): made
 * from the app's string resources and kept in step with them, every text in
 * every language, the channel names and untranslatable strings left out, and
 * every locked name a real resource.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, '../../scripts/app-texts.mjs');
const ANDROID_RES = join(here, '../../../../../android/app/src/main/res');

describe('app texts', () => {
  it.skipIf(!existsSync(ANDROID_RES))('are what the app’s string resources hold (run `pnpm --filter @app/shared texts:sync` after changing them)', () => {
    expect(() => execFileSync(process.execPath, [SCRIPT, '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  it('have every language, a group, and a value per build that has the text', () => {
    const names = Object.keys(appTexts);
    expect(names.length).toBeGreaterThan(500);
    for (const name of names) {
      const entry = appTexts[name]!;
      expect(RESOURCE_NAME_PATTERN.test(name), name).toBe(true);
      expect(appTextGroups, name).toContain(entry.g);
      expect(entry.main ?? entry.play ?? entry.bazaar, name).toBeDefined();
      for (const part of [entry.main, entry.play, entry.bazaar]) {
        if (!part) continue;
        // English always has words; another language may leave a part out (an accent word Turkish does not use).
        expect(part.en.length, name).toBeGreaterThan(0);
        for (const locale of locales) expect(typeof part[locale], `${name} ${locale}`).toBe('string');
      }
      expect(appTextReach(entry).length, name).toBeGreaterThan(0);
      for (const locale of locales) expect(typeof appTextSharedDefault(entry, locale), name).toBe('string');
    }
  });

  it('hold the sentences with a number, with words of their own for one where a language has them', () => {
    const counted = Object.entries(appTexts).filter(([, entry]) => entry.count !== undefined);
    expect(counted.filter(([, entry]) => entry.count === 'other').length).toBeGreaterThan(20);
    for (const [name, entry] of counted) {
      const parts = [entry.main, entry.play, entry.bazaar].filter((part) => part !== undefined);
      // Every language says every number the others say.
      for (const part of parts) for (const locale of locales) expect(formatSpecs(part[locale])?.length, `${name} ${locale}`).toBeGreaterThan(0);
      if (entry.count === 'other') {
        expect(countedName(name), name).toBe(name);
        continue;
      }
      // The words for one belong to a sentence, and differ from it somewhere.
      const sentence = appTexts[countedName(name)]!;
      expect(name).toBe(`${countedName(name)}${ONE_SUFFIX}`);
      expect(sentence.count, name).toBe('other');
      expect(sentence.g, name).toBe(entry.g);
      expect(locales.some((locale) => appTextSharedDefault(entry, locale) !== appTextSharedDefault(sentence, locale)), name).toBe(true);
    }
    expect(appTexts['paywall_likes']).toMatchObject({ g: 'paywall', count: 'other', main: { en: '%1$s people like you', fa: '%1$s نفر لایکت کردن' } });
    expect(appTexts['paywall_likes__one']).toMatchObject({ g: 'paywall', count: 'one', main: { en: '%1$s person likes you' } });
    // The same words for every number in every language: one text.
    expect(appTexts['packs_balance']?.count).toBe('other');
    expect(appTexts['packs_balance__one']).toBeUndefined();
    // How long a subscription lasts is part of what is paid for.
    for (const name of ['paywall_months', 'paywall_months__one', 'restore_days_left', 'restore_days_left__one']) expect(isLockedResource(name), name).toBe(true);
    expect(isLockedResource('packs_quantity_dm__one')).toBe(false);
  });

  it('leave out what the panel never offers', () => {
    const names = Object.keys(appTexts);
    expect(names.filter((n) => n.startsWith('push_channel_'))).toEqual([]);
    if (!existsSync(ANDROID_RES)) return;
    // Untranslatable strings (brand words, URLs) are not texts to word differently.
    const main = readFileSync(join(ANDROID_RES, 'values/strings.xml'), 'utf8');
    for (const match of main.matchAll(/<string name="([a-z0-9_]+)"[^>]*translatable="false"/g)) expect(names, match[1]).not.toContain(match[1]);
  });

  it('keep a flavor’s own value apart from the shared one', () => {
    const missing = appTexts['chat_push_missing_body']!;
    expect(appTextDefault(missing, 'play', 'en')).toBe(missing.main!.en);
    expect(appTextDefault(missing, 'bazaar', 'en')).toBe(missing.bazaar!.en);
    const store = appTexts['store_name']!;
    expect(store.main).toBeUndefined();
    expect(appTextReach(store)).toEqual(['play', 'bazaar']);
    expect(appTextDefault(store, 'bazaar', 'en')).toBe('Cafe Bazaar');
  });

  it('lock names and prefixes that exist', () => {
    const names = Object.keys(appTexts);
    for (const name of lockedTextKeys.names) expect(names, name).toContain(name);
    for (const prefix of lockedTextKeys.prefixes) expect(names.some((n) => n.startsWith(prefix)), prefix).toBe(true);
    expect(names.filter(isLockedResource).length).toBeGreaterThan(10);
  });

  it('give the push templates every language and a length that fits the kind', () => {
    expect(pushTextKeys).toHaveLength(40);
    for (const key of pushTextKeys) {
      for (const locale of locales) expect(pushTemplates[key][locale].length, `${key} ${locale}`).toBeGreaterThan(0);
      expect([TEXT_MAX.pushTitle, TEXT_MAX.pushBody]).toContain(pushTextMax(key));
    }
  });
});
