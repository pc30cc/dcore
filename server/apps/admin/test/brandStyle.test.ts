// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fontLicenceName, withFontPreload } from '../src/i18n/indexHtml';
import { BUNDLED_PERSIAN, gradientVars, panelColors, persianFamilies, whiteContrast } from '../src/lib/brandStyle';

/** The brand's values index.html carries: the Persian families, the gradient, and the font asked for early. */

describe('the Persian family list', () => {
  it('names the brand family, then the bundled face, each once', () => {
    expect(BUNDLED_PERSIAN).toBe('Vazirmatn');
    expect(persianFamilies('Shop Sans')).toBe('"Shop Sans", "Vazirmatn"');
    expect(persianFamilies('Vazirmatn')).toBe('"Vazirmatn"');
    expect(persianFamilies('vazirmatn')).toBe('"vazirmatn"');
    expect(persianFamilies('Brand Sans', 'Shop Sans')).toBe('"Brand Sans", "Shop Sans", "Vazirmatn"');
    expect(persianFamilies('', null, undefined)).toBe('"Vazirmatn"');
  });
});

describe('the brand gradient', () => {
  const template = {
    gradientStart: { light: '#7B2BFF', dark: '#7B2BFF' },
    gradientMid: { light: '#C21FD0', dark: '#C21FD0' },
    gradientEnd: { light: '#E0157A', dark: '#E0157A' },
  };

  it('is written per theme when white text reads on every stop', () => {
    expect(gradientVars(template)).toEqual([
      '--grad-start-light:#7B2BFF',
      '--grad-mid-light:#C21FD0',
      '--grad-end-light:#E0157A',
      '--on-grad-light:#FFFFFF',
      '--grad-start-dark:#7B2BFF',
      '--grad-mid-dark:#C21FD0',
      '--grad-end-dark:#E0157A',
      '--on-grad-dark:#FFFFFF',
    ]);
  });

  it('is left out (the solid primary instead) for a theme with a pale stop, a missing stop or a value that is not a colour', () => {
    expect(gradientVars({ ...template, gradientEnd: { light: '#FFD54F', dark: '#E0157A' } }).filter((v) => v.includes('-light'))).toEqual([]);
    expect(gradientVars({ ...template, gradientEnd: { light: '#FFD54F', dark: '#E0157A' } }).filter((v) => v.includes('-dark'))).toHaveLength(4);
    expect(gradientVars({ gradientStart: template.gradientStart })).toEqual([]);
    expect(gradientVars({ ...template, gradientMid: { light: 'red', dark: 'url(x)' } })).toEqual([]);
    expect(gradientVars(undefined)).toEqual([]);
  });

  it('measures white text the WCAG way', () => {
    expect(whiteContrast('#000000')).toBeCloseTo(21, 5);
    expect(whiteContrast('#FFFFFF')).toBeCloseTo(1, 5);
    expect(whiteContrast('#6A1FF0')).toBeGreaterThan(6.8);
  });
});

describe('the colours the panel wears', () => {
  const template = {
    brand: { light: '#6A1FF0', dark: '#B48CFF' },
    onBrand: { light: '#FFFFFF', dark: '#21003F' },
    gradientStart: { light: '#7B2BFF', dark: '#7B2BFF' },
    gradientMid: { light: '#C21FD0', dark: '#C21FD0' },
    gradientEnd: { light: '#E0157A', dark: '#E0157A' },
  };

  it('are the app’s white template’s in the light theme while the brand keeps the design’s own; the dark ones stay', () => {
    const worn = panelColors(template);
    expect([worn.brand, worn.gradientStart, worn.gradientMid, worn.gradientEnd]).toEqual([
      { light: '#5B2FD9', dark: '#B48CFF' },
      { light: '#5B2FD9', dark: '#7B2BFF' },
      { light: '#9A2EC4', dark: '#C21FD0' },
      { light: '#D12E8C', dark: '#E0157A' },
    ]);
    expect(worn.onBrand).toEqual(template.onBrand);
    // The two violets the app and the panel agree on, as the app has them.
    const accents = readFileSync(path.resolve(import.meta.dirname, '../../../../android/app/src/main/kotlin/app/core/ui/theme/BrandAccents.kt'), 'utf8');
    expect(accents).toContain('accent = Color(0xFF5B2FD9)');
    expect(accents).toContain('money = GradientStops(Color(0xFF5B2FD9), Color(0xFF9A2EC4), Color(0xFFD12E8C))');
  });

  it('are the brand’s own as soon as it says another colour (or misses one)', () => {
    const own = { ...template, brand: { light: '#0A66C2', dark: '#9CCBFF' } };
    expect(panelColors(own)).toBe(own);
    const { gradientEnd: _, ...partial } = template;
    expect(panelColors(partial)).toBe(partial);
    expect(panelColors(undefined)).toBeUndefined();
  });
});

describe('the Persian font asked for early', () => {
  const html = '<!doctype html>\n<html lang="fa" dir="rtl">\n  <head>\n    <title>x</title>\n  </head>\n  <body></body>\n</html>';

  it('is added to a page once, replaced on a second call, and taken out of a page in another language', () => {
    const once = withFontPreload(html, '/assets/vazirmatn-fa-abc.woff2');
    expect(once.match(/rel="preload"/g)).toHaveLength(1);
    expect(once).toContain('<link rel="preload" href="/assets/vazirmatn-fa-abc.woff2" as="font" type="font/woff2" crossorigin>');
    const again = withFontPreload(once, '/assets/vazirmatn-fa-def.woff2');
    expect(again.match(/rel="preload"/g)).toHaveLength(1);
    expect(again).toContain('vazirmatn-fa-def.woff2');
    expect(withFontPreload(once, null)).toBe(html);
  });

  it('sits on a line of its own, so the start-up step can drop it when a run-time Persian font is set (deploy/nginx/admin-runtime.sh)', () => {
    const once = withFontPreload(html, '/assets/vazirmatn-fa-abc.woff2');
    // The script's sed: delete the line that matches /<link rel="preload" [^>]*as="font"/.
    const dropped = once
      .split('\n')
      .filter((line) => !/<link rel="preload" [^>]*as="font"/.test(line))
      .join('\n');
    expect(dropped).toBe(html);
  });

  it('has its licence beside it under the font’s own hashed name (a new cut, a new licence file in the year-long cache)', () => {
    expect(fontLicenceName('assets/vazirmatn-fa-B2x_9Qz.woff2')).toBe('assets/vazirmatn-fa-B2x_9Qz.OFL.txt');
    expect(() => fontLicenceName('assets/vazirmatn-fa.ttf')).toThrow();
  });
});
