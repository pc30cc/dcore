import { useRef } from 'react';
import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import type { Place, Section } from '@/lib/sections';
import { useSelectedInView } from '@/lib/useSelectedInView';
import type { Waiting } from '@/lib/waiting';
import { cn } from '@/lib/utils';
import { WaitingPill } from './WaitingPill';

/**
 * The pages of the open place on a screen without the menu beside it: a
 * line of names under the top bar, the open one underlined, scrolled by a
 * finger when they are many. It goes away with the page.
 */
export function PlaceTabs({ place, section, waiting }: { place: Place; section: Section; waiting: ReadonlyMap<string, Waiting> }) {
  const { t, locale } = useI18n();
  const strip = useRef<HTMLDivElement>(null);
  useSelectedInView(strip, section.path, locale);
  return (
    <nav aria-label={t(place.label)} data-slot="place-tabs" className="border-b lg:hidden">
      <div ref={strip} className="flex gap-1 overflow-x-auto px-2.5 [scrollbar-width:none] sm:px-4.5">
        {place.sections.map((it) => {
          const here = it === section;
          const waits = waiting.get(it.path);
          return (
            <Link
              key={it.path}
              to={`/${it.path}`}
              aria-current={here ? 'page' : undefined}
              className={cn(
                'relative flex h-12 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-160 ease-standard hover:text-foreground',
                here && 'font-semibold text-foreground after:absolute after:inset-x-2.5 after:bottom-0 after:h-[3px] after:rounded-t-full after:bg-primary',
              )}
            >
              {t(it.short ?? it.label)}
              {waits && <WaitingPill waiting={waits} className="h-5 min-w-5 text-[0.6875rem]" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
