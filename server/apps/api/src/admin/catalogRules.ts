import type { RankPair } from '@app/db';
import { planFlagKeys, planQuotaKeys, planTakesAway, type PlanFlag, type PlanGives, type PlanQuota } from '@app/shared';

/**
 * The catalogue's own rules, without a database (`routes/adminCatalog.ts`
 * applies them): what the plan sold "from now on" and its products are
 * called, and which change of the order would take from people who paid.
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
  const part = new RegExp(`(^|[._])${spelled(from)}(?=$|[._])`);
  for (const id of ids) {
    if (out.has(id)) continue;
    const base = (part.test(id) ? id.replace(part, `$1${spelled(to)}`) : `${id}.${number}`).slice(0, 94);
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
 * The pairs of plans a new order turns around although the one that comes
 * out on top gives less of something than the one it passes. Somebody who
 * holds both gets the upper one, so whoever paid for the lower one would
 * lose what is in `takesAway`. `next`: the new rank of each plan by id.
 */
export function turnedAround(plans: readonly OrderedPlan[], next: ReadonlyMap<number, number>): { pairs: RankPair[]; takesAway: (PlanFlag | PlanQuota)[] } {
  const pairs: RankPair[] = [];
  const taken = new Set<PlanFlag | PlanQuota>();
  const rankOf = (plan: OrderedPlan) => next.get(plan.id) ?? plan.rank;
  for (const upper of plans) {
    for (const lower of plans) {
      if (upper.rank >= lower.rank || rankOf(upper) <= rankOf(lower)) continue;
      const takes = planTakesAway(lower, upper);
      if (takes.length === 0) continue;
      pairs.push({ upper: upper.id, lower: lower.id });
      for (const key of takes) taken.add(key);
    }
  }
  return { pairs, takesAway: [...planFlagKeys, ...planQuotaKeys].filter((key) => taken.has(key)) };
}
