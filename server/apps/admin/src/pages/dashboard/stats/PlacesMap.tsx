import type { AdminStatsPlaces } from '@app/shared';
import { geoEqualEarth, geoPath, type ExtendedFeature, type ExtendedFeatureCollection } from 'd3-geo';
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { feature, merge } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { useWidth } from '@/components/charts/useWidth';
import type { I18nValue } from '@/i18n/I18nProvider';
import { ISO_NUMERIC_TO_ALPHA2 } from '@/lib/countryNumeric';
import { factsOf, formatNumber, listOf } from '@/lib/format';
import { classBreaks, classColor, classOf, classRanges, dotRadius, MAP_NO_DATA, MAP_NO_DATA_STROKE } from '@/lib/placesMap';
import type { PlaceKind } from '@/lib/stats';

type Place = AdminStatsPlaces['places'][number];

// ─── The shapes (Natural Earth 1:110m, read once with this chunk) ─────────

type Topology = Parameters<typeof merge>[0];
/** A country's geometry: every one in the file is a polygon or a multipolygon (its id the ISO numeric code, when it has one). */
type CountryGeometry = Extract<Parameters<typeof merge>[1], readonly unknown[]>[number];
const topology = world as unknown as Topology & { objects: { countries: { type: 'GeometryCollection'; geometries: CountryGeometry[] } } };
/** Antarctica: left out of the map (no place is there; it would take a third of its height). */
const ANTARCTICA = '010';
const geometries = topology.objects.countries.geometries.filter((geometry) => String(geometry.id) !== ANTARCTICA);
const COUNTRIES: readonly { code: string | null; shape: ExtendedFeature }[] = geometries.flatMap((geometry) => {
  const shape = feature(topology, geometry);
  // A polygon or a multipolygon reads as one feature; only a collection, which no country is, would read as several.
  if (shape.type !== 'Feature') return [];
  return [{ code: geometry.id === undefined ? null : (ISO_NUMERIC_TO_ALPHA2[String(geometry.id)] ?? null), shape }];
});
const WORLD: ExtendedFeatureCollection = { type: 'FeatureCollection', features: COUNTRIES.map((country) => country.shape) };
/** The land without Antarctica, for the cities' dots. */
const LAND = merge(topology, geometries);
/** The country codes the map has a shape for. */
const SHAPED = new Set(COUNTRIES.flatMap((country) => (country.code ? [country.code] : [])));

/** Land and countries without a figure: their fill and an outline that reads against the card. */
const NO_DATA = { fill: MAP_NO_DATA, stroke: MAP_NO_DATA_STROKE, strokeWidth: 0.75, strokeLinejoin: 'round' } as const;
/** A shaded country: a hairline of the card between neighbours, so each class's shape stays apart. */
const SEPARATOR = { stroke: 'var(--card)', strokeWidth: 0.6, strokeLinejoin: 'round' } as const;
/** The picked place's ring; the pointer goes through it to the shape under it. */
const ACTIVE = { fill: 'none', stroke: 'var(--foreground)', strokeWidth: 1.5, strokeLinejoin: 'round', pointerEvents: 'none' } as const;
const DOT = { fill: 'var(--chart-1)', fillOpacity: 0.85, stroke: 'var(--card)', strokeWidth: 1.25 } as const;

interface Drawn {
  place: Place;
  /** A country's shape; null for a city. */
  shape: ExtendedFeature | null;
  /** A city's centre, or the shape's centroid (where the keyboard's readout points). */
  x: number;
  y: number;
  radius: number;
}

/**
 * The places card's map, above its table: countries shaded in up to five
 * classes of their total (one hue, a legend with each class's bounds), or a
 * dot a city at its centre, its area in proportion to its total, over the
 * land. A place with no published cell is not drawn and Other never is; a
 * place the map has no shape or centre for is named under it. Left to right
 * in every language. A pointer over a place, a tap on it or the arrow keys
 * (largest first) pick it: its name and total are shown and spoken; moving
 * onto the land, the sea or a country without a figure clears that.
 */
export interface PlacesMapProps {
  /**
   * The card's language (passed down rather than read here: a chunk of its
   * own that read the context would split the panel's first-load code).
   */
  i18n: Pick<I18nValue, 't' | 'locale' | 'dir'>;
  kind: PlaceKind;
  places: readonly Place[];
  /** A place's name as the table writes it. */
  name: (place: Place) => string;
}

export function PlacesMap({ i18n, kind, places, name }: PlacesMapProps) {
  const { t, locale, dir } = i18n;
  const [ref, width] = useWidth<HTMLDivElement>(640);
  const [active, setActive] = useState<{ index: number; x: number; y: number } | null>(null);
  const tipId = useId();

  const { projection, path, height } = useMemo(() => {
    const projection = geoEqualEarth().fitWidth(width, WORLD);
    const path = geoPath(projection).digits(1);
    return { projection, path, height: Math.ceil(path.bounds(WORLD)[1][1]) };
  }, [width]);
  const shapes = useMemo(() => COUNTRIES.map((country) => ({ ...country, d: path(country.shape) ?? '' })), [path]);
  const land = useMemo(() => path(LAND) ?? '', [path]);

  const listed = places.filter((place) => place.total > 0);
  const onMap = listed.filter((place) => (kind === 'country' ? SHAPED.has(place.code) : place.at !== undefined)).sort((a, b) => b.total - a.total);
  const tableOnly = listed.filter((place) => !onMap.includes(place));
  const totals = onMap.map((place) => place.total);
  const breaks = kind === 'country' ? classBreaks(totals) : [];
  const largest = Math.max(0, ...totals);
  const maxRadius = Math.min(16, Math.max(7, width / 45));

  const drawn: Drawn[] = onMap.flatMap((place): Drawn[] => {
    if (kind === 'country') {
      const shape = shapes.find((country) => country.code === place.code)?.shape ?? null;
      if (!shape) return [];
      const [x, y] = path.centroid(shape);
      return [{ place, shape, x, y, radius: 0 }];
    }
    const point = place.at ? projection([place.at.lng, place.at.lat]) : null;
    if (!point) return [];
    return [{ place, shape: null, x: point[0], y: point[1], radius: dotRadius(place.total, largest, maxRadius) }];
  });
  const byCode = new Map(drawn.map((entry, index) => [entry.place.code, index]));

  const total = (place: Place) => formatNumber(place.total, locale);
  const largestThree = drawn.slice(0, 3).map((entry) => `${name(entry.place)} ${total(entry.place)}`);
  const label =
    drawn.length === 0
      ? t('stats.places.map.empty')
      : t(kind === 'country' ? 'stats.places.map.byCountry' : 'stats.places.map.byCity', { places: listOf(largestThree, locale) });
  const current = active === null ? null : (drawn[active.index] ?? null);
  const spoken = current ? factsOf([name(current.place), `${t('stats.places.total')} ${total(current.place)}`], locale) : '';

  function pick(index: number, event?: PointerEvent<SVGElement>) {
    const entry = drawn[index];
    if (!entry) return;
    const box = event?.currentTarget.ownerSVGElement?.getBoundingClientRect();
    setActive(box && event ? { index, x: event.clientX - box.left, y: event.clientY - box.top } : { index, x: entry.x, y: entry.y });
  }

  /** A shape's or a dot's pointer (a mouse over it, a finger on it): that place, and the map under it does not clear it. */
  const pointAt = (index: number) => (event: PointerEvent<SVGElement>) => {
    event.stopPropagation();
    pick(index, event);
  };
  /** Anything else under the pointer (the sea, the land, a country without a figure): nothing picked. */
  const pointElsewhere = () => setActive(null);
  /** A finger lifted also leaves the map; its pick stays until the next tap elsewhere. */
  const pointerLeft = (event: PointerEvent<SVGElement>) => {
    if (event.pointerType !== 'touch') setActive(null);
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const n = drawn.length;
    if (n === 0) return;
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (event.key === 'Home') pick(0);
    else if (event.key === 'End') pick(n - 1);
    else if (step !== 0) pick(Math.min(n - 1, Math.max(0, (active?.index ?? (step > 0 ? -1 : n)) + step)));
    else if (event.key === 'Escape') setActive(null);
    else return;
    event.preventDefault();
  }

  const ranges = classRanges(totals, breaks);
  return (
    <div className="grid min-w-0 gap-3">
      <div
        ref={ref}
        dir="ltr"
        className="relative mx-auto w-full max-w-[880px] min-w-0 rounded-md"
        role="img"
        aria-label={label}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        aria-describedby={current ? tipId : undefined}
      >
        <svg
          width={width}
          height={height}
          className="block"
          aria-hidden="true"
          onPointerMove={pointElsewhere}
          onPointerDown={pointElsewhere}
          onPointerLeave={pointerLeft}
        >
          {kind === 'country' ? (
            <>
              {/* The countries without a figure first, so a shaded neighbour's edge is drawn over theirs. */}
              {shapes.map((country, i) =>
                country.code !== null && byCode.has(country.code) ? null : <path key={i} d={country.d} data-unlisted="" style={NO_DATA} />,
              )}
              {shapes.map((country, i) => {
                const index = country.code === null ? undefined : byCode.get(country.code);
                if (index === undefined) return null;
                const shade = classOf(drawn[index]!.place.total, breaks);
                return (
                  <path
                    key={i}
                    d={country.d}
                    data-code={country.code}
                    data-class={shade}
                    style={{ ...SEPARATOR, fill: classColor(shade, breaks.length) }}
                    onPointerMove={pointAt(index)}
                    onPointerDown={pointAt(index)}
                  />
                );
              })}
            </>
          ) : (
            <>
              <path d={land} data-land="" style={NO_DATA} />
              {/* Largest first, so a small city's dot stays on top of a large neighbour's. */}
              {drawn.map((entry, index) => (
                <circle
                  key={entry.place.code}
                  data-city={entry.place.code}
                  cx={entry.x}
                  cy={entry.y}
                  r={entry.radius}
                  style={DOT}
                  onPointerMove={pointAt(index)}
                  onPointerDown={pointAt(index)}
                />
              ))}
            </>
          )}
          {current &&
            (current.shape ? (
              <path data-active="" d={path(current.shape) ?? ''} style={ACTIVE} />
            ) : (
              <circle data-active="" cx={current.x} cy={current.y} r={current.radius + 2} style={ACTIVE} />
            ))}
        </svg>
        {current && active && (
          <div
            id={tipId}
            dir={dir}
            className="pointer-events-none absolute z-10 min-w-32 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-float"
            style={{ left: Math.min(width - 70, Math.max(70, active.x)), top: Math.min(height, active.y + 14) }}
          >
            <div className="mb-1 font-semibold">{name(current.place)}</div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{t('stats.places.total')}</span>
              <span className="font-bold tabular-nums">{total(current.place)}</span>
            </div>
          </div>
        )}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {spoken}
      </div>
      {kind === 'country' && ranges.length > 0 && (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.8125rem] text-secondary-foreground" aria-label={t('stats.places.map.legend')}>
          {ranges.map((range, i) => (
            <li key={i} data-class={i} className="flex items-center gap-1.5 tabular-nums">
              <span className="size-3 shrink-0 rounded-[3px] ring-1 ring-border ring-inset" style={{ background: classColor(i, ranges.length) }} aria-hidden="true" />
              {range.from === range.to ? formatNumber(range.to, locale) : `${formatNumber(range.from, locale)}–${formatNumber(range.to, locale)}`}
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span className="size-3 shrink-0 rounded-[3px]" style={{ background: MAP_NO_DATA, boxShadow: `inset 0 0 0 1px ${MAP_NO_DATA_STROKE}` }} aria-hidden="true" />
            {t('stats.places.map.noData')}
          </li>
        </ul>
      )}
      {kind === 'city' && drawn.length > 0 && (
        <p className="flex items-center gap-2 text-[0.8125rem] text-secondary-foreground">
          <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true" className="shrink-0">
            <circle cx={7} cy={7} r={6} style={DOT} />
          </svg>
          {t('stats.places.map.dots')}
        </p>
      )}
      {tableOnly.length > 0 && (
        <p data-table-only="" className="text-xs text-muted-foreground">
          {t('stats.places.map.tableOnly', { count: tableOnly.length, names: listOf(tableOnly.map(name), locale) })}
        </p>
      )}
    </div>
  );
}
