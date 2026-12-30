import { useEffect, useRef, useState, type RefObject } from 'react';
import { sendDecisions } from './decisions';

/** A queue as it is read: page after page. */
export interface QueueRead {
  isSuccess: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  /** The next page was asked for and did not come. */
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
  refetch: () => unknown;
}

export interface QueuePlace<T> {
  /** The item under review and its place among `items`. */
  current: T | undefined;
  index: number;
  select: (to: number) => void;
  /** Goes to an item by its key (one taken back, a link to one). */
  show: (key: string) => void;
}

/** How often an empty queue is asked again while somebody looks at it. */
const LOOK_AGAIN_MS = 45_000;

/**
 * Where an admin is in a review queue. The place is held by the item, not
 * by its number: one that comes back before it (a decision taken back, or
 * one that could not be sent) does not move them. When the item under
 * review leaves, the one after it takes its place.
 *
 * The next page is read when `ahead` items are left (one that did not come
 * is asked for again as the admin goes on, never by itself); a queue with
 * nothing left looks again by itself: who waits for work need not press for
 * it. Leaving the page sends the decisions that still wait for their ten
 * seconds.
 */
export function useQueue<T>(read: QueueRead, items: readonly T[], keyOf: (item: T) => string, ahead = 5): QueuePlace<T> {
  const [place, setPlace] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  const found = items.findIndex((item) => keyOf(item) === place.key);
  const index = found >= 0 ? found : Math.max(0, Math.min(place.index, items.length - 1));
  const current = items[index];
  if (current !== undefined && (place.index !== index || place.key !== keyOf(current))) setPlace({ key: keyOf(current), index });

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = read;
  const near = hasNextPage && items.length - index <= ahead;
  const here = `${items.length} ${index}`;
  const askedFrom = useRef('');
  useEffect(() => {
    if (!near || isFetchingNextPage || (isFetchNextPageError && askedFrom.current === here)) return;
    askedFrom.current = here;
    void fetchNextPage();
  }, [near, here, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  useLookAgain(read.isSuccess && items.length === 0 && !hasNextPage, read.refetch);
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

/**
 * A list read page after page, each thing in it once: what comes again with
 * a later page (somebody whose words were moved to the back meanwhile)
 * keeps its place, as it was read last.
 */
export function once<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...new Map(items.map((item) => [keyOf(item), item])).values()];
}

/** A list with nothing in it looks again by itself while somebody looks at it. */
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

/** Under this from the top of the window a card's head is behind the bar. */
const HEAD_PX = 60;

/** Another thing under review (`key`) is read from its head: a card scrolled past it is brought back to its start. */
export function useFromHead(card: RefObject<HTMLElement | null>, key: string | undefined): void {
  useEffect(() => {
    if (card.current && card.current.getBoundingClientRect().top < HEAD_PX) card.current.scrollIntoView?.({ block: 'start' });
  }, [card, key]);
}
