import type { ControlId, ControlProblem, Locale } from '@app/shared';
import type { Translate } from '@/i18n/translate';
import { listOf } from '@/lib/format';
import { partName } from './words';

/** Why a value cannot be published, in the panel's words. */
export function problemWords(t: Translate, locale: Locale, id: ControlId, problem: ControlProblem): string {
  switch (problem.code) {
    case 'invalid':
      return t('controls.problem.invalid');
    case 'out_of_range':
      return t('controls.number.range', { min: problem.min, max: problem.max });
    case 'too_few':
      return t('controls.problem.tooFew', { n: problem.min });
    case 'too_many':
      return t('controls.problem.tooMany', { n: problem.max });
    case 'kept':
      return t('controls.problem.kept', { name: partName(t, id, problem.part) });
    case 'too_empty':
      return t('controls.problem.tooEmpty', { n: problem.least, names: listOf(problem.of.map((part) => partName(t, id, part)), locale) });
    case 'sentence':
      return t('controls.problem.sentence', { place: problem.at + 1, max: problem.max });
    case 'link':
      return t('controls.problem.link', { name: partName(t, id, problem.page) });
  }
}
