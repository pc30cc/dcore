import {
  FREE_PLAN_KEY,
  walletItem,
  type AdminGrant,
  type AdminGrantList,
  type AdminMe,
  type AdminPlan,
  type AdminUserWallet,
  type AdminWalletAdjustmentList,
  type GrantState,
  type WalletBalance,
  type WalletItem,
} from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { asciiDigits } from './format';
import { waitsFor } from './plans';
import { queryClient } from './queries';
import { can } from './session';

/**
 * Plan days given by admins and the wallet's admin rows (gifts and
 * corrections). A write carries a `requestId` made once per dialog, so a
 * second click or a retry after a lost answer does the write once (the API
 * answers 409 `duplicate_request`, which the panel treats as done).
 */

export type GrantFilter = 'all' | 'active';

export const grantKeys = {
  list: (state: GrantFilter, user: string | null) => ['grants', state, user ?? ''] as const,
  adjustments: ['walletAdjustments'] as const,
};

const PAGE = 25;

/** Grants: all newest first, or the running and coming ones by their end; `user` one person's. */
export function useGrants(state: GrantFilter, user: string | null = null, enabled = true) {
  return useInfiniteQuery({
    queryKey: grantKeys.list(state, user),
    enabled,
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminGrantList) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ state, limit: String(PAGE) });
      if (user) query.set('user', user);
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<AdminGrantList>(`/v1/admin/grants?${query.toString()}`, { signal });
    },
  });
}

/** Every admin gift and correction of a wallet, newest first. */
export function useWalletAdjustments(enabled = true) {
  return useInfiniteQuery({
    queryKey: grantKeys.adjustments,
    enabled,
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminWalletAdjustmentList) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<AdminWalletAdjustmentList>(`/v1/admin/wallet-adjustments?limit=${PAGE}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
}

/** After a grant, an end or a wallet write: the lists and the person's tabs read again. */
export function giftsChanged(userId: string): void {
  void queryClient.invalidateQueries({ queryKey: ['grants'] });
  void queryClient.invalidateQueries({ queryKey: grantKeys.adjustments });
  for (const tab of ['purchases', 'wallet']) void queryClient.invalidateQueries({ queryKey: ['user', userId, tab] });
}

/** Days of a plan and wallet gifts: `billing.grant`, or `users.gift` (a user-page action). */
export const mayGift = (me: AdminMe | null): boolean => can(me, 'billing.grant') || can(me, 'users.gift');
/** Corrections of any balance and ending a grant early: `billing.grant` only. */
export const mayCorrect = (me: AdminMe | null): boolean => can(me, 'billing.grant');

export const grantTone: Readonly<Record<GrantState, 'green' | 'blue' | 'gray' | 'red'>> = {
  scheduled: 'blue',
  active: 'green',
  ended: 'gray',
  revoked: 'red',
};

/**
 * The last day a grant's period shows: when it ended early, the end; when it
 * was ended before it began, its planned end (the state says it never ran).
 */
export function grantShownEnd(grant: Pick<AdminGrant, 'startsAt' | 'endsAt' | 'revokedAt'>): string {
  if (grant.revokedAt === null || Date.parse(grant.revokedAt) <= Date.parse(grant.startsAt)) return grant.endsAt;
  return grant.revokedAt;
}

/** Why the days were given; null where nobody said (the server keeps a dash in the reason's place). */
export const grantReason = (grant: Pick<AdminGrant, 'reason'>): string | null => (grant.reason.trim() === '\u2014' ? null : grant.reason);

/** A grant that can still end early: running or to come. */
export const grantEndable = (state: GrantState): boolean => state === 'active' || state === 'scheduled';

/** The plans a grant may give: every one but free, the archived ones and one that waits to take another's place, by rank. */
export function grantPlans(plans: readonly AdminPlan[]): AdminPlan[] {
  return plans.filter((plan) => plan.key !== FREE_PLAN_KEY && plan.archivedAt === null && waitsFor(plan, plans) === null).sort((a, b) => a.rank - b.rank);
}

export const walletItems: readonly WalletItem[] = walletItem.names;
export const walletBalances: readonly WalletBalance[] = ['gifts', 'play', 'bazaar'];

/** The balance of one item in one balance (gifts: the server's own, store null) from a wallet page. */
export function balanceOf(wallet: AdminUserWallet | undefined, item: WalletItem, balance: WalletBalance): number | null {
  if (!wallet) return null;
  const store = balance === 'gifts' ? null : balance;
  return wallet.balances.find((b) => b.item === item && b.store === store)?.balance ?? 0;
}

/** A typed public id as the API reads it (lower case, Latin digits). */
export const personId = (value: string): string => asciiDigits(value.trim()).toLowerCase();

/** A fresh id for one dialog's write. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
