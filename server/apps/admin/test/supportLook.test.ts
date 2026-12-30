import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { panelColors } from '../src/lib/brandStyle';

/**
 * The support pages' own pairings of the calm design's tokens stay readable
 * (WCAG AA) in both themes: the facts under a request's title (their value
 * in the secondary ink on the page), the note composer (text, placeholder
 * and its dashed amber edge), a chosen inbox filter (the brand's soft tint),
 * the round marks beside the team's bubbles and the history's callout.
 */

const css = readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');
const brandJson = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../../brands/_template/brand.json'), 'utf8')) as {
  colors: Record<string, { light: string; dark: string }>;
};
/** What the panel wears of them, as the app does. */
const colors = panelColors(brandJson.colors);
type Rgb = [number, number, number];
const THEMES = [
  [':root', 'light'],
  ['.dark', 'dark'],
] as const;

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
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const hexLinear = (hex: string): Rgb => [0, 1, 2].map((i) => decode(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255)) as Rgb;
const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contrastOf = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** Linear sRGB to OKLab and back: how index.css mixes the brand into a surface (`color-mix(in oklab, …)`). */
function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const fromLab = ([l, a, b]: Rgb): Rgb => linear([l, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI]);
const mixLab = (a: Rgb, p: number, b: Rgb): Rgb => {
  const [x, y] = [oklab(a), oklab(b)];
  return fromLab(x.map((v, i) => p * v + (1 - p) * y[i]!) as Rgb);
};
function mixShare(block: ':root' | '.dark', name: string): number {
  const body = new RegExp(`${block.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const share = new RegExp(`--${name}:\\s*color-mix\\(in oklab, var\\(--primary\\) (\\d+)%, var\\(--card\\)\\)`).exec(body)?.[1];
  if (!share) throw new Error(`no ${block} --${name} mix`);
  return Number(share) / 100;
}
const at = (block: ':root' | '.dark', name: string) => linear(token(block, name));

describe('the support pages’ colours (WCAG AA in both themes)', () => {
  it('keeps the text of the request’s head, the note composer and the history readable (4.5:1)', () => {
    const TEXT: readonly [string, string][] = [
      // The facts under the title: the words muted, the value in the secondary ink, both on the page.
      ['muted-foreground', 'background'],
      ['secondary-foreground', 'background'],
      // The note composer: what is typed and its placeholder on the amber.
      ['foreground', 'warning-soft'],
      ['muted-foreground', 'warning-soft'],
      // The history's first-reply callout.
      ['secondary-foreground', 'muted'],
      // A status pill in a list row: the soft fills and their inks.
      ['warning', 'warning-soft'],
      ['info', 'info-soft'],
      ['muted-foreground', 'muted'],
    ];
    const low = THEMES.flatMap(([block, theme]) =>
      TEXT.filter(([fg, bg]) => contrastOf(at(block, fg), at(block, bg)) < 4.5).map(([fg, bg]) => `${theme}: --${fg} on --${bg} ${contrastOf(at(block, fg), at(block, bg)).toFixed(2)}`),
    );
    expect(low).toEqual([]);
  });

  it('draws the note composer’s dashed edge, the marks beside the bubbles and the callout’s tick at 3:1 at least (WCAG 1.4.11)', () => {
    for (const [block, theme] of THEMES) {
      // The edge parts the amber field from the card.
      expect(contrastOf(at(block, 'warning-dot'), at(block, 'card')), `${theme} note edge on the card`).toBeGreaterThanOrEqual(3);
      // A note's mark: its icon in the amber ink on the amber soft fill.
      expect(contrastOf(at(block, 'warning'), at(block, 'warning-soft')), `${theme} note mark`).toBeGreaterThanOrEqual(3);
      // The first reply's tick on the callout's grey.
      expect(contrastOf(at(block, 'success'), at(block, 'muted')), `${theme} callout tick`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps a chosen filter and the team’s mark readable on the brand’s soft tint', () => {
    for (const [block, theme] of THEMES) {
      const primary = hexLinear(colors.brand![theme]);
      const soft = mixLab(primary, mixShare(block, 'primary-soft'), at(block, 'card'));
      // The chosen filter's value (the foreground) on the tint; its edge (the tint's line) is drawn beside the field's own.
      expect(contrastOf(at(block, 'foreground'), soft), `${theme} filter value on --primary-soft`).toBeGreaterThanOrEqual(4.5);
      // The team's shield in the accent on the tint.
      expect(contrastOf(primary, soft), `${theme} team mark`).toBeGreaterThanOrEqual(3);
    }
  });
});
