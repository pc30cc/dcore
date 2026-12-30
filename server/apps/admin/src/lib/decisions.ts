import { useMemo, useSyncExternalStore } from 'react';
import type { SideEffects } from '@app/shared';
import type { Wording } from '@/i18n/translate';
import { apiRequest, renewToken } from './api';
import { beforeLogout } from './auth';
import { asApiError } from './http';
import { conflictText, problemText } from './problemText';
import { showToast } from './toast';

/**
 * The ten seconds after a press. A decision of a review queue waits in the
 * browser, its item out of the list and the next one on the screen, and is
 * sent when its time is over; until then «Undo» takes it back and nothing
 * has happened to anybody. Several wait side by side, each by its own
 * clock: «Undo» takes back the last.
 *
 * Leaving sends what waits at once: the page of the queue goes
 * (`lib/useQueue.ts`), the tab is hidden or closed (`keepalive` carries the
 * request past the page), the admin signs out. What could not be sent is
 * told in words and its item is back in its place: no decision is lost
 * without a word, and none is sent twice.
 */

/** How long a decision can be taken back. */
export const UNDO_MS = 10_000;
/** A decision whose clock stood still (a finger on «Undo») has at least this long left after it. */
const LEAST_MS = 1_500;
/**
 * What was sent stays out of every list this long: a read that left before
 * it was written would bring it back. Then it is over by itself: somebody
 * who sends a profile or words again has the same key, and waits again.
 */
const SETTLED_MS = 120_000;

export interface Decision {
  /** What it decides, each `kind:id` ({@link useCovered}): the lists leave these out while it waits. */
  covers: readonly string[];
  /** What was pressed, in a few words. */
  text: Wording;
  /** A refusal is drawn as one. */
  refusal?: boolean;
  /**
   * Sends it and puts its answer into the lists. It answers what of
   * `covers` is to be judged again after all; what it throws is told in
   * words, and leaves everything in its place.
   */
  send: () => Promise<readonly string[] | void>;
  /** «Undo» was pressed: the page goes back to the item. */
  onUndo?: (() => void) | undefined;
}

export interface WaitingDecision extends Decision {
  id: number;
  state: 'waiting' | 'sending';
  /** What is left of its time when its clock last started or stood still. */
  leftMs: number;
  /** When its clock last started; null while it stands still. */
  since: number | null;
}

let decisions: readonly WaitingDecision[] = [];
let covered: ReadonlySet<string> = new Set();
const settled = new Map<string, number>();
const timers = new Map<number, number>();
const listeners = new Set<() => void>();
let next = 1;
let turns = 0;
let held = false;
let over: number | undefined;

function change(list: readonly WaitingDecision[]): void {
  decisions = list;
  const now = Date.now();
  for (const [key, until] of settled) if (until <= now) settled.delete(key);
  covered = new Set([...list.flatMap((decision) => decision.covers), ...settled.keys()]);
  window.clearTimeout(over);
  over = settled.size > 0 ? window.setTimeout(() => change(decisions), Math.min(...settled.values()) - now) : undefined;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const stopClock = (id: number) => {
  window.clearTimeout(timers.get(id));
  timers.delete(id);
};
const startClock = (id: number, ms: number) => timers.set(id, window.setTimeout(() => void sendOne(id), ms));

async function sendOne(id: number): Promise<void> {
  const decision = decisions.find((it) => it.id === id);
  if (decision?.state !== 'waiting') return;
  stopClock(id);
  change(decisions.map((it) => (it.id === id ? { ...it, state: 'sending', since: null } : it)));
  try {
    const again = await decision.send();
    for (const key of decision.covers) if (!again?.includes(key)) settled.set(key, Date.now() + SETTLED_MS);
  } catch (error) {
    const failure = asApiError(error);
    showToast((t, locale) => t('queue.notSent', { what: decision.text(t, locale), why: problemText(failure, t, locale) }), 'error', 10_000);
  }
  change(decisions.filter((it) => it.id !== id));
}

/** Takes a press: it is sent in ten seconds, or as the page is left. */
export function decideLater(decision: Decision): void {
  // Whoever decides the next one is done with «Undo», though the focus may still be on it.
  holdDecisions(false);
  turns++;
  const id = next++;
  change([...decisions, { ...decision, id, state: 'waiting', leftMs: UNDO_MS, since: Date.now() }]);
  startClock(id, UNDO_MS);
  // Should the page be left meanwhile, there is no time to ask for one. What refuses it now refuses the decision, which is told then.
  renewToken().catch(() => undefined);
}

function takeBack(decision: WaitingDecision | undefined): void {
  if (!decision) return;
  turns++;
  stopClock(decision.id);
  change(decisions.filter((it) => it !== decision));
  decision.onUndo?.();
}

/** «Undo»: takes back the last decision that still waits. */
export const undoLast = (): void => takeBack(decisions.findLast((it) => it.state === 'waiting'));

/** Takes back the decision on one thing (its own «Undo», where it stands). */
export const undo = (key: string): void => takeBack(decisions.findLast((it) => it.state === 'waiting' && it.covers.includes(key)));

/** How often something was decided or taken back so far. */
export const decisionTurns = (): number => turns;

/** The clocks stand still while a finger or the focus is on «Undo». */
export function holdDecisions(on: boolean): void {
  if (held === on) return;
  held = on;
  const now = Date.now();
  change(
    decisions.map((it) => {
      if (it.state !== 'waiting') return it;
      if (on) {
        stopClock(it.id);
        return { ...it, leftMs: Math.max(LEAST_MS, it.leftMs - (now - (it.since ?? now))), since: null };
      }
      startClock(it.id, it.leftMs);
      return { ...it, since: now };
    }),
  );
}

/** Sends everything that waits, now; resolves when it is all answered. */
export async function sendDecisions(): Promise<void> {
  held = false;
  await Promise.all(decisions.map((it) => sendOne(it.id)));
}

// The tab is hidden (another app on a phone, which may never come back) or closed.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && void sendDecisions());
  window.addEventListener('pagehide', () => void sendDecisions());
}
beforeLogout(sendDecisions);

const list = () => decisions;
const coveredNow = () => covered;

/** What waits to be sent or is on its way, the oldest first. */
export function useDecisions(): readonly WaitingDecision[] {
  return useSyncExternalStore(subscribe, list, list);
}

/** The `kind:id` of everything decided here that the lists may still hold. */
export function useCovered(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, coveredNow, coveredNow);
}

/** `items` without those a decision covers. */
export function useUndecided<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const decided = useCovered();
  return useMemo(() => items.filter((item) => !decided.has(keyOf(item))), [items, decided, keyOf]);
}

/**
 * Sends one decision to its route. Decided by somebody else meanwhile, or
 * gone: that is told, and it is not this queue's any more. False: the words
 * it was about have changed since they were read (a 409 `stale`), which is
 * told too, and they are to be read and judged again. `conflict`: the 409 in
 * the words of what was decided.
 */
export async function sendDecision(path: string, body: unknown, conflict: typeof conflictText = conflictText): Promise<boolean> {
  try {
    const { sideEffects } = await apiRequest<{ sideEffects?: SideEffects }>(path, { method: 'POST', body, keepalive: true });
    if (sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
    return true;
  } catch (error) {
    const failure = asApiError(error);
    if (failure.code !== 'conflict' && failure.code !== 'not_found') throw failure;
    showToast((t) => conflict(failure, t) ?? t('queue.alreadyDecided'), 'error', 6_000);
    return failure.reason !== 'stale';
  }
}

export function resetDecisionsForTests(): void {
  for (const id of timers.keys()) window.clearTimeout(timers.get(id));
  timers.clear();
  settled.clear();
  held = false;
  change([]);
}
