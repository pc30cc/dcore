import type { StorageMemberStatus } from '../../api/adminStorage.js';

/**
 * When a mirror is "In sync", and when a member "Needs a Test".
 *
 * In sync: the member is on; its last sync walk finished with no page
 * failure, from the current primary, and started after every live process
 * applied the rev that turned it on; its repair set is empty; `dirty_at` and
 * `walk_needed_at` are null; and its last passing Test has its current
 * settings version. Turning it off clears it; a change of keys or settings
 * suspends it until a Test passes; a moved deployment store voids it (through
 * `walk_needed_at`).
 */

export interface ReadinessState {
  status: StorageMemberStatus;
  /** The pool rev that turned it on. */
  onRev: number | null;
  /** The last complete sync walk without a page failure: when it ended, from which member, when it started. */
  syncedAt: Date | null;
  syncedFrom: number | null;
  walkStartedAt: Date | null;
  dirtyAt: Date | null;
  walkNeededAt: Date | null;
  testedVersion: string | null;
  settingsVersion: string;
}

export type NotInSyncReason = 'off' | 'needs_test' | 'never_synced' | 'other_primary' | 'processes_behind' | 'walk_needed' | 'dirty' | 'repair_pending';

/** A member whose keys or settings changed since its last passing Test: no proof counts, copies wait, walks wait. */
export function needsTest(member: { testedVersion: string | null; settingsVersion: string }): boolean {
  return member.testedVersion !== member.settingsVersion;
}

/**
 * Whether a member is in sync, and the first reason when it is not.
 * `appliedRevs`: the storage rev each live process reported applying.
 */
export function isInSync(state: ReadinessState, primaryId: number, appliedRevs: readonly number[], repairSize: number): { inSync: boolean; reason: NotInSyncReason | null } {
  const no = (reason: NotInSyncReason) => ({ inSync: false, reason });
  if (state.status !== 'on' || state.onRev === null) return no('off');
  if (needsTest(state)) return no('needs_test');
  if (state.syncedAt === null || state.walkStartedAt === null) return no('never_synced');
  if (state.syncedFrom !== primaryId) return no('other_primary');
  if (appliedRevs.length === 0 || appliedRevs.some((rev) => rev < (state.onRev ?? Infinity))) return no('processes_behind');
  if (state.walkNeededAt !== null) return no('walk_needed');
  if (state.dirtyAt !== null) return no('dirty');
  if (repairSize > 0) return no('repair_pending');
  return { inSync: true, reason: null };
}

/**
 * Whether a sync walk may grant readiness when it starts: every live process has applied the rev that turned the
 * member on (otherwise one of them may still be making copies from a view without it, and the walk runs but grants
 * nothing).
 */
export function walkGrantsReadiness(onRev: number | null, appliedRevs: readonly number[]): boolean {
  return onRev !== null && appliedRevs.length > 0 && appliedRevs.every((rev) => rev >= onRev);
}

/** A sync walk clears `walk_needed_at` only when it started after it (and finished without a page failure). */
export function syncWalkClearsWalkNeeded(walkStartedAt: Date, walkNeededAt: Date | null): boolean {
  return walkNeededAt === null || walkStartedAt.getTime() > walkNeededAt.getTime();
}

/** A repair run that emptied the set clears `dirty_at` only when no entry arrived after the run started. */
export function repairClearsDirty(runStartedAt: Date, dirtyAt: Date | null, repairSizeAtEnd: number): boolean {
  if (repairSizeAtEnd > 0) return false;
  return dirtyAt === null || dirtyAt.getTime() <= runStartedAt.getTime();
}
