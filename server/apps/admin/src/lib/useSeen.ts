import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/**
 * What of a card was really looked at: a photo once most of it stood in the
 * free part of the screen for a moment, its picture loaded; a clip once it
 * was played to its end. What was not is never accepted with the rest.
 */

/** The share of a photo that has to be in view (one taller than the screen: this share of the screen). */
const SHARE = 0.6;
/** How long: a photo that flies by under a thumb was not looked at. */
const MOMENT_MS = 300;
/** The screen without the bar at its head and the decision at its foot. */
const FREE = '-60px 0px -104px 0px';

export interface Seen {
  has: (key: string) => boolean;
  add: (key: string) => void;
}

export function useSeen(): Seen {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const add = useCallback((key: string) => setSeen((was) => (was.has(key) ? was : new Set(was).add(key))), []);
  return { has: (key) => seen.has(key), add };
}

/** Calls `onSeen` once the element was looked at while `ready` (its picture is there, and not veiled). */
export function useLookedAt(element: RefObject<HTMLElement | null>, ready: boolean, onSeen: () => void): void {
  const latest = useRef(onSeen);
  useEffect(() => {
    latest.current = onSeen;
  });
  useEffect(() => {
    const target = element.current;
    if (!target || !ready || typeof IntersectionObserver === 'undefined') return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        const enough = entry.intersectionRatio >= SHARE || entry.intersectionRect.height >= SHARE * (entry.rootBounds?.height ?? Infinity);
        if (enough) timer ??= window.setTimeout(() => latest.current(), MOMENT_MS);
        else {
          window.clearTimeout(timer);
          timer = undefined;
        }
      },
      { threshold: [0, 0.2, 0.4, SHARE, 0.8, 1], rootMargin: FREE },
    );
    observer.observe(target);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [element, ready]);
}

/** The share of a clip that has to have been played by its end: a jump to the end is no look. */
const PLAYED = 0.9;

/** Whether a clip that has just ended was really played. */
export function playedThrough(media: HTMLMediaElement): boolean {
  let played = 0;
  for (let i = 0; i < media.played.length; i++) played += media.played.end(i) - media.played.start(i);
  return Number.isFinite(media.duration) && media.duration > 0 && played >= PLAYED * media.duration;
}
