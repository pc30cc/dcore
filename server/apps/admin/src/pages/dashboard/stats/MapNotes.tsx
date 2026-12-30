import type { AdminStatsPlaces } from '@app/shared';
import { listOf } from '@/lib/format';
import { MAP_DOT } from '@/lib/placesMap';
import type { MapWords } from './MapBox';

/** Under a map of cities: what a dot is. */
export function DotNote({ i18n: { t } }: { i18n: MapWords }) {
  return (
    <p className="flex items-center gap-2 text-[0.8125rem] text-secondary-foreground">
      <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true" className="shrink-0">
        <circle cx={7} cy={7} r={6} style={MAP_DOT} />
      </svg>
      {t('stats.places.map.dots')}
    </p>
  );
}

/** Under a map: the places it has no shape or centre for, by name. */
export function TableOnly({ i18n: { t, locale }, places, name }: { i18n: MapWords; places: readonly AdminStatsPlaces['places'][number][]; name: (place: AdminStatsPlaces['places'][number]) => string }) {
  if (places.length === 0) return null;
  return (
    <p data-table-only="" className="text-xs text-muted-foreground">
      {t('stats.places.map.tableOnly', { count: places.length, names: listOf(places.map(name), locale) })}
    </p>
  );
}
