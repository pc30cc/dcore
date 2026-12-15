import type { MessageCaution } from '../../api/common.js';
import { messageFlags, messageKind } from '../../codes.js';

/**
 * The risky patterns of a text message, named by the caution they give, in
 * the order a caution tries them. Any match sets flag 1 on the send; the
 * wire's `caution` names the first category that matches. Each matcher
 * reads a copy of the text prepared once ({@link preparePatternText}).
 *
 * - money: money and crypto words (English, Persian, Turkish), a short
 *   request for money («قرض بده», "send me … dollars", «borç ver»), or
 *   payment details: a card number (16 digits that pass the Luhn check), an
 *   IBAN (also 24 digits right after «شبا», sheba or IBAN) or a crypto
 *   address;
 * - link: a web address, a messenger link (`t.me/`, `wa.me/`,
 *   `telegram.me/`, also with spaces or brackets around the dot), or a
 *   domain under a listed top-level domain (not inside an e-mail address,
 *   which is `contact`; never a listed technology name such as `asp.net`;
 *   under `.me` and `.to`, only before a `/` or at the end of the text);
 * - contact: an e-mail address, a social handle (`@handle`, or a messenger
 *   name, a `:` or an id word, then a handle) or a phone number
 *   ({@link phoneIn}); payment details and dates are never read as one.
 *
 * Contact details ({@link holdsContactDetails}) are a link, a contact or
 * payment details: what a profile text may not hold, and what counts for
 * early links. Money words and requests alone never are.
 */

export type RiskyCategory = Exclude<MessageCaution, 'harsh'>;

/** The categories in the order a caution picks them. */
export const riskyCategories = ['money', 'link', 'contact'] as const satisfies readonly RiskyCategory[];

/**
 * The copy of a text the patterns read: NFKC (full-width forms to ASCII),
 * Persian and Arabic-Indic digits as ASCII digits, dashes, the minus sign
 * and the middle dot as `-`, format characters (zero-width and direction
 * marks) between two digits dropped, the Arabic yeh and kaf as their
 * Persian forms, and the Turkish dotted capital and dotless i as `i`.
 */
export function normalisePatternText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\p{Pd}\u2212\u00b7]/gu, '-')
    .replace(/(?<=\d)\p{Cf}+(?=\d)/gu, '')
    .replace(/[\u064a\u0649]/g, '\u06cc')
    .replace(/\u0643/g, '\u06a9')
    .replace(/[\u0130\u0131]/g, 'i');
}

// ─── Money ──────────────────────────────────────────────────────────────

/** Between the words of a Persian phrase: nothing, a space or a zero-width non-joiner. */
const FA_GAP = '[\\s\\u200c]{0,2}';
/** Up to two attached Persian endings (plural, possessive, object, and), after a zero-width non-joiner or not. */
const FA_ENDING = '(?:\\u200c?(?:های|ها|مون|تون|شون|مان|تان|شان|ام|ات|اش|ای|رو|م|ت|ش|ی|و)){0,2}';
const FA_MONEY = [
  'تتر',
  `بیت${FA_GAP}کوین`,
  'اتریوم',
  `ارز${FA_GAP}دیجیتال`,
  `رمز${FA_GAP}ارز`,
  `کیف${FA_GAP}پول`,
  `کارت${FA_GAP}به${FA_GAP}کارت`,
  `شماره${FA_GAP}(?:کارت|حساب|شبا)`,
  `کد${FA_GAP}شبا`,
  'واریز',
  // A request: lend, or pour, send or give money («پول» and «بده» alone are not one).
  `قرض${FA_GAP}(?:بده|بدی|بدین|بدید|می${FA_GAP}دی)`,
  `پول(?:و|${FA_GAP}رو)?${FA_GAP}(?:بریز|بفرست|بده|بدی|بدین|بزن|قرض)`,
].join('|');

const MONEY_WORDS: readonly RegExp[] = [
  /\b(?:usdt|bitcoins?|btc|crypto|cryptocurrenc(?:y|ies)|ethereum|tether|binance|(?:trc|erc)-?20|wallet|iban|paypal|western union|gift ?card|(?:wire|bank) transfers?)\b/i,
  // A request: "send me 50 dollars", "lend me some money", "can you send me $100".
  /\b(?:send|lend|give|loan|wire)\s+me\b[^.!?\n]{0,30}?(?:\$|\b(?:dollars?|bucks|money|cash|euros?|usd)\b)/i,
  // Turkish stems take any ending ("havaleyle", "kriptoyu", "hediye kartını", "borç verir"); EFT and "para at" are words of their own.
  /(?<!\p{L})(?:kripto|havale|c[üu]zdan\s+adres|para\s+g[öo]nder|para\s+yolla|hediye\s+kart|bor[çc]\s+ver)|(?<!\p{L})(?:eft|para\s+at(?:ar|abilir|iver|in|sana)?)(?!\p{L})/iu,
  // Persian words, phrases and requests, from a letter boundary, with their endings.
  new RegExp(`(?<!\\p{L})(?:${FA_MONEY})${FA_ENDING}(?!\\p{L})`, 'u'),
];

/** Separators inside a card number, as between the groups of a phone number: one to three of them, or none. */
const CARD = /(?<!\d[\s.\-_]{0,3})\d{4}(?:[\s.\-_]{0,3}\d{4}){3}(?![\s.\-_]{0,3}\d)/g;
/** An Iranian or Turkish IBAN, in any case: the country, then 24 digits, perhaps in groups. */
const IBAN_IR_TR = /(?<![a-z0-9])(?:ir|tr)[ -]?\d{2}(?:[ -]?\d){22}(?!\d)/gi;
/** Any IBAN, in any case: a country, two check digits, then 11 to 30 letters or digits, perhaps in groups. */
const IBAN_ANY = /(?<![a-z0-9])[a-z]{2}\d{2}(?:[ -]?[a-z0-9]){11,30}(?![a-z0-9])/gi;
/** Fewer digits than this in an {@link IBAN_ANY} match is text, not an account. */
const IBAN_MIN_DIGITS = 12;
/** 24 digits right after «شبا», sheba or IBAN, perhaps after a space or a colon. */
const IBAN_AFTER_WORD = /(?<!\p{L})(?:شبا|sheba|shaba|iban)[\s:]{0,3}\d(?:[ -]?\d){23}(?![ -]?\d)/giu;
/** A crypto address: Ethereum (`0x` and 40 hex digits), TRON (`T` and 33 base58 characters), bech32 (`bc1…`). */
const CRYPTO = /\b0x[0-9a-fA-F]{40}\b|\bT[1-9A-HJ-NP-Za-km-z]{33}\b|\bbc1[02-9ac-hj-np-z]{25,59}\b/g;
/** A year a list of years holds (13xx, 14xx, 19xx, 20xx). */
const YEAR = /^(?:13|14|19|20)\d\d$/;

/** The Luhn check of a card number's digits. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/** Whether 16 digits in four groups are a card number: no leading zero, not four years, and the Luhn check. */
function cardNumber(match: string): boolean {
  const digits = match.replace(/\D/g, '');
  if (digits.startsWith('0')) return false;
  if ([0, 4, 8, 12].every((at) => YEAR.test(digits.slice(at, at + 4)))) return false;
  return luhn(digits);
}

/** The text with every crypto address, IBAN and card number in it replaced, and whether there was one. */
function maskAccounts(text: string): { text: string; found: boolean } {
  let found = false;
  const mask = (): string => {
    found = true;
    return '#';
  };
  const masked = text
    .replace(CRYPTO, mask)
    .replace(IBAN_AFTER_WORD, mask)
    .replace(IBAN_IR_TR, mask)
    .replace(IBAN_ANY, (match) => ((match.match(/\d/g)?.length ?? 0) >= IBAN_MIN_DIGITS ? mask() : match))
    .replace(CARD, (match) => (cardNumber(match) ? mask() : match));
  return { text: masked, found };
}

// ─── Links ──────────────────────────────────────────────────────────────

/** Domain-shaped technology names that are never links, a path after them or not. */
const NOT_DOMAINS = '(?:asp|vb|ado)\\.net\\b|socket\\.io\\b';
/** A domain label, at most 63 characters. */
const LABEL = '[a-z0-9-]{2,63}';
/** A web address or `www.` (read on the text as written, e-mail addresses in it included). */
const SCHEME = /\bhttps?:\/\/|\bwww\./i;
/** A messenger host, also with spaces or brackets around its dot, or a space before its path. */
const MESSENGER_HOST = /(?<![a-z0-9-])(?:t|wa|telegram)\s{0,3}(?:\.|\[\s{0,3}\.\s{0,3}\]|\(\s{0,3}\.\s{0,3}\))\s{0,3}me\s{0,3}\//i;
/** Domains (read on the text without its e-mail addresses). */
const DOMAINS: readonly RegExp[] = [
  new RegExp(`\\b(?!${NOT_DOMAINS})${LABEL}\\.(?:com|net|org|ir|io|app|link|ly|gg)\\b`, 'i'),
  // `.me` and `.to` are also words ("you.me too", "salam.to", "merci.to?"): a domain only before a path, or at the end
  // of the text with nothing after it but spaces and punctuation other than `?` and `!`.
  new RegExp(`\\b${LABEL}\\.(?:me|to)(?=\\/|(?:(?![?!])[\\s\\p{P}])*$)`, 'iu'),
];

// ─── Contacts ───────────────────────────────────────────────────────────

/** An e-mail address; it starts where a word starts (or after an `@`), so a long word is read once. */
const EMAIL = /(?<![^\s@])[^\s@]+@[^\s@]+\.[a-z]{2,}/gi;

/** A handle: 3 to 30 letters, digits, dots or underscores, a letter among them. */
const HANDLE = '(?=[a-z0-9._]{0,29}[a-z])[a-z0-9._]{3,30}(?![a-z0-9._])';
/** Everyday words written after `@` ("@home", "@work"): never a handle. */
const AT_WORDS = 'home|work|school|uni|gym|office|night|weekend|beach|cafe|lunch|dinner|noon|everyone|all|here';
/** `@handle`, not right after a letter, a digit or `_` (so never inside an e-mail address). */
const AT_HANDLE = new RegExp(`(?<![\\p{L}\\p{N}_])@(?!(?:${AT_WORDS})(?![a-z0-9._]))${HANDLE}`, 'iu');
/** The messengers a handle is named with («بله», also the word for yes, is not one). */
const MESSENGERS =
  'instagram|insta|ig|telegram|tg|whatsapp|snapchat|snap|discord|wechat|signal|viber|kik|' +
  'اینستاگرام|اینستا|تلگرام|واتس\u200c?اپ|ایتا|روبیکا|سروش|اسنپ\u200c?چت';
/** A Persian ending on a messenger's name or on «آیدی» (my, your, the object). */
const NAME_ENDING = '(?:\\u200c?(?:مو|مون|رو|م|ت|ش))?';
const ID_WORD = `(?:(?:آیدی|ایدی)${NAME_ENDING}|id(?!\\p{L}))`;
const MESSENGER = `(?:${MESSENGERS})${NAME_ENDING}(?![\\p{L}\\p{N}])`;
/**
 * A messenger's name then a handle: after `:`, `=`, `-` or an id word
 * ("ig: john_k", "telegram id john_k"), or the id word first («آیدی
 * تلگرامم john_k»). The name alone («تلگرام دارم») is not one.
 */
const NAMED_HANDLE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${MESSENGER}\\s{0,3}(?:[:=\\-]|${ID_WORD})|${ID_WORD}\\s{0,3}${MESSENGER})\\s{0,3}[:=\\-]?\\s{0,3}@?${HANDLE}`,
  'iu',
);

/**
 * A real date (day and month or month and day, then the year; or the year,
 * month and day), its year 13xx, 14xx, 19xx or 20xx: never a phone number.
 */
const DATE = /(?<!\d)(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})(?!\d)/g;

function dateShaped(a: string, b: string, c: string): boolean {
  const n = (s: string): number => Number.parseInt(s, 10);
  const month = (s: string): boolean => n(s) >= 1 && n(s) <= 12;
  const day = (s: string): boolean => n(s) >= 1 && n(s) <= 31;
  if (a.length === 4) return YEAR.test(a) && month(b) && day(c);
  return c.length === 4 && YEAR.test(c) && a.length <= 2 && ((day(a) && month(b)) || (month(a) && day(b)));
}

/**
 * A run of digit groups: perhaps a `+`, then groups of digits, each after
 * one to three separators (spaces, `.`, `-`, `,`, `/`, brackets, `_`, the
 * Arabic comma and separators, format characters).
 */
const RUN = /\+?\d+(?:[\s.\-,/()_\u060c\u066b\u066c\p{Cf}]{1,3}\d+)*/gu;
/** A currency right after a number makes it an amount; it may carry its endings («تومنه», «ریالی», "TL'ye", "liralık"). */
const CURRENCY_AFTER =
  /^[\s\u200c]*(?:(?:تومان|تومن|ریال|لیره?)(?:\u200c?(?:های|ها|ای|ه|ی|و|ش))?|tomans?|rials?|tl(?:['\u2019]\p{L}+)?|lira\p{L}*|\u20ba)(?!\p{L})/iu;
const THOUSANDS = /^[\s.,\u066c]$/;
const DECIMAL = /^[.,\u066b]$/;
/** A number is read as a phone number only while it has at most this many digits. */
const PHONE_MAX_DIGITS = 17;
/** The mobile shapes with their prefix (Iran, Turkey), the only ones a run split into single digits is read as. */
const STRICT_MOBILE = /^(?:\+98|0098|0)9\d{9}$|^(?:\+90|0090|0)5\d{9}$/;

/**
 * Whether groups `i` to `j` of a run are an amount in thousands groups:
 * 1-3 digits (no leading zero), then at least `least` groups of exactly
 * three after one thousands separator, perhaps a decimal part of one or
 * two digits.
 */
function amountShaped(groups: readonly string[], seps: readonly string[], i: number, j: number, least = 2): boolean {
  const first = groups[i]!;
  if (first.length > 3 || first.startsWith('0')) return false;
  let end = j;
  if (end > i && groups[end]!.length <= 2 && DECIMAL.test(seps[end]!)) end -= 1;
  if (end - i < least) return false;
  for (let k = i + 1; k <= end; k++) if (groups[k]!.length !== 3 || !THOUSANDS.test(seps[k]!)) return false;
  return true;
}

/**
 * Whether groups `i` to `j` of a run (their digits `digits`) are a phone
 * number: after a `+`, 8 to 15 digits that are not a round amount (every
 * group ending in 00, or five trailing zeros or more); else not an amount
 * in thousands groups, and `00` then 8 to 15 digits; `0` then 9 to 11 (a
 * trunk zero, then no zero); a mobile without its zero, `9` or `5` then 9
 * digits, its first group at least three digits long; or one after its
 * country code without the `+` (`98 9…`, `90 5…`), a two-digit code
 * followed by a group of three digits or more.
 */
function phoneRange(groups: readonly string[], seps: readonly string[], i: number, j: number, digits: string, international: boolean): boolean {
  if (international) {
    const round = groups.slice(i, j + 1).every((group) => group.endsWith('00')) || /0{5,}$/.test(digits);
    return digits.length >= 8 && digits.length <= 15 && !round;
  }
  if (amountShaped(groups, seps, i, j)) return false;
  if (/^00[1-9]/.test(digits)) return digits.length >= 10 && digits.length <= 17;
  if (/^0[1-9]/.test(digits)) return digits.length >= 10 && digits.length <= 12;
  const first = groups[i]!.length;
  if (first >= 3 && /^[59]\d{9}$/.test(digits)) return true;
  return /^(?:989|905)\d{9}$/.test(digits) && (first >= 3 || (first === 2 && j > i && groups[i + 1]!.length >= 3));
}

/**
 * Whether a text (normalised, its payment details, e-mail addresses and
 * dates masked) holds a phone number. In a run of digit groups, the groups
 * from the run's start, or from a group that starts with `0` after a space
 * (not one that carries on an amount in thousands groups), up to any later
 * group, are a phone number when {@link phoneRange} says so, every group
 * after the first having two digits or more; once a group of one digit
 * joins them, only in a strict mobile shape with its prefix
 * ({@link STRICT_MOBILE}). A run of four or more four-digit numbers (years,
 * times) is a list, and a run a currency follows is an amount.
 */
function phoneIn(text: string): boolean {
  for (const match of text.matchAll(RUN)) {
    const run = match[0];
    const plus = run.startsWith('+');
    const parts = (plus ? run.slice(1) : run).split(/(\D+)/);
    const groups = parts.filter((_, k) => k % 2 === 0);
    const seps = ['', ...parts.filter((_, k) => k % 2 === 1)];
    if (groups.length >= 4 && groups.every((group) => group.length === 4)) continue;
    const currency = CURRENCY_AFTER.test(text.slice(match.index + run.length));
    for (let i = 0; i < groups.length; i++) {
      if (i > 0 && !(groups[i]!.startsWith('0') && /\s/.test(seps[i]!) && !(groups[i]!.length === 3 && amountShaped(groups, seps, 0, i, 1)))) continue;
      const international = plus && i === 0;
      let digits = '';
      let single = false;
      for (let j = i; j < groups.length; j++) {
        if (j > i && groups[j]!.length < 2) single = true;
        digits += groups[j]!;
        if (digits.length > PHONE_MAX_DIGITS || (currency && j === groups.length - 1)) break;
        if (single ? STRICT_MOBILE.test((international ? '+' : '') + digits) : phoneRange(groups, seps, i, j, digits, international)) return true;
      }
    }
  }
  return false;
}

// ─── Categories ─────────────────────────────────────────────────────────

/**
 * A text prepared once for the patterns: normalised, its payment details,
 * e-mail addresses and dates found and masked. Each category is worked out
 * once, when it is first asked for.
 */
export class PatternText {
  /** The normalised text. */
  readonly text: string;
  /** Whether it holds payment details: a card number, an IBAN or a crypto address. */
  readonly account: boolean;
  /** Whether it holds an e-mail address. */
  readonly mail: boolean;
  /** Without its payment details and e-mail addresses: where a domain or a handle is looked for. */
  private readonly words: string;
  /** Without its payment details, e-mail addresses and dates: where a phone number is looked for. */
  private readonly numbers: string;
  private readonly found = new Map<RiskyCategory, boolean>();

  constructor(source: string) {
    this.text = normalisePatternText(source);
    const accounts = maskAccounts(this.text);
    this.account = accounts.found;
    let mail = false;
    this.words = accounts.text.includes('@')
      ? accounts.text.replace(EMAIL, () => {
          mail = true;
          return '#';
        })
      : accounts.text;
    this.mail = mail;
    this.numbers = this.words.replace(DATE, (date, a: string, _sep: string, b: string, c: string) => (dateShaped(a, b, c) ? '#' : date));
  }

  /** Whether the text matches a category's pattern. */
  has(category: RiskyCategory): boolean {
    let found = this.found.get(category);
    if (found === undefined) {
      found = this.match(category);
      this.found.set(category, found);
    }
    return found;
  }

  private match(category: RiskyCategory): boolean {
    switch (category) {
      case 'money':
        return this.account || MONEY_WORDS.some((pattern) => pattern.test(this.text));
      case 'link':
        return SCHEME.test(this.text) || MESSENGER_HOST.test(this.text) || DOMAINS.some((pattern) => pattern.test(this.words));
      case 'contact':
        return this.mail || AT_HANDLE.test(this.words) || NAMED_HANDLE.test(this.words) || phoneIn(this.numbers);
    }
  }
}

/** A text prepared once, for every pattern function below (each also takes the text itself). */
export function preparePatternText(text: string): PatternText {
  return new PatternText(text);
}

function prepared(input: string | PatternText): PatternText {
  return typeof input === 'string' ? new PatternText(input) : input;
}

/** The first category whose pattern matches the text, or null. */
export function riskyCategoryOf(input: string | PatternText): RiskyCategory | null {
  const text = prepared(input);
  return riskyCategories.find((category) => text.has(category)) ?? null;
}

/** Whether a text matches any risky pattern (flag 1 on the send). */
export function riskyPattern(input: string | PatternText): boolean {
  return riskyCategoryOf(input) !== null;
}

/** Every category whose pattern matches the text, in the order a caution picks them. */
export function riskyCategoriesOf(input: string | PatternText): RiskyCategory[] {
  const text = prepared(input);
  return riskyCategories.filter((category) => text.has(category));
}

/**
 * Whether a text holds contact details: a link, a contact (the `link` or
 * the `contact` pattern) or payment details (a card number, an IBAN or a
 * crypto address, which a caution and the question name `money`); money
 * words and requests alone never. What a profile text may not hold, and
 * what counts for early links.
 */
export function holdsContactDetails(input: string | PatternText): boolean {
  const text = prepared(input);
  return text.account || text.has('link') || text.has('contact');
}

/** `confirm_required`'s `category` for a named pattern the send asks about. */
export const confirmCategoryOf: Readonly<Record<RiskyCategory, 'money' | 'links' | 'contact'>> = { money: 'money', link: 'links', contact: 'contact' };

/**
 * The named patterns of a text that ask "are you sure?" before it is sent,
 * in the order a caution picks them: money in any conversation, a link or a
 * contact only while the conversation is early.
 */
export function confirmablePatterns(categories: readonly RiskyCategory[], early: boolean): RiskyCategory[] {
  return categories.filter((category) => category === 'money' || early);
}

const TEXT = messageKind.code('text');
const LIKE_NOTE = messageKind.code('like_note');
const RISKY = messageFlags.code('risky');
const HARSH = messageFlags.code('warned') | messageFlags.code('harsh');
const NO_BODY = messageFlags.code('hidden') | messageFlags.code('body_removed');

/**
 * The flags of a text screened without a question (a message request's
 * body, a like's comment): `severity` is the banned-terms matcher's for the
 * messages scope (1 or 2: risky and harsh, 128; 3 is refused before this),
 * and any risky pattern sets risky. Never warned: nobody was asked.
 */
export function unaskedFlagsOf(severity: number, input: string | PatternText): number {
  let flags = riskyPattern(input) ? RISKY : 0;
  if (severity === 1 || severity === 2) flags |= RISKY | messageFlags.code('harsh');
  return flags;
}

/**
 * The caution of a text that has no stored flags (a like's comment): harsh
 * when `harsh` says the text holds a banned term of the messages scope, else
 * the first risky category it matches, else none.
 */
export function textCautionOf(text: string, harsh?: (text: string) => boolean): MessageCaution | undefined {
  if (text === '') return undefined;
  if (harsh?.(text) === true) return 'harsh';
  return riskyCategoryOf(text) ?? undefined;
}

/**
 * The caution of a stored message as the wire carries it: only for a text
 * message or a like note that is not hidden, whose body was not removed and
 * is not empty. `harsh` for flag 4 or 128; else, with flag 1, the first
 * category its body matches; else none. A like note written without either
 * bit (its writer has no banned terms) is worked out from its body
 * ({@link textCautionOf}, with `harsh` when given).
 */
export function cautionOf(
  m: { kind: number; flags: number; body: string | null },
  harsh?: (text: string) => boolean,
): MessageCaution | undefined {
  if ((m.kind !== TEXT && m.kind !== LIKE_NOTE) || (m.flags & NO_BODY) !== 0 || m.body === null || m.body === '') return undefined;
  if ((m.flags & HARSH) !== 0) return 'harsh';
  if (m.kind === LIKE_NOTE && (m.flags & RISKY) === 0) return textCautionOf(m.body, harsh);
  if ((m.flags & RISKY) === 0) return undefined;
  return riskyCategoryOf(m.body) ?? undefined;
}
