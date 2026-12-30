import type { BannedTermMatch, BannedTermScope, BannedTermSeverity } from './codes.js';

/**
 * The starter list of banned terms (`POST /v1/admin/terms/starter`): words
 * the route adds when the table has none with the same term, match and
 * language. Every term is checked as a term typed in by hand. The panel
 * edits or turns them off afterwards.
 *
 * - Insults and harassment, in Persian (Persian letters, joined and with a
 *   zero-width non-joiner where both are written, and Finglish), English and
 *   Turkish: whole word, asked about in messages (the sender is asked; the
 *   recipient's caution is `harsh`).
 * - Scam and advertising phrases: whole word (or a substring where the
 *   phrase is glued to other text), let through and flagged for review in an
 *   about, a prompt answer and a message.
 * - What the app is not for, and the stores that carry it do not allow:
 *   temporary marriage, finding a spouse as a service, and company for
 *   money, in Persian and in Latin letters, with their usual spellings.
 *   Refused in everything a profile says, asked about in a message (two
 *   people may well talk about the word). A substring where nothing else is
 *   written with it, so an ending («شوگر ددیم») does not slip through; a
 *   whole word where an ordinary one holds it («متعهد», «وزن موقت»).
 *
 * A term's language is the one it is written in: one of Latin letters
 * applies to people writing in that language, one of Persian letters to
 * every text with Persian letters (the matcher's rule); one of no language
 * applies to everyone, whatever language their app is set to. Matching folds
 * case, marks and letter forms (Turkish `ş` also matches `s`) and reads a
 * zero-width non-joiner as a space and as nothing, but a space as a space, so
 * the joined form is listed apart.
 */

export type StarterTermLocale = 'fa' | 'en' | 'tr';

/** What a starter term does in each place it applies in. */
export type StarterTermPlaces = Readonly<Partial<Record<BannedTermScope, BannedTermSeverity>>>;

export interface StarterTerm {
  term: string;
  match: Extract<BannedTermMatch, 'word' | 'substring'>;
  places: StarterTermPlaces;
  /** null: every language. */
  locale: StarterTermLocale | null;
}

/** An insult: the sender is asked. */
export const STARTER_INSULT_PLACES: StarterTermPlaces = { messages: 'ask' };
/** A scam or advertising phrase: flagged for review. */
export const STARTER_SCAM_PLACES: StarterTermPlaces = { about: 'flag', prompts: 'flag', messages: 'flag' };
/** What the app is not for: refused in a profile, asked about in a message. */
export const STARTER_REFUSED_PLACES: StarterTermPlaces = { name: 'refuse', about: 'refuse', prompts: 'refuse', messages: 'ask', job: 'refuse' };

const insults = (locale: StarterTermLocale, ...terms: string[]): StarterTerm[] => terms.map((term) => ({ term, match: 'word', places: STARTER_INSULT_PLACES, locale }));

const scams = (locale: StarterTermLocale, match: StarterTerm['match'], ...terms: string[]): StarterTerm[] =>
  terms.map((term) => ({ term, match, places: STARTER_SCAM_PLACES, locale }));

const refused = (locale: StarterTermLocale | null, match: StarterTerm['match'], ...terms: string[]): StarterTerm[] =>
  terms.map((term) => ({ term, match, places: STARTER_REFUSED_PLACES, locale }));

/** The starter terms, in the order they are added. */
export const STARTER_TERMS: readonly StarterTerm[] = [
  // Persian insults, joined and with the non-joiner where both are written.
  ...insults(
    'fa',
    'احمق',
    'بیشعور',
    'بی\u200cشعور',
    'عوضی',
    'کثافت',
    'بیشرف',
    'بی\u200cشرف',
    'بیناموس',
    'بی\u200cناموس',
    'حرومزاده',
    'حرامزاده',
    'پدرسگ',
    'پدر\u200cسگ',
    'خفه شو',
    'گمشو',
    'گم شو',
    'کسکش',
    'کصکش',
    'کسخل',
    'کصخل',
    'جنده',
    'دیوث',
  ),
  // Persian insults in Finglish.
  ...insults(
    'fa',
    'ahmagh',
    'ahmaq',
    'bishoor',
    'bishour',
    'avazi',
    'kesafat',
    'bisharaf',
    'binamoos',
    'haroomzade',
    'haramzade',
    'pedarsag',
    'khafe sho',
    'khafesho',
    'gomsho',
    'koskesh',
    'koskhol',
    'jende',
  ),
  ...insults(
    'en',
    'idiot',
    'moron',
    'dumbass',
    'loser',
    'bitch',
    'asshole',
    'bastard',
    'slut',
    'whore',
    'cunt',
    'motherfucker',
    'fuck you',
    'fuck off',
    'stfu',
    'piece of shit',
    'kill yourself',
    'kys',
  ),
  ...insults(
    'tr',
    'aptal',
    'salak',
    'gerizekalı',
    'gerzek',
    'ahmak',
    'şerefsiz',
    'aşağılık',
    'orospu',
    'kahpe',
    'sürtük',
    'yavşak',
    'pezevenk',
    'siktir',
    'amına koyayım',
    'amk',
    'defol',
  ),
  // Scam and advertising phrases.
  ...scams(
    'fa',
    'word',
    'سود تضمینی',
    'درآمد دلاری',
    'درآمد میلیونی',
    'درآمد بدون سرمایه',
    'سیگنال فارکس',
    'سیگنال ارز دیجیتال',
    'وام فوری',
    'شارژ رایگان',
    'سایت شرط\u200cبندی',
    'سایت شرطبندی',
    'کازینو آنلاین',
  ),
  ...scams(
    'en',
    'word',
    'investment opportunity',
    'guaranteed profit',
    'double your money',
    'binary options',
    'forex signals',
    'crypto signals',
    'western union',
    'link in bio',
    'escort',
  ),
  ...scams('en', 'substring', 'onlyfans'),
  ...scams('tr', 'word', 'garantili kazanç', 'yatırım fırsatı', 'evden para kazan', 'bahis sitesi', 'deneme bonusu', 'çevrimsiz bonus', 'eskort'),
  // Temporary marriage, in Persian letters.
  ...refused('fa', 'substring', 'صیغه', 'صیغه موقت', 'ازدواج موقت', 'ازدواجموقت', 'عقد موقت', 'عقدموقت', 'نکاح موقت', 'همسر موقت', 'همسرموقت'),
  ...refused('fa', 'word', 'سیغه', 'صیقه', 'متعه', 'زن موقت', 'شوهر موقت', 'شوهرموقت'),
  // Finding a spouse as a service.
  ...refused('fa', 'substring', 'همسریابی'),
  ...refused('fa', 'word', 'همسر\u200cیابی', 'همسر\u200cیاب', 'همسریاب'),
  // Company for money.
  ...refused(
    'fa',
    'substring',
    'شوگر ددی',
    'شوگرددی',
    'شوگر دادی',
    'شوگردادی',
    'شوگر بیبی',
    'شوگربیبی',
    'شوگر بی\u200cبی',
    'شوگربی\u200cبی',
    'شوگر مامی',
    'شوگرمامی',
    'شوگر ممی',
    'شوگرممی',
    'شگر ددی',
    'شگرددی',
    'شگر بیبی',
    'شگربیبی',
    'شگر مامی',
    'شگرمامی',
  ),
  ...refused('fa', 'word', 'شوگر مامان', 'شوگرمامان'),
  // The same in Latin letters, whatever language the app is set to.
  ...refused(
    null,
    'word',
    'sigheh',
    'sighe',
    'sigha',
    'siqeh',
    'siqe',
    'sigeh',
    'seeghe',
    'seegheh',
    'mutah',
    'ezdevaj movaghat',
    'ezdevaje movaghat',
    'ezdevaj e movaghat',
    'ezdevaj movaqat',
    'ezdevaje movaqat',
    'hamsar movaghat',
    'hamsare movaghat',
    'hamsar movaqat',
    'hamsare movaqat',
    'temporary marriage',
    'hamsaryabi',
    'hamsar yabi',
    'hamsariabi',
    'hamsaryab',
    'hamsar yab',
  ),
  ...refused(
    null,
    'substring',
    'sugar daddy',
    'sugar daddies',
    'sugardaddy',
    'sugardaddies',
    'sugar dady',
    'sugardady',
    'sugar dadi',
    'sugardadi',
    'sugar baby',
    'sugar babies',
    'sugarbaby',
    'sugarbabies',
    'sugar bebi',
    'sugar beybi',
    'sugar mommy',
    'sugar mommies',
    'sugarmommy',
    'sugarmommies',
    'sugar mummy',
    'sugar mama',
    'sugarmama',
    'sugar mami',
    'sugarmami',
    'shugar daddy',
    'shugardaddy',
    'shugar dadi',
    'shugar beybi',
    'shugar mami',
  ),
  ...refused(null, 'word', 'sugar mom', 'sugarmom'),
];
