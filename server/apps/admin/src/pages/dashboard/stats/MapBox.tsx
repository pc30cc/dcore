import type { AdminStatsPlaces } from '@app/shared';
import { useId, type ReactNode, type Ref } from 'react';
import type { I18nValue } from '@/i18n/I18nProvider';
import { factsOf, formatNumber } from '@/lib/format';
import type { DrawnPlace, MapPick } from '@/lib/useMapPick';
import { cn } from '@/lib/utils';

/**
 * The card's language, passed down to its maps rather than read by them: a
 * chunk of its own that read the context would split the panel's first-load
 * code.
 */
export type MapWords = Pick<I18nValue, 't' | 'locale' | 'dir'>;

/** What a map of the places card is given. */
export interface MapProps {
  i18n: MapWords;
  places: readonly AdminStatsPlaces['places'][number][];
  /** A place's name as the table writes it. */
  name: (place: AdminStatsPlaces['places'][number]) => string;
}

/**
 * Around the drawing of a map: one picture with a name, left to right in
 * every language, whose places are read with the pointer, a tap or the arrow
 * keys; the picked one's name and total stand beside it and are spoken.
 */
export function MapBox<D extends DrawnPlace>({
  i18n,
  boxRef,
  className,
  size,
  label,
  picked,
  name,
  under,
  children,
}: {
  i18n: MapWords;
  boxRef: Ref<HTMLDivElement>;
  className?: string;
  size: { width: number; height: number };
  label: string;
  picked: MapPick<D>;
  name: MapProps['name'];
  /** A second line under the picked place's name. */
  under?: ((place: D['place']) => string | null) | undefined;
  children: ReactNode;
}) {
  const { t, locale, dir } = i18n;
  const tipId = useId();
  const { current, at } = picked;
  const below = current ? (under?.(current.place) ?? null) : null;
  const total = current ? formatNumber(current.place.total, locale) : '';
  return (
    <>
      <div
        ref={boxRef}
        dir="ltr"
        className={cn('relative mx-auto w-full min-w-0 rounded-md', className)}
        role="img"
        aria-label={label}
        tabIndex={0}
        onKeyDown={picked.onKeyDown}
        onBlur={picked.clear}
        aria-describedby={current ? tipId : undefined}
      >
        <svg width={size.width} height={size.height} className="block" aria-hidden="true" {...picked.elsewhere}>
          {children}
        </svg>
        {current && at && (
          <div
            id={tipId}
            dir={dir}
            className="pointer-events-none absolute z-10 min-w-32 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-float"
            style={{ left: Math.min(size.width - 70, Math.max(70, at.x)), top: Math.min(size.height, at.y + 14) }}
          >
            <div className="mb-1 font-semibold">{name(current.place)}</div>
            {below && <div className="mb-1 text-muted-foreground">{below}</div>}
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{t('stats.places.total')}</span>
              <span className="font-bold tabular-nums">{total}</span>
            </div>
          </div>
        )}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {current ? factsOf([name(current.place), below, `${t('stats.places.total')} ${total}`].filter((fact) => fact !== null), locale) : ''}
      </div>
    </>
  );
}
