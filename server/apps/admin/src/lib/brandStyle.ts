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
