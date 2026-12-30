import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AdminStatsPlaces } from '@app/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { messages } from '../src/i18n/messages';
import { useI18n } from '../src/i18n/useI18n';
import { ISO_NUMERIC_TO_ALPHA2 } from '../src/lib/countryNumeric';
import { classBreaks, classColor, classOf, classRanges, dotRadius, MAP_NO_DATA, MAP_NO_DATA_STROKE, MAP_RAMP } from '../src/lib/placesMap';
import { IranMap } from '../src/pages/dashboard/stats/IranMap';
import { PlacesMap } from '../src/pages/dashboard/stats/PlacesMap';
import { resetPanel } from './panel';

/**
 * The places card's map: the countries' classes, the cities' dots, what is
 * never drawn (a place without a published cell, Other) and the line that
 * names the places only the table has, its accessible name and readout,
 * and the static ISO table the shapes are matched with.
 */

type Place = AdminStatsPlaces['places'][number];
const SERVER = path.resolve(import.meta.dirname, '../../..');

const place = (code: string, total: number, extra: Partial<Place> = {}): Place => ({ code, country: code, women: total, men: null, nonBinary: null, total, ...extra });
const regionName = (code: string, locale = 'en') => new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;

/** The map as the card draws it: the panel's language from the provider (`admin.locale` picks it). */
function MapWithWords(props: { kind: 'city' | 'country'; places: readonly Place[]; name: (p: Place) => string }) {
  const i18n = useI18n();
  return <PlacesMap i18n={i18n} {...props} />;
}

function show(kind: 'city' | 'country', places: readonly Place[], name: (p: Place) => string = (p) => regionName(p.code)) {
  return render(
    <I18nProvider>
      <MapWithWords kind={kind} places={places} name={name} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  resetPanel();
  window.localStorage.removeItem('admin.locale');
});

describe('the places map’s classes', () => {
  it('cuts up to five classes at the quantiles of the totals, none twice', () => {
    expect(classBreaks([])).toEqual([]);
    expect(classBreaks([7])).toEqual([7]);
    expect(classBreaks([120, 4193, 812])).toEqual([120, 812, 4193]);
    const many = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
    expect(classBreaks(many)).toEqual([40, 80, 120, 160, 200]);
    // A few large places do not leave every other one in the first class.
    expect(classBreaks([10, 11, 12, 13, 14, 15, 16, 17, 18, 5000])).toEqual([11, 13, 15, 17, 5000]);
    expect(classBreaks([5, 5, 5, 5, 9])).toEqual([5, 9]);
  });

  it('puts a total in the first class whose bound holds it, and names each class by its whole numbers', () => {
    const breaks = [120, 812, 4193];
    expect([1, 120, 121, 812, 813, 4193].map((value) => classOf(value, breaks))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(classOf(9_999, breaks)).toBe(2);
    expect(classRanges([120, 812, 4193], breaks)).toEqual([
      { from: 120, to: 120 },
      { from: 121, to: 812 },
      { from: 813, to: 4193 },
    ]);
  });

  it('shades with one hue over the card, from light to full, the steps spread over the classes there are', () => {
    expect(MAP_RAMP).toEqual([24, 42, 60, 80, 100]);
    expect([0, 1, 2, 3, 4].map((i) => classColor(i, 5))).toEqual([
      'color-mix(in oklab, var(--chart-1) 24%, var(--card))',
      'color-mix(in oklab, var(--chart-1) 42%, var(--card))',
      'color-mix(in oklab, var(--chart-1) 60%, var(--card))',
      'color-mix(in oklab, var(--chart-1) 80%, var(--card))',
      'var(--chart-1)',
    ]);
    expect([0, 1, 2].map((i) => classColor(i, 3))).toEqual(['color-mix(in oklab, var(--chart-1) 24%, var(--card))', 'color-mix(in oklab, var(--chart-1) 60%, var(--card))', 'var(--chart-1)']);
    expect(classColor(0, 1)).toBe('var(--chart-1)');
  });

  it('sizes a city’s dot by area: the square root of its share of the largest', () => {
    expect(dotRadius(400, 400, 16)).toBe(16);
    expect(dotRadius(100, 400, 16)).toBe(8);
    expect(dotRadius(1, 400_000, 16)).toBe(2.5);
    expect(dotRadius(0, 400, 16)).toBe(0);
  });
});

describe('the ISO numeric table', () => {
  const alpha2 = new Set(Object.values(ISO_NUMERIC_TO_ALPHA2));

  it('holds the 249 assigned codes, each numeric code three digits and each alpha-2 code once', () => {
    expect(Object.keys(ISO_NUMERIC_TO_ALPHA2)).toHaveLength(249);
    expect(Object.keys(ISO_NUMERIC_TO_ALPHA2).every((code) => /^\d{3}$/.test(code))).toBe(true);
    expect(alpha2.size).toBe(249);
    expect(ISO_NUMERIC_TO_ALPHA2['364']).toBe('IR');
    expect(ISO_NUMERIC_TO_ALPHA2['792']).toBe('TR');
    expect(ISO_NUMERIC_TO_ALPHA2['840']).toBe('US');
  });

  it('names every country of the city table (but Kosovo, which has no numeric code) and every shape of the map', () => {
    const cities = JSON.parse(gunzipSync(readFileSync(path.join(SERVER, 'apps/api/data/cities.json.gz'))).toString('utf8')) as { columns: string[]; rows: unknown[][] };
    const column = cities.columns.indexOf('country');
    const countries = new Set(cities.rows.map((row) => String(row[column])));
    expect(countries.size).toBeGreaterThan(200);
    expect([...countries].filter((code) => !alpha2.has(code))).toEqual(['XK']);
    const world = JSON.parse(readFileSync(path.join(SERVER, 'apps/admin/node_modules/world-atlas/countries-110m.json'), 'utf8')) as {
      objects: { countries: { geometries: { id?: string }[] } };
    };
    const ids = world.objects.countries.geometries.flatMap((shape) => (shape.id === undefined ? [] : [shape.id]));
    expect(ids.length).toBeGreaterThan(170);
    expect(ids.filter((id) => ISO_NUMERIC_TO_ALPHA2[id] === undefined)).toEqual([]);
  });
});

describe('the places map', () => {
  const countries = [
    place('IR', 4193),
    place('TR', 812),
    place('DE', 120),
    // No shape at 1:110m: only in the table.
    place('SG', 50),
    // Every cell withheld: nothing to draw.
    place('FR', 0, { women: null }),
  ];

  it('shades each country with a published total by its class, names the three largest, and keeps the rest to the table', () => {
    const { container } = show('country', countries);
    const map = screen.getByRole('img', { name: 'Map of active profiles by country; the largest: Iran 4,193, Türkiye 812, and Germany 120' });
    expect(map.getAttribute('dir')).toBe('ltr');
    const shaded = [...container.querySelectorAll('path[data-code]')].map((shape) => [shape.getAttribute('data-code'), shape.getAttribute('data-class')]);
    expect(shaded.sort()).toEqual([
      ['DE', '0'],
      ['IR', '2'],
      ['TR', '1'],
    ]);
    // Countries without a figure are drawn as land without a figure; Antarctica is not drawn.
    expect(container.querySelectorAll('path').length).toBeGreaterThan(170);
    expect(container.querySelector('path[data-code="FR"]')).toBeNull();
    const legend = screen.getByRole('list', { name: 'Active profiles per country' });
    expect(within(legend).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['120', '121–812', '813–4,193', 'Not listed']);
    expect(container.querySelector('[data-table-only]')?.textContent).toBe('1 place is only in the table: Singapore');
  });

  it('shows and speaks a place and its total on hover and from the keyboard, largest first', () => {
    const { container } = show('country', countries);
    const map = screen.getByRole('img');
    fireEvent.pointerMove(container.querySelector('path[data-code="TR"]')!, { clientX: 100, clientY: 40 });
    const tip = document.getElementById(map.getAttribute('aria-describedby')!)!;
    expect(within(tip).getByText('Türkiye')).toBeTruthy();
    expect(within(tip).getByText('812')).toBeTruthy();
    map.focus();
    fireEvent.keyDown(map, { key: 'Home' });
    expect(map.nextElementSibling?.textContent).toBe('Iran, Total 4,193');
    fireEvent.keyDown(map, { key: 'ArrowRight' });
    expect(map.nextElementSibling?.textContent).toBe('Türkiye, Total 812');
    fireEvent.keyDown(map, { key: 'End' });
    expect(map.nextElementSibling?.textContent).toBe('Germany, Total 120');
    fireEvent.keyDown(map, { key: 'Escape' });
    expect(map.nextElementSibling?.textContent).toBe('');
  });

  it('shows a place on a tap as on hover, and clears it on the sea, on a country without a figure and when the mouse leaves', () => {
    const { container } = show('country', countries);
    const map = screen.getByRole('img');
    const svg = container.querySelector('svg')!;
    const readout = () => map.nextElementSibling?.textContent;
    const shown = () => {
      const tip = map.getAttribute('aria-describedby');
      return tip === null ? null : document.getElementById(tip)!.textContent;
    };
    const turkey = container.querySelector('path[data-code="TR"]')!;
    // Countries without a figure: their own fill and an outline that reads against the card.
    const unlisted = [...container.querySelectorAll<SVGPathElement>('path[data-unlisted]')];
    expect(unlisted.length).toBeGreaterThan(170);
    expect(unlisted.every((shape) => shape.style.fill === MAP_NO_DATA && shape.style.stroke === MAP_NO_DATA_STROKE)).toBe(true);
    expect(container.querySelector('path[data-code="IR"]')!.getAttribute('style')).not.toContain(MAP_NO_DATA_STROKE);

    // A tap (a finger down, no hover first).
    fireEvent.pointerDown(turkey, { clientX: 100, clientY: 40, pointerType: 'touch' });
    expect(shown()).toBe('TürkiyeTotal812');
    expect(readout()).toBe('Türkiye, Total 812');
    expect(container.querySelector('[data-active]')).not.toBeNull();
    // The finger lifted: the pick stays.
    fireEvent.pointerOut(svg, { relatedTarget: document.body, pointerType: 'touch' });
    expect(readout()).toBe('Türkiye, Total 812');
    // A tap on a country without a figure clears it, as moving onto one does.
    fireEvent.pointerDown(unlisted[0]!, { pointerType: 'touch' });
    expect(shown()).toBeNull();
    expect(readout()).toBe('');
    expect(container.querySelector('[data-active]')).toBeNull();
    fireEvent.pointerMove(turkey, { clientX: 100, clientY: 40 });
    expect(readout()).toBe('Türkiye, Total 812');
    fireEvent.pointerMove(unlisted[1]!);
    expect(readout()).toBe('');
    // The sea.
    fireEvent.pointerMove(turkey, { clientX: 100, clientY: 40 });
    fireEvent.pointerMove(svg);
    expect(shown()).toBeNull();
    expect(container.querySelector('[data-active]')).toBeNull();
    // A mouse leaving the map.
    fireEvent.pointerMove(turkey, { clientX: 100, clientY: 40 });
    fireEvent.pointerOut(svg, { relatedTarget: document.body, pointerType: 'mouse' });
    expect(readout()).toBe('');
  });

  it('shows a city on a tap, and clears it on the land', () => {
    const cities = [place('112931', 1873, { country: 'IR', names: { en: 'Tehran', fa: 'تهران', tr: 'Tahran' }, at: { lat: 35.69, lng: 51.42 } })];
    const { container } = show('city', cities, (p) => p.names?.en ?? p.code);
    const map = screen.getByRole('img');
    const land = container.querySelector<SVGPathElement>('path[data-land]')!;
    expect(land.style.fill).toBe(MAP_NO_DATA);
    expect(land.style.stroke).toBe(MAP_NO_DATA_STROKE);
    fireEvent.pointerDown(container.querySelector('circle[data-city="112931"]')!, { clientX: 300, clientY: 80, pointerType: 'touch' });
    expect(map.nextElementSibling?.textContent).toBe('Tehran, Total 1,873');
    expect(container.querySelector('circle[data-active]')).not.toBeNull();
    fireEvent.pointerMove(land);
    expect(map.nextElementSibling?.textContent).toBe('');
    expect(container.querySelector('[data-active]')).toBeNull();
  });

  it('puts a dot per city at its centre over the land, its area in proportion to its total', () => {
    const cities = [
      place('112931', 1873, { country: 'IR', names: { en: 'Tehran', fa: 'تهران', tr: 'Tahran' }, at: { lat: 35.69, lng: 51.42 } }),
      place('124665', 544, { country: 'IR', names: { en: 'Mashhad', fa: 'مشهد', tr: 'Meşhed' }, at: { lat: 36.3, lng: 59.61 } }),
      place('745044', 0, { country: 'TR', women: null, names: { en: 'Istanbul', fa: 'استانبول', tr: 'İstanbul' }, at: { lat: 41.01, lng: 28.95 } }),
      // A city the table does not know: no centre.
      place('999999999', 30, { country: 'ZZ' }),
    ];
    const name = (p: Place) => p.names?.en ?? `City ${p.code}`;
    const { container } = show('city', cities, name);
    expect(screen.getByRole('img', { name: 'Map of active profiles by city; the largest: Tehran 1,873 and Mashhad 544' })).toBeTruthy();
    expect(container.querySelector('path[data-land]')).not.toBeNull();
    const dots = [...container.querySelectorAll('circle[data-city]')];
    expect(dots.map((dot) => dot.getAttribute('data-city'))).toEqual(['112931', '124665']);
    const [tehran, mashhad] = dots.map((dot) => Number(dot.getAttribute('r')));
    // Area in proportion: radius by the square root.
    expect(mashhad! / tehran!).toBeCloseTo(Math.sqrt(544 / 1873), 5);
    // Mashhad is east of Tehran, and both in the northern half.
    const [tx, ty] = ['cx', 'cy'].map((a) => Number(dots[0]!.getAttribute(a)));
    const [mx] = ['cx'].map((a) => Number(dots[1]!.getAttribute(a)));
    expect(mx!).toBeGreaterThan(tx!);
    expect(ty!).toBeLessThan(Number(container.querySelector('svg')!.getAttribute('height')) / 2);
    expect(container.querySelector('[data-table-only]')?.textContent).toBe('1 place is only in the table: City 999999999');
    expect(screen.getByText('A dot per city, its area in proportion to its active profiles')).toBeTruthy();
  });

  it('draws nothing and says so when no place has a published total; Other is never placed', () => {
    const { container } = show('country', [place('FR', 0, { women: null })]);
    expect(screen.getByRole('img', { name: 'Map of active profiles: no place to draw' })).toBeTruthy();
    expect(container.querySelector('path[data-code]')).toBeNull();
    expect(container.querySelector('[data-table-only]')).toBeNull();
  });

  it('is of Iran’s provinces where the app is for Iran alone: a dot a city, told with its province', () => {
    const cities = [
      place('112931', 1873, { country: 'IR', names: { en: 'Tehran', fa: 'تهران', tr: 'Tahran' }, province: 8, at: { lat: 35.69, lng: 51.42 } }),
      place('1159301', 90, { country: 'IR', names: { en: 'Zahedan', fa: 'زاهدان', tr: 'Zahidan' }, province: 16, at: { lat: 29.5, lng: 60.86 } }),
      // A city the table does not know: no centre.
      place('999999999', 30, { country: 'ZZ' }),
      // Every cell withheld: nothing to draw.
      place('115019', 0, { country: 'IR', women: null, names: { en: 'Shiraz', fa: 'شیراز', tr: 'Şiraz' }, province: 17, at: { lat: 29.61, lng: 52.53 } }),
    ];
    function Iran() {
      return <IranMap i18n={useI18n()} places={cities} name={(p) => p.names?.en ?? `City ${p.code}`} />;
    }
    const { container } = render(
      <I18nProvider>
        <Iran />
      </I18nProvider>,
    );
    const map = screen.getByRole('img', { name: 'Map of active profiles by city; the largest: Tehran 1,873 and Zahedan 90' });
    expect(map.getAttribute('dir')).toBe('ltr');
    expect(container.querySelectorAll('path[data-province]')).toHaveLength(31);
    const dots = [...container.querySelectorAll('circle[data-city]')];
    expect(dots.map((dot) => dot.getAttribute('data-city'))).toEqual(['112931', '1159301']);
    const [tehran, zahedan] = dots.map((dot) => ({ x: Number(dot.getAttribute('cx')), y: Number(dot.getAttribute('cy')) }));
    // The south-east is to the right of the capital and below it, inside the drawing.
    expect(zahedan!.x).toBeGreaterThan(tehran!.x);
    expect(zahedan!.y).toBeGreaterThan(tehran!.y);
    const svg = container.querySelector('svg')!;
    expect(zahedan!.x).toBeLessThan(Number(svg.getAttribute('width')));
    expect(zahedan!.y).toBeLessThan(Number(svg.getAttribute('height')));
    fireEvent.pointerDown(dots[1]!, { clientX: 300, clientY: 80, pointerType: 'touch' });
    expect(map.nextElementSibling?.textContent).toBe('Zahedan, Sistan and Baluchestan, Total 90');
    expect(container.querySelector('circle[data-active]')).not.toBeNull();
    fireEvent.pointerMove(container.querySelector('path[data-province="17"]')!);
    expect(map.nextElementSibling?.textContent).toBe('');
    expect(container.querySelector('[data-table-only]')?.textContent).toBe('1 place is only in the table: City 999999999');
  });

  it('is not mirrored in Persian, and writes Persian digits', () => {
    window.localStorage.setItem('admin.locale', 'fa');
    const { container } = show('country', countries, (p) => regionName(p.code, 'fa'));
    const map = screen.getByRole('img');
    expect(map.getAttribute('dir')).toBe('ltr');
    expect(map.getAttribute('aria-label')).toContain('۴٬۱۹۳');
    expect(map.getAttribute('aria-label')!.startsWith(messages.fa['stats.places.map.byCountry'].split('{')[0]!)).toBe(true);
    expect(container.querySelector('[data-table-only]')?.textContent).toMatch(/^۱ /);
  });
});
