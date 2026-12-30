import { mapPoint, provinceMap, provinceOf, provinceOutlines } from '@app/shared';
import { useMemo } from 'react';
import { useWidth } from '@/components/charts/useWidth';
import { formatNumber, listOf } from '@/lib/format';
import { dotRadius, MAP_ACTIVE, MAP_DOT, MAP_LAND } from '@/lib/placesMap';
import { useMapPick } from '@/lib/useMapPick';
import { MapBox, type MapProps } from './MapBox';
import { DotNote, TableOnly } from './MapNotes';

const PROVINCES = Object.entries(provinceOutlines);

/**
 * The places card's map where the app is for Iran alone: its provinces, and
 * a dot a city at its centre, its area in proportion to its total. A place
 * with no published cell is not drawn and Other never is; one without a
 * centre is named under it.
 */
export function IranMap({ i18n, places, name }: MapProps) {
  const { t, locale } = i18n;
  const [ref, width] = useWidth<HTMLDivElement>(420);
  const scale = width / provinceMap.width;
  const drawn = useMemo(() => {
    const onMap = places.filter((place) => place.total > 0 && place.at !== undefined).sort((a, b) => b.total - a.total);
    const largest = onMap[0]?.total ?? 0;
    return onMap.flatMap((place) => {
      if (!place.at) return [];
      const point = mapPoint(place.at);
      return [{ place, x: point.x * scale, y: point.y * scale, radius: dotRadius(place.total, largest, Math.min(20, Math.max(9, width / 24)), 3) }];
    });
  }, [places, scale, width]);
  const picked = useMapPick(drawn);
  const largest = drawn.slice(0, 3).map(({ place }) => `${name(place)} ${formatNumber(place.total, locale)}`);
  return (
    <div className="grid min-w-0 content-start gap-3">
      <MapBox
        i18n={i18n}
        boxRef={ref}
        className="max-w-[460px]"
        size={{ width, height: Math.ceil(provinceMap.height * scale) }}
        label={drawn.length === 0 ? t('stats.places.map.empty') : t('stats.places.map.byCity', { places: listOf(largest, locale) })}
        picked={picked}
        name={name}
        under={(place) => {
          const province = place.province === undefined ? undefined : provinceOf(place.province)?.[locale];
          return province === undefined || province === name(place) ? null : province;
        }}
      >
        <g transform={`scale(${scale})`}>
          {PROVINCES.map(([id, outline]) => (
            <path key={id} d={outline} data-province={id} className="[vector-effect:non-scaling-stroke]" style={MAP_LAND} />
          ))}
        </g>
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
        {picked.current && <circle data-active="" cx={picked.current.x} cy={picked.current.y} r={picked.current.radius + 2} style={MAP_ACTIVE} />}
      </MapBox>
      {drawn.length > 0 && <DotNote i18n={i18n} />}
      <TableOnly i18n={i18n} places={places.filter((place) => place.total > 0 && place.at === undefined)} name={name} />
    </div>
  );
}
