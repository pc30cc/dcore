// Builds src/server/texts/appTexts.generated.ts from the Android app's string
// resources (main, bazaar and play; en, fa and tr), so the API, whose image is
// built from server/ alone, knows every text the panel may override and its
// defaults. `node scripts/app-texts.mjs` writes the file; `--check` exits 1
// when it is out of date. The appTexts test runs the same comparison.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SHARED_ROOT = join(here, '..');
export const ANDROID_SRC = join(SHARED_ROOT, '../../../android/app/src');
export const GENERATED = join(SHARED_ROOT, 'src/server/texts/appTexts.generated.ts');

/** The source sets of the app and the store each one belongs to. */
const SOURCE_SETS = [
  ['main', null],
  ['play', 'play'],
  ['bazaar', 'bazaar'],
];
const LOCALES = [
  ['en', 'values'],
  ['fa', 'values-fa'],
  ['tr', 'values-tr'],
];

/** The panel's group of each resource file. */
export const FILE_GROUPS = {
  'strings.xml': 'general',
  'strings_auth.xml': 'auth',
  'strings_onboarding.xml': 'onboarding',
  'strings_deck.xml': 'deck',
  'strings_chat.xml': 'chat',
  'strings_call.xml': 'calls',
  'strings_account.xml': 'account',
  'strings_paywall.xml': 'paywall',
  'strings_ui.xml': 'ui',
  'strings_push.xml': 'notifications',
  'strings_store.xml': 'store',
  'strings_bazaar.xml': 'store',
  'strings_support.xml': 'support',
  'strings_poem.xml': 'poem',
  'strings_verify.xml': 'verify',
  'strings_hide.xml': 'hide',
  'strings_hints.xml': 'hints',
  'strings_invite.xml': 'invite',
  'strings_places.xml': 'places',
  'strings_social.xml': 'social',
};

/** Resources the panel never offers: registered with the system once (notification channels). */
export function excludedName(name) {
  return name.startsWith('push_channel_');
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** A resource value as the app shows it (Android's escapes and XML entities undone). */
export function resourceText(raw, where) {
  if (/<[a-zA-Z/!]/.test(raw)) throw new Error(`${where}: markup inside a string is not supported`);
  let text = raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (all, name) => {
    if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    if (!(name in ENTITIES)) throw new Error(`${where}: unknown entity ${all}`);
    return ENTITIES[name];
  });
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  return text.replace(/\\(.)/g, (all, char) => {
    if (char === 'n') return '\n';
    if (char === 't') return '\t';
    if (char === "'" || char === '"' || char === '\\' || char === '@' || char === '?') return char;
    if (char === 'u') return all;
    throw new Error(`${where}: unknown escape ${all}`);
  });
}

const STRING = /<string\s+name="([a-z][a-z0-9_]*)"([^>]*)>([\s\S]*?)<\/string>/g;
const PLURALS = /<plurals\s+name="([a-z][a-z0-9_]*)"([^>]*)>([\s\S]*?)<\/plurals>/g;
const ITEM = /<item\s+quantity="([a-z]+)"\s*>([\s\S]*?)<\/item>/g;

/** The name of a counted sentence's own words for one (`paywall_likes__one`); the sentence itself (`paywall_likes`) is for every other number. */
export const ONE = '__one';

/** The file without its comments; one that is never closed is a broken file. */
function withoutComments(xml) {
  const [first, ...rest] = xml.split('<!--');
  return first + rest.map((part) => {
    const end = part.indexOf('-->');
    if (end < 0) throw new Error('a comment is never closed');
    return part.slice(end + 3);
  }).join('');
}

function readStrings(file) {
  const xml = withoutComments(readFileSync(file, 'utf8'));
  const out = new Map();
  for (const match of xml.matchAll(STRING)) {
    const [, name, attributes, raw] = match;
    if (/translatable\s*=\s*"false"/.test(attributes)) continue;
    if (excludedName(name)) continue;
    out.set(name, resourceText(raw, `${file} ${name}`));
  }
  return out;
}

/**
 * The sentences with a number (`<plurals>`), as two texts: the one for any
 * number, and, where it is worded another way for one, `<name>__one`. The
 * languages of this app tell only one from the rest; another form would be a
 * sentence the panel does not know, so it is refused here.
 */
function readPlurals(file) {
  const xml = withoutComments(readFileSync(file, 'utf8'));
  const out = new Map();
  for (const match of xml.matchAll(PLURALS)) {
    const [, name, attributes, raw] = match;
    if (/translatable\s*=\s*"false"/.test(attributes)) continue;
    if (excludedName(name)) continue;
    const forms = {};
    for (const [, quantity, text] of raw.matchAll(ITEM)) {
      if (quantity !== 'one' && quantity !== 'other') throw new Error(`${file} ${name}: the form "${quantity}" is not known to the panel`);
      forms[quantity] = resourceText(text, `${file} ${name} ${quantity}`);
    }
    if (forms.other === undefined) throw new Error(`${file} ${name}: no words for any number (quantity "other")`);
    out.set(name, { one: forms.one ?? forms.other, other: forms.other });
  }
  return out;
}

/**
 * Every overridable string: `{ name: { g, count?, main?, play?, bazaar? } }`,
 * each part `{ en, fa, tr }` (a flavor part only where that build has its own
 * value). `count` marks a sentence with a number: `other` its words for any
 * number, `one` its words for one, listed only where a language words them
 * another way.
 */
export function readAppTexts(androidSrc = ANDROID_SRC) {
  const entries = new Map();
  for (const [set, store] of SOURCE_SETS) {
    const base = join(androidSrc, set, 'res', 'values');
    let files;
    try {
      files = readdirSync(base).filter((name) => /^strings.*\.xml$/.test(name));
    } catch {
      continue;
    }
    for (const fileName of files.sort()) {
      const group = FILE_GROUPS[fileName];
      if (!group) throw new Error(`${set}/${fileName}: no text group for this file (add it to FILE_GROUPS and appTextGroups)`);
      const perLocale = LOCALES.map(([locale, dir]) => [locale, join(androidSrc, set, 'res', dir, fileName)]);
      const add = (name, texts, count) => {
        const entry = entries.get(name) ?? { g: group, ...(count && { count }) };
        const part = store ?? 'main';
        if (entry[part]) throw new Error(`${name}: defined twice in ${set}`);
        entry[part] = texts;
        entries.set(name, entry);
      };
      const inEveryLocale = (read) => {
        const all = perLocale.map(([locale, file]) => [locale, read(file)]);
        return [...all[0][1].keys()].map((name) => [
          name,
          Object.fromEntries(
            all.map(([locale, texts]) => {
              const value = texts.get(name);
              if (value === undefined) throw new Error(`${set}/${fileName} ${name}: no ${locale} text`);
              return [locale, value];
            }),
          ),
        ]);
      };
      for (const [name, texts] of inEveryLocale(readStrings)) add(name, texts);
      for (const [name, forms] of inEveryLocale(readPlurals)) {
        const of = (form) => Object.fromEntries(Object.entries(forms).map(([locale, words]) => [locale, words[form]]));
        add(name, of('other'), 'other');
        if (Object.values(forms).some((words) => words.one !== words.other)) add(`${name}${ONE}`, of('one'), 'one');
      }
    }
  }
  return Object.fromEntries([...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function renderAppTexts(entries) {
  const lines = [
    '// Generated by `pnpm --filter @app/shared texts:sync` from the app\'s string resources. Do not edit.',
    "import type { AppTextEntry } from './catalogue.js';",
    '',
    '/** Every string of the app the panel may override, with its defaults per build (main, play, bazaar) and language. */',
    'export const appTexts: Readonly<Record<string, AppTextEntry>> = {',
  ];
  for (const [name, entry] of Object.entries(entries)) lines.push(`  ${name}: ${JSON.stringify(entry)},`);
  lines.push('};', '');
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = renderAppTexts(readAppTexts());
  if (process.argv.includes('--check')) {
    const current = readFileSync(GENERATED, 'utf8');
    if (current !== text) {
      console.error('appTexts.generated.ts is out of date: run `pnpm --filter @app/shared texts:sync`');
      process.exit(1);
    }
  } else {
    writeFileSync(GENERATED, text);
    console.log(`wrote ${Object.keys(JSON.parse(JSON.stringify(readAppTexts()))).length} texts`);
  }
}
