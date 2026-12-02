/**
 * Which stored deck filters (`preferences.filters`: a field key to option ids
 * or a height range) the deck applies, one rule for the worker's refill and
 * the API's deck route. A filter applies only on an active, filterable field
 * the deck can filter on (a choice field with a filter slot, or the height
 * number), and a premium one only for a viewer whose plan has
 * `advanced_filters`. Anything else stored is kept but ignored.
 */

/** The parts of a profile field definition the rule reads. */
export interface DeckFilterField {
  /** The field's kind name (`fieldType`): `single`, `multi`, `number`, ... */
  kind: string;
  active: boolean;
  filterable: boolean;
  filterSlot: number | null;
  discoveryColumn: string | null;
  premiumFilter: boolean;
}

/** How the deck filters on a field; `premium`: only with the advanced filters feature. */
export type DeckFilter = ({ kind: 'choice'; slot: number } | { kind: 'height' }) & { premium: boolean };

/** The filter the deck can apply on this field on some plan, or null when it never filters on it. */
export function deckFilterOf(field: DeckFilterField): DeckFilter | null {
  if (!field.active || !field.filterable) return null;
  const premium = field.premiumFilter;
  if ((field.kind === 'single' || field.kind === 'multi') && field.filterSlot !== null) return { kind: 'choice', slot: field.filterSlot, premium };
  if (field.kind === 'number' && field.discoveryColumn === 'height_cm') return { kind: 'height', premium };
  return null;
}

/** Whether the deck applies this filter to a viewer (`paid`: their plan has `advanced_filters`). */
export function filterApplies(filter: DeckFilter | null | undefined, viewer: { paid: boolean }): filter is DeckFilter {
  return filter !== null && filter !== undefined && (!filter.premium || viewer.paid);
}
