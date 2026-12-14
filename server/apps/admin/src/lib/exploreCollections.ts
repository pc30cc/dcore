import {
  EXPLORE_COLLECTION_OPTIONS_MAX,
  EXPLORE_ID_PATTERN,
  PLATFORM_TIME_ZONE,
  collectionFieldProblem,
  collectionOptionProblem,
  weekCollection,
  zonedDate,
  type AdminField,
  type AppConfig,
  type CollectionFieldProblem,
  type CollectionFieldView,
  type CollectionOptionProblem,
} from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { textsFormOf, textsOf, type TextsForm } from '@/lib/content';

/**
 * The collections page's form (`explore.collections`): the stored list and
 * back, the fields a collection may use, what keeps the list from being
 * saved (the server's rules mirrored), and this week's collection as the
 * app gets it (the shared `weekCollection`).
 */

type Collections = AppConfig['explore.collections'];
type Collection = Collections[number];

/** A collection as the form holds it: names as one text per language, days as `YYYY-MM-DD` or '' (open). */
export interface CollectionForm {
  /** Stable while the form is edited (rows move). */
  key: string;
  id: string;
  enabled: boolean;
  label: TextsForm;
  field: string;
  options: number[];
  from: string;
  until: string;
  /** The stored list has its id: it is fixed. */
  saved: boolean;
}

export function collectionsFormOf(list: Collections): CollectionForm[] {
  return list.map((c) => ({ key: c.id, id: c.id, enabled: c.enabled, label: textsFormOf(c.label), field: c.field, options: [...c.options], from: c.from ?? '', until: c.until ?? '', saved: true }));
}

/** The value to save. */
export function collectionsOf(form: readonly CollectionForm[]): Collections {
  return form.map((c) => ({
    id: c.id.trim(),
    enabled: c.enabled,
    label: textsOf(c.label) as Collection['label'],
    field: c.field,
    options: [...c.options],
    from: c.from || null,
    until: c.until || null,
  }));
}

/** A catalogue field as the shared collection rules read it. */
export function fieldViewOf(field: AdminField): CollectionFieldView {
  return { kind: field.kind, public: field.public, sensitive: field.sensitive, active: field.active, options: field.options.map((o) => ({ id: o.id, active: o.active })) };
}

/** The fields a collection may use: single or multiple choice, on, public, not sensitive. */
export function eligibleFields(fields: readonly AdminField[]): AdminField[] {
  return fields.filter((field) => collectionFieldProblem(fieldViewOf(field)) === null);
}

const FIELD_PROBLEM: Readonly<Record<CollectionFieldProblem, MessageKey>> = {
  unknown_field: 'collections.problem.field',
  field_not_choice: 'collections.problem.fieldUnfit',
  field_private: 'collections.problem.fieldUnfit',
  field_sensitive: 'collections.problem.fieldUnfit',
  field_off: 'collections.problem.fieldUnfit',
};

const OPTION_PROBLEM: Readonly<Record<CollectionOptionProblem, MessageKey>> = {
  unknown_option: 'collections.problem.optionOff',
  option_off: 'collections.problem.optionOff',
};

/** The first thing that keeps the list from being saved, as a message key, with the collection it is about. */
export function collectionsProblem(form: readonly CollectionForm[], fields: readonly AdminField[]): { key: MessageKey; index: number } | null {
  const seen = new Set<string>();
  const byKey = new Map(fields.map((field) => [field.key, field]));
  for (const [index, c] of form.entries()) {
    const id = c.id.trim();
    if (!EXPLORE_ID_PATTERN.test(id)) return { key: 'collections.problem.id', index };
    if (seen.has(id)) return { key: 'collections.problem.duplicate', index };
    seen.add(id);
    if (Object.keys(textsOf(c.label)).length === 0) return { key: 'collections.problem.label', index };
    const field = byKey.get(c.field);
    const fieldProblem = collectionFieldProblem(field && fieldViewOf(field));
    if (!field || fieldProblem) return { key: FIELD_PROBLEM[fieldProblem ?? 'unknown_field'], index };
    if (c.options.length === 0) return { key: 'collections.problem.options', index };
    if (c.options.length > EXPLORE_COLLECTION_OPTIONS_MAX) return { key: 'collections.problem.optionsMax', index };
    const view = fieldViewOf(field);
    const optionProblem = c.options.map((option) => collectionOptionProblem(view, option)).find((problem) => problem !== null);
    if (optionProblem) return { key: OPTION_PROBLEM[optionProblem], index };
    if (c.from && c.until && c.from > c.until) return { key: 'collections.problem.window', index };
  }
  return null;
}

/** This week's collection of the stored list and its last day (`YYYY-MM-DD`, in the platform's zone); null: none. */
export function thisWeek(list: Collections, now: number = Date.now()): { collection: Collection; lastDay: string } | null {
  const week = weekCollection(list, now);
  return week ? { collection: week.collection, lastDay: zonedDate(week.untilMs - 1, PLATFORM_TIME_ZONE) } : null;
}

/** Whether an enabled Explore tab lists the week's collection. */
export function hasCollectionTab(tabs: AppConfig['explore.tabs'] | undefined): boolean {
  return (tabs ?? []).some((tab) => tab.kind === 'collection' && tab.enabled);
}
