import { useEffect, useRef, useState } from 'react';
import { sendDecisions } from './decisions';

export interface QueuePlace<T> {
  /** The item under review and its place among `items`. */
  current: T | undefined;
  index: number;
  select: (to: number) => void;
  /** Goes to an item by its key (one taken back, a link to one). */
  show: (key: string) => void;
}

/**
 * Where an admin is in a review queue. The place is held by the item, not
 * by its number: one that comes back before it (a decision taken back, or
 * one that could not be sent) does not move them. When the item under
 * review leaves, the one after it takes its place. Leaving the page sends
 * the decisions that still wait for their ten seconds.
 */
export function useQueue<T>(items: readonly T[], keyOf: (item: T) => string): QueuePlace<T> {
  const [place, setPlace] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  const found = items.findIndex((item) => keyOf(item) === place.key);
  const index = found >= 0 ? found : Math.max(0, Math.min(place.index, items.length - 1));
  const current = items[index];
  if (current !== undefined && (place.index !== index || place.key !== keyOf(current))) setPlace({ key: keyOf(current), index });

  useEffect(() => () => void sendDecisions(), []);

  return {
    current,
    index,
    select: (to) => {
      const at = Math.max(0, Math.min(to, items.length - 1));
      const item = items[at];
      if (item !== undefined) setPlace({ key: keyOf(item), index: at });
    },
    show: (key) => setPlace((was) => ({ ...was, key })),
  };
}

/** How often an empty queue is asked again while somebody looks at it. */
const LOOK_AGAIN_MS = 45_000;

/** A queue with nothing left (`empty`) looks again by itself: who waits next for work need not press for it. */
export function useLookAgain(empty: boolean, read: () => unknown): void {
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(() => {
    if (!empty) return;
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void latest.current(), LOOK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [empty]);
}
