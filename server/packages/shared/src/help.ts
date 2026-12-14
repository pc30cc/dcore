import { z } from 'zod';
import { helpTopic, type AppStore, type HelpTopic } from './codes.js';
import { locales, type Locale } from './localeBasics.js';
import { storesNamed, namesForeignStore } from './texts.js';

/**
 * The help page's articles (`help_articles`, 0060): their limits, the
 * stored form of their texts and the rule on store names. Shared by the API
 * (which refuses a bad save and builds `GET /v1/help`) and the panel (inline
 * errors, the preview).
 */

export const HELP_LIMITS = {
  questionMax: 160,
  answerMax: 4_000,
  /** Published articles at once (a trigger refuses the next). */
  publishedMax: 300,
  /** Rows one panel list reads, and articles one order names. */
  listMax: 1_000,
} as const;

/** Seconds a built `GET /v1/help` document stays in kv-cache. */
export const HELP_CACHE_SECONDS = 7 * 86_400;
/** `Cache-Control: max-age` of `GET /v1/help`. */
export const HELP_MAX_AGE_SECONDS = 3_600;
/** The language a missing translation falls back to. */
export const HELP_FALLBACK_LOCALE: Locale = 'en';

/** The topics in the order the app shows them (their codes' order). */
export const helpTopicOrder: readonly HelpTopic[] = [...helpTopic.names].sort((a, b) => helpTopic.code(a) - helpTopic.code(b));

/** `help_articles.texts` as stored: a question and an answer per language. */
export const helpTextsStoredSchema = z.partialRecord(z.enum(locales), z.object({ question: z.string(), answer: z.string() }));
export type HelpTextsStored = z.infer<typeof helpTextsStoredSchema>;

/** The languages an article is written in (a question and an answer both present). */
export function helpLanguages(texts: HelpTextsStored): Locale[] {
  return locales.filter((locale) => {
    const text = texts[locale];
    return text !== undefined && text.question.trim() !== '' && text.answer.trim() !== '';
  });
}

/**
 * Whether an article's text names a store it may not: an article of the
 * subscriptions topic made for one store may name that store; any other
 * article names none.
 */
export function helpTextNamesStore(text: string, topic: HelpTopic, store: AppStore | null): boolean {
  if (topic === 'subscriptions' && store !== null) return namesForeignStore(text, [store]);
  return storesNamed(text).size > 0;
}
