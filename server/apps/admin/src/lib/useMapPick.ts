import type { AdminStatsPlaces } from '@app/shared';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';

/** A place as a map of the statistics draws it: where its readout points. */
export interface DrawnPlace {
  place: AdminStatsPlaces['places'][number];
  x: number;
  y: number;
}

/**
 * Which place of a map is picked: a pointer over it, a tap on it or the
 * arrow keys (in the order drawn, largest first). Moving onto anything else
 * clears it, as a mouse that leaves the map does; a finger lifted keeps its
 * pick until the next tap elsewhere.
 */
export function useMapPick<D extends DrawnPlace>(drawn: readonly D[]) {
  const [active, setActive] = useState<{ index: number; x: number; y: number } | null>(null);
  const pick = (index: number, event?: PointerEvent<SVGElement>) => {
    const entry = drawn[index];
    if (!entry) return;
    const box = event?.currentTarget.ownerSVGElement?.getBoundingClientRect();
    setActive(box && event ? { index, x: event.clientX - box.left, y: event.clientY - box.top } : { index, x: entry.x, y: entry.y });
  };
  const clear = () => setActive(null);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const n = drawn.length;
    if (n === 0) return;
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (event.key === 'Home') pick(0);
    else if (event.key === 'End') pick(n - 1);
    else if (step !== 0) pick(Math.min(n - 1, Math.max(0, (active?.index ?? (step > 0 ? -1 : n)) + step)));
    else if (event.key === 'Escape') clear();
    else return;
    event.preventDefault();
  };
  return {
    /** The picked place, and where its readout stands. */
    current: active === null ? null : (drawn[active.index] ?? null),
    at: active,
    clear,
    onKeyDown,
    /** A shape's or a dot's pointer (a mouse over it, a finger on it): that place, and the map under it does not clear it. */
    pointAt: (index: number) => (event: PointerEvent<SVGElement>) => {
      event.stopPropagation();
      pick(index, event);
    },
    /** For the drawing itself: anything under the pointer that is no place. */
    elsewhere: {
      onPointerMove: clear,
      onPointerDown: clear,
      onPointerLeave: (event: PointerEvent<SVGElement>) => {
        if (event.pointerType !== 'touch') clear();
      },
    },
  };
}

export type MapPick<D extends DrawnPlace> = ReturnType<typeof useMapPick<D>>;
