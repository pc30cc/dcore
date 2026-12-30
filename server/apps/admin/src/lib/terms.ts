import {
  bannedTermMatch,
  bannedTermScope,
  bannedTermSeverity,
  type AdminBannedTerm,
  type AdminTermStarterResult,
  type BannedTermPlaces,
  type BannedTermProblem,
  type BannedTermMatch,
  type BannedTermScope,
  type BannedTermSeverity,
  type Locale,
} from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from '@/lib/api';

/** Banned terms in the panel: the choices of the form and the words the API's refusals map to. */

export const termMatches: readonly BannedTermMatch[] = bannedTermMatch.names;
export const termScopes: readonly BannedTermScope[] = bannedTermScope.names;
/** What a term does in a place: nothing there, or one of the severities. */
export type TermRule = BannedTermSeverity | 'none';
export const termRules: readonly TermRule[] = ['none', ...bannedTermSeverity.names];
export const termLocales: readonly Locale[] = ['fa', 'en', 'tr'];

export const severityTone: Readonly<Record<BannedTermSeverity, 'secondary' | 'warning' | 'destructive'>> = {
  ask: 'secondary',
  flag: 'warning',
  refuse: 'destructive',
};

export interface TermForm {
  term: string;
  match: BannedTermMatch;
  places: Readonly<Record<BannedTermScope, TermRule>>;
  locale: Locale | '';
  active: boolean;
}

/** A rule for every place, read from `rule`. */
function eachPlace(rule: (place: BannedTermScope) => TermRule): Record<BannedTermScope, TermRule> {
  return Object.fromEntries(termScopes.map((place) => [place, rule(place)])) as Record<BannedTermScope, TermRule>;
}

/** The same rule in every place. */
export const everyPlace = (rule: TermRule): TermForm['places'] => eachPlace(() => rule);

/** The rule every place has; null while they differ. */
export function commonRule(places: TermForm['places']): TermRule | null {
  const rules = new Set(termScopes.map((place) => places[place]));
  return rules.size === 1 ? places.name : null;
}

export function termFormOf(term: AdminBannedTerm | null): TermForm {
  return term
    ? { term: term.term, match: term.match, places: eachPlace((place) => term.places[place] ?? 'none'), locale: term.locale ?? '', active: term.active }
    : { term: '', match: 'word', places: everyPlace('refuse'), locale: '', active: true };
}

/** The places of a form that do something, in one order (so two of them compare as text). */
function placesOf(places: TermForm['places']): BannedTermPlaces {
  const set: BannedTermPlaces = {};
  for (const place of termScopes) {
    const rule = places[place];
    if (rule !== 'none') set[place] = rule;
  }
  return set;
}

/** The body of a create, or of an edit: only the fields that changed. */
export function termBody(form: TermForm, before: AdminBannedTerm | null): Record<string, unknown> {
  const full = { term: form.term, match: form.match, places: placesOf(form.places), locale: form.locale === '' ? null : form.locale, active: form.active };
  if (!before) return full;
  const was = { term: before.term, match: before.match, places: placesOf(termFormOf(before).places), locale: before.locale, active: before.active };
  return Object.fromEntries(Object.entries(full).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(was[key as keyof typeof was])));
}

/** A term's severities with the places of each, the strictest first. */
export function placesBySeverity(places: BannedTermPlaces): { severity: BannedTermSeverity; places: BannedTermScope[] }[] {
  return [...bannedTermSeverity.names]
    .reverse()
    .map((severity) => ({ severity, places: termScopes.filter((place) => places[place] === severity) }))
    .filter((line) => line.places.length > 0);
}

/** The field code of a refused term, as words. */
export const termProblems: Readonly<Record<BannedTermProblem, MessageKey>> = {
  term_empty: 'terms.error.empty',
  regex_invalid: 'terms.error.regexInvalid',
  regex_backreference: 'terms.error.regexBackreference',
  regex_quote: 'terms.error.regexQuote',
  regex_class_ligature: 'terms.error.regexClassLigature',
  regex_group: 'terms.error.regexGroup',
  regex_word_boundary: 'terms.error.regexWordBoundary',
  regex_too_large: 'terms.error.regexTooLarge',
  regex_too_broad: 'terms.error.regexTooBroad',
};

/** The words of a refused term's code; null for another code. */
export function termProblemOf(code: string): MessageKey | null {
  return Object.hasOwn(termProblems, code) ? termProblems[code as BannedTermProblem] : null;
}

/** Adds the starter terms that are missing (`POST /v1/admin/terms/starter`): those added, and how many were here already. */
export const loadStarterTerms = () => apiRequest<AdminTermStarterResult>('/v1/admin/terms/starter', { method: 'POST' });
