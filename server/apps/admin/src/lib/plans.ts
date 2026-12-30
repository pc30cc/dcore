import {
  FREE_PLAN_KEY,
  NEW_PLAN_KEY,
  PLAN_DESCRIPTION_MAX,
  PLAN_NAME_MAX,
  planFlagKeys,
  planQuotaKeys,
  quotaLowered,
  textDirection,
  type AdminMe,
  type AdminPlan,
  type AdminPlanCreate,
  type AdminPlanSuccessor,
  type AdminPlanUpdate,
  type Locale,
  type PlanFlag,
  type PlanQuota,
} from '@app/shared';
import { useSyncExternalStore } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { isolate, type Translate } from '@/i18n/translate';
import { localized } from './format';
import { can, isOwner, sessionState, subscribeSession } from './session';

/**
 * The plans as the panel works with them: how they stand beside each other,
 * the draft of one plan's page (what was changed and is not saved yet, kept
 * beside the pages so that leaving one does not lose it), what a change
 * takes away, and the request bodies. An edit sends only what changed: the
 * API refuses to take from people who paid, and a new plan is made for the
 * buyers to come instead (`successor`).
 */

export const planLocales = ['fa', 'en', 'tr'] as const;
export type PlanLocale = (typeof planLocales)[number];

export { PLAN_DESCRIPTION_MAX, PLAN_NAME_MAX };

/** No end to it. */
export const UNLIMITED = -1;

/** Plans, products and prices are the owner's to change; everybody else with the right to them looks. */
export const mayChangeCatalogue = (me: AdminMe | null): boolean => isOwner(me) && can(me, 'billing.catalog');

// ─── Side by side ───────────────────────────────────────────────────────────

/** A plan's name in the panel's language; the key only for a plan without any name. */
export const planName = (plan: Pick<AdminPlan, 'key' | 'names'>, locale: Locale): string => localized(plan.names, locale, plan.key);

/** Letters read the other way than the page's own. */
const OTHER_WAY = { rtl: /\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}/u, ltr: /\p{Script=Arabic}|\p{Script=Hebrew}/u };

/** A plan's name with a number right after it («VIP، ۳ ماهه»): one in the other script is set apart, or the number would leave its own word for the name's side. */
export const nameBeforeNumber = (name: string, locale: Locale): string => (OTHER_WAY[textDirection(locale)].test(name) ? isolate(name) : name);

/** The plan that `plan` shall be sold instead of, while it waits for its first product to be turned on. */
export function waitsFor(plan: AdminPlan, plans: readonly AdminPlan[]): AdminPlan | null {
  return plan.archivedAt === null ? (plans.find((other) => other.archivedAt === null && other.replacedBy === plan.key) ?? null) : null;
}

/** Its name where the plan it waits to take the place of stands beside it: «پلاس تازه» next to «پلاس». */
export const planNameBeside = (t: Translate, locale: Locale, plan: AdminPlan, plans: readonly AdminPlan[]): string =>
  waitsFor(plan, plans) === null ? planName(plan, locale) : t('plan.fresh', { name: planName(plan, locale) });

/** The plans people choose between, everybody's own first, the best last: no archived one, none that waits to take another's place. */
export function plansSideBySide(plans: readonly AdminPlan[]): AdminPlan[] {
  return plans.filter((plan) => plan.archivedAt === null && waitsFor(plan, plans) === null).sort((a, b) => a.rank - b.rank);
}

/** The plans no longer sold: who still has one first. */
export function plansBefore(plans: readonly AdminPlan[]): AdminPlan[] {
  return plans.filter((plan) => plan.archivedAt !== null).sort((a, b) => b.holders.people - a.holders.people || Date.parse(b.archivedAt!) - Date.parse(a.archivedAt!));
}

/** Whether `more` gives more of a quota than `than`. */
export const quotaRaised = (than: number, more: number): boolean => quotaLowered(more, than);

// ─── What was changed and is not saved ──────────────────────────────────────

export type PlanField = `flag.${PlanFlag}` | `quota.${PlanQuota}` | `name.${PlanLocale}` | `about.${PlanLocale}` | 'first' | 'sale';
export type PlanValue = boolean | number | string;
/** What each changed field shall say. */
export type PlanDraft = ReadonlyMap<PlanField, PlanValue>;

/** The fields in the order the page shows them. */
const planFields: readonly PlanField[] = [
  ...planQuotaKeys.map((key) => `quota.${key}` as const),
  ...planFlagKeys.map((key) => `flag.${key}` as const),
  ...planLocales.map((locale) => `name.${locale}` as const),
  ...planLocales.map((locale) => `about.${locale}` as const),
  'first',
  'sale',
];

const partOf = (field: PlanField): string => field.slice(field.indexOf('.') + 1);

/** What a plan says in a field now. */
export function planValue(plan: AdminPlan, field: PlanField): PlanValue {
  const part = partOf(field);
  if (field.startsWith('flag.')) return plan.features[part as PlanFlag];
  if (field.startsWith('quota.')) return plan.quotas[part as PlanQuota];
  if (field.startsWith('name.')) return plan.names[part as PlanLocale] ?? '';
  if (field.startsWith('about.')) return plan.descriptions[part as PlanLocale] ?? '';
  return field === 'first' ? plan.badge === 'popular' : plan.active;
}

const NOTHING: PlanDraft = new Map();
let drafts: ReadonlyMap<string, PlanDraft> = new Map();
let writer: string | null = null;
const listeners = new Set<() => void>();

function setDraft(key: string, draft: PlanDraft): void {
  const next = new Map(drafts);
  if (draft.size === 0) next.delete(key);
  else next.set(key, draft);
  drafts = next;
  for (const listener of listeners) listener();
}

// A draft is one admin's: gone with a sign-out, and with somebody else's sign-in; a session that only ran out keeps it.
subscribeSession(() => {
  const { status, me } = sessionState();
  if ((status === 'signedOut' || (me !== null && writer !== null && me.id !== writer)) && drafts.size > 0) {
    drafts = new Map();
    for (const listener of listeners) listener();
  }
  if (me !== null) writer = me.id;
});

export const planDraft = (key: string): PlanDraft => drafts.get(key) ?? NOTHING;

export function usePlanDraft(key: string): PlanDraft {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => planDraft(key),
    () => planDraft(key),
  );
}

/** Takes a value into the plan's draft, or out of it when the plan says that already. */
export function changePlan(plan: AdminPlan, field: PlanField, value: PlanValue): void {
  const next = new Map(planDraft(plan.key));
  if (value === planValue(plan, field)) next.delete(field);
  else next.set(field, value);
  setDraft(plan.key, next);
}

export function dropPlanDraft(key: string, fields?: readonly PlanField[]): void {
  setDraft(key, fields === undefined ? NOTHING : new Map([...planDraft(key)].filter(([field]) => !fields.includes(field))));
}

export interface PlanChange {
  field: PlanField;
  from: PlanValue;
  to: PlanValue;
  /** Whoever has the plan would get less. */
  less: boolean;
}

/** Everything the draft changes, in the page's order; what the plan says already by now is not a change. */
export function planChanges(plan: AdminPlan, draft: PlanDraft): PlanChange[] {
  return planFields.flatMap((field) => {
    const to = draft.get(field);
    const from = planValue(plan, field);
    if (to === undefined || to === from) return [];
    const less = field.startsWith('flag.') ? to === false : field.startsWith('quota.') && quotaLowered(from as number, to as number);
    return [{ field, from, to, less }];
  });
}

const CONTROL = /\p{Cc}/u;

/** What is wrong with the draft, by field; empty when it can be saved. */
export function planProblems(plan: AdminPlan, draft: PlanDraft): Partial<Record<PlanField, MessageKey>> {
  const problems: Partial<Record<PlanField, MessageKey>> = {};
  const said = (field: PlanField) => String(draft.get(field) ?? planValue(plan, field)).trim();
  for (const [field, value] of draft) if (typeof value === 'string' && CONTROL.test(value)) problems[field] = 'form.controlChars';
  if (said('name.fa') === '' && said('name.en') === '') problems['name.fa'] = 'plan.error.nameRequired';
  return problems;
}

/** Trimmed texts in every language that has one, the draft's over the plan's (the API replaces the whole map). */
function textsOf(plan: AdminPlan, draft: PlanDraft, kind: 'name' | 'about'): Partial<Record<PlanLocale, string>> {
  return Object.fromEntries(
    planLocales.flatMap((locale) => {
      const field: PlanField = `${kind}.${locale}`;
      const text = String(draft.get(field) ?? planValue(plan, field)).trim();
      return text === '' ? [] : [[locale, text]];
    }),
  );
}

const gives = (changes: readonly PlanChange[]): AdminPlanSuccessor => {
  const of = (kind: 'flag.' | 'quota.') => changes.filter((change) => change.field.startsWith(kind)).map((change) => [partOf(change.field), change.to] as const);
  const [features, quotas] = [of('flag.'), of('quota.')];
  return { ...(features.length > 0 ? { features: Object.fromEntries(features) } : {}), ...(quotas.length > 0 ? { quotas: Object.fromEntries(quotas) } : {}) };
};

/** `PATCH /v1/admin/plans/:key`: only what changed; null when nothing did. `texts`: without what the plan gives (that part goes to the plan sold from now on). */
export function planPatchBody(plan: AdminPlan, draft: PlanDraft, only?: 'texts'): AdminPlanUpdate | null {
  const changes = planChanges(plan, draft);
  const has = (kind: string) => changes.some((change) => change.field.startsWith(kind));
  const body: AdminPlanUpdate = {
    ...(has('name.') ? { names: textsOf(plan, draft, 'name') } : {}),
    ...(has('about.') ? { descriptions: textsOf(plan, draft, 'about') } : {}),
    ...(has('first') ? { badge: draft.get('first') === true ? 'popular' : null } : {}),
    ...(has('sale') ? { active: draft.get('sale') === true } : {}),
    ...(only === 'texts' ? {} : gives(changes)),
  };
  return Object.keys(body).length === 0 ? null : body;
}

/** `POST /v1/admin/plans/:key/successor`: what the plan sold from now on gives otherwise than this one. */
export const planSuccessorBody = (plan: AdminPlan, draft: PlanDraft): AdminPlanSuccessor => gives(planChanges(plan, draft));

// ─── A new plan ─────────────────────────────────────────────────────────────

/** The key a new plan gets by itself, from its name in Latin letters or as the next `plan_n`; a key is never used twice. */
export function newPlanKey(name: string, plans: readonly AdminPlan[]): string {
  const taken = new Set(plans.map((plan) => plan.key));
  const latin = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 24);
  const base = NEW_PLAN_KEY.test(latin) ? latin : 'plan';
  if (base !== 'plan' && !taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

/** `POST /v1/admin/plans`: everything of `from`, under its own names. */
export function planCreateBody(names: Partial<Record<PlanLocale, string>>, key: string, from: AdminPlan): AdminPlanCreate {
  return { key, names, features: { ...from.features }, quotas: { ...from.quotas }, copyFrom: from.key };
}

// ─── The order ──────────────────────────────────────────────────────────────

/** The upgrade order: every plan but free, best last (`PUT /v1/admin/plan-ranks`). */
export function rankOrder(plans: readonly AdminPlan[]): AdminPlan[] {
  return plans.filter((plan) => plan.key !== FREE_PLAN_KEY).sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key));
}

/** Exchanges a plan's place with the one next to it. */
export function moveInOrder(order: readonly string[], index: number, by: -1 | 1): string[] {
  const target = index + by;
  if (index < 0 || index >= order.length || target < 0 || target >= order.length) return [...order];
  const next = [...order];
  const moved = next[index]!;
  next[index] = next[target]!;
  next[target] = moved;
  return next;
}
