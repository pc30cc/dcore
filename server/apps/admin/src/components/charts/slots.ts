/** A chart colour, in the fixed order of `--chart-1..5` (a series keeps its slot whatever else is drawn). */
export type ChartSlot = 1 | 2 | 3 | 4 | 5;

export const slotColor = (slot: ChartSlot) => `var(--chart-${slot})`;

/** The strongest a rate's tint gets (a share of 100 %): body text on it stays AA in both themes (test/dashboardLook.test.ts). */
export const HEAT_MAX = 0.55;

/** A cell's tint for a rate from 0 to 1: the first chart colour, stronger as the rate grows. */
export const heatColor = (rate: number) => `color-mix(in oklab, var(--chart-1) ${Math.round(Math.min(1, Math.max(0, rate)) * HEAT_MAX * 100)}%, transparent)`;
