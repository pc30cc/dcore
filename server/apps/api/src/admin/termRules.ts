import type { BannedTermRule } from '@app/db';
import { bannedTermMatch, bannedTermScope, bannedTermSeverity, toBitmask, type BannedTermPlaces } from '@app/shared';
import { checkTerm } from '../services/bannedTerms.js';
import { fieldInvalid } from './problems.js';

/** The rows of the severities of each place: one per severity, with its places. */
export function rulesOf(places: BannedTermPlaces): BannedTermRule[] {
  return bannedTermSeverity.names.flatMap((name) => {
    const scope = toBitmask(bannedTermScope.names.filter((place) => places[place] === name).map((place) => bannedTermScope.code(place)));
    return scope === 0 ? [] : [{ severity: bannedTermSeverity.code(name), scope }];
  });
}

/** Refuses a term the matcher would not run as it is written ({@link checkTerm}). */
export function checkedTerm(term: string, matchKind: number, pointer = '/term'): void {
  const check = checkTerm(term, bannedTermMatch.name(matchKind));
  if (!check.ok) throw fieldInvalid(pointer, check.code, check.message);
}
