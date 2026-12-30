import { describe, expect, it } from 'vitest';
import {
  appTextKey,
  checkOverride,
  formatSpecs,
  isLockedText,
  keptParts,
  namesForeignStore,
  overrideFits,
  parseTextKey,
  specsFit,
  storesNamed,
  templateFits,
} from '../src/index.js';

/**
 * The rules of a text override: the keys, the format specifiers an app
 * string keeps, the placeholders a server text keeps, the store names a
 * build may show, and the texts nobody overrides.
 */

describe('text keys', () => {
  it('names app strings for every build, for one build, and the server’s texts', () => {
    expect(appTextKey('deck_filters')).toBe('app.deck_filters');
    expect(appTextKey('store_name', 'bazaar')).toBe('app.bazaar.store_name');
    expect(parseTextKey('app.deck_filters')).toEqual({ kind: 'app', name: 'deck_filters', store: null });
    expect(parseTextKey('app.play.store_name')).toEqual({ kind: 'app', name: 'store_name', store: 'play' });
    expect(parseTextKey('push.match.title')).toEqual({ kind: 'server', key: 'push.match.title' });
    expect(parseTextKey('catalog.intention.serious')).toEqual({ kind: 'server', key: 'catalog.intention.serious' });
    for (const bad of ['app.', 'app.Deck', 'app.ios.store_name', 'app.play.store.name', 'deck_filters', 'other.key', 'App.x', 'app.play.']) {
      expect(parseTextKey(bad), bad).toBeNull();
    }
  });

  it('locks the consent, legal, deletion and payment texts in every build', () => {
    for (const key of ['app.paywall_terms', 'app.bazaar.paywall_terms', 'app.privacy_only_us_1', 'app.delete_confirm', 'app.paywall_renew_monthly', 'app.settings_delete', 'app.onboarding_rules_title', 'app.play.manage_subscription']) {
      expect(isLockedText(key), key).toBe(true);
    }
    for (const key of ['app.deck_filters', 'app.paywall_title', 'push.match.title', 'catalog.report.spam']) expect(isLockedText(key), key).toBe(false);
  });

  it('locks the age confirmation, the restore screen, the billing line of a restriction and the prices on buy buttons', () => {
    for (const key of [
      'app.onboarding_birthday_confirm_title',
      'app.onboarding_birthday_confirm_body',
      'app.restore_title',
      'app.restore_body',
      'app.restore_body_date',
      'app.restore_action',
      'app.restricted_billing',
      'app.paywall_cta',
      'app.packs_buy',
      'app.bazaar.packs_buy_store_price',
    ]) {
      expect(isLockedText(key), key).toBe(true);
    }
    // Neighbours of those names stay open.
    for (const key of ['app.onboarding_birthday_title', 'app.paywall_restore', 'app.restricted_appeal_title', 'app.packs_title_boost']) expect(isLockedText(key), key).toBe(false);
  });
});

describe('format specifiers', () => {
  it('reads positional and ordinary specifiers, a literal percent, and refuses anything else', () => {
    expect(formatSpecs('%1$s, from %2$s')).toEqual([
      { index: 1, conversion: 's' },
      { index: 2, conversion: 's' },
    ]);
    expect(formatSpecs('%s of %d')).toEqual([
      { index: 1, conversion: 's' },
      { index: 2, conversion: 'd' },
    ]);
    expect(formatSpecs('100%% sure')).toEqual([]);
    expect(formatSpecs('no specifiers')).toEqual([]);
    expect(formatSpecs('50% off')).toBeNull();
    expect(formatSpecs('%x')).toBeNull();
    expect(formatSpecs('%1$s and %s')).toBeNull();
  });

  it('lets an override use the arguments its default has, in any order, each as the same conversion', () => {
    const base = formatSpecs('%1$s, from %2$d')!;
    expect(specsFit(formatSpecs('from %2$d: %1$s')!, base)).toBe(true);
    expect(specsFit(formatSpecs('only %1$s')!, base)).toBe(true);
    expect(specsFit(formatSpecs('%3$s')!, base)).toBe(false);
    expect(specsFit(formatSpecs('%2$s')!, base)).toBe(false);
  });
});

describe('store names', () => {
  it('finds the stores a text names, in English and Persian, and markets of neither build', () => {
    expect([...storesNamed('Get it on Google Play')]).toEqual(['play']);
    expect([...storesNamed('از کافه‌بازار بگیرید')]).toEqual(['bazaar']);
    expect([...storesNamed('Rate us on Myket')]).toEqual(['other']);
    expect([...storesNamed('Filters')]).toEqual([]);
  });

  it('reads a store name split by an invisible character, or written in compatibility forms', () => {
    for (const hidden of ['\u200b', '\u200d', '\u2060', '\ufeff', '\u00ad', '\u202a', '\u2066', '\u200c', '\u200e']) {
      expect([...storesNamed(`Rate us on Google${hidden}Play`)], JSON.stringify(hidden)).toEqual(['play']);
      expect([...storesNamed(`Cafe${hidden}Bazaar`)], JSON.stringify(hidden)).toEqual(['bazaar']);
      expect([...storesNamed(`Goo${hidden}gle Play`)], JSON.stringify(hidden)).toEqual(['play']);
    }
    // Full-width letters read as the name.
    expect([...storesNamed('Ｇｏｏｇｌｅ Ｐｌａｙ')]).toEqual(['play']);
    expect(namesForeignStore('Google\u00adPlay', ['play', 'bazaar'])).toBe(true);
  });

  it('allows a store’s name only in a text that reaches that store’s build alone', () => {
    expect(namesForeignStore('Get it on Google Play', ['play'])).toBe(false);
    expect(namesForeignStore('Get it on Google Play', ['bazaar'])).toBe(true);
    expect(namesForeignStore('Get it on Google Play', ['play', 'bazaar'])).toBe(true);
    expect(namesForeignStore('کافه‌بازار', ['bazaar'])).toBe(false);
    expect(namesForeignStore('Cafe Bazaar or the App Store', ['bazaar'])).toBe(true);
    expect(namesForeignStore('Filters', ['play', 'bazaar'])).toBe(false);
  });
});

describe('an override', () => {
  const app = (value: string, defaultText = 'Sent to %1$s.', extra: Partial<Parameters<typeof checkOverride>[0]> = {}) =>
    checkOverride({ defaultText, value, kind: 'android', max: 1000, reaches: ['play', 'bazaar'], ...extra });
  const push = (value: string, defaultText = 'You and {name} matched.') => checkOverride({ defaultText, value, kind: 'template', max: 300, reaches: ['play', 'bazaar'] });

  it('is stored when it keeps its default’s parts', () => {
    expect(app('We sent it to %1$s.')).toEqual({ ok: true });
    expect(app('Sent.')).toEqual({ ok: true });
    expect(app('Welcome to {appName}', 'Welcome')).toEqual({ ok: true });
    expect(push('{name} likes you too.')).toEqual({ ok: true });
    expect(push('A new match.')).toEqual({ ok: true });
  });

  it('is refused with the first rule it breaks', () => {
    const cases: [ReturnType<typeof checkOverride>, string][] = [
      [app('  '), 'empty'],
      [app('x'.repeat(1001)), 'too_long'],
      [app('Sent\nto %1$s'), 'ok'],
      [app('Sent\u0007to %1$s'), 'control_chars'],
      [app('Sent\u200bto %1$s'), 'control_chars'],
      [app('Sent\u2060to %1$s'), 'control_chars'],
      [app('Sent\u2063to %1$s'), 'control_chars'],
      [app('\ufeffSent to %1$s'), 'control_chars'],
      [app('Sent \u202eto %1$s'), 'control_chars'],
      [app('Sent \u2067to %1$s'), 'control_chars'],
      [app('Sent \u2069to %1$s'), 'control_chars'],
      [app('پیام\u200cها به %1$s'), 'ok'],
      [app('\u200fبه %1$s\u200e'), 'ok'],
      [push('{name} on Google\u00adPlay'), 'store_named'],
      [app('Sent to %1$s'), 'control_chars'],
      [app('Sent to %1$s.'), 'same_as_default'],
      [app('Gönderildi', 'Sent to %1$s.', { localeDefault: 'Gönderildi' }), 'same_as_default'],
      [app('Sent to %2$s.'), 'format_invalid'],
      [app('Sent to %1$d.'), 'format_invalid'],
      [app('Sent to 100% of %1$s'), 'format_invalid'],
      [push('You matched {first}.'), 'placeholder_unknown'],
      [push('{name} on Google Play'), 'store_named'],
      [app('Sent to %1$s on Cafe Bazaar'), 'store_named'],
    ];
    for (const [result, code] of cases) expect(result.ok ? 'ok' : result.code).toBe(code);
    // One build only: its own store may be named.
    expect(app('Sent to %1$s on Cafe Bazaar', 'Sent to %1$s.', { reaches: ['bazaar'] })).toEqual({ ok: true });
  });

  it('is used by the app and the worker only when it still fits (a row written by hand included)', () => {
    expect(overrideFits('We sent it to %1$s.', 'Sent to %1$s.', 1000)).toBe(true);
    expect(overrideFits('Sent to %2$s.', 'Sent to %1$s.', 1000)).toBe(false);
    expect(overrideFits('x'.repeat(11), 'Sent', 10)).toBe(false);
    expect(templateFits('{count} new likes', '{count} people like you.', 300)).toBe(true);
    expect(templateFits('{sender} wrote', 'Sent you a message.', 300)).toBe(false);
    expect(templateFits(' ', 'New like', 120)).toBe(false);
  });

  it('keeps the number of a sentence with a number, wherever it stands', () => {
    const counted = (value: string) => app(value, '%1$s super likes a week', { counted: true });
    expect(counted('Every week %1$s golden likes')).toEqual({ ok: true });
    expect(counted('Super likes every week')).toEqual({ ok: false, code: 'number_missing' });
    // The number as another conversion, or another number, is a broken format first.
    expect(counted('%1$d super likes a week')).toEqual({ ok: false, code: 'format_invalid' });
    expect(app('Lots of them', 'You have %1$s', { counted: true })).toEqual({ ok: false, code: 'number_missing' });
    // A sentence of two keeps both; a text without a number has none to keep.
    expect(app('%2$s of them', '%1$s of %2$s', { counted: true })).toEqual({ ok: false, code: 'number_missing' });
    expect(app('%2$s, %1$s', '%1$s of %2$s', { counted: true })).toEqual({ ok: true });
    expect(app('Search', 'Filters', { counted: true })).toEqual({ ok: true });
    expect(overrideFits('Super likes every week', '%1$s super likes a week', 1000)).toBe(true);
    expect(overrideFits('Super likes every week', '%1$s super likes a week', 1000, true)).toBe(false);
    expect(overrideFits('%1$s golden likes', '%1$s super likes a week', 1000, true)).toBe(true);
  });

  it('shows the panel what it must keep', () => {
    expect(keptParts('%1$s, from %2$s', 'android')).toEqual(['%1$s', '%2$s']);
    expect(keptParts('Welcome to {appName}, %1$s', 'android')).toEqual(['%1$s', '{appName}']);
    expect(keptParts('You and {name} matched.', 'template')).toEqual(['{name}']);
    expect(keptParts('Filters', 'android')).toEqual([]);
  });
});
