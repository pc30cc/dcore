import { useCallback, useSyncExternalStore } from 'react';

/** The breakpoints a component asks about: `sm` (wider than a phone) and `xl` (room for a second column). */
const widths = { sm: '(min-width: 40rem)', xl: '(min-width: 80rem)' } as const;

/** Whether the window is at least this wide (`sm`: wider than a phone); follows a resize or a turned phone. */
export function useWide(width: keyof typeof widths = 'sm'): boolean {
  const query = widths[width];
  const subscribe = useCallback(
    (change: () => void) => {
      const media = window.matchMedia?.(query);
      media?.addEventListener('change', change);
      return () => media?.removeEventListener('change', change);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(query).matches ?? true,
    () => true,
  );
}
