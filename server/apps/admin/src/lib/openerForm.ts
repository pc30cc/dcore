import { OPENER_IDEAS_COUNT, OPENER_IDEAS_DEFAULT, OPENER_MAX, type LocalizedTexts } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { newRowId, type Problems } from './appConfigForm';
import { emptyTexts, sameTexts, textsFormOf, textsOf, textsProblem, type TextsForm } from './content';

/**
 * The opening question's card: its switch and the questions the app
 * suggests, one row each with its texts in the three languages.
 */
export interface OpenerIdeaRow {
  rowId: number;
  texts: TextsForm;
}

export interface OpenerForm {
  enabled: boolean;
  ideas: OpenerIdeaRow[];
}

/** The stored values as a form; suggestions never saved show the ones the app offers meanwhile. */
export function openerFormOf(enabled: boolean, ideas: readonly LocalizedTexts[] | null): OpenerForm {
  return { enabled, ideas: (ideas ?? OPENER_IDEAS_DEFAULT).map((texts) => ({ rowId: newRowId(), texts: textsFormOf(texts) })) };
}

export const openerIdeaRow = (): OpenerIdeaRow => ({ rowId: newRowId(), texts: emptyTexts });

export const sameIdeas = (a: readonly OpenerIdeaRow[], b: readonly OpenerIdeaRow[]) =>
  a.length === b.length && a.every((row, i) => sameTexts(textsOf(row.texts), textsOf(b[i]!.texts)));

/** The suggestions a save sends, or each row's problem (by its place in the list, as the API's pointers name it). */
export function openerIdeasCheck(rows: readonly OpenerIdeaRow[]): { value: LocalizedTexts[] | null; problems: Problems } {
  const problems: Record<string, { key: MessageKey }> = {};
  rows.forEach((row, i) => {
    const problem = textsProblem(row.texts, OPENER_MAX);
    if (problem) problems[String(i)] = { key: problem };
  });
  const { min, max } = OPENER_IDEAS_COUNT;
  if (Object.keys(problems).length > 0 || rows.length < min || rows.length > max) return { value: null, problems };
  return { value: rows.map((row) => textsOf(row.texts)), problems };
}
