import type { AdminUserDetail } from '@app/shared';

// The rules of `PATCH /v1/admin/users/{id}/basics` the panel checks before sending (the server checks them again).

/** What the route corrects. */
export type BasicsPart = 'birthDate' | 'gender';

/** Accounts whose birth date and gender may be corrected: past onboarding, not deleted. */
const EDITABLE: ReadonlySet<AdminUserDetail['status']> = new Set(['pending_review', 'active', 'snoozed', 'suspended', 'banned']);

export function basicsEditable(user: AdminUserDetail): boolean {
  return EDITABLE.has(user.status);
}

export const BIRTH_DATE_MIN = '1900-01-01';
const ADULT_AGE = 18;
export const REASON_MIN = 3;
export const REASON_MAX = 500;

/** Full years on `today` (UTC) of someone born on `day` (`YYYY-MM-DD`), as the server counts them. */
export function ageOn(day: string, today: Date): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const month = today.getUTCMonth() + 1;
  return today.getUTCFullYear() - y - (month < m || (month === m && today.getUTCDate() < d) ? 1 : 0);
}

/** The latest birth date that is 18 on the day the account was made (so also today): that day, 18 years earlier. */
export function latestBirthDate(createdAt: string): string {
  const made = new Date(createdAt);
  const year = made.getUTCFullYear() - ADULT_AGE;
  const month = made.getUTCMonth() + 1;
  let day = made.getUTCDate();
  // 29 February of a year without one: the 28th is the last day still 18 on it.
  if (month === 2 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) day = 28;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
