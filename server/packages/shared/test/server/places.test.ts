import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapPoint, provinceMap, provinceOf, provinceOutlines, provinces } from '../../src/index.js';
import { haversineKm, IRAN_CITIES, iranCityOf, placeNameOf } from '../../src/server/index.js';

/**
 * The rules of the table of Iran's cities, and the app's copy of it: the app
 * carries the list (`assets/places/iran.txt`), so a city is chosen at once
 * and without a connection, and it must be the one the API knows.
 */

const APP_COPY = new URL('../../../../../android/app/src/main/assets/places/iran.txt', import.meta.url);
/** Arabic forms of yeh and kaf, the heh with a small yeh, digits, and invisible characters other than the non-joiner. */
const WRONG_LETTERS = /[\u0643\u064A\u0649\u0629\u06C0\u0660-\u0669\u06F0-\u06F90-9A-Za-z\u200B\u200D-\u200F\u202A-\u202E]/;

/**
 * The map's size (`map<tab>width<tab>height`), then one line per province
 * (`#id<tab>fa<tab>en<tab>tr<tab>capital<tab>outline`) with its cities after
 * it, the bigger first: `id<tab>fa<tab>en<tab>people<tab>x<tab>y<tab>other
 * names`, `x` and `y` being where the city lies on the map.
 */
function appCopy(): string {
  const lines = [['map', provinceMap.width, provinceMap.height].join('\t')];
  for (const province of provinces) {
    lines.push(`#${[province.id, province.fa, province.en, province.tr, province.capital, provinceOutlines[province.id]].join('\t')}`);
    for (const [id, of, fa, en, lat, lng, people, also] of IRAN_CITIES) {
      if (of !== province.id) continue;
      const { x, y } = mapPoint({ lat, lng });
      lines.push([id, fa, en, people, Math.round(x), Math.round(y), also ?? ''].join('\t').trimEnd());
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The rings of an outline, as points. */
function ringsOf(outline: string): [number, number][][] {
  return outline.split('z').filter(Boolean).map((ring) => {
    const [first, ...steps] = [...ring.matchAll(/-?\d+/g)].map(([digits]) => Number(digits)).reduce<[number, number][]>((pairs, n, i) => {
      if (i % 2 === 0) pairs.push([n, 0]);
      else pairs[pairs.length - 1]![1] = n;
      return pairs;
    }, []);
    const points: [number, number][] = [first!];
    for (const [dx, dy] of steps) points.push([points.at(-1)![0] + dx, points.at(-1)![1] + dy]);
    return points;
  });
}

function inside(at: { x: number; y: number }, rings: [number, number][][]): boolean {
  let odd = false;
  for (const ring of rings) {
    for (const [i, [x, y]] of ring.entries()) {
      const [px, py] = ring[(i + ring.length - 1) % ring.length]!;
      if (y > at.y !== py > at.y && at.x < ((px - x) * (at.y - y)) / (py - y) + x) odd = !odd;
    }
  }
  return odd;
}

/** Inside, or a step of the thinned-out coast or border away (12 units are about ten kilometres). */
const atHome = (at: { x: number; y: number }, rings: [number, number][][]): boolean =>
  [0, 1, 2, 3, 4, 5, 6, 7, 8].some((i) => inside(i === 0 ? at : { x: at.x + 12 * Math.cos((i * Math.PI) / 4), y: at.y + 12 * Math.sin((i * Math.PI) / 4) }, rings));

describe('the map of the provinces', () => {
  const rings = new Map(provinces.map((province) => [province.id, ringsOf(provinceOutlines[province.id] ?? '')]));

  it('draws every province once, inside its box', () => {
    expect(Object.keys(provinceOutlines).map(Number)).toEqual(provinces.map((province) => province.id));
    for (const [id, own] of rings) {
      expect(provinceOutlines[id], String(id)).toMatch(/^(?:M\d+ \d+l[-\d ]+z)+$/);
      for (const [x, y] of own.flat()) expect(x >= 0 && x <= provinceMap.width && y >= 0 && y <= provinceMap.height, String(id)).toBe(true);
    }
  });

  it('puts every capital in its province, and nearly every city', () => {
    for (const province of provinces) {
      const [, , , , lat, lng] = iranCityOf(province.capital)!;
      expect(atHome(mapPoint({ lat, lng }), rings.get(province.id)!), province.fa).toBe(true);
    }
    // The rest are on small islands, which the map leaves out, or beside a border.
    const away = IRAN_CITIES.filter(([, of, , , lat, lng]) => !atHome(mapPoint({ lat, lng }), rings.get(of)!));
    expect(away.length).toBeLessThan(15);
  });
});

describe('Iran’s cities', () => {
  it('stand in their provinces, the bigger first, none twice', () => {
    expect(IRAN_CITIES.length).toBeGreaterThan(1_200);
    expect(new Set(IRAN_CITIES.map(([id]) => id)).size).toBe(IRAN_CITIES.length);
    expect(new Set(IRAN_CITIES.map(([, province, fa]) => `${province} ${fa}`)).size).toBe(IRAN_CITIES.length);
    for (const [i, row] of IRAN_CITIES.entries()) {
      const before = IRAN_CITIES[i - 1];
      if (before?.[1] === row[1]) expect(before[6], row[2]).toBeGreaterThanOrEqual(row[6]);
      else expect(row[1], row[2]).toBe((before?.[1] ?? 0) + 1);
    }
    for (const province of provinces) {
      const own = IRAN_CITIES.filter(([, of]) => of === province.id);
      expect(own.length, province.fa).toBeGreaterThanOrEqual(5);
      expect(own.some(([id]) => id === province.capital), province.fa).toBe(true);
    }
  });

  it('are written in clean Persian and in Latin letters, and lie inside the country', () => {
    for (const [id, province, fa, en, lat, lng, people, also] of IRAN_CITIES) {
      const where = `${id} ${fa}`;
      for (const name of [fa, ...(also?.split('|') ?? [])].filter((text) => /[\u0600-\u06FF]/.test(text))) {
        expect(name.trim(), where).toBe(name);
        expect(WRONG_LETTERS.test(name), `${where}: ${name}`).toBe(false);
      }
      expect(/^[\p{Script=Latin}\p{M} .’'()-]+$/u.test(en), `${where}: ${en}`).toBe(true);
      expect(lat > 25 && lat < 40 && lng > 44 && lng < 63.4, where).toBe(true);
      expect(Number.isInteger(people) && people >= 0, where).toBe(true);
      expect(provinceOf(province), where).not.toBeNull();
    }
  });

  it('stand apart from each other', () => {
    const close: string[] = [];
    for (let i = 0; i < IRAN_CITIES.length; i += 1) {
      const [, , a, , lat, lng] = IRAN_CITIES[i]!;
      for (let j = i + 1; j < IRAN_CITIES.length; j += 1) {
        const [, , b, , otherLat, otherLng] = IRAN_CITIES[j]!;
        if (Math.abs(lat - otherLat) < 0.01 && Math.abs(lng - otherLng) < 0.01 && haversineKm({ lat, lng }, { lat: otherLat, lng: otherLng }) < 0.3) close.push(`${a} ${b}`);
      }
    }
    expect(close).toEqual([]);
  });

  it('are found by id, and named by a place’s code in each language', () => {
    expect(iranCityOf(112931)?.[2]).toBe('تهران');
    expect(iranCityOf(745044)).toBeUndefined();
    expect([placeNameOf('p:4', 'fa'), placeNameOf('p:4', 'en'), placeNameOf('p:4', 'tr')]).toEqual(['اصفهان', 'Isfahan', 'İsfahan']);
    expect([placeNameOf('c:112931', 'fa'), placeNameOf('c:112931', 'en'), placeNameOf('c:112931', 'tr')]).toEqual(['تهران', 'Tehran', 'Tehran']);
    for (const code of ['p:32', 'c:745044', 'IR', '']) expect(placeNameOf(code, 'fa'), code).toBeNull();
  });

  it('are the app’s own copy too (WRITE_FIXTURES=1 writes it)', () => {
    if (process.env['WRITE_FIXTURES'] === '1') writeFileSync(APP_COPY, appCopy());
    expect(existsSync(APP_COPY)).toBe(true);
    expect(readFileSync(APP_COPY, 'utf8')).toBe(appCopy());
  });
});
