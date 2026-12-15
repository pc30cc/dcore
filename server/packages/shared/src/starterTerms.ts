import type { BannedTermMatch, BannedTermScope, BannedTermSeverity } from './codes.js';

/**
 * The starter list of banned terms (`POST /v1/admin/terms/starter`): rows
 * the route adds when the table has none with the same term, match and
 * language (`banned_terms_key`). Every term is checked as a term typed in by
 * hand. The panel edits or turns them off afterwards.
 *
 * - Insults and harassment, in Persian (Persian letters, joined and with a
 *   zero-width non-joiner where both are written, and Finglish), English and
 *   Turkish: whole word, severity `ask`, scope `messages` (the sender is
 *   asked; the recipient's caution is `harsh`).
 * - Scam and advertising phrases: whole word (or a substring where the
 *   phrase is glued to other text), severity `flag`, scopes `about`,
 *   `prompts` and `messages` (let through and flagged for review).
 *
 * A term's language is the one it is written in: one of Latin letters
 * applies to people writing in that language, one of Persian letters to
 * every text with Persian letters (the matcher's rule). Matching folds case,
 * marks and letter forms (Turkish `ş` also matches `s`) and reads a
 * zero-width non-joiner as a space, so the joined form is listed apart.
 */

export type StarterTermLocale = 'fa' | 'en' | 'tr';

export interface StarterTerm {
  term: string;
  match: Extract<BannedTermMatch, 'word' | 'substring'>;
  severity: Extract<BannedTermSeverity, 'ask' | 'flag'>;
  scope: readonly BannedTermScope[];
  locale: StarterTermLocale;
}

/** Where an insult applies. */
export const STARTER_INSULT_SCOPE: readonly BannedTermScope[] = ['messages'];
/** Where a scam or advertising phrase applies. */
export const STARTER_SCAM_SCOPE: readonly BannedTermScope[] = ['about', 'prompts', 'messages'];

const insults = (locale: StarterTermLocale, ...terms: string[]): StarterTerm[] =>
  terms.map((term) => ({ term, match: 'word', severity: 'ask', scope: STARTER_INSULT_SCOPE, locale }));

const scams = (locale: StarterTermLocale, match: StarterTerm['match'], ...terms: string[]): StarterTerm[] =>
  terms.map((term) => ({ term, match, severity: 'flag', scope: STARTER_SCAM_SCOPE, locale }));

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
    'sugar daddy',
    'western union',
    'link in bio',
    'escort',
  ),
  ...scams('en', 'substring', 'onlyfans'),
  ...scams('tr', 'word', 'garantili kazanç', 'yatırım fırsatı', 'evden para kazan', 'bahis sitesi', 'deneme bonusu', 'çevrimsiz bonus', 'eskort'),
];
