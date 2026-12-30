/**
 * The places map's figures (`/stats`, the places card): the classes of the
 * countries' shading, their colours, and the size of a city's dot. Read
 * only by the map's own chunk and the tests.
 */

/** The most classes the countries are shaded in. */
export const MAP_CLASSES = 5;

/**
 * The ramp's steps: the share of the first chart colour over the card (one
 * hue, lighter to stronger in the light theme, darker to brighter in the
 * dark one, its lightness monotone in both).
 */
export const MAP_RAMP = [24, 42, 60, 80, 100] as const;

/**
 * A shape without a figure (a country without a published total, the land
 * under the cities' dots): a fill that stands out from the card in both
 * themes and stays apart from every step of the ramp (test/dashboardLook).
 */
export const MAP_NO_DATA = 'var(--border)';

/**
 * Its outline: the panel's field edge, 3:1 against the card in both themes
 * (WCAG 1.4.11), so the land's shape reads; `--border`, a hairline, is about
 * 1.2:1.
 */
export const MAP_NO_DATA_STROKE = 'var(--input)';

/** Land, and shapes without a figure: that fill and that outline. */
export const MAP_LAND = { fill: MAP_NO_DATA, stroke: MAP_NO_DATA_STROKE, strokeWidth: 0.75, strokeLinejoin: 'round' } as const;
/** A city's dot. */
export const MAP_DOT = { fill: 'var(--chart-1)', fillOpacity: 0.85, stroke: 'var(--card)', strokeWidth: 1.25 } as const;
/** The picked place's ring; the pointer goes through it to the shape under it. */
export const MAP_ACTIVE = { fill: 'none', stroke: 'var(--foreground)', strokeWidth: 1.5, strokeLinejoin: 'round', pointerEvents: 'none' } as const;

/**
 * The classes' upper bounds, ascending, the last one the largest value:
 * quantiles of the values, so a few large places do not leave the rest in
 * one class. At most `classes`, none twice (fewer values, fewer classes).
 */
export function classBreaks(values: readonly number[], classes: number = MAP_CLASSES): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return [];
  const bounds: number[] = [];
  for (let k = 1; k <= classes; k++) {
    const bound = sorted[Math.max(0, Math.ceil((k * n) / classes) - 1)]!;
    if (bounds.at(-1) !== bound) bounds.push(bound);
  }
  return bounds;
}

/** The class of a value: the first whose upper bound holds it (the last for anything larger). */
export function classOf(value: number, breaks: readonly number[]): number {
  const index = breaks.findIndex((bound) => value <= bound);
  return index === -1 ? Math.max(0, breaks.length - 1) : index;
}

/** Each class's whole numbers, from the smallest value (the first class) or the bound before it plus one, to its bound. */
export function classRanges(values: readonly number[], breaks: readonly number[]): { from: number; to: number }[] {
  const smallest = values.length === 0 ? 0 : Math.min(...values);
  return breaks.map((to, i) => ({ from: i === 0 ? Math.min(smallest, to) : breaks[i - 1]! + 1, to }));
}

/** A class's colour: the ramp's steps spread over the classes there are (one class: the strongest). */
export function classColor(index: number, count: number): string {
  const step = count <= 1 ? MAP_RAMP.length - 1 : Math.round((index * (MAP_RAMP.length - 1)) / (count - 1));
  const share = MAP_RAMP[Math.min(MAP_RAMP.length - 1, Math.max(0, step))]!;
  return share === 100 ? 'var(--chart-1)' : `color-mix(in oklab, var(--chart-1) ${share}%, var(--card))`;
}

/** A city's dot: its area in proportion to its total, the largest `max` px across its radius, none under `min`. */
export function dotRadius(total: number, largest: number, max: number, min = 2.5): number {
  if (largest <= 0 || total <= 0) return 0;
  return Math.max(min, max * Math.sqrt(total / largest));
}
