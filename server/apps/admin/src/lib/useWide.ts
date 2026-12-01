import { useSyncExternalStore } from 'react';

/** The `sm` breakpoint (40rem): a phone is narrower. */
const WIDE = '(min-width: 40rem)';

function subscribeWide(change: () => void): () => void {
  const media = window.matchMedia?.(WIDE);
  media?.addEventListener('change', change);
  return () => media?.removeEventListener('change', change);
}

/** Whether the window is at least `sm` wide (wider than a phone); follows a resize or a turned phone. */
export function useWide(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia?.(WIDE).matches ?? true,
    () => true,
  );
}
