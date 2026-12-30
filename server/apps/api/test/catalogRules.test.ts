import { planFlagKeys, planQuotaKeys, type PlanGives } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { goesAlong, successorKey, successorProductIds, turnedAround, type OrderedPlan } from '../src/admin/catalogRules.js';

/** The names of the plan sold from now on and its products, which changes take something from somebody who has two plans, and which plans change along with one. */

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

  it('names the plan below when the better one is made smaller than it, by what the change lowers', () => {
    const kept = new Map<number, number>();
    const made = (likes: number) => new Map([[3, { ...gives(10), quotas: { ...gives(10).quotas, daily_likes: likes } }]]);
    expect(turnedAround([small, big], kept, made(2))).toEqual({ pairs: [{ upper: 3, lower: 2 }], takesAway: ['daily_likes'] });
    // As much as the one below, or more: nobody gets less than they paid for.
    for (const likes of [3, 4, -1]) expect(turnedAround([small, big], kept, made(likes))).toEqual({ pairs: [], takesAway: [] });
    // What it gave less of before is not this change's.
    const odd = plan(6, 3, { ...gives(10), features: { ...gives(10).features, rewind: false } });
    expect(turnedAround([small, odd], kept, new Map([[6, { ...gives(10), features: { ...gives(10).features, rewind: false, incognito: false } }]]))).toEqual({ pairs: [{ upper: 6, lower: 2 }], takesAway: ['incognito'] });
  });
});

describe('goesAlong', () => {
  const named = (id: number, key: string, more: Partial<Parameters<typeof goesAlong>[1]> = {}) => ({ id, key, archivedAtMs: null, replacedBy: null, badge: 0, names: { fa: key }, descriptions: {}, ...more });

  it('takes the mark of the first plan from whichever had it, an archived one too, and only for that badge', () => {
    const plans = [named(1, 'free'), named(2, 'plus', { badge: 1 }), named(3, 'premium'), named(4, 'old', { badge: 1, archivedAtMs: 5 }), named(5, 'gold', { badge: 2 })];
    expect(goesAlong(plans, plans[2]!, { badge: 1 })).toEqual([{ plan: plans[1], patch: { badge: 0 } }, { plan: plans[3], patch: { badge: 0 } }]);
    for (const badge of [0, 2, 3]) expect(goesAlong(plans, plans[2]!, { badge })).toEqual([]);
    expect(goesAlong(plans, plans[2]!, { names: { fa: 'x' } })).toEqual([]);
  });

  it('keeps the plan that waits in step with the one it is sold instead of, in what it has not of its own', () => {
    const plus = named(2, 'plus', { badge: 1, replacedBy: 'plus_2' });
    const next = named(6, 'plus_2', { badge: 1, names: plus.names });
    const text = { fa: 'x' };
    expect(goesAlong([plus, next], plus, { names: text, descriptions: text, badge: 0 })).toEqual([{ plan: next, patch: { names: text, descriptions: text, badge: 0 } }]);
    const own = { ...next, names: { fa: 'y' }, badge: 0 };
    expect(goesAlong([plus, own], plus, { names: text, descriptions: text, badge: 0 })).toEqual([{ plan: own, patch: { descriptions: text } }]);
    // The other way round nothing moves, and once it took over the two have nothing to do with each other.
    expect(goesAlong([plus, next], next, { names: text, badge: 1 })).toEqual([]);
    expect(goesAlong([{ ...plus, archivedAtMs: 5 }, next], { ...plus, archivedAtMs: 5 }, { names: text })).toEqual([]);
  });
});
