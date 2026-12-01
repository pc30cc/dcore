/**
 * "Served": the one rule for what a mirror holds, the TypeScript twin of the
 * SQL function `storage_served(photo_status, width, mod_flags,
 * account_status)` that every statement asking the question calls. The fakes
 * and the tests use this one; a parity test compares both on every
 * combination.
 *
 * A photo is served when it is approved (3) or in review (2), its variants
 * were written (`width` set) and its account is in status 1-4 (onboarding,
 * pending review, active, snoozed); a photo in review whose automatic labels
 * include nudity (1) or a possible minor (8) waits for a human first.
 */

/** The automatic labels that keep a photo in review off the mirrors (nudity 1, possible minor 8). */
export const STORAGE_HELD_LABELS = 1 | 8;

export function storageServed(photoStatus: number, width: number | null, modFlags: number, accountStatus: number): boolean {
  if (photoStatus !== 2 && photoStatus !== 3) return false;
  if (width === null) return false;
  if (accountStatus < 1 || accountStatus > 4) return false;
  return !(photoStatus === 2 && (modFlags & STORAGE_HELD_LABELS) !== 0);
}
