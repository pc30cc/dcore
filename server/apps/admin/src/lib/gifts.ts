import {
  giftKinds,
  giftMax,
  type AdminBulkResult,
  type AdminGiftFilter,
  type AdminGiftResult,
  type AdminGrantResult,
  type AdminGroupGift,
  type AdminGroupGiftList,
  type AdminGroupGiftPreview,
  type AdminGroupGiftResult,
  type AdminMe,
  type AdminPerson,
  type AdminPlan,
  type GiftKind,
  type GiftScope,
  type Locale,
  type SideEffects,
} from '@app/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { giftsChanged, grantPlans } from './grants';
import { peopleQuery, planName, type PeopleView } from './people';
import { queryClient, queryKeys } from './queries';
import { can, isOwner } from './session';

/**
 * Gifts: so many of one thing for one person, for several who were chosen,
 * or for everybody some chips leave. The server holds the most of each
 * (`giftMax`); a gift carries a `requestId` made once per dialog, so a
 * second press or a retry after a lost answer gives nothing twice.
 */

/** A gift to 2 to 50 chosen people. */
export const mayGiftMany = (me: AdminMe | null): boolean => can(me, 'users.bulk') && can(me, 'users.gift');
/** A gift to everybody a filter finds is the owner's alone. */
export const mayGiftGroup = (me: AdminMe | null): boolean => isOwner(me);

/** What can be given: a thing of the wallet, or days of a plan by the plan's own name. */
export interface GiftChoice {
  what: GiftKind;
  plan?: string;
}
export interface GiftDraft extends GiftChoice {
  amount: number;
  note: string;
  /** Days of a plan that begin on a later day (`YYYY-MM-DD`; '' while none is chosen); absent: they follow what the person has. */
  from?: string;
}

/** What one usually gives. */
const FIRST: Readonly<Record<GiftKind, number>> = { superlike: 5, boost: 1, spotlight: 1, dm: 5, plan_days: 30 };
/** Numbers one press away. */
const QUICK: Readonly<Record<GiftKind, readonly number[]>> = { superlike: [1, 5, 10], boost: [1, 3, 5], spotlight: [1, 3, 5], dm: [1, 5, 10], plan_days: [3, 7, 30, 90] };

export const firstAmount = (scope: GiftScope, what: GiftKind): number => Math.min(FIRST[what], giftMax(scope, what) ?? 1);
export const quickAmounts = (scope: GiftScope, what: GiftKind): number[] => QUICK[what].filter((n) => n <= (giftMax(scope, what) ?? 0));

/** The gifts of a scope, days by each plan that is on sale; without the plans (a role that does not read them) the wallet's alone. */
export function giftChoices(scope: GiftScope, plans: readonly AdminPlan[]): GiftChoice[] {
  return giftKinds
    .filter((what) => giftMax(scope, what) !== undefined)
    .flatMap((what): GiftChoice[] => (what === 'plan_days' ? grantPlans(plans).map((plan) => ({ what, plan: plan.key })) : [{ what }]));
}

export const sameChoice = (a: GiftChoice, b: GiftChoice): boolean => a.what === b.what && a.plan === b.plan;

/** «۵ سوپرلایک»، «۳۰ روز پلاس»: so many of a thing, in words. */
export function giftText(t: Translate, gift: { what: GiftKind; amount: number; plan?: string | null | undefined }, plans: readonly AdminPlan[], locale: Locale): string {
  const plan = gift.plan ? planName(plans.find((it) => it.key === gift.plan) ?? { key: gift.plan }, locale) : '';
  return t(`gift.amount.${gift.what}` as MessageKey, gift.what === 'plan_days' ? { n: gift.amount, plan } : { n: gift.amount });
}

const DAY_MS = 86_400_000;

/** The days a gift of plan days covers: from the day chosen, else after what the person has now, so nobody loses a day of it. */
export function giftPeriod(person: Pick<AdminPerson, 'plan'>, gift: Pick<GiftDraft, 'amount' | 'from'>, now: number): { from: string | null; until: string } {
  const after = gift.from ? Date.parse(startOfDay(gift.from)) : person.plan ? Date.parse(person.plan.until) : 0;
  const start = Math.max(now, after);
  return { from: after > now ? new Date(after).toISOString() : null, until: new Date(start + gift.amount * DAY_MS).toISOString() };
}

/** A chosen day's first instant where the admin is, as every date field of the panel means it. */
const startOfDay = (day: string) => new Date(`${day}T00:00:00`).toISOString();

const giftBody = (gift: GiftDraft) => ({ what: gift.what, amount: gift.amount, ...(gift.plan ? { plan: gift.plan } : {}), ...(gift.note.trim() ? { note: gift.note.trim() } : {}) });

/** Gives it. Days that begin on a later day are a grant with its start; every other gift is given at once. */
export async function giveTo(id: string, requestId: string, gift: GiftDraft): Promise<SideEffects> {
  if (gift.from) {
    const body = { requestId, user: id, plan: gift.plan, days: gift.amount, startsAt: startOfDay(gift.from), reason: gift.note.trim() };
    return (await apiRequest<AdminGrantResult>('/v1/admin/grants', { method: 'POST', body })).sideEffects;
  }
  return (await apiRequest<AdminGiftResult>(`/v1/admin/users/${id}/gift`, { method: 'POST', body: { requestId, ...giftBody(gift) } })).sideEffects;
}

export async function giveToSeveral(ids: readonly string[], requestId: string, gift: GiftDraft): Promise<AdminBulkResult> {
  return apiRequest<AdminBulkResult>('/v1/admin/users/bulk/gift', { method: 'POST', body: { requestId, users: ids, confirm: ids.length, ...giftBody(gift) } });
}

/** After a gift: the person's page, their wallet and plan, and the lists are read again. */
export function gave(id: string): void {
  giftsChanged(id);
  void queryClient.invalidateQueries({ queryKey: queryKeys.user(id) });
  void queryClient.invalidateQueries({ queryKey: ['users'] });
}

// ─── To a group ───────────────────────────────────────────────────────────

/** The chips a group's gift goes by: all of the list's but complaints and the state of an account. */
export function giftFilterOf(view: PeopleView): AdminGiftFilter {
  const { city, gender, new: newcomers, plan, unliked } = view;
  return { ...(city === undefined ? {} : { city }), ...(gender === undefined ? {} : { gender }), ...(newcomers ? { new: true } : {}), ...(plan ? { plan: true } : {}), ...(unliked ? { unliked: true } : {}) };
}

const groupKeys = { list: ['giftGroups', 'list'] as const, preview: (query: string) => ['giftGroups', 'preview', query] as const };

/** How many people a gift by these chips would reach now. */
export function useGroupPreview(filter: AdminGiftFilter, enabled: boolean) {
  const query = new URLSearchParams(peopleQuery(filter)).toString();
  return useQuery({
    queryKey: groupKeys.preview(query),
    enabled,
    // The number is confirmed by typing: it is never an old one.
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => apiRequest<AdminGroupGiftPreview>(`/v1/admin/gifts/preview${query === '' ? '' : `?${query}`}`, { signal }),
  });
}

/** A gift on its way is looked at this often. */
const RUNNING_MS = 3_000;

/** The gifts given to groups, the newest first; while one is on its way its figures move. */
export function useGroupGifts(enabled: boolean) {
  return useInfiniteQuery({
    queryKey: groupKeys.list,
    enabled,
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminGroupGiftList) => last.nextCursor,
    refetchInterval: (query) => (query.state.data?.pages[0]?.items.some((gift: AdminGroupGift) => gift.state === 'running') ? RUNNING_MS : false),
    queryFn: ({ pageParam, signal }) => apiRequest<AdminGroupGiftList>(`/v1/admin/gifts?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
}

export async function giveToGroup(input: { requestId: string; filter: AdminGiftFilter; people: number; confirm: number; gift: GiftDraft }): Promise<AdminGroupGiftResult> {
  const { gift, ...asked } = input;
  try {
    return await apiRequest<AdminGroupGiftResult>('/v1/admin/gifts', { method: 'POST', body: { ...asked, ...giftBody(gift) } });
  } finally {
    // Refused too: another one may be on its way, or this one since a first press.
    void queryClient.invalidateQueries({ queryKey: groupKeys.list });
  }
}

export async function stopGroupGift(id: string): Promise<AdminGroupGiftResult> {
  try {
    return await apiRequest<AdminGroupGiftResult>(`/v1/admin/gifts/${id}/stop`, { method: 'POST' });
  } finally {
    void queryClient.invalidateQueries({ queryKey: groupKeys.list });
  }
}
