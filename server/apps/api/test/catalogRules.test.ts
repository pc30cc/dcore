import { planFlagKeys, planQuotaKeys, type PlanGives } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { successorKey, successorProductIds, turnedAround, type OrderedPlan } from '../src/admin/catalogRules.js';

/** The names of the plan sold from now on and its products, and which new orders of the plans take something from somebody. */

const gives = (quota: number, on = true): PlanGives => ({
  features: Object.fromEntries(planFlagKeys.map((key) => [key, on])) as PlanGives['features'],
  quotas: Object.fromEntries(planQuotaKeys.map((key) => [key, quota])) as PlanGives['quotas'],
});
const plan = (id: number, rank: number, what: PlanGives): OrderedPlan => ({ id, rank, ...what });

describe('successorKey', () => {
  it('is the same word with the next number no plan ever had', () => {
    expect(successorKey('plus', new Set(['free', 'plus', 'premium']))).toBe('plus_2');
    expect(successorKey('plus_2', new Set(['plus', 'plus_2']))).toBe('plus_3');
    expect(successorKey('plus', new Set(['plus', 'plus_2', 'plus_3']))).toBe('plus_4');
    // A key takes 31 characters.
    const long = 'a'.repeat(31);
    expect(successorKey(long, new Set([long]))).toBe(`${'a'.repeat(26)}_2`);
  });
});

describe('successorProductIds', () => {
  it('spells the new plan where the old one stood, and ends in the number where it did not', () => {
    const ids = successorProductIds(['sub.plus.1m', 'sub.plus.3m', 'sub.plus', 'gold.monthly'], 'plus', 'plus_2', new Set(['sub.plus.1m', 'sub.plus.3m']));
    expect(Object.fromEntries(ids)).toEqual({ 'sub.plus.1m': 'sub.plus2.1m', 'sub.plus.3m': 'sub.plus2.3m', 'sub.plus': 'sub.plus2', 'gold.monthly': 'gold.monthly.2' });
    expect(Object.fromEntries(successorProductIds(['sub.plus2.1m'], 'plus_2', 'plus_3', new Set()))).toEqual({ 'sub.plus2.1m': 'sub.plus3.1m' });
  });

  it('never names an id the store has, nor one twice; Play’s base plans share theirs', () => {
    const ids = successorProductIds(['sub.plus.1m', 'sub.plus.1m'], 'plus', 'plus_2', new Set(['sub.plus2.1m', 'sub.plus2.1m.2']));
    expect(Object.fromEntries(ids)).toEqual({ 'sub.plus.1m': 'sub.plus2.1m.3' });
    // A word that only begins like the plan is another word.
    expect(Object.fromEntries(successorProductIds(['sub.plusone.1m'], 'plus', 'plus_2', new Set()))).toEqual({ 'sub.plusone.1m': 'sub.plusone.1m.2' });
    const long = `sub.plus.${'x'.repeat(90)}`;
    expect([...successorProductIds([long], 'plus', 'plus_2', new Set()).values()][0]!.length).toBeLessThanOrEqual(99);
  });
});

describe('turnedAround', () => {
  const small = plan(2, 1, gives(3));
  const big = plan(3, 2, gives(10));

  it('names the pairs whose better plan would come out below, and what is lost', () => {
    expect(turnedAround([small, big], new Map([[2, 2], [3, 1]]))).toEqual({ pairs: [{ upper: 2, lower: 3 }], takesAway: [...planQuotaKeys] });
  });

  it('is empty for an order that stays, and for one that puts a plan giving at least as much on top', () => {
    expect(turnedAround([small, big], new Map([[2, 5], [3, 9]]))).toEqual({ pairs: [], takesAway: [] });
    const twin = plan(4, 3, gives(10));
    expect(turnedAround([big, twin], new Map([[3, 3], [4, 2]]))).toEqual({ pairs: [], takesAway: [] });
    const wrongWay = plan(5, 1, gives(-1));
    expect(turnedAround([wrongWay, big], new Map([[5, 2], [3, 1]]))).toEqual({ pairs: [], takesAway: [] });
  });
});
