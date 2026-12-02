import { describe, expect, it } from 'vitest';
import { deckFilterOf, filterApplies, type DeckFilterField } from '../src/deckFilters.js';

const choice: DeckFilterField = { kind: 'single', active: true, filterable: true, filterSlot: 3, discoveryColumn: null, premiumFilter: false };

describe('deck filters: one rule for the refill and the deck route', () => {
  it('filters on an active, filterable choice field with a slot, and on the height number', () => {
    expect(deckFilterOf(choice)).toEqual({ kind: 'choice', slot: 3, premium: false });
    expect(deckFilterOf({ ...choice, kind: 'multi', premiumFilter: true })).toEqual({ kind: 'choice', slot: 3, premium: true });
    expect(deckFilterOf({ ...choice, kind: 'number', filterSlot: null, discoveryColumn: 'height_cm' })).toEqual({ kind: 'height', premium: false });
  });

  it('ignores a filter on a field turned off, no longer a filter, without a slot, or of another kind', () => {
    expect(deckFilterOf({ ...choice, active: false })).toBeNull();
    expect(deckFilterOf({ ...choice, filterable: false })).toBeNull();
    expect(deckFilterOf({ ...choice, filterSlot: null })).toBeNull();
    expect(deckFilterOf({ ...choice, kind: 'number' })).toBeNull();
    expect(deckFilterOf({ ...choice, kind: 'text' })).toBeNull();
  });

  it('applies a premium filter only for a viewer whose plan has the advanced filters', () => {
    const premium = deckFilterOf({ ...choice, premiumFilter: true });
    expect(filterApplies(premium, { paid: false })).toBe(false);
    expect(filterApplies(premium, { paid: true })).toBe(true);
    expect(filterApplies(deckFilterOf(choice), { paid: false })).toBe(true);
    expect(filterApplies(null, { paid: true })).toBe(false);
    expect(filterApplies(undefined, { paid: true })).toBe(false);
  });
});
