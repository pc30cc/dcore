import { useSyncExternalStore } from 'react';

/**
 * The time for everything on the page that counts down: one timer for all
 * of it, that runs only while something is there to count.
 */

const TICK_MS = 1_000;

let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const each of listeners) each();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

const still = () => () => undefined;
/** To the second, so that a render between two ticks shows what the others show. */
const reading = () => (timer === undefined ? Math.floor(Date.now() / TICK_MS) * TICK_MS : now);

/** This machine's time, once a second while `running`. */
export function useNow(running = true): number {
  return useSyncExternalStore(running ? subscribe : still, reading, reading);
}

/**
 * How far the server's clock is ahead of this machine's, from an answer that
 * names its time (`at`) and the moment it came in. The times of a brake are
 * the server's, and a phone whose clock is ten minutes off still counts
 * them right.
 */
export function clockSkew(at: string | undefined, receivedMs: number): number {
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isFinite(ms) && receivedMs > 0 ? ms - receivedMs : 0;
}
