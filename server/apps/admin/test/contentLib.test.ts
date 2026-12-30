// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  auditedText,
  auditedTextName,
  contentName,
  countText,
  fieldFormOf,
  fieldProblems,
  fieldUpdateBody,
  previewParts,
  rangeText,
  settleField,
  storeToWriteFor,
  storeValues,
  textIssue,
  variantKey,
  variantsOf,
  wholeNumber,
} from '../src/lib/content';
import { field, height, override, text } from './contentFixtures';

describe('the field form', () => {
  it('keeps the rules that tie the switches together', () => {
    const textField = settleField({ ...fieldFormOf(null), kind: 'text', filterable: true, premiumFilter: true });
    expect([textField.public, textField.filterable, textField.premiumFilter]).toEqual([false, false, false]);
    const number = settleField({ ...fieldFormOf(null), kind: 'number', filterable: true });
    expect(number.filterable).toBe(false);
    expect(settleField({ ...number, heightFilter: true, filterable: true }).filterable).toBe(true);
    expect(settleField({ ...fieldFormOf(null), required: true, sensitive: true }).required).toBe(false);
    expect(settleField({ ...fieldFormOf(null), kind: 'country', required: true }).required).toBe(false);
    expect(settleField({ ...fieldFormOf(null), kind: 'place', required: true }).required).toBe(false);
  });

  it('reads whole numbers typed in any digits, a minus sign included', () => {
    expect(wholeNumber('۱۴۰')).toBe(140);
    expect(wholeNumber('\u200e−۵')).toBe(-5);
    expect(wholeNumber('12.5')).toBeNull();
    expect(wholeNumber('')).toBeNull();
  });

  it('marks what the server would refuse, at its part', () => {
    const form = { ...fieldFormOf(null), key: '1bad', kind: 'number' as const, min: '220', max: '140' };
    expect(fieldProblems(form, true)).toEqual({ key: { key: 'content.fields.error.key' }, labels: { key: 'content.error.faOrEn' }, range: { key: 'content.problem.rangeInvalid' } });
    const choice = { ...fieldFormOf(null), key: 'smoking', labels: { fa: '', en: 'Smoking', tr: '' }, options: [{ id: null, key: 'n', labels: { fa: '', en: 'Never', tr: '' }, active: false }] };
    expect(fieldProblems(choice, true)).toEqual({ options: { key: 'content.problem.optionsRequired' } });
    expect(fieldProblems({ ...choice, kind: 'multi', maxChoices: '۴۰', options: [{ ...choice.options[0]!, active: true }] }, true)).toEqual({ maxChoices: { key: 'content.fields.error.maxChoices', values: { min: 1, max: 30 } } });
  });

  it('sends only what moved, on the revision it was opened on; nothing when nothing moved', () => {
    const saved = field(1);
    expect(fieldUpdateBody(fieldFormOf(saved), saved)).toBeNull();
    expect(fieldUpdateBody({ ...fieldFormOf(saved), required: true }, saved)).toEqual({ baseRev: 3, required: true });
    const tall = height();
    expect(fieldUpdateBody({ ...fieldFormOf(tall, (n) => new Intl.NumberFormat('fa', { useGrouping: false }).format(n)), max: '۲۳۰' }, tall)).toEqual({ baseRev: 3, max: 230 });
    // A sensitive field is never sent back to not sensitive.
    const sensitive = field(2, { sensitive: true });
    expect(fieldUpdateBody({ ...fieldFormOf(sensitive), sensitive: false }, sensitive)).toBeNull();
  });

  it('writes a range with its unit in the panel’s digits', () => {
    expect(rangeText(140, 220, 'cm', 'en')).toBe('140–220 cm');
    expect(rangeText(140, 220, 'cm', 'fa')).toBe('۱۴۰–۲۲۰ سانتی‌متر');
    expect(rangeText(1, 10, null, 'en')).toBe('1–10');
  });
});

describe('a text override', () => {
  it('is checked as the server checks it', () => {
    const block = text('app.chat_block_title');
    expect(textIssue(block, 'all', 'Block %1$s now?')).toBeNull();
    expect(textIssue(block, 'all', 'Block %2$s now?')).toBe('format_invalid');
    expect(textIssue(block, 'all', '100% sure, %1$s?')).toBe('format_invalid');
    expect(textIssue(block, 'all', 'Block %1$s?')).toBe('same_as_default');
    expect(textIssue(block, 'all', 'Rate %1$s on Google Play')).toBe('store_named');
    expect(textIssue(block, 'play', 'Rate %1$s on Google Play')).toBeNull();
    expect(textIssue(block, 'bazaar', 'Rate %1$s on Google Play')).toBe('store_named');
    expect(textIssue(block, 'all', 'Hi {appName} %1$s')).toBeNull();
    const push = text('push.match.named', { source: 'server', default: 'You and {name} matched.', placeholders: ['{name}'] });
    expect(textIssue(push, 'all', 'You and {other} matched.')).toBe('placeholder_unknown');
    // A sentence with a number keeps it; any other text may leave out what the app fills in.
    const likes = text('app.paywall_likes', { default: '%1$s people like you', count: 'other' });
    expect(textIssue(likes, 'all', 'People like you')).toBe('number_missing');
    expect(textIssue(likes, 'all', '%1$s hearts for you')).toBeNull();
    expect(textIssue(block, 'all', 'Block this person?')).toBeNull();
  });

  it('is offered per build only for an app text of both builds; locked and unknown texts have none to write', () => {
    expect(variantsOf(text('app.x'))).toEqual(['all', 'bazaar', 'play']);
    expect(variantsOf(text('app.store_name', { flavor: 'play' }))).toEqual(['all']);
    expect(variantsOf(text('push.match.title', { source: 'server' }))).toEqual(['all']);
    expect(variantKey(text('app.chat_list_browse'), 'bazaar')).toBe('app.bazaar.chat_list_browse');
    expect(storeToWriteFor(text('app.x'), 'On Cafe Bazaar')).toBe('bazaar');
    expect(storeToWriteFor(text('app.x'), 'On Cafe Bazaar or Google Play')).toBeNull();
    expect(storeToWriteFor(text('app.x'), 'On Myket')).toBeNull();
  });

  it('previews with the app’s name filled and what the app fills as chips', () => {
    expect(previewParts('Welcome to {appName}, %1$s: 100%%', 'Spark', 'android')).toEqual([
      { kind: 'text', text: 'Welcome to Spark, ' },
      { kind: 'slot', text: '%1$s' },
      { kind: 'text', text: ': 100%' },
    ]);
    expect(previewParts('{appName} {name}', null, 'template')).toEqual([
      { kind: 'slot', text: '{appName}' },
      { kind: 'text', text: ' ' },
      { kind: 'slot', text: '{name}' },
    ]);
  });

  it('is named in the audit log by its key and language', () => {
    expect(auditedText({ targetType: 'i18n_string', detail: { locale: 'fa', key: 'app.x' } })).toEqual({ locale: 'fa', key: 'app.x' });
    expect(auditedText({ targetType: 'i18n_string', detail: { locale: 'de', key: 'app.x' } })).toBeNull();
    expect(auditedText({ targetType: 'prompt', detail: null })).toBeNull();
    expect(override('x').value).toBe('x');
  });
});

describe('names, counts and store texts', () => {
  const t = ((key: string, values?: Record<string, string | number>) => `${key}:${values?.['count'] ?? ''}`) as Parameters<typeof countText>[1];

  it('names an entry in the panel’s language, else as the app falls back: English, Persian, Turkish', () => {
    expect(contentName({ fa: 'ورزش', en: 'Exercise' }, 'tr', 'x')).toBe('Exercise');
    expect(contentName({ fa: 'ورزش', tr: 'Spor' }, 'en', 'x')).toBe('ورزش');
    expect(contentName({ tr: 'Spor' }, 'fa', 'x')).toBe('Spor');
    expect(contentName({}, 'fa', 'key')).toBe('key');
  });

  it('says "more than" for a count stopped at its cap and "about" for an estimate', () => {
    expect(countText({ count: 100000, estimate: false, capped: true }, t, 'en')).toBe('content.moreThan:100,000');
    expect(countText({ count: 5, estimate: true, capped: false }, t, 'en')).toBe('content.about:5');
    expect(countText({ count: 5, estimate: false, capped: false }, t, 'en')).toBe('5');
  });

  it('refuses the height filter on a sensitive field before sending', () => {
    const form = { ...fieldFormOf(null), key: 'height', kind: 'number' as const, labels: { fa: 'قد', en: '', tr: '' }, options: [], min: '100', max: '250', heightFilter: true, sensitive: true };
    expect(fieldProblems(form, true).height).toEqual({ key: 'content.problem.heightSensitive' });
    expect(fieldProblems({ ...form, sensitive: false }, true).height).toBeUndefined();
  });

  it('lists the texts one store’s build shows of its own, and names an audited text by its language’s name', () => {
    expect(storeValues(text('app.x', { storeOverrides: { bazaar: override('A'), play: override('B') } }))).toEqual([
      { store: 'bazaar', value: 'A' },
      { store: 'play', value: 'B' },
    ]);
    expect(storeValues(text('app.x'))).toEqual([]);
    expect(auditedTextName({ targetType: 'i18n_string', detail: { locale: 'fa', key: 'push.match.title' } })).toBe('push.match.title (فارسی)');
  });
});
