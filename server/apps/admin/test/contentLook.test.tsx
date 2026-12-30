import { DESIGN_GRADIENT_DARK, expandGrants, type AdminAppearance } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { brandView, configList } from './appFixtures';
import { field, height, job, override, prompt, text } from './contentFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { panelColors } from '../src/lib/brandStyle';

/**
 * The look of the content and app pages (fields, prompts, app texts,
 * appearance, app settings, brand): one gradient action per screen, quiet
 * until there is something to save on a settings form; icon chips in the
 * cards' heads and the catalogue rows (decorative); state pills with their
 * dot. And the colours this area pairs on its own surfaces stay readable in
 * both themes: text in a dialog's quiet insets, a switch row tinted while on,
 * the red of a remove button on its hover fill.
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
const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const hexLinear = (hex: string): Rgb => [0, 1, 2].map((i) => decode(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255)) as Rgb;
/** `top` at `alpha` over `under`, blended in sRGB as the browser paints it. */
const over = (top: Rgb, alpha: number, under: Rgb): Rgb => top.map((v, i) => decode(alpha * encode(v) + (1 - alpha) * encode(under[i]!))) as Rgb;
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

describe('the content and app pages’ colours (WCAG AA in both themes)', () => {
  it('keeps text 4.5:1 in a dialog’s quiet insets (the field’s key, a text’s default, a history entry’s head, an option no longer offered)', () => {
    const low: string[] = [];
    for (const [block, theme] of THEMES) {
      for (const alpha of [0.5, 0.6]) {
        const inset = over(at(block, 'muted'), alpha, at(block, 'popover'));
        for (const fg of ['popover-foreground', 'secondary-foreground', 'muted-foreground']) {
          const ratio = contrastOf(at(block, fg), inset);
          if (ratio < 4.5) low.push(`${theme}: --${fg} on muted at ${alpha} over the popover ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(low).toEqual([]);
  });

  it('keeps a switch row readable while it is on (the brand’s soft tint): its label, its hint and its state word', () => {
    for (const [block, theme] of THEMES) {
      const tint = mixLab(hexLinear(colors.brand![theme]), mixShare(block, 'primary-soft'), at(block, 'card'));
      for (const fg of ['foreground', 'secondary-foreground', 'muted-foreground']) {
        expect(contrastOf(at(block, fg), tint), `${theme} --${fg} on --primary-soft`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('draws a remove button’s red at 3:1 on the card and on its hover fill, and the served list’s tick on its inset', () => {
    for (const [block, theme] of THEMES) {
      const card = at(block, 'card');
      expect(contrastOf(at(block, 'destructive'), card), `${theme} red on the card`).toBeGreaterThanOrEqual(3);
      expect(contrastOf(at(block, 'destructive'), at(block, 'accent')), `${theme} red on the hover fill`).toBeGreaterThanOrEqual(3);
      expect(contrastOf(at(block, 'success'), over(at(block, 'muted'), 0.5, card)), `${theme} tick on the muted inset`).toBeGreaterThanOrEqual(3);
    }
  });
});

const WRITER = adminWith(['content.read', 'content.write'], ['admin']);
const READER = adminWith(['content.read'], ['marketing']);
const CONFIG = adminWith(expandGrants(['config.*', 'moderation.*']), ['admin']);

/** The page's gradient surfaces (the one main action, `Button gradient`). */
const gradients = () => [...document.querySelectorAll<HTMLElement>('main .bg-brand-gradient')];

beforeEach(() => {
  resetPanel();
  signInAs(WRITER);
});

describe('the catalogue pages’ look', () => {
  it('makes New field the one gradient action, gives each row its type’s chip and the field’s facts as pills', async () => {
    const sensitive = field(4, { key: 'religion', labels: { en: 'Religion' }, sensitive: true });
    renderPanel('/content/fields', fakeApi({ 'GET /v1/admin/fields': () => ({ items: [field(1), height(2), job(3), sensitive] }) }));
    await screen.findByText('Religion');
    expect(gradients().map((each) => each.textContent)).toEqual(['New field']);
    const rows = screen.getAllByRole('row').slice(1);
    for (const row of rows) {
      const chip = row.querySelector('[data-slot="icon-chip"]');
      expect(chip?.getAttribute('aria-hidden')).toBe('true');
    }
    // A paid filter is the brand's pill; sensitive is a warning pill with its dot.
    const paid = within(rows[0]!).getByText('Paid filter').closest('[data-slot="badge"]')!;
    expect(paid.className).toContain('bg-primary-soft');
    const flagged = within(rows[3]!).getByText('Sensitive').closest('[data-slot="badge"]')!;
    expect(flagged.className).toContain('bg-warning-soft');
    expect(flagged.querySelector('span[aria-hidden="true"]')).not.toBeNull();
  });

  it('keeps the empty list’s way to start a plain button, and gives a reader no gradient at all', async () => {
    renderPanel('/content/fields', fakeApi({ 'GET /v1/admin/fields': () => ({ items: [] }) }));
    expect(await screen.findByRole('button', { name: 'New field' })).toBeTruthy();
    expect(gradients()).toHaveLength(0);

    resetPanel();
    signInAs(READER);
    renderPanel('/content/prompts', fakeApi({ 'GET /v1/admin/prompts': () => ({ items: [prompt(1), prompt(2)] }) }));
    await screen.findAllByRole('row');
    expect(gradients()).toHaveLength(0);
    // A reader sees the state as a pill with its dot instead of a switch.
    const state = screen.getAllByText('On')[0]!.closest('[data-slot="badge"]')!;
    expect(state.className).toContain('bg-success-soft');
  });

  it('makes New prompt the one gradient action', async () => {
    renderPanel('/content/prompts', fakeApi({ 'GET /v1/admin/prompts': () => ({ items: [prompt(1), prompt(2)] }) }));
    await screen.findAllByRole('row');
    expect(gradients().map((each) => each.textContent)).toEqual(['New prompt']);
  });

  it('marks a changed text with the brand’s pill and its dot, a locked one with a lock, and draws no gradient', async () => {
    const changed = text('app.chat_composer_hint', { default: 'Send a message…', placeholders: [], override: override('Write a message…') });
    const locked = text('app.privacy_notice_title', { group: 'auth', default: 'Your privacy', placeholders: [], locked: true });
    renderPanel('/content/i18n', fakeApi({ 'GET /v1/admin/i18n': () => ({ items: [changed, locked], nextCursor: null }) }));
    const pill = (await screen.findByText('Changed')).closest('[data-slot="badge"]')!;
    expect(pill.className).toContain('bg-primary-soft');
    expect(pill.querySelector('span[aria-hidden="true"]')).not.toBeNull();
    const lock = screen.getByText('Locked').closest('[data-slot="badge"]')!;
    expect(lock.querySelector('svg')).not.toBeNull();
    expect(gradients()).toHaveLength(0);
  });
});

describe('the settings pages’ look', () => {
  beforeEach(() => signInAs(CONFIG));

  it('heads every card of /app/config with its icon chip, keeps Save quiet until that card changes, and never paints a card’s Save in the gradient', async () => {
    const user = userEvent.setup();
    renderPanel('/app/config', fakeApi({ 'GET /v1/admin/config': configList(), 'GET /v1/admin/moderation/profiles': () => ({ items: [], nextCursor: null }) }));
    const title = await screen.findByText('Limits per person', { selector: '[data-slot="card-title"]' });
    const heads = [...document.querySelectorAll('main [data-slot="card-head"]')];
    expect(heads.length).toBeGreaterThanOrEqual(6);
    for (const head of heads) expect(head.querySelector('[data-slot="icon-chip"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(gradients()).toHaveLength(0);

    const limits = within(title.closest<HTMLElement>('[data-slot="card"]')!);
    const swipes = limits.getByRole('textbox', { name: 'Swipes an hour' });
    await user.clear(swipes);
    await user.type(swipes, '700');
    // The edited card's Save turns solid; a card's Save is never the gradient, so two edited cards never show two.
    await waitFor(() => expect(limits.getByRole('button', { name: 'Save' }).className).toContain('bg-primary'));
    expect(gradients()).toHaveLength(0);
    const maintenance = within((await screen.findByText('Maintenance', { selector: '[data-slot="card-title"]' })).closest<HTMLElement>('[data-slot="card"]')!);
    await user.type(maintenance.getAllByRole('textbox')[0]!, ' Soon.');
    await waitFor(() => expect(maintenance.getByRole('button', { name: 'Save' }).className).toContain('bg-primary'));
    expect(gradients()).toHaveLength(0);
  });

  it('keeps the appearance page’s Save an outline until something changed', async () => {
    const view: AdminAppearance = {
      version: 'v1',
      defaultTemplate: 'neon',
      templates: [
        { id: 'neon', offered: true },
        { id: 'white', offered: true },
      ],
      neonGradient: DESIGN_GRADIENT_DARK,
    };
    const user = userEvent.setup();
    renderPanel('/app/appearance', fakeApi({ 'GET /v1/admin/appearance': () => view }));
    const save = await screen.findByRole('button', { name: 'Save changes' });
    expect(save.className).not.toContain('bg-brand-gradient');
    await user.click(screen.getByRole('switch', { name: 'Offer White' }));
    expect(screen.getByRole('button', { name: 'Save changes' }).className).toContain('bg-brand-gradient');
    expect(gradients()).toHaveLength(1);
    // The card heads carry their chips.
    for (const head of document.querySelectorAll('main [data-slot="card-head"]')) expect(head.querySelector('[data-slot="icon-chip"]')).not.toBeNull();
  });

  it('keeps the brand page’s Save an outline until something changed', async () => {
    const user = userEvent.setup();
    renderPanel('/app/brand', fakeApi({ 'GET /v1/admin/brand': () => brandView() }));
    const name = await screen.findByRole('textbox', { name: /App name/ });
    expect(gradients()).toHaveLength(0);
    await user.type(name, 'x');
    expect(screen.getByRole('button', { name: 'Save changes' }).className).toContain('bg-brand-gradient');
    expect(gradients()).toHaveLength(1);
  });
});

describe('a settings page before its form shows', () => {
  beforeEach(() => signInAs(adminWith(expandGrants(['*']), ['superadmin'])));

  it('keeps the page’s head over a busy skeleton card while the read is on its way', async () => {
    renderPanel('/app/providers', fakeApi({ 'GET /v1/admin/providers': () => new Promise(() => undefined) }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Providers' })).toBeTruthy();
    expect(screen.getByText('Where each service’s keys come from; a secret is shown only by its fingerprint.')).toBeTruthy();
    expect(document.querySelector('main [data-slot="card"][aria-busy="true"]')).not.toBeNull();
  });

  it('keeps the page’s head over the error and its retry when the read fails', async () => {
    renderPanel('/app/brand', fakeApi({ 'GET /v1/admin/brand': () => problem(500, 'internal', { requestId: 'req-1' }) }));
    expect(await screen.findByText('It could not be loaded')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Brand' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(document.querySelector('main [aria-busy="true"]')).toBeNull();
  });
});
