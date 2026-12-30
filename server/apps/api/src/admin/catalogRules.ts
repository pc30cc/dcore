import type { CatalogPlanFollow, CatalogPlanPatch, CatalogPlanRow, RankPair } from '@app/db';
import { badgeCode, planFlagKeys, planQuotaKeys, planTakesAway, type PlanFlag, type PlanGives, type PlanQuota } from '@app/shared';

/**
 * The catalogue's own rules, without a database (`routes/adminCatalog.ts`
 * applies them): what the plan sold "from now on" and its products are
 * called, which plans change along with another one, and which change would
 * give somebody who paid for one plan less through another.
 */

/** The key of the plan sold instead of `key`: the same word with the next number no plan ever had (`plus`, `plus_2`, `plus_3`). */
export function successorKey(key: string, taken: ReadonlySet<string>): string {
  // 31 characters at most, the number's included.
  const word = key.replace(/_\d+$/, '').slice(0, 26);
  let n = 2;
  while (taken.has(`${word}_${n}`)) n += 1;
  return `${word}_${n}`;
}

/** A plan key as a product id spells it: `plus_2` is `plus2`. */
const spelled = (key: string) => key.replaceAll('_', '');

/**
 * The product ids the new plan is sold under in one store, by the old ones:
 * the part that spells the plan spells the new one (`sub.plus.1m` becomes
 * `sub.plus2.1m`), an id that does not spell it ends in the new number. An
 * id the store's rows have already (`taken`) gets one more number.
 */
export function successorProductIds(ids: Iterable<string>, from: string, to: string, taken: ReadonlySet<string>): Map<string, string> {
  const used = new Set(taken);
  const out = new Map<string, string>();
  const number = /\d+$/.exec(to)?.[0] ?? '2';
  /** The id with its first part that spells the old plan spelling the new one; null where none does. */
  const respelled = (id: string) => {
    const parts = id.split(/([._])/);
    const at = parts.indexOf(spelled(from));
    return at < 0 ? null : parts.with(at, spelled(to)).join('');
  };
  for (const id of ids) {
    if (out.has(id)) continue;
    const base = (respelled(id) ?? `${id}.${number}`).slice(0, 94);
    let next = base;
    for (let n = 2; used.has(next); n += 1) next = `${base}.${n}`;
    used.add(next);
    out.set(id, next);
  }
  return out;
}

export interface OrderedPlan extends PlanGives {
  id: number;
  rank: number;
}

/**
 * The pairs of plans of which the upper one gives less of something than the
 * lower one because of a change: a new order turned them around (`next`: the
 * new ranks by id), or the upper one is made smaller (`gives`: what a plan
 * gives after the change, by id). Somebody who holds both gets the upper
 * one, so whoever paid for the lower one would lose what is in `takesAway`.
 * What the upper one gave less of before, and still does, is not the
 * change's.
 */
export function turnedAround(
  plans: readonly OrderedPlan[],
  next: ReadonlyMap<number, number>,
  gives: ReadonlyMap<number, PlanGives> = new Map(),
): { pairs: RankPair[]; takesAway: (PlanFlag | PlanQuota)[] } {
  const pairs: RankPair[] = [];
  const taken = new Set<PlanFlag | PlanQuota>();
  const rankOf = (plan: OrderedPlan) => next.get(plan.id) ?? plan.rank;
  for (const upper of plans) {
    const after = gives.get(upper.id) ?? upper;
    const lowered = planTakesAway(upper, after);
    for (const lower of plans) {
      if (rankOf(upper) <= rankOf(lower)) continue;
      const less = planTakesAway(lower, after);
      const takes = upper.rank > lower.rank ? less.filter((key) => lowered.includes(key)) : less;
      if (takes.length === 0) continue;
      pairs.push({ upper: upper.id, lower: lower.id });
      for (const key of takes) taken.add(key);
    }
  }
  return { pairs, takesAway: [...planFlagKeys, ...planQuotaKeys].filter((key) => taken.has(key)) };
}

type FollowedPlan = Pick<CatalogPlanRow, 'id' | 'key' | 'archivedAtMs' | 'replacedBy' | 'badge' | 'names' | 'descriptions'>;
/** The part of a plan's change that can reach another plan. */
export type FollowedPatch = Pick<CatalogPlanPatch, keyof CatalogPlanFollow>;

const sameTexts = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * What changes with `plan` in the same write:
 * - the paywall opens on one plan, so the one that had the mark loses it
 *   when this one gets it;
 * - the plan that waits to be sold instead of it is the same plan to who is
 *   going to buy it: it shares its place, and its name and texts for as long
 *   as it has none of its own.
 */
export function goesAlong<P extends FollowedPlan>(plans: readonly P[], plan: FollowedPlan, patch: FollowedPatch): { plan: P; patch: CatalogPlanFollow }[] {
  const popular = badgeCode('popular');
  const waitsFor = (next: FollowedPlan, old: FollowedPlan) => old.archivedAtMs === null && old.replacedBy === next.key;
  return plans.flatMap((other) => {
    if (other.id === plan.id) return [];
    const change: CatalogPlanFollow = {};
    if (waitsFor(other, plan)) {
      if (patch.names !== undefined && sameTexts(other.names, plan.names)) change.names = patch.names;
      if (patch.descriptions !== undefined && sameTexts(other.descriptions, plan.descriptions)) change.descriptions = patch.descriptions;
      if (patch.badge !== undefined && other.badge === plan.badge) change.badge = patch.badge;
    } else if (patch.badge === popular && other.badge === popular && !waitsFor(plan, other)) change.badge = 0;
    return Object.keys(change).length > 0 ? [{ plan: other, patch: change }] : [];
  });
}
