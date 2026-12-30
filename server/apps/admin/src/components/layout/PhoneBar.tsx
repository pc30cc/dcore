import { Ellipsis } from 'lucide-react';
import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import type { Place, PlaceKey } from '@/lib/sections';
import { waitingOf, type Waiting } from '@/lib/waiting';
import { cn } from '@/lib/utils';
import { WaitingPill } from './WaitingPill';

/** The places a thumb reaches first, in the order they fill the bar; what an admin may not open gives its room to the next. */
const FIRST: readonly PlaceKey[] = ['today', 'review', 'people', 'control', 'support', 'money', 'news', 'stats', 'system'];
/** Beside «More». */
const ROOM = 4;

/** The places the bar holds for this admin; the others are behind «More». */
// eslint-disable-next-line react-refresh/only-export-components
export function barPlaces(places: readonly Place[]): Place[] {
  return FIRST.flatMap((key) => places.find((place) => place.key === key) ?? []).slice(0, ROOM);
}

/**
 * The menu of a phone: a bar of glass that floats at the foot of the
 * screen, as the app's own does, with the places used most and «More» for
 * the rest. A drop of the accent glides to the open one. It steps aside
 * while something is typed (index.css), and lifts what else stands at the
 * foot of the page (`--shell-foot`).
 */
export function PhoneBar({ places, here, waiting, more, onMore }: { places: readonly Place[]; here: Place | null; waiting: ReadonlyMap<string, Waiting>; more: boolean; onMore: () => void }) {
  const { t, dir } = useI18n();
  const shown = barPlaces(places);
  const found = here === null ? -1 : shown.findIndex((place) => place.key === here.key);
  // A place that is not in the bar is behind «More».
  const at = more || (found < 0 && here !== null) ? shown.length : found;
  const count = shown.length + 1;
  const others = places.filter((place) => !shown.includes(place));
  const waitsBehind = others.reduce<Waiting | null>((sum, place) => {
    const one = waitingOf(place, waiting);
    return one ? { count: (sum?.count ?? 0) + one.count, more: (sum?.more ?? false) || one.more, urgent: (sum?.urgent ?? false) || one.urgent } : sum;
  }, null);
  const item = 'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[27px] text-[0.6875rem] leading-4 font-semibold text-secondary-foreground transition-colors duration-160 ease-standard [&>svg]:size-[22px]';
  const badge = 'absolute -top-1 start-1/2 ms-1 h-[18px] min-w-[18px] px-1 text-[0.6875rem] ring-2 ring-card';

  return (
    <div data-slot="phone-bar" className="pointer-events-none fixed inset-x-3.5 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 flex justify-center lg:hidden">
      <nav aria-label={t('frame.main')} className="glass pointer-events-auto relative flex h-16 w-full max-w-md items-stretch rounded-[32px] p-[5px]">
        {at >= 0 && (
          <span
            aria-hidden="true"
            className="absolute inset-y-[5px] start-[5px] rounded-[27px] bg-primary/11 transition-transform duration-240 ease-standard"
            style={{ width: `calc((100% - 10px) / ${count})`, transform: `translateX(${dir === 'rtl' ? '-' : ''}${at * 100}%)` }}
          />
        )}
        {shown.map((place, index) => {
          const Icon = place.icon;
          const waits = waitingOf(place, waiting);
          return (
            <Link key={place.key} to={`/${place.sections[0]?.path ?? ''}`} aria-current={index === found ? 'true' : undefined} className={cn(item, index === at && 'text-primary')}>
              <Icon strokeWidth={index === at ? 2 : 1.75} aria-hidden="true" />
              <span className="max-w-full truncate px-1">{t(place.short ?? place.label)}</span>
              {waits && <WaitingPill waiting={waits} className={cn(badge, waits.urgent ? 'bg-destructive text-white dark:bg-destructive-dot dark:text-background' : 'bg-primary text-primary-foreground')} />}
            </Link>
          );
        })}
        <button type="button" onClick={onMore} aria-haspopup="dialog" aria-expanded={more} className={cn(item, at === shown.length && 'text-primary')}>
          <Ellipsis strokeWidth={at === shown.length ? 2.25 : 2} aria-hidden="true" />
          <span>{t('frame.more')}</span>
          {waitsBehind && <WaitingPill waiting={waitsBehind} className={cn(badge, waitsBehind.urgent ? 'bg-destructive text-white dark:bg-destructive-dot dark:text-background' : 'bg-primary text-primary-foreground')} />}
        </button>
      </nav>
    </div>
  );
}
