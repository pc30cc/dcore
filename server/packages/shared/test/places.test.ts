import { describe, expect, it } from 'vitest';
import { placeCodeOf, placeRefOf, provinceOf, provinces } from '../src/index.js';

describe('provinces', () => {
  it('are Iran’s 31, in the Persian alphabet’s order, each with a name in every language', () => {
    expect(provinces).toHaveLength(31);
    expect(provinces.map((province) => province.id)).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(provinces.map((province) => province.fa)).toEqual(provinces.map((province) => province.fa).sort(new Intl.Collator('fa').compare));
    for (const locale of ['fa', 'en', 'tr'] as const) {
      expect(new Set(provinces.map((province) => province[locale])).size, locale).toBe(31);
      for (const province of provinces) expect(province[locale].trim(), `${province.id} ${locale}`).toBe(province[locale]);
    }
    expect(provinceOf(4)?.fa).toBe('اصفهان');
    expect(provinceOf(0)).toBeNull();
    expect(provinceOf(32)).toBeNull();
  });
});

describe('a place’s code', () => {
  it('stands for a province or a city, and is written back as it was read', () => {
    expect(placeRefOf('p:4')).toEqual({ kind: 'province', id: 4 });
    expect(placeRefOf('c:112931')).toEqual({ kind: 'city', id: 112931 });
    for (const code of ['p:4', 'c:112931', 'c:100005001']) expect(placeCodeOf(placeRefOf(code)!)).toBe(code);
  });

  it('is nothing else: no country, no name, no leading zero, no space', () => {
    for (const code of ['', 'IR', 'p', 'p:', 'p:0', 'p:04', 'c:-1', 'c:1.5', ' p:4', 'p:4 ', 'P:4', 'x:4', 'تهران', 'c:12345678901']) expect(placeRefOf(code), code).toBeNull();
  });
});
