import type { Locale } from '@app/shared';
import type { Messages } from './keys';

/**
 * The strings of the languages loaded so far. Each language is a chunk of
 * its own (`catalog/<locale>.ts`), fetched when the panel first shows it:
 * the start waits for the first one (main.tsx), and a change of language
 * shows the new one once its chunk is in (I18nProvider). Every language
 * has the same keys, so any table answers whether a key exists.
 */

const tables: Partial<Record<Locale, Messages>> = {};
const pending: Partial<Record<Locale, Promise<Messages>>> = {};

const chunks: Readonly<Record<Locale, () => Promise<Messages>>> = {
  en: () => import('./catalog/en').then((module) => module.en),
  fa: () => import('./catalog/fa').then((module) => module.fa),
  tr: () => import('./catalog/tr').then((module) => module.tr),
};

/** The strings of `locale`, once loaded. */
export function messagesOf(locale: Locale): Messages | undefined {
  return tables[locale];
}

/** Any loaded table (they all have the same keys). */
export function anyMessages(): Messages | undefined {
  return tables.en ?? tables.fa ?? tables.tr;
}

/** Loads `locale`'s strings once; a failed load is tried again on the next call. */
export function loadMessages(locale: Locale): Promise<Messages> {
  const held = tables[locale];
  if (held) return Promise.resolve(held);
  pending[locale] ??= chunks[locale]().then(
    (table) => {
      tables[locale] = table;
      return table;
    },
    (error: unknown) => {
      delete pending[locale];
      throw error;
    },
  );
  return pending[locale];
}

/**
 * A change of language that shows only the latest choice: one whose strings
 * are already in shows at once; one still loading shows when they arrive,
 * unless another language was chosen meanwhile (a failed load shows nothing;
 * choosing it again tries again).
 */
export function latestSwitch(
  show: (locale: Locale) => void,
  load: (locale: Locale) => Promise<unknown> = loadMessages,
  has: (locale: Locale) => unknown = messagesOf,
): (next: Locale) => void {
  let latest: Locale | null = null;
  return (next) => {
    latest = next;
    if (has(next)) {
      show(next);
      return;
    }
    load(next).then(
      () => {
        if (latest === next) show(next);
      },
      () => undefined,
    );
  };
}

/** Puts a language's strings in place without a fetch (the tests, which hold every language at once). */
export function provideMessages(locale: Locale, table: Messages): void {
  tables[locale] = table;
}
