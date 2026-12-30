import type { ContentFieldRow, ContentFieldWrite } from '@app/db';
import {
  FIELD_OPTION_ID_MAX,
  fieldType,
  type AdminField,
  type AdminFieldCreate,
  type AdminFieldUpdate,
  type FieldType,
  type LocalizedTexts,
} from '@app/shared';
import { fieldInvalid } from './problems.js';

/**
 * The profile field catalogue's rules, as the panel's writes keep them (the
 * table holds the same ones as CHECKs and a trigger, so a write that slips
 * past here still fails). A field's next state is worked out from the body
 * (and, for an edit, the stored row), checked, and turned into the row to
 * write; each refusal is a 422 at the property it is about.
 */

export const HEIGHT_COLUMN = 'height_cm';
export const DEFAULT_MAX_CHOICES = 3;

export interface FieldOptionState {
  id: number;
  labels: LocalizedTexts;
  active: boolean;
}

/** A field as the panel sees it (the kind and key aside, everything an edit can move). */
export interface FieldState {
  kind: FieldType;
  labels: LocalizedTexts;
  options: FieldOptionState[];
  maxChoices: number | null;
  min: number | null;
  max: number | null;
  unit: 'cm' | null;
  heightFilter: boolean;
  required: boolean;
  public: boolean;
  filterable: boolean;
  premiumFilter: boolean;
  sensitive: boolean;
  active: boolean;
}

const choice = (kind: FieldType) => kind === 'single' || kind === 'multi';

function labelsOf(i18n: Record<string, unknown>): LocalizedTexts {
  const out: LocalizedTexts = {};
  for (const locale of ['fa', 'en', 'tr'] as const) {
    const value = i18n[locale];
    if (typeof value === 'string' && value.length > 0) out[locale] = value;
  }
  return out;
}

/** The stored row as a state (and as the panel's wire field). */
export function fieldStateOf(row: ContentFieldRow): FieldState {
  return {
    kind: fieldType.name(row.type),
    labels: labelsOf(row.i18n),
    options: (row.options ?? []).map((o) => ({ id: o.id, labels: labelsOf(o.i18n ?? {}), active: o.active !== false })),
    maxChoices: row.maxChoices,
    min: row.numMin,
    max: row.numMax,
    unit: row.unit === 'cm' ? 'cm' : null,
    heightFilter: row.discoveryColumn === HEIGHT_COLUMN,
    required: row.required,
    public: row.public,
    filterable: row.filterable,
    premiumFilter: row.premiumFilter,
    sensitive: row.sensitive,
    active: row.active,
  };
}

export function fieldWireOf(row: ContentFieldRow, adminRef: AdminField['updatedBy']): AdminField {
  const state = fieldStateOf(row);
  return {
    id: row.id,
    key: row.key,
    kind: state.kind,
    labels: state.labels,
    options: state.options,
    maxChoices: state.maxChoices,
    min: state.min,
    max: state.max,
    unit: state.unit,
    heightFilter: state.heightFilter,
    required: state.required,
    public: state.public,
    filterable: state.filterable,
    premiumFilter: state.premiumFilter,
    sensitive: state.sensitive,
    purging: row.purge,
    active: state.active,
    sort: row.sort,
    rev: row.rev,
    updatedAt: new Date(row.updatedAtMs).toISOString(),
    updatedBy: adminRef,
  };
}

/** What the audit row keeps of a field: its definition, without who changed it. */
export function fieldAuditOf(state: FieldState, key: string): Record<string, unknown> {
  return { key, ...state };
}

/** The checks every state passes (creation and edit). */
export function checkFieldRules(next: FieldState): void {
  if (choice(next.kind)) {
    if (next.options.length === 0 || (next.active && !next.options.some((o) => o.active))) throw fieldInvalid('/options', 'options_required', 'A choice field needs an offered option.');
  } else if (next.options.length > 0) {
    throw fieldInvalid('/options', 'invalid', 'Only choice fields have options.');
  }
  if ((next.kind === 'multi') !== (next.maxChoices !== null)) throw fieldInvalid('/maxChoices', 'max_choices_kind', 'Most choices belongs to a multiple-choice field.');
  if (next.kind === 'number') {
    if (next.min === null || next.max === null || next.min >= next.max) throw fieldInvalid(next.min === null ? '/min' : '/max', 'range_invalid', 'A number field needs a lowest value below its highest.');
  } else if (next.min !== null || next.max !== null) {
    throw fieldInvalid(next.min !== null ? '/min' : '/max', 'range_invalid', 'Only number fields have a range.');
  }
  if (next.unit !== null && next.kind !== 'number') throw fieldInvalid('/unit', 'unit_kind', 'Only number fields have a unit.');
  if (next.heightFilter && next.kind !== 'number') throw fieldInvalid('/heightFilter', 'height_kind', 'The height filter reads a number field.');
  if (next.heightFilter && next.sensitive) throw fieldInvalid('/heightFilter', 'height_sensitive', 'The height filter is never a sensitive field.');
  if (next.required && (next.sensitive || next.kind === 'country' || next.kind === 'place')) throw fieldInvalid('/required', 'required_rule', 'A field asked at sign-up is neither sensitive nor a country or a place.');
  if (next.kind === 'text' && next.public) throw fieldInvalid('/public', 'text_must_be_private', 'Short-text answers stay private.');
  if (next.filterable && !(choice(next.kind) || (next.kind === 'number' && next.heightFilter))) {
    throw fieldInvalid('/filterable', 'filter_kind', 'Filters are choice fields and the height field.');
  }
  if (next.filterable && !next.public) throw fieldInvalid('/filterable', 'filter_needs_public', 'A filter is shown on profiles.');
  if (next.premiumFilter && !next.filterable) throw fieldInvalid('/premiumFilter', 'premium_needs_filter', 'A paid filter is a filter.');
}

/** A new field's state from the creation body (the defaults filled in). */
export function createdFieldState(body: AdminFieldCreate): FieldState {
  const kind = body.kind;
  const filterable = body.filterable ?? false;
  const options = (body.options ?? []).map((o, index) => ({ id: index + 1, labels: o.labels, active: o.active ?? true }));
  return {
    kind,
    labels: body.labels,
    options,
    maxChoices: kind === 'multi' ? (body.maxChoices ?? DEFAULT_MAX_CHOICES) : (body.maxChoices ?? null),
    min: body.min ?? null,
    max: body.max ?? null,
    unit: body.unit ?? null,
    heightFilter: body.heightFilter ?? false,
    required: body.required ?? false,
    public: body.public ?? kind !== 'text',
    filterable,
    premiumFilter: body.premiumFilter ?? filterable,
    sensitive: body.sensitive ?? false,
    active: body.active ?? true,
  };
}

/**
 * An edit applied to the stored state: options merged (every saved id kept,
 * new ones numbered after the highest), a field that becomes a filter is a
 * paid one unless the body says, a field made private loses its filter, a
 * field made sensitive stops being asked at sign-up. A private
 * field never becomes public, a sensitive one never stops being sensitive.
 */
export function editedFieldState(current: FieldState, body: AdminFieldUpdate): FieldState {
  const next: FieldState = { ...current };
  if (body.labels !== undefined) next.labels = body.labels;
  if (body.options !== undefined) {
    const known = new Set(current.options.map((o) => o.id));
    const given = new Set(body.options.flatMap((o) => (o.id === undefined ? [] : [o.id])));
    const unknown = [...given].find((id) => !known.has(id));
    if (unknown !== undefined) throw fieldInvalid('/options', 'option_missing', `Option ${unknown} is not one of this field's.`);
    if (given.size !== body.options.filter((o) => o.id !== undefined).length) throw fieldInvalid('/options', 'invalid', 'An option is listed twice.');
    const missing = current.options.find((o) => !given.has(o.id));
    if (missing) throw fieldInvalid('/options', 'option_missing', `Option ${missing.id} is turned off, never removed.`);
    let nextId = Math.max(0, ...current.options.map((o) => o.id));
    next.options = body.options.map((o) => {
      if (o.id !== undefined) return { id: o.id, labels: o.labels, active: o.active };
      nextId += 1;
      if (nextId > FIELD_OPTION_ID_MAX) throw fieldInvalid('/options', 'options_full', 'This field has no option ids left.');
      return { id: nextId, labels: o.labels, active: o.active };
    });
  }
  if (body.maxChoices !== undefined) next.maxChoices = body.maxChoices;
  if (body.min !== undefined) next.min = body.min;
  if (body.max !== undefined) next.max = body.max;
  if (body.unit !== undefined) next.unit = body.unit;
  if (body.heightFilter !== undefined) next.heightFilter = body.heightFilter;
  if (body.required !== undefined) next.required = body.required;
  if (body.filterable !== undefined) next.filterable = body.filterable;
  if (body.premiumFilter !== undefined) next.premiumFilter = body.premiumFilter;
  // A field that becomes a filter is a paid one unless the edit says otherwise (as at creation).
  else if (next.filterable && !current.filterable) next.premiumFilter = true;
  if (body.active !== undefined) next.active = body.active;
  if (body.public !== undefined) {
    if (body.public && !current.public) throw fieldInvalid('/public', 'private_fixed', 'A private field stays private.');
    next.public = body.public;
  }
  if (!next.public) {
    next.filterable = false;
    next.premiumFilter = false;
  }
  if (body.sensitive !== undefined) {
    if (!body.sensitive && current.sensitive) throw fieldInvalid('/sensitive', 'sensitive_fixed', 'A sensitive field stays sensitive.');
    next.sensitive = body.sensitive;
  }
  if (next.sensitive && !current.sensitive) next.required = false;
  if (!next.filterable) next.premiumFilter = false;
  return next;
}

/** The row to write for a state. */
export function fieldWriteOf(next: FieldState, purge: boolean): ContentFieldWrite {
  return {
    i18n: { ...next.labels },
    options: choice(next.kind) ? next.options.map((o) => ({ id: o.id, i18n: { ...o.labels }, active: o.active })) : null,
    maxChoices: next.maxChoices,
    numMin: next.min,
    numMax: next.max,
    unit: next.unit,
    discoveryColumn: next.heightFilter ? HEIGHT_COLUMN : null,
    required: next.required,
    public: next.public,
    filterable: next.filterable,
    premiumFilter: next.premiumFilter,
    sensitive: next.sensitive,
    purge,
    active: next.active,
  };
}

/** The properties that differ between two states (for the audit row). */
export function changedProperties(before: FieldState, after: FieldState): string[] {
  return (Object.keys(after) as (keyof FieldState)[]).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

/** Whether a choice field gets (or keeps) a filter place. */
export function needsSlot(next: FieldState): boolean {
  return choice(next.kind) && next.filterable;
}
