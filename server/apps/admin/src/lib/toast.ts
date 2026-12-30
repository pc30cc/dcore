/**
 * Short notices after an action ("Saved", "Turned off"), shown for a few
 * seconds in a polite live region. A tiny store: any code may push one.
 *
 * A notice holds how to word it, not finished text: the Toaster words it on
 * each render with the panel's language of that moment, so a notice on
 * screen, or one pushed by a request that was sent before a language
 * switch, is always in the language (and direction) of the layout around it.
 *
 * One with an action (take it back) stays twice as long, and longer still
 * while a finger, the pointer or the keyboard is on it.
 */

import type { Wording } from '@/i18n/translate';

/** Words a notice: `t` puts each string value in its own bidi isolate. */
export type ToastText = Wording;

export interface ToastAction {
  text: ToastText;
  run: () => void;
}

export interface Toast {
  id: number;
  tone: 'success' | 'error' | 'info';
  text: ToastText;
  action?: ToastAction | undefined;
}

/** How long a notice with an action stays. */
export const TOAST_ACTION_MS = 8_000;
const TOAST_MS = 4_000;

let toasts: readonly Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
/** The time each notice has left, and the timer that ends it (none while it is held). */
const running = new Map<number, { ms: number; timer?: ReturnType<typeof setTimeout> }>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function toastList(): readonly Toast[] {
  return toasts;
}

export function dismissToast(id: number): void {
  clearTimeout(running.get(id)?.timer);
  running.delete(id);
  toasts = toasts.filter((toast) => toast.id !== id);
  emit();
}

/** Keeps a notice on screen while somebody is at it; let go, it has its whole time again. */
export function holdToast(id: number, held: boolean): void {
  const life = running.get(id);
  if (!life) return;
  clearTimeout(life.timer);
  if (held) delete life.timer;
  else life.timer = setTimeout(() => dismissToast(id), life.ms);
}

export function showToast(text: ToastText, tone: Toast['tone'] = 'success', ms?: number, action?: ToastAction): void {
  const id = next++;
  toasts = [...toasts.slice(-2), { id, tone, text, action }];
  for (const old of [...running.keys()]) {
    if (toasts.some((toast) => toast.id === old)) continue;
    clearTimeout(running.get(old)?.timer);
    running.delete(old);
  }
  running.set(id, { ms: ms ?? (action ? TOAST_ACTION_MS : TOAST_MS) });
  emit();
  if (typeof window !== 'undefined') holdToast(id, false);
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetToastsForTests(): void {
  for (const { timer } of running.values()) clearTimeout(timer);
  running.clear();
  toasts = [];
  emit();
}
