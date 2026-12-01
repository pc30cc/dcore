import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEAT_MAX, heatColor } from '../src/components/charts/slots';

/**
 * The statistics' own colours: a rate's tint in the cohort tables keeps
 * its figure readable (WCAG AA) in both themes, at its strongest.
 */

const css = readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');
type Rgb = [number, number, number];

function token(block: ':root' | '.dark', name: string): Rgb {
  const body = new RegExp(`${block.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const value = new RegExp(`--${name}:\\s*oklch\\(([^)]*)\\)`).exec(body)?.[1];
  if (!value) throw new Error(`no ${block} --${name}`);
  return value.trim().split(/\s+/).map(Number) as Rgb;
}

/** OKLCH to linear sRGB (clipped). */
function linear([l, c, h]: Rgb): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (x: number) => Math.min(1, Math.max(0, x));
  return [
    clip(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    clip(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    clip(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
  ];
}
const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const over = (top: Rgb, alpha: number, under: Rgb) => top.map((t, i) => decode(alpha * encode(t) + (1 - alpha) * encode(under[i]!))) as Rgb;
const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contrastOf = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('a rate’s tint in the cohort tables', () => {
  it('grows with the rate and stops at its strongest', () => {
    expect(heatColor(1)).toBe(`color-mix(in oklab, var(--chart-1) ${Math.round(HEAT_MAX * 100)}%, transparent)`);
    expect(heatColor(2)).toBe(heatColor(1));
    expect(heatColor(0.5)).toBe(`color-mix(in oklab, var(--chart-1) ${Math.round(HEAT_MAX * 50)}%, transparent)`);
    expect(heatColor(-1)).toBe('color-mix(in oklab, var(--chart-1) 0%, transparent)');
  });

  for (const block of [':root', '.dark'] as const) {
    it(`keeps the figure on it at 4.5:1 or more (${block === ':root' ? 'light' : 'dark'})`, () => {
      const card = linear(token(block, 'card'));
      const tint = over(linear(token(block, 'chart-1')), HEAT_MAX, card);
      expect(contrastOf(linear(token(block, 'card-foreground')), tint)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
