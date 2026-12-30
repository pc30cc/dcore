import { useMemo, useRef } from 'react';

/**
 * A dialog's first focus (`onOpenAutoFocus`) on its first text input that
 * takes focus, the cursor after its text and nothing selected: Radix's own
 * selects the text, so the first key typed would replace it. A dialog
 * without one (a read-only view's inputs are disabled) keeps Radix's focus.
 */
export function focusFirstInput(event: Event): void {
  focusFirstOf(event, 'input:not([type="hidden"]):not([aria-hidden="true"]):not(:disabled), textarea:not(:disabled)');
}

/**
 * As {@link focusFirstInput}, past read-only inputs (a key fixed once saved) and boxes that take no text (a switch's
 * own hidden input, a checkbox): the first field that takes typing.
 */
export function focusFirstTypingInput(event: Event): void {
  focusFirstOf(
    event,
    'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([aria-hidden="true"]):not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled)',
  );
}

/** A dialog's first focus on the dialog itself: its title is read, and no button of it looks chosen (a sheet of links would light its first box). */
export function focusContent(event: Event): void {
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) return;
  event.preventDefault();
  content.focus();
}

function focusFirstOf(event: Event, selector: string): void {
  const input = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!input) return;
  event.preventDefault();
  input.focus();
  const end = input.value.length;
  try {
    input.setSelectionRange(end, end);
  } catch {
    // An input type without a text selection keeps the focus alone.
  }
}

/**
 * For a dialog opened without its own trigger (the drawer, the jump-to
 * palette, opened by a shortcut or from a button outside its Root): the
 * element that had focus when it opened gets it back when it closes, as a
 * trigger would. Spread on the dialog's Content.
 */
export function useReturnFocus(): { onOpenAutoFocus: () => void; onCloseAutoFocus: (event: Event) => void } {
  const before = useRef<Element | null>(null);
  return useMemo(
    () => ({
      onOpenAutoFocus: () => {
        before.current = document.activeElement;
      },
      onCloseAutoFocus: (event: Event) => {
        const element = before.current;
        before.current = null;
        if (!(element instanceof HTMLElement) || !element.isConnected) return;
        event.preventDefault();
        element.focus();
      },
    }),
    [],
  );
}
