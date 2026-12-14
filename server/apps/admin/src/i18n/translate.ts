import { interpolate, type Locale } from '@app/shared';
import type { MessageKey } from './keys';
import { anyMessages, messagesOf } from './loaded';

export type TranslateValues = Readonly<Record<string, string | number>>;

/** Whether the panel has words for `key` (one built from a server value, `auditAction.${action}`). */
export function hasMessage(key: string): key is MessageKey {
  const table = anyMessages();
  return table !== undefined && Object.hasOwn(table, key);
}

/** `t` of the panel: the string for a key in the panel's language, placeholders filled. */
export type Translate = (key: MessageKey, values?: TranslateValues) => string;

/**
 * How to word a text that stays on screen (a notice, a refusal): called
 * when it is drawn, with the panel's language of that moment, by
 * <Worded>, whose `t` isolates each string value. State holds this, never
 * finished text, which would keep the language it was worded in.
 */
export type Wording = (t: Translate, locale: Locale) => string;

const FSI = '\u2068';
const PDI = '\u2069';

/** `text` in a first-strong isolate (U+2068 ... U+2069): a value with no sentence of its own around it (an API detail). */
export function isolate(text: string): string {
  return `${FSI}${text}${PDI}`;
}

/**
 * `values` with each string in a first-strong isolate (U+2068 ... U+2069).
 * The sentence keeps the direction of the element it is shown in; a value
 * in the other script (a Latin name in a Persian sentence, an API detail)
 * is laid out in its own direction, punctuation included, and counts as a
 * single neutral character for the sentence around it, so it moves none of
 * the sentence's punctuation. <Worded> draws each isolate as a <bdi>.
 */
export function isolateValues(values: TranslateValues): TranslateValues {
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(values)) out[name] = typeof value === 'string' ? isolate(value) : value;
  return out;
}

// ─── Plurals ──────────────────────────────────────────────────────────────

/** A plural choice of a template: `{count, plural, one {# admin} other {# admins}}` (ICU MessageFormat's plural, without nesting). */
interface PluralBlock {
  name: string;
  start: number;
  /** Just past its closing brace. */
  end: number;
  /** By selector: `one`, `other`, … or an exact `=0`. */
  branches: ReadonlyMap<string, string>;
}

const PLURAL_START = /\{([A-Za-z][A-Za-z0-9_]*)\s*,\s*plural\s*,/g;

/** The index of the brace that closes the one at `open`, or -1. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** The plural choices of a template, in order; a malformed one is left as text. */
function pluralBlocks(template: string): PluralBlock[] {
  const blocks: PluralBlock[] = [];
  for (const match of template.matchAll(PLURAL_START)) {
    const start = match.index;
    if (blocks.length > 0 && start < blocks[blocks.length - 1]!.end) continue;
    const close = closingBrace(template, start);
    if (close < 0) continue;
    const branches = new Map<string, string>();
    let at = start + match[0].length;
    while (at < close) {
      const selector = /^\s*(=\d+|[a-z]+)\s*\{/.exec(template.slice(at, close));
      if (!selector) break;
      const open = at + selector[0].length - 1;
      const end = closingBrace(template, open);
      if (end < 0 || end > close) break;
      branches.set(selector[1]!, template.slice(open + 1, end));
      at = end + 1;
    }
    if (branches.has('other')) blocks.push({ name: match[1]!, start, end: close + 1, branches });
  }
  return blocks;
}

/**
 * The number a value stands for: a number as is, a text by its digits (any script, grouping dropped); NaN when it has
 * none, or when it is a compact figure ("1M", «۱ میلیون»: a letter in it), which is no exact count (its form is `other`).
 */
function countOf(value: string | number | undefined): number {
  if (typeof value === 'number') return value;
  if (value === undefined || /\p{L}/u.test(value)) return Number.NaN;
  const digits = value.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\D/g, '');
  return digits === '' ? Number.NaN : Number(digits);
}

const pluralRules = new Map<Locale, Intl.PluralRules>();

/** The branch of a plural choice for `value`: an exact `=n` first, then the language's category, else `other`. */
function branchOf(block: PluralBlock, value: string | number | undefined, locale: Locale): string {
  const n = countOf(value);
  if (Number.isFinite(n)) {
    const exact = block.branches.get(`=${n}`);
    if (exact !== undefined) return exact;
    let rules = pluralRules.get(locale);
    if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)));
    const branch = block.branches.get(rules.select(n));
    if (branch !== undefined) return branch;
  }
  return block.branches.get('other')!;
}

/** A template split into its text outside plural choices (each one left as `{name, plural}`) and the choices themselves (the i18n guards read both). */
export function pluralParts(template: string): { outside: string; plurals: { name: string; branches: Readonly<Record<string, string>> }[] } {
  let outside = '';
  let at = 0;
  const plurals: { name: string; branches: Readonly<Record<string, string>> }[] = [];
  for (const block of pluralBlocks(template)) {
    outside += `${template.slice(at, block.start)}{${block.name}, plural}`;
    plurals.push({ name: block.name, branches: Object.fromEntries(block.branches) });
    at = block.end;
  }
  return { outside: outside + template.slice(at), plurals };
}

/**
 * The names a template fills: its `{name}` placeholders, a plural choice's
 * own value and the placeholders in its branches, each once (the i18n test
 * holds every language to English's).
 */
export function placeholderNames(template: string): string[] {
  const { outside, plurals } = pluralParts(template);
  const text = [outside, ...plurals.flatMap((plural) => Object.values(plural.branches))].join(' ');
  const names = [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((match) => match[1]!);
  return [...new Set([...names, ...plurals.map((plural) => plural.name)])].sort();
}

/** `template` with its plural choices made (`#` is the value as written) and its placeholders filled. */
export function formatMessage(template: string, locale: Locale, values: TranslateValues = {}, appName = ''): string {
  const strings: Record<string, string> = { appName };
  let digits: Intl.NumberFormat | undefined;
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'number') {
      digits ??= new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 3 });
      strings[name] = digits.format(value);
    } else strings[name] = value;
  }
  let chosen = '';
  let at = 0;
  for (const block of pluralBlocks(template)) {
    const text = strings[block.name] ?? `{${block.name}}`;
    chosen += template.slice(at, block.start) + branchOf(block, values[block.name], locale).replaceAll('#', text);
    at = block.end;
  }
  return interpolate(chosen + template.slice(at), strings);
}

/**
 * The string for `key` in `locale`, placeholders filled; English when a
 * locale lacks it, the key itself when no table has it. A number
 * placeholder is written in the locale's digits, without grouping (a
 * counter, a version, a count). A plural choice picks its branch by the
 * value's number (a number, or a text holding one, such as a count already
 * written with grouping).
 */
export function translate(locale: Locale, key: MessageKey, values: TranslateValues = {}, appName = ''): string {
  const template: string | undefined = messagesOf(locale)?.[key] || messagesOf('en')?.[key];
  // A key built from a server value this build has no words for (a newer API): the key, never a crash.
  if (template === undefined) return key;
  return formatMessage(template, locale, values, appName);
}
