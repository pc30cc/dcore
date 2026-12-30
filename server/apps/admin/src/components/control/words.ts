import { controlOf, shownParts, type ControlDefinition, type ControlId, type ControlScreen, type ControlValue, type controls, type Locale, type OrderValue } from '@app/shared';
import { hasMessage, type Translate } from '@/i18n/translate';
import { listOf } from '@/lib/format';

/**
 * The words of the controls: each control's own lie under `control.<id>` in
 * every language (a title, one line of what it does, the names of its parts
 * or choices, a number with its unit). A control without them does not
 * compile, and a part without a name fails control.test.tsx.
 */

type OfKind<K extends ControlDefinition['kind']> = { [Id in ControlId]: (typeof controls)[Id]['kind'] extends K ? Id : never }[ControlId];
export type NumberControlId = OfKind<'number'>;

export const screenName = (t: Translate, screen: ControlScreen) => t(`control.screen.${screen}`);
export const controlTitle = (t: Translate, id: ControlId) => t(`control.${id}.title`);
export const controlHint = (t: Translate, id: ControlId) => t(`control.${id}.hint`);

/** A number of this control with its unit («۱۴ روز»). */
export const amount = (t: Translate, id: NumberControlId, n: number) => t(`control.${id}.value`, { n });

/** A part of an order, or a choice's option. */
export function partName(t: Translate, id: ControlId, part: string): string {
  const key = `control.${id}.part.${part}`;
  return hasMessage(key) ? t(key) : part;
}

/** A value in words: what the review before publishing puts side by side. */
export function valueText(t: Translate, locale: Locale, id: ControlId, value: ControlValue | null): string {
  const control = controlOf(id);
  switch (control.kind) {
    case 'switch':
      return t(value === true ? 'controls.on' : 'controls.off');
    case 'number':
      return amount(t, id as NumberControlId, value as number);
    case 'choice':
      return partName(t, id, value as string);
    case 'order':
      return listOf(shownParts(value as OrderValue).map((part) => partName(t, id, part)), locale);
    case 'picture':
      return t(value === null ? 'controls.picture.own' : 'controls.picture.chosen');
    case 'sentences':
      return value === null ? t('controls.sentences.own') : t('controls.sentences.count', { n: (value as string[]).length });
  }
}
