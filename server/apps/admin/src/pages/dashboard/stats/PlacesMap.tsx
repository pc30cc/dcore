import type { AdminStatsPlaces } from '@app/shared';
import { geoEqualEarth, geoPath, type ExtendedFeature, type ExtendedFeatureCollection } from 'd3-geo';
import { useMemo } from 'react';
import { feature, merge } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { useWidth } from '@/components/charts/useWidth';
import { ISO_NUMERIC_TO_ALPHA2 } from '@/lib/countryNumeric';
import { formatNumber, listOf } from '@/lib/format';
import { classBreaks, classColor, classOf, classRanges, dotRadius, MAP_ACTIVE, MAP_DOT, MAP_LAND, MAP_NO_DATA, MAP_NO_DATA_STROKE } from '@/lib/placesMap';
import type { PlaceKind } from '@/lib/stats';
import { useMapPick, type DrawnPlace } from '@/lib/useMapPick';
import { MapBox, type MapProps } from './MapBox';
import { DotNote, TableOnly } from './MapNotes';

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

/** A shaded country: a hairline of the card between neighbours, so each class's shape stays apart. */
const SEPARATOR = { stroke: 'var(--card)', strokeWidth: 0.6, strokeLinejoin: 'round' } as const;

/** A place at a city's centre, or at its shape's centroid. */
interface Drawn extends DrawnPlace {
  /** A country's shape; null for a city. */
  shape: ExtendedFeature | null;
  radius: number;
}

/**
 * The places card's map of the world, above its table (where the app is for
 * Iran alone, `IranMap` is drawn instead): countries shaded in up to five
 * classes of their total (one hue, a legend with each class's bounds), or a
 * dot a city at its centre, its area in proportion to its total, over the
 * land. A place with no published cell is not drawn and Other never is; a
 * place the map has no shape or centre for is named under it.
 */
export function PlacesMap({ i18n, kind, places, name }: MapProps & { kind: PlaceKind }) {
  const { t, locale } = i18n;
  const [ref, width] = useWidth<HTMLDivElement>(640);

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
  const picked = useMapPick(drawn);
  const { current } = picked;
  const ranges = classRanges(totals, breaks);
  return (
    <div className="grid min-w-0 gap-3">
      <MapBox i18n={i18n} boxRef={ref} className="max-w-[880px]" size={{ width, height }} label={label} picked={picked} name={name}>
        {kind === 'country' ? (
          <>
            {/* The countries without a figure first, so a shaded neighbour's edge is drawn over theirs. */}
            {shapes.map((country, i) =>
              country.code !== null && byCode.has(country.code) ? null : <path key={i} d={country.d} data-unlisted="" style={MAP_LAND} />,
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
                  onPointerMove={picked.pointAt(index)}
                  onPointerDown={picked.pointAt(index)}
                />
              );
            })}
          </>
        ) : (
          <>
            <path d={land} data-land="" style={MAP_LAND} />
            {/* Largest first, so a small city's dot stays on top of a large neighbour's. */}
            {drawn.map((entry, index) => (
              <circle
                key={entry.place.code}
                data-city={entry.place.code}
                cx={entry.x}
                cy={entry.y}
                r={entry.radius}
                style={MAP_DOT}
                onPointerMove={picked.pointAt(index)}
                onPointerDown={picked.pointAt(index)}
              />
            ))}
          </>
        )}
        {current &&
          (current.shape ? (
            <path data-active="" d={path(current.shape) ?? ''} style={MAP_ACTIVE} />
          ) : (
            <circle data-active="" cx={current.x} cy={current.y} r={current.radius + 2} style={MAP_ACTIVE} />
          ))}
      </MapBox>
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
      {kind === 'city' && drawn.length > 0 && <DotNote i18n={i18n} />}
      <TableOnly i18n={i18n} places={tableOnly} name={name} />
    </div>
  );
}
