import { useSyncExternalStore } from 'react';

/**
 * The open page's own name for the top bar's trail (a request's subject, a
 * person's name), set by its PageHeader while it is shown. The trail shows
 * it after the section when the page is deeper than the section's own path.
 */
let crumb: string | null = null;
const listeners = new Set<() => void>();

export function setPageCrumb(value: string | null): void {
  if (value === crumb) return;
  crumb = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePageCrumb(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => crumb,
    () => null,
  );
}
