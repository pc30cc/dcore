/**
 * A dialog's first focus (`onOpenAutoFocus`) on its first text input that
 * takes focus, the cursor after its text and nothing selected: Radix's own
 * selects the text, so the first key typed would replace it. A dialog
 * without one (a read-only view's inputs are disabled) keeps Radix's focus.
 */
export function focusFirstInput(event: Event): void {
  const input = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled)',
  );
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
