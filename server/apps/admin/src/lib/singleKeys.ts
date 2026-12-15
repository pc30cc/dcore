import { useSyncExternalStore } from 'react';
import { readPreference, writePreference } from '@/lib/storage';

/**
 * The single-key shortcuts (J and K in the lists: users, support, reports
 * and appeals; A, R, J and K in the review queues) can be turned off in the account menu, for an admin who
 * types by voice or presses keys by accident (WCAG 2.1.4). On by default,
 * kept per browser. Keys with Ctrl or ⌘ (the palette) are not single keys
 * and stay on.
 */
const STORAGE_KEY = 'admin.singleKeys';
const listeners = new Set<() => void>();
// The choice of this page when storage cannot keep it (a private window, blocked site data).
let unsaved: boolean | null = null;

export function singleKeysOn(): boolean {
  const saved = readPreference(STORAGE_KEY);
  if (saved !== null) return saved !== 'off';
  return unsaved ?? true;
}

export function setSingleKeys(on: boolean): void {
  writePreference(STORAGE_KEY, on ? 'on' : 'off');
  unsaved = on;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the single-key shortcuts are on, following the switch. */
export function useSingleKeys(): boolean {
  return useSyncExternalStore(subscribe, singleKeysOn, () => true);
}
