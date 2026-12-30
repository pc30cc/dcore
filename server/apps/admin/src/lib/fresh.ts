/**
 * Asking the signed-in admin for the password (or a passkey) again. The API
 * refuses what only an owner may change with `fresh_required` once the last
 * one is over ten minutes old; `lib/api.ts` then asks here and sends the
 * request once more. One question at a time: whatever else is refused
 * meanwhile waits for the same answer. With no dialog on the page (nobody
 * could answer) the refusal stands.
 */

let asked: { answer: (confirmed: boolean) => void; answered: Promise<boolean> } | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Resolves true once the password was given again, false when the admin would rather not. */
export function askFresh(): Promise<boolean> {
  if (listeners.size === 0) return Promise.resolve(false);
  if (!asked) {
    let answer: (confirmed: boolean) => void = () => undefined;
    const answered = new Promise<boolean>((resolve) => (answer = resolve));
    asked = { answer, answered };
    emit();
  }
  return asked.answered;
}

export function answerFresh(confirmed: boolean): void {
  const open = asked;
  asked = null;
  emit();
  open?.answer(confirmed);
}

export const freshAsked = (): boolean => asked !== null;

export function subscribeFresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // The dialog left with the page (signed out): what waited for it is refused, not left waiting.
    if (listeners.size === 0 && asked) answerFresh(false);
  };
}
