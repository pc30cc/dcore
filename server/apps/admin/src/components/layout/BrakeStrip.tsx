import { OctagonPause } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { openNow } from '@/components/control/brakes';
import { Countdown } from '@/components/control/Countdown';
import { namesOf } from '@/components/control/undo';
import { controlTitle } from '@/components/control/words';
import { useI18n } from '@/i18n/useI18n';
import { useClosedNow, type ClosedNow } from '@/lib/brakes';
import { momentText } from '@/lib/moments';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const BRAKES = '/control/brakes';
/** What stands beside the sentence, and under it on a phone, where one line would cut it. */
const SMALL = 'text-[0.8125rem] max-lg:text-xs max-lg:leading-4';

/**
 * While something is closed, a red line stands under the top bar of every
 * page (on a phone a capsule over the bar of places): what, until when, and
 * «باز کن» for who may. Several share one line, which leads to the page of
 * the brakes. It asks nothing of its own (`lib/brakes.ts`), and is gone the
 * moment the last one opens. It steps aside while something is typed on a
 * phone, and the frame makes room for it (index.css).
 */
export function BrakeStrip() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { closed, nowMs } = useClosedNow();
  const [busy, setBusy] = useState(false);
  const [first] = closed;
  if (!first) return null;
  const one = closed.length === 1;
  const reads = can(me, 'config.read');
  const opens = one && can(me, 'config.write');
  const leads = !opens && reads && pathname !== BRAKES;
  const said = one ? t('strip.closed', { name: controlTitle(t, first.id) }) : t('strip.closed.many', { n: closed.length });
  const hand = 'relative inline-flex min-h-8 shrink-0 items-center rounded-full bg-destructive px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap text-white transition-[background-color,scale] duration-160 ease-standard hover:bg-destructive/90 active:scale-[0.98] disabled:opacity-60 max-lg:min-h-10 max-lg:px-4 dark:bg-destructive-dot dark:text-background dark:hover:bg-destructive-dot/90';

  async function open(brake: ClosedNow) {
    setBusy(true);
    await openNow([brake.id], () => void navigate('/control/changes'));
    setBusy(false);
  }

  return (
    <section
      aria-label={t('strip.label')}
      data-slot="brake-strip"
      className={cn(
        'z-29 flex items-center gap-3 bg-destructive-soft text-destructive',
        'max-lg:fixed max-lg:inset-x-3.5 max-lg:bottom-[calc(76px+0.5rem+env(safe-area-inset-bottom))] max-lg:mx-auto max-lg:h-12 max-lg:max-w-md max-lg:animate-in max-lg:rounded-full max-lg:border max-lg:border-destructive/20 max-lg:ps-4 max-lg:shadow-float max-lg:duration-240 max-lg:ease-enter max-lg:fade-in-0 max-lg:slide-in-from-bottom-4',
        opens || leads ? 'max-lg:pe-1' : 'max-lg:pe-5',
        'lg:sticky lg:top-(--shell-bar) lg:h-11 lg:border-b lg:border-destructive/15 lg:px-10',
      )}
    >
      <OctagonPause className="size-[18px] shrink-0" strokeWidth={1.9} aria-hidden="true" />
      <p className="flex min-w-0 flex-1 gap-x-3 text-sm leading-6 max-lg:flex-col max-lg:leading-5 lg:items-baseline">
        {reads ? (
          // On a phone all of the line leads there, but for the button on it.
          <Link to={one || pathname === BRAKES ? `${BRAKES}#${first.id}` : BRAKES} className="min-w-0 truncate rounded-sm font-semibold underline-offset-4 hover:underline max-lg:after:absolute max-lg:after:inset-0">
            {said}
          </Link>
        ) : (
          <span className="min-w-0 truncate font-semibold">{said}</span>
        )}
        {one ? <Until brake={first} nowMs={nowMs} /> : <span className={cn('min-w-0 truncate', SMALL)}>{namesOf(closed.map(({ id }) => id))(t, locale)}</span>}
      </p>
      {opens && (
        <button type="button" disabled={busy} onClick={() => void open(first)} aria-label={t('brakes.open.for', { name: controlTitle(t, first.id) })} className={hand}>
          {t('brakes.open')}
        </button>
      )}
      {leads && (
        <Link to={one ? `${BRAKES}#${first.id}` : BRAKES} className={hand}>
          {t('strip.look')}
        </Link>
      )}
    </section>
  );
}

/** When it opens by itself, and the clock that runs down to it. */
function Until({ brake, nowMs }: { brake: ClosedNow; nowMs: number }) {
  const { t, locale } = useI18n();
  if (brake.untilMs === null || brake.leftMs === null) return <span className={cn('min-w-0 truncate', SMALL)}>{t('strip.until.open')}</span>;
  return (
    <span className="flex items-baseline gap-x-2 max-lg:text-xs max-lg:leading-4 lg:contents">
      <Countdown leftMs={brake.leftMs} className="shrink-0 font-bold lg:order-last" />
      <span className={cn('min-w-0 truncate', SMALL)}>{t('strip.until', { time: momentText(t, brake.untilMs, nowMs, locale) })}</span>
    </span>
  );
}
