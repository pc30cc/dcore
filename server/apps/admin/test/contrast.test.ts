/// <reference types="node" />
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buttonVariants } from '@/components/ui/button';
import { panelColors } from '../src/lib/brandStyle';

/**
 * The filled destructive button keeps white text readable (WCAG AA, 4.5:1
 * for 14 px text) in both themes: the colours are read from index.css and
 * the button's own classes, so a change to either is checked.
 */

const css = readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');

function token(block: ':root' | '.dark', name: string): [number, number, number] {
  const body = new RegExp(`${block.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const value = new RegExp(`--${name}:\\s*oklch\\(([^)]*)\\)`).exec(body)?.[1];
  if (!value) throw new Error(`no ${block} --${name}`);
  const [l, c, h] = value.trim().split(/\s+/).map(Number) as [number, number, number];
  return [l, c, h];
}

/** OKLCH to linear sRGB (0-1, clipped). */
function linear([l, c, h]: [number, number, number]): [number, number, number] {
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

/** `top` at `alpha` over `under`, mixed as the browser does (in sRGB). */
function over(top: [number, number, number], alpha: number, under: [number, number, number]): [number, number, number] {
  return top.map((t, i) => decode(alpha * encode(t) + (1 - alpha) * encode(under[i]!))) as [number, number, number];
}

const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contrastWithWhite = (rgb: [number, number, number]) => 1.05 / (luminance(rgb) + 0.05);

describe('the destructive button', () => {
  const classes = buttonVariants({ variant: 'destructive' }).split(/\s+/);

  it('has white text on a red that reads in light mode', () => {
    expect(classes).toContain('text-white');
    expect(contrastWithWhite(linear(token(':root', 'destructive')))).toBeGreaterThanOrEqual(4.5);
  });

  it('dims its red in dark mode so the white text still reads, on the page and in a dialog', () => {
    const dark = classes.find((c) => /^dark:bg-destructive\/\d+$/.test(c));
    expect(dark, 'a dark fill of its own').toBeDefined();
    const alpha = Number(dark!.split('/')[1]) / 100;
    const red = linear(token('.dark', 'destructive'));
    // The full red alone does not (the reason for the dark fill).
    expect(contrastWithWhite(red)).toBeLessThan(4.5);
    for (const surface of ['background', 'popover', 'card'] as const) {
      expect(contrastWithWhite(over(red, alpha, linear(token('.dark', surface)))), surface).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the chart colours', () => {
  const contrast = (a: [number, number, number], b: [number, number, number]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };

  it('stand out from the card (3:1, graphics) in both themes', () => {
    for (const block of [':root', '.dark'] as const) {
      const card = linear(token(block, 'card'));
      for (const slot of [1, 2, 3, 4, 5]) expect(contrast(linear(token(block, `chart-${slot}`)), card), `${block} --chart-${slot}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('are told apart from each other in a chart of three (slots 1-3, normal vision)', () => {
    for (const block of [':root', '.dark'] as const) {
      const [a, b, c] = [1, 2, 3].map((slot) => token(block, `chart-${slot}`));
      // Hue angles at least 60° apart, so the three read as different colours.
      for (const [x, y] of [[a!, b!], [b!, c!], [a!, c!]] as const) {
        const apart = Math.abs(x[2] - y[2]) % 360;
        expect(Math.min(apart, 360 - apart), block).toBeGreaterThanOrEqual(60);
      }
    }
  });
});

// ─── The calm design's tokens (direction A) ─────────────────────────────────

const brandJson = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../../brands/_template/brand.json'), 'utf8')) as {
  colors: Record<string, { light: string; dark: string }>;
};
/** What the panel wears of them, as the app does. */
const colors = panelColors(brandJson.colors);

type Rgb = [number, number, number];
const contrastOf = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const hexLinear = (hex: string): Rgb => [0, 1, 2].map((i) => decode(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255)) as Rgb;

/** Linear sRGB to OKLab, and back through OKLCH (the test's own `linear`). */
function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const fromLab = ([l, a, b]: Rgb): Rgb => linear([l, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI]);
/** color-mix(in oklab, a p, b): how index.css tints the primary into a surface. */
const mixLab = (a: Rgb, p: number, b: Rgb): Rgb => {
  const [x, y] = [oklab(a), oklab(b)];
  return fromLab(x.map((v, i) => p * v + (1 - p) * y[i]!) as Rgb);
};
/** The percentage of `--name: color-mix(in oklab, var(--primary) N%, var(--card))` in a block. */
function mixShare(block: ':root' | '.dark', name: string): number {
  const body = new RegExp(`${block.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const share = new RegExp(`--${name}:\\s*color-mix\\(in oklab, var\\(--primary\\) (\\d+)%, var\\(--card\\)\\)`).exec(body)?.[1];
  if (!share) throw new Error(`no ${block} --${name} mix`);
  return Number(share) / 100;
}

const THEMES = [
  [':root', 'light'],
  ['.dark', 'dark'],
] as const;
const at = (block: ':root' | '.dark', name: string) => linear(token(block, name));

describe('the calm design’s colours (WCAG AA in both themes)', () => {
  const TEXT: readonly [string, string][] = [
    ['foreground', 'background'],
    ['foreground', 'card'],
    ['popover-foreground', 'popover'],
    ['card-foreground', 'card'],
    ['muted-foreground', 'background'],
    ['muted-foreground', 'card'],
    ['muted-foreground', 'popover'],
    ['muted-foreground', 'muted'],
    ['muted-foreground', 'secondary'],
    ['muted-foreground', 'accent'],
    ['secondary-foreground', 'secondary'],
    ['secondary-foreground', 'muted'],
    ['secondary-foreground', 'card'],
    ['accent-foreground', 'accent'],
    ['sidebar-foreground', 'sidebar'],
    ['destructive', 'card'],
    ['destructive', 'destructive-soft'],
    ['success', 'card'],
    ['success', 'success-soft'],
    ['warning', 'card'],
    ['warning', 'warning-soft'],
    // A team note's bubble (components/chat/ChatBubble `note`): its sender and time.
    ['muted-foreground', 'warning-soft'],
    ['foreground', 'warning-soft'],
    ['info', 'card'],
    ['info', 'info-soft'],
    ['tint-violet', 'tint-violet-soft'],
    ['tint-violet', 'card'],
    ['tint-pink', 'tint-pink-soft'],
    ['tint-pink', 'card'],
  ];

  it('sets a muted fill apart from the dialog’s and the menu’s surface in both themes (a step of lightness), its text still 4.5:1', () => {
    for (const [block, theme] of THEMES) {
      const step = Math.abs(token(block, 'muted')[0] - token(block, 'popover')[0]);
      expect(step, `${theme} --muted against --popover`).toBeGreaterThanOrEqual(0.02);
      expect(contrastOf(at(block, 'muted-foreground'), at(block, 'muted')), theme).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(at(block, 'secondary-foreground'), at(block, 'muted')), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps every text colour 4.5:1 on the surfaces it is drawn on', () => {
    const low = THEMES.flatMap(([block, theme]) =>
      TEXT.filter(([fg, bg]) => contrastOf(at(block, fg), at(block, bg)) < 4.5).map(([fg, bg]) => `${theme}: --${fg} on --${bg} ${contrastOf(at(block, fg), at(block, bg)).toFixed(2)}`),
    );
    expect(low).toEqual([]);
  });

  it('draws a field’s edge, the state dots and the focus ring at 3:1 at least (WCAG 1.4.11)', () => {
    for (const [block, theme] of THEMES) {
      for (const surface of ['card', 'background', 'popover']) expect(contrastOf(at(block, 'input'), at(block, surface)), `${theme} input on ${surface}`).toBeGreaterThanOrEqual(3);
      for (const dot of ['success-dot', 'destructive-dot', 'info-dot', 'warning-dot']) expect(contrastOf(at(block, dot), at(block, 'card')), `${theme} ${dot}`).toBeGreaterThanOrEqual(3);
      const ring = hexLinear(colors.brand![theme]);
      // The ring sits on the gap (the card) and on the page.
      expect(contrastOf(ring, at(block, 'card')), `${theme} ring`).toBeGreaterThanOrEqual(3);
      expect(contrastOf(ring, at(block, 'background')), `${theme} ring on the page`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the brand’s accent readable as text, as a fill, and on its own soft tint (the selected item, a default badge)', () => {
    for (const [block, theme] of THEMES) {
      const primary = hexLinear(colors.brand![theme]);
      const onPrimary = hexLinear(colors.onBrand![theme]);
      const card = at(block, 'card');
      expect(contrastOf(primary, card), `${theme} accent on the card`).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(primary, at(block, 'background')), `${theme} accent on the page`).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(onPrimary, primary), `${theme} text on the accent`).toBeGreaterThanOrEqual(4.5);
      for (const tint of ['primary-soft', 'primary-line']) {
        const soft = mixLab(primary, mixShare(block, tint), card);
        expect(contrastOf(primary, soft), `${theme} accent on --${tint}`).toBeGreaterThanOrEqual(tint === 'primary-soft' ? 4.5 : 3);
      }
      // A table row reached by J/K is tinted at half strength: its muted text still reads.
      expect(contrastOf(at(block, 'muted-foreground'), mixLab(primary, mixShare(block, 'primary-soft'), card)), `${theme} muted on --primary-soft`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('puts white text only on gradient stops it reads on (4.5:1)', async () => {
    const { gradientVars } = await import('../src/lib/brandStyle');
    const vars = gradientVars(colors);
    expect(vars.filter((v) => v.startsWith('--grad-'))).toHaveLength(6);
    for (const v of vars.filter((each) => each.startsWith('--grad-'))) {
      const hex = v.split(':')[1]!;
      expect(contrastWithWhite(hexLinear(hex)), v).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps white text 4.5:1 on a hovered gradient button and where the hero’s rings pass behind a label', async () => {
    const { gradientVars } = await import('../src/lib/brandStyle');
    const { HERO_RING } = await import('../src/components/ui/tile');
    const stops = gradientVars(colors)
      .filter((v) => v.startsWith('--grad-'))
      .map((v) => hexLinear(v.split(':')[1]!));
    // Hover changes the brightness: only a darkening one keeps white text at its resting contrast or above.
    const hover = buttonVariants({ gradient: true }).split(/\s+/).find((c) => c.startsWith('hover:brightness-'));
    const factor = Number(/\[([\d.]+)\]/.exec(hover ?? '')?.[1]);
    expect(factor, hover).toBeLessThanOrEqual(1);
    // The ring's veil: a black one deepens the stops; a white one would lighten them.
    const veil = /border-(black|white)\/\[?([\d.]+)\]?/.exec(HERO_RING);
    expect(veil?.[1], HERO_RING).toBe('black');
    const alpha = Number(veil![2]) > 1 ? Number(veil![2]) / 100 : Number(veil![2]);
    for (const stop of stops) {
      const hovered = stop.map((x) => x * factor) as [number, number, number];
      expect(contrastWithWhite(hovered)).toBeGreaterThanOrEqual(4.5);
      expect(contrastWithWhite(over([0, 0, 0], alpha, stop))).toBeGreaterThanOrEqual(contrastWithWhite(stop));
    }
  });

  it('keeps muted text readable over a tile’s wash at its strongest (the soft tint at 75% over the card)', async () => {
    const { WASH_STRENGTH } = await import('../src/components/ui/tile');
    for (const [block, theme] of THEMES) {
      for (const soft of ['tint-violet-soft', 'tint-pink-soft', 'destructive-soft', 'success-soft', 'warning-soft', 'info-soft']) {
        const washed = over(at(block, soft), WASH_STRENGTH, at(block, 'card'));
        expect(contrastOf(at(block, 'muted-foreground'), washed), `${theme} muted over --${soft}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastOf(at(block, 'foreground'), washed), `${theme} text over --${soft}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('the neutral fills of controls (each state a visible step from the one before)', () => {
  /** The token a variant fills with in a theme, at rest or hovered: its `dark:` fill in the dark theme when it has one. */
  function fillOf(variant: 'outline' | 'secondary', theme: 'light' | 'dark', state: 'rest' | 'hover'): string {
    const classes = buttonVariants({ variant }).split(/\s+/);
    const named = (prefix: string) => classes.map((c) => new RegExp(`^${prefix}bg-([a-z-]+)$`).exec(c)?.[1]).find(Boolean);
    const plain = state === 'rest' ? '' : 'hover:';
    const name = (theme === 'dark' ? named(`dark:${plain}`) : undefined) ?? named(plain);
    if (!name) throw new Error(`no ${theme} ${state} fill on the ${variant} button`);
    return name;
  }
  const lightness = (block: ':root' | '.dark', name: string) => token(block, name)[0];

  it('steps an outline button’s fill at least 0.03 in lightness on hover, in both themes', () => {
    for (const [block, theme] of THEMES) {
      const [rest, hover] = [fillOf('outline', theme, 'rest'), fillOf('outline', theme, 'hover')];
      expect(Math.abs(lightness(block, hover) - lightness(block, rest)), `${theme} outline --${rest} to --${hover}`).toBeGreaterThanOrEqual(0.03);
    }
  });

  it('keeps a pressed toggle (secondary) a step apart from the same toggle unpressed (outline), in both themes', () => {
    for (const [block, theme] of THEMES) {
      const [pressed, unpressed] = [fillOf('secondary', theme, 'rest'), fillOf('outline', theme, 'rest')];
      expect(Math.abs(lightness(block, pressed) - lightness(block, unpressed)), `${theme} --${pressed} against --${unpressed}`).toBeGreaterThanOrEqual(0.02);
    }
  });

  it('steps a muted control to the hover fill in the dark theme too (the language picker rests on --muted there)', () => {
    expect(lightness('.dark', 'accent') - lightness('.dark', 'muted')).toBeGreaterThanOrEqual(0.03);
  });

  it('marks the chosen segment apart from its track in the dark theme, where its shadow does not show', async () => {
    const { SEGMENT_CHOSEN } = await import('../src/components/ui/segmented');
    const classes = SEGMENT_CHOSEN.split(/\s+/);
    const primary = hexLinear(colors.brand!.dark);
    const card = at('.dark', 'card');
    const track = at('.dark', 'muted');
    // The fill alone (the soft tint over the card) against the track, as it was before --muted rose a step: 1.1:1.
    const byFill = contrastOf(mixLab(primary, mixShare('.dark', 'primary-soft'), card), track);
    // Or a hairline of a primary tint drawn in the dark theme: 1.2:1 against the track.
    const ring = classes.map((c) => /^dark:ring-(primary-soft|primary-line)$/.exec(c)?.[1]).find(Boolean);
    const byRing = ring && classes.includes('dark:ring-1') ? contrastOf(mixLab(primary, mixShare('.dark', ring), card), track) : 0;
    expect(byFill >= 1.1 || byRing >= 1.2, `fill ${byFill.toFixed(3)}:1, ring ${byRing.toFixed(3)}:1`).toBe(true);
  });
});

describe('the revenue pages’ quiet insets and floating bar', () => {
  it('keeps body, secondary and muted text 4.5:1 on a muted inset over the card, and on the save bar over the page', () => {
    for (const [block, theme] of THEMES) {
      const card = at(block, 'card');
      // The insets (`bg-muted/40`, `bg-muted/50`, `bg-muted/60`): the muted fill over the card.
      for (const alpha of [0.4, 0.5, 0.6]) {
        const inset = over(at(block, 'muted'), alpha, card);
        for (const fg of ['foreground', 'secondary-foreground', 'muted-foreground']) {
          expect(contrastOf(at(block, fg), inset), `${theme} --${fg} on muted at ${alpha} over the card`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // The plan editor's save bar (`bg-card/85`) over the page.
      const bar = over(card, 0.85, at(block, 'background'));
      for (const fg of ['muted-foreground', 'warning', 'destructive']) {
        expect(contrastOf(at(block, fg), bar), `${theme} --${fg} on the save bar`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
