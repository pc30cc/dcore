import type { MessageCaution } from '../../api/common.js';
import { messageFlags, messageKind } from '../../codes.js';

/**
 * The risky patterns of a text message, named by the caution they give, in
 * the order a caution tries them. Any match sets flag 1 on the send; the
 * wire's `caution` names the first category that matches.
 *
 * - money: money and crypto words;
 * - link: a web address, or a domain under a listed top-level domain (not
 *   the domain part of an e-mail address, which is `contact`);
 * - contact: a phone number (Latin, Persian or Arabic digits), not an
 *   amount written in thousands groups, or an e-mail address.
 *
 * None has the `g` flag, so `test()` keeps no state between calls.
 */

export type RiskyCategory = Exclude<MessageCaution, 'harsh'>;

/** The categories in the order a caution picks them. */
export const riskyCategories = ['money', 'link', 'contact'] as const satisfies readonly RiskyCategory[];

const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

// Digits of the phone pattern: Latin, Persian (U+06F0-06F9) and Arabic-Indic (U+0660-0669).
const DIGIT = '[0-9\\u06f0-\\u06f9\\u0660-\\u0669]';
const LEADING = '[1-9\\u06f1-\\u06f9\\u0661-\\u0669]';
/**
 * An amount written in thousands groups: 1-3 digits (not a leading zero)
 * then two or more groups of exactly three, after `.`, `,`, a space or the
 * Arabic thousands separator (U+066C), perhaps with a decimal part of one
 * or two digits, and no digit after it. "100.000.000", "1,000,000,000.50",
 * "۱۰۰٬۰۰۰٬۰۰۰"; never "0912 123 4567" (a group of four) or "+90 532 ..." (a
 * plus).
 */
const AMOUNT = `${LEADING}${DIGIT}{0,2}(?:[\\s.,\\u066c]${DIGIT}{3}){2,}(?:[.,\\u066b]${DIGIT}{1,2})?(?![\\s.,\\u066b\\u066c-]?${DIGIT})`;
/**
 * Nine or more digits, each perhaps followed by a space, a dot or a dash,
 * from the start of a number (no digit, alone or before one separator,
 * right before it), unless the number is an {@link AMOUNT}.
 */
const PHONE = new RegExp(`(?<!${DIGIT}[\\s.,\\u066c-]?)(?!${AMOUNT})(?:[+0-9\\u06f0-\\u06f9\\u0660-\\u0669][\\s.-]?){9,}`);

export const RISKY_PATTERNS: Readonly<Record<RiskyCategory, readonly RegExp[]>> = {
  money: [/\b(usdt|bitcoin|btc|crypto|wallet|iban|paypal|western union|gift ?card)\b/i],
  // The look-behind skips a domain right after `x@`: such a text always matches EMAIL, so the flag is unchanged.
  link: [/\bhttps?:\/\/|\bwww\.|(?<![^\s@]@[^\s@]*)\b[a-z0-9-]{2,}\.(com|net|org|ir|me|io|app|link|ly|to|gg)\b/i],
  contact: [PHONE, EMAIL],
};

/** The first category whose pattern matches the text, or null. */
export function riskyCategoryOf(text: string): RiskyCategory | null {
  for (const category of riskyCategories) {
    if (RISKY_PATTERNS[category].some((pattern) => pattern.test(text))) return category;
  }
  return null;
}

/** Whether a text matches any risky pattern (flag 1 on the send). */
export function riskyPattern(text: string): boolean {
  return riskyCategoryOf(text) !== null;
}

const TEXT = messageKind.code('text');
const RISKY = messageFlags.code('risky');
const HARSH = messageFlags.code('warned') | messageFlags.code('harsh');
const NO_BODY = messageFlags.code('hidden') | messageFlags.code('body_removed');

/**
 * The caution of a stored message as the wire carries it: only for a text
 * message that is not hidden, whose body was not removed and is not empty.
 * `harsh` for flag 4 or 128; else, with flag 1, the first category its body
 * matches; else none.
 */
export function cautionOf(m: { kind: number; flags: number; body: string | null }): MessageCaution | undefined {
  if (m.kind !== TEXT || (m.flags & NO_BODY) !== 0 || m.body === null || m.body === '') return undefined;
  if ((m.flags & HARSH) !== 0) return 'harsh';
  if ((m.flags & RISKY) === 0) return undefined;
  return riskyCategoryOf(m.body) ?? undefined;
}
