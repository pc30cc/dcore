import { REFERRAL_LIMITS, walletItem, type AdminReferralSettings, type AdminReferralStats, type AdminUserReferral, type FieldIssue, type Locale, type WalletItem, type referralRefuseReason, type referralStatus } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { formatPlain } from './format';

/**
 * Invites (`/v1/admin/referrals/*`, `/v1/admin/users/{id}/referral`): the
 * settings and their form, the counts of the last days (UTC) with the top
 * inviters, and a person's own line (who invited them, how many they
 * invited).
 */

export const referralKeys = {
  settings: ['referralSettings'] as const,
  stats: (from: string, to: string) => ['referralStats', from, to] as const,
  user: (id: string) => ['user', id, 'referral'] as const,
};

export const referralItems: readonly WalletItem[] = walletItem.names;

/** The ranges the counts offer, in days up to today (UTC). */
export const referralRanges = ['7', '30', '90'] as const;
export type ReferralRange = (typeof referralRanges)[number];

/** The refusals a count shows: `self` is never stored (such a claim is refused outright). */
export const referralRefusals = ['same_device', 'inviter_inactive', 'cap_reached', 'invitee_left', 'inviter_hidden'] as const;

export const referralRefusalWord: Readonly<Record<(typeof referralRefuseReason.names)[number], MessageKey>> = {
  self: 'referrals.refused.self',
  same_device: 'referrals.refused.same_device',
  inviter_inactive: 'referrals.refused.inviter_inactive',
  cap_reached: 'referrals.refused.cap_reached',
  invitee_left: 'referrals.refused.invitee_left',
  inviter_hidden: 'referrals.refused.inviter_hidden',
};

export const referralStatusWord: Readonly<Record<(typeof referralStatus.names)[number], MessageKey>> = {
  pending: 'referrals.status.pending',
  rewarded: 'referrals.status.rewarded',
  refused: 'referrals.status.refused',
  expired: 'referrals.status.expired',
};

export function useReferralSettings() {
  return useQuery({
    queryKey: referralKeys.settings,
    queryFn: ({ signal }) => apiRequest<AdminReferralSettings>('/v1/admin/referrals/settings', { signal }),
  });
}

export function saveReferralSettings(body: Record<string, unknown>): Promise<AdminReferralSettings> {
  return apiRequest<AdminReferralSettings>('/v1/admin/referrals/settings', { method: 'PUT', body });
}

/** The UTC days of the last `days` days, today included. */
export function referralRangeOf(days: number, now: Date = new Date()): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00.000Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function useReferralStats(from: string, to: string) {
  return useQuery({
    queryKey: referralKeys.stats(from, to),
    queryFn: ({ signal }) => apiRequest<AdminReferralStats>(`/v1/admin/referrals/stats?${new URLSearchParams({ from, to }).toString()}`, { signal }),
  });
}

export function useUserReferral(id: string, enabled: boolean) {
  return useQuery({
    queryKey: referralKeys.user(id),
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminUserReferral>(`/v1/admin/users/${encodeURIComponent(id)}/referral`, { signal }),
  });
}

/** Claims that earned the inviter nothing, all reasons together. */
export function refusedTotal(refused: AdminReferralStats['totals']['refused']): number {
  return Object.values(refused).reduce((sum, n) => sum + n, 0);
}

// ─── The settings form ──────────────────────────────────────────────────────

export interface ReferralForm {
  enabled: boolean;
  qualify: AdminReferralSettings['qualify'];
  inviterItem: WalletItem;
  inviterQuantity: string;
  inviteeItem: WalletItem;
  inviteeQuantity: string;
  capPer30Days: string;
  claimDays: string;
  pendingDays: string;
}

export type ReferralNumberField = 'inviterQuantity' | 'inviteeQuantity' | 'capPer30Days' | 'claimDays' | 'pendingDays';
export type ReferralField = ReferralNumberField | 'qualify';
export type ReferralProblems = Partial<Record<ReferralField, { key: MessageKey; values?: Readonly<Record<string, number>> }>>;
export type ReferralValues = Omit<AdminReferralSettings, 'version' | 'verificationAvailable'>;

export const REFERRAL_BOUNDS: Readonly<Record<ReferralNumberField, { min: number; max: number }>> = {
  inviterQuantity: { min: 1, max: REFERRAL_LIMITS.quantityMax },
  inviteeQuantity: { min: 1, max: REFERRAL_LIMITS.quantityMax },
  capPer30Days: { min: REFERRAL_LIMITS.capMin, max: REFERRAL_LIMITS.capMax },
  claimDays: { min: 1, max: REFERRAL_LIMITS.claimDaysMax },
  pendingDays: { min: 1, max: REFERRAL_LIMITS.pendingDaysMax },
};

const NUMBER_FIELDS = Object.keys(REFERRAL_BOUNDS) as ReferralNumberField[];

export function referralFormOf(settings: AdminReferralSettings, locale: Locale): ReferralForm {
  const plain = (n: number) => formatPlain(n, locale);
  return {
    enabled: settings.enabled,
    qualify: settings.qualify,
    inviterItem: settings.inviterReward.item,
    inviterQuantity: plain(settings.inviterReward.quantity),
    inviteeItem: settings.inviteeReward.item,
    inviteeQuantity: plain(settings.inviteeReward.quantity),
    capPer30Days: plain(settings.capPer30Days),
    claimDays: plain(settings.claimDays),
    pendingDays: plain(settings.pendingDays),
  };
}

export function redigitReferral(form: ReferralForm, locale: Locale): ReferralForm {
  const out = { ...form };
  for (const field of NUMBER_FIELDS) out[field] = inDigitsOf(form[field], locale);
  return out;
}

/** The values the form says, or the problems that stop a save (the API's checks, made here first). */
export function referralValues(form: ReferralForm, verificationAvailable: boolean): { values: ReferralValues } | { problems: ReferralProblems } {
  const problems: ReferralProblems = {};
  const numbers = {} as Record<ReferralNumberField, number>;
  for (const field of NUMBER_FIELDS) {
    const n = typedNumber(form[field]);
    const { min, max } = REFERRAL_BOUNDS[field];
    if (n === null || n < min || n > max) problems[field] = { key: 'referrals.error.range', values: { min, max } };
    else numbers[field] = n;
  }
  if (form.qualify === 'verified' && !verificationAvailable) problems.qualify = { key: 'referrals.error.verification' };
  if (Object.keys(problems).length > 0) return { problems };
  return {
    values: {
      enabled: form.enabled,
      qualify: form.qualify,
      inviterReward: { item: form.inviterItem, quantity: numbers.inviterQuantity },
      inviteeReward: { item: form.inviteeItem, quantity: numbers.inviteeQuantity },
      capPer30Days: numbers.capPer30Days,
      claimDays: numbers.claimDays,
      pendingDays: numbers.pendingDays,
    },
  };
}

/** Whether the form says what is stored. */
export function referralSaved(form: ReferralForm, settings: AdminReferralSettings): boolean {
  const checked = referralValues(form, true);
  if (!('values' in checked)) return false;
  const v = checked.values;
  return (
    v.enabled === settings.enabled &&
    v.qualify === settings.qualify &&
    v.inviterReward.item === settings.inviterReward.item &&
    v.inviterReward.quantity === settings.inviterReward.quantity &&
    v.inviteeReward.item === settings.inviteeReward.item &&
    v.inviteeReward.quantity === settings.inviteeReward.quantity &&
    v.capPer30Days === settings.capPer30Days &&
    v.claimDays === settings.claimDays &&
    v.pendingDays === settings.pendingDays
  );
}

/** The field a refusal's pointer names (`/inviterReward/quantity`, `/capPer30Days`, `/qualify`). */
export function referralFieldOf(pointer: string): ReferralField | null {
  const [top, sub] = pointer.split('/').slice(1);
  if (top === 'inviterReward' && sub === 'quantity') return 'inviterQuantity';
  if (top === 'inviteeReward' && sub === 'quantity') return 'inviteeQuantity';
  if (top === 'capPer30Days' || top === 'claimDays' || top === 'pendingDays' || top === 'qualify') return top;
  return null;
}

/** The API's refusals placed on their fields; `unplaced` when one could not be. */
export function referralServerProblems(issues: readonly FieldIssue[]): { problems: ReferralProblems; unplaced: boolean } {
  const problems: ReferralProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = referralFieldOf(issue.pointer);
    if (field === 'qualify') problems.qualify ??= { key: 'referrals.error.verification' };
    else if (field) problems[field] ??= { key: 'referrals.error.range', values: REFERRAL_BOUNDS[field] };
    else unplaced = true;
  }
  return { problems, unplaced };
}
