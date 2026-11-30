import type { PushText } from '@app/shared';
import { statementCounter } from '@app/db';
import { pushText } from '@app/shared/server';

/**
 * The text of the pushes the worker sends, in the person's language (fa,
 * en, tr; anything else gets English). Generic unless the person turned
 * previews on; with previews, a match and a message name the other person
 * by first name only, and a message shows the start of a text (never one
 * that holds a link, an e-mail address or a phone number). A like never
 * names anyone (who liked is what a plan pays for); a message request is
 * always generic (the sender is not someone the person chose).
 */

export type PushLocale = 'fa' | 'en' | 'tr';

export function pushLocale(locale: string | null | undefined): PushLocale {
  const base = (locale ?? '').slice(0, 2).toLowerCase();
  return base === 'fa' || base === 'tr' ? base : 'en';
}

/**
 * The words are the shared push templates (`pushTemplates`: the app's own
 * notification and chat words, «مچ» for a match and «لایک» for a like in
 * Persian), each overridable per language from the panel (`push.*` texts);
 * `overrides` are the panel's texts of the person's language, already
 * checked (`usablePushOverrides`, read by `pushOverridesOf`).
 */
export type PushOverrides = Readonly<Record<string, string>> | undefined;

/** The panel's push texts per language: from the worker's settings, outside the job's statement tally; none when they cannot be read (the defaults are sent). */
export async function pushOverridesOf(source: { get(): Promise<{ pushTexts: ReadonlyMap<string, Readonly<Record<string, string>>> }> }, log: { warn(obj: unknown, msg: string): void }): Promise<ReadonlyMap<string, Readonly<Record<string, string>>>> {
  try {
    return (await statementCounter.detached(() => source.get())).pushTexts;
  } catch (error) {
    log.warn({ err: error }, 'push: the panel texts could not be read; the defaults are sent');
    return new Map();
  }
}

/** What a push may show of a text: this many characters, on one line. */
export const PREVIEW_MAX_CHARS = 100;

/** Links, e-mail addresses and phone numbers (Latin, Persian and Arabic digits). */
const CONTACT = [
  /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]{2,}\.(com|net|org|ir|me|io|app|link|ly|to|gg|info|xyz|site)\b/i,
  /[^\s@]+@[^\s@]+\.[^\s@]{2,}/,
  /(?:[+0-9۰-۹٠-٩][\s().-]{0,2}){7,}/,
];

/**
 * The start of a text as a push may show it: control characters and line
 * breaks folded into single spaces, cut at PREVIEW_MAX_CHARS. Undefined when
 * nothing is left, or when the text holds something a lock screen or
 * Google's servers must not carry (a link, an e-mail address, a phone
 * number): the push then says only that a message came.
 */
export function pushPreview(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // eslint-disable-next-line no-control-regex
  const folded = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!folded || CONTACT.some((pattern) => pattern.test(folded))) return undefined;
  const chars = [...folded];
  return chars.length > PREVIEW_MAX_CHARS ? `${chars.slice(0, PREVIEW_MAX_CHARS - 1).join('')}…` : folded;
}

/** A first name as a push may show it: letters (and marks, joiners, apostrophes, dots, hyphens) only. */
const NAME = /^(?:[\p{L}\p{M}'’.-]|\u200c|\u200d)+$/u;

/**
 * The first name of a display name, kept short: what a push may show of a
 * person. Empty for anything that is not plainly a name (digits, an e-mail
 * address, a phone number, symbols): the push then uses its generic text.
 */
export function firstName(name: string): string {
  const first = name.trim().split(/\s+/u)[0] ?? '';
  if (!NAME.test(first) || CONTACT.some((pattern) => pattern.test(first))) return '';
  return [...first].slice(0, 40).join('');
}

const NUMBER_LOCALE: Record<PushLocale, string> = { en: 'en-US', fa: 'fa-IR', tr: 'tr-TR' };

export function matchText(locale: PushLocale, previews: boolean, peerName: string | undefined, overrides?: PushOverrides): PushText {
  const name = peerName ? firstName(peerName) : '';
  return {
    title: pushText('push.match.title', locale, overrides),
    body: previews && name ? pushText('push.match.named', locale, overrides, { name }) : pushText('push.match.body', locale, overrides),
  };
}

export function likeText(locale: PushLocale, total: number, overrides?: PushOverrides): PushText {
  const title = pushText('push.like.title', locale, overrides);
  if (total <= 1) return { title, body: pushText('push.like.one', locale, overrides) };
  return { title, body: pushText('push.like.many', locale, overrides, { count: new Intl.NumberFormat(NUMBER_LOCALE[locale]).format(total) }) };
}

/**
 * A new message: generic without previews; with them, the sender's first
 * name as the title and the start of a text as the body (or "sent you a
 * message" for anything else, or a text a push must not show).
 */
export function messageText(locale: PushLocale, previews: boolean, senderName: string | undefined, preview: string | undefined, overrides?: PushOverrides): PushText {
  const name = senderName ? firstName(senderName) : '';
  if (!previews || !name) return { title: pushText('push.message.title', locale, overrides), body: pushText('push.message.body', locale, overrides) };
  return { title: name, body: pushPreview(preview) ?? pushText('push.message.sent', locale, overrides) };
}

/** A message request: always generic. */
export function requestText(locale: PushLocale, overrides?: PushOverrides): PushText {
  return { title: pushText('push.request.title', locale, overrides), body: pushText('push.request.body', locale, overrides) };
}

/** An answer from the support team: always generic (the answer itself is read in the app). */
export function supportText(locale: PushLocale, overrides?: PushOverrides): PushText {
  return { title: pushText('push.support.title', locale, overrides), body: pushText('push.support.body', locale, overrides) };
}
