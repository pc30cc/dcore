import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import { brand } from '@/lib/brand';
import type { Place, Section } from '@/lib/sections';
import { waitingOf, type Waiting } from '@/lib/waiting';
import { cn } from '@/lib/utils';
import { BrandMark } from './BrandMark';
import { Preferences } from './Preferences';
import { WaitingPill } from './WaitingPill';

/** Something else than the page itself is what is current (a place whose page is open). */
const WITHIN = 'true';

/**
 * The menu of a wide screen: the panel's places, one line each. The place
 * that is open shows its pages under it, on a thin line from its picture,
 * so where one is and what else is there are read in one look. What waits
 * for somebody stands beside the name. The language and the theme are at
 * the foot.
 */
export function Sidebar({ places, here, waiting }: { places: readonly Place[]; here: { place: Place; section: Section } | null; waiting: ReadonlyMap<string, Waiting> }) {
  const { t } = useI18n();
  return (
    // The column carries the surface the whole page down; the menu inside it stays in view.
    <div className="hidden w-[264px] shrink-0 border-e border-sidebar-border bg-sidebar lg:block">
      <aside className="sticky top-0 flex h-dvh flex-col">
        <div className="flex h-[60px] shrink-0 items-center gap-2.5 px-5">
          <BrandMark />
          <div className="grid min-w-0 leading-tight">
            <span className="truncate text-[0.90625rem] font-semibold">{brand.shortName}</span>
            <span className="truncate text-xs text-muted-foreground">{t('shell.admin')}</span>
          </div>
        </div>
        <nav aria-label={t('nav.label')} className="min-h-0 flex-1 overflow-y-auto px-3 pt-2 pb-4 [scrollbar-width:thin]">
          <ul className="grid gap-1">
            {places.map((place) => (
              <PlaceLine key={place.key} place={place} open={here?.place.key === place.key} section={here?.section ?? null} waiting={waiting} />
            ))}
          </ul>
        </nav>
        <div className="shrink-0 border-t border-sidebar-border px-4 py-3">
          <Preferences className="justify-between" />
        </div>
      </aside>
    </div>
  );
}

function PlaceLine({ place, open, section, waiting }: { place: Place; open: boolean; section: Section | null; waiting: ReadonlyMap<string, Waiting> }) {
  const { t } = useI18n();
  const Icon = place.icon;
  const alone = place.sections.length === 1;
  const total = waitingOf(place, waiting);
  return (
    <li>
      <Link
        to={`/${place.sections[0]?.path ?? ''}`}
        aria-current={open ? (alone ? 'page' : WITHIN) : undefined}
        className={cn(
          'flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium text-sidebar-foreground transition-colors duration-160 ease-standard hover:bg-accent hover:text-foreground [&>svg]:size-5 [&>svg]:shrink-0',
          open && 'font-semibold text-foreground [&>svg]:text-primary',
          open && alone && 'bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        )}
      >
        <Icon strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t(place.label)}</span>
        {total && (alone || !open) && <WaitingPill waiting={total} />}
      </Link>
      {open && !alone && (
        <div className="grid animate-[unfold_240ms_var(--ease-standard)]">
          <ul className="ms-[1.3125rem] grid min-h-0 gap-px overflow-hidden border-s ps-2.5">
            {place.sections.map((it) => {
              const here = it === section;
              const waits = waiting.get(it.path);
              return (
                <li key={it.path} className="first:pt-1 last:pb-1">
                  <Link
                    to={`/${it.path}`}
                    aria-current={here ? 'page' : undefined}
                    className={cn(
                      'flex min-h-[34px] items-center gap-2 rounded-md px-2.5 py-1 text-[0.8125rem] leading-5 font-medium text-sidebar-foreground transition-colors duration-160 ease-standard hover:bg-accent hover:text-foreground',
                      here && 'bg-sidebar-accent font-semibold text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                    )}
                  >
                    <span className="min-w-0 flex-1">{t(it.short ?? it.label)}</span>
                    {waits && <WaitingPill waiting={waits} className={cn(here && !waits.urgent && 'bg-transparent')} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </li>
  );
}
