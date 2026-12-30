/**
 * The brand's values the first paint needs, as CSS custom properties
 * (vite.config.ts writes them into index.html; lib/fonts.ts rewrites the
 * Persian family at run time). No DOM and no build globals here: the build
 * config imports this module too.
 */

/** The Persian face bundled with the panel (index.css @font-face): the last Persian family before the system's. */
export const BUNDLED_PERSIAN = 'Vazirmatn';

/** `--font-persian`'s value: each family once (case-insensitive), in order, quoted, then the bundled face. */
export function persianFamilies(...families: readonly (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const family of [...families, BUNDLED_PERSIAN]) {
    const name = family?.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    kept.push(JSON.stringify(name));
  }
  return kept.join(', ');
}

const HEX = /^#[0-9a-f]{6}$/i;

/** WCAG contrast of white text on a #RRGGBB colour. */
export function whiteContrast(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return 1.05 / (luminance + 0.05);
}

/** The light colours the app's design was drawn for (brands/_template), and what its white template wears for them (Android's `WhiteAccent.Design`). */
const DESIGN = { brand: '#6A1FF0', gradientStart: '#7B2BFF', gradientMid: '#C21FD0', gradientEnd: '#E0157A' } as const;
const WORN = { brand: '#5B2FD9', gradientStart: '#5B2FD9', gradientMid: '#9A2EC4', gradientEnd: '#D12E8C' } as const;

/**
 * The brand's colours as the app shows them, so a control in the panel and
 * the phone beside it wear one violet: a brand that keeps the design's light
 * colours gets the white template's calmer ones, as the app does
 * (`WhiteAccent.isDesign`); any other brand keeps its own.
 */
export function panelColors<C>(colors: C): C {
  const record = (colors ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const names = Object.keys(DESIGN) as (keyof typeof DESIGN)[];
  const isDesign = names.every((name) => String(record[name]?.['light']).toUpperCase() === DESIGN[name]);
  if (!isDesign) return colors;
  return { ...record, ...Object.fromEntries(names.map((name) => [name, { ...record[name], light: WORN[name] }])) } as C;
}

const STOPS = [
  ['gradientStart', 'start'],
  ['gradientMid', 'mid'],
  ['gradientEnd', 'end'],
] as const;

/**
 * The brand's gradient (brand.json `colors.gradientStart/Mid/End`, each
 * `{light, dark}`) as `--grad-<stop>-<theme>` and `--on-grad-<theme>`
 * declarations: a theme gets them only when all three stops are #RRGGBB
 * and white text reads on each (4.5:1); otherwise index.css paints the
 * solid primary with its own text colour instead.
 */
export function gradientVars(colors: unknown): string[] {
  const record = (colors ?? {}) as Record<string, unknown>;
  const vars: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    const stops = STOPS.map(([key, stop]) => {
      const value = (record[key] as Record<string, unknown> | undefined)?.[theme];
      return typeof value === 'string' && HEX.test(value) ? ([stop, value] as const) : null;
    });
    if (stops.some((stop) => stop === null || whiteContrast(stop[1]) < 4.5)) continue;
    for (const stop of stops) vars.push(`--grad-${stop![0]}-${theme}:${stop![1]}`);
    vars.push(`--on-grad-${theme}:#FFFFFF`);
  }
  return vars;
}
