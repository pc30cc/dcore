import { useCallback, useEffect, useRef, useState } from 'react';
import { singleKeysOn } from '@/lib/singleKeys';

/**
 * J and K move through the rows of a list (the users list, the support
 * inbox, the reports and appeals lists), Enter opens the row: the keys of
 * mail readers, for an admin who works down a queue. A report's page and an
 * appeal take no decision key. Read by `event.code`, the key's place on the
 * keyboard, as the review queues' keys are, so a Persian or Turkish layout
 * works the same. Focus moves with the keys, to the row's link (or its
 * first control, or the row itself), so a screen reader follows and Enter
 * on that link opens it as a click would; `open` runs when focus is on the
 * row itself. The keys act only while focus is in the list's area (the
 * element marked `data-list-scope` around the rows, else their table) or
 * on nothing in particular (the page itself), never from the sidebar, the
 * top bar or another card. Keys typed into a field, with a modifier, or
 * while a dialog is open are left alone, and none act while the admin has
 * turned the single-key shortcuts off (account menu, `singleKeys`). The row the keys reached carries
 * `data-active` (TableRow tints it).
 */
export interface ListKeys {
  /** The row the keys (or focus) last reached; null before the first key. */
  active: number | null;
  /** Spread on row `index`: its ref, its `data-active`, and the scroll margin that keeps it clear of the sticky bars. */
  rowProps: (index: number) => { ref: (element: HTMLElement | null) => void; 'data-active': boolean | undefined; 'data-list-row': ''; onFocus: () => void };
}

const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
/** A modal dialog that is open (Radix marks its content). */
export const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
const TARGET = '[data-list-primary], a[href], button:not([disabled])';

/** True when the key should be left to the page: typing, a modifier, a dialog, or already handled. */
export function ignoredKey(event: KeyboardEvent, doc: Document = document): boolean {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return true;
  const target = event.target;
  if (target instanceof Element && (target.closest(TYPING) || target.closest('[role="combobox"], [role="listbox"], [role="menu"]'))) return true;
  return doc.querySelector(OPEN_DIALOG) !== null;
}

/** The list key a press means, by the key's place (J, K), whatever the layout types there; the typed letter only when the browser gives no place. */
export function listKey(event: Pick<KeyboardEvent, 'code' | 'key'>): 'j' | 'k' | null {
  if (event.code === 'KeyJ') return 'j';
  if (event.code === 'KeyK') return 'k';
  if (event.code) return null;
  const key = event.key.toLowerCase();
  return key === 'j' || key === 'k' ? key : null;
}

/** Whether focus is where the list's keys belong: on the page itself, or inside the list's area. */
export function focusInList(rows: readonly (HTMLElement | null)[], doc: Document = document): boolean {
  const focused = doc.activeElement;
  if (focused === null || focused === doc.body || focused === doc.documentElement) return true;
  const row = rows.find((element) => element?.isConnected);
  if (!row) return false;
  const area = row.closest('[data-list-scope]') ?? row.closest('table') ?? row.parentElement;
  return area?.contains(focused) ?? false;
}

export function useListKeys<T>({ items, open, enabled = true }: { items: readonly T[]; open?: (item: T, index: number) => void; enabled?: boolean }): ListKeys {
  const [reached, setActive] = useState<number | null>(null);
  // A shorter list (a filter, a page) keeps the position inside it.
  const active = reached === null ? null : items.length === 0 ? null : Math.min(reached, items.length - 1);
  const rows = useRef<(HTMLElement | null)[]>([]);
  const state = useRef({ items, open, active });
  useEffect(() => {
    state.current = { items, open, active };
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!singleKeysOn() || ignoredKey(event) || !focusInList(rows.current)) return;
      const { items: list, open: run, active: at } = state.current;
      if (list.length === 0) return;
      const key = listKey(event);
      if (key !== null) {
        event.preventDefault();
        const next = at === null ? (key === 'j' ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + (key === 'j' ? 1 : -1)));
        setActive(next);
        const row = rows.current[next];
        if (!row) return;
        const target = row.querySelector<HTMLElement>(TARGET) ?? row;
        if (target === row && !row.hasAttribute('tabindex')) row.tabIndex = -1;
        target.focus({ preventScroll: true });
        row.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' && at !== null && run && document.activeElement === rows.current[at]) {
        event.preventDefault();
        run(list[at]!, at);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  const rowProps = useCallback(
    (index: number) => ({
      ref: (element: HTMLElement | null) => {
        rows.current[index] = element;
      },
      'data-active': active === index ? true : undefined,
      'data-list-row': '' as const,
      // Tab and a click move the position too, so J and K go on from there.
      onFocus: () => setActive(index),
    }),
    [active],
  );

  return { active, rowProps };
}
