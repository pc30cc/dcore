import { ChevronRight, CircleCheckBig } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { placesOf } from '@/lib/sections';
import { can } from '@/lib/session';
import { useStatsLive } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { tasksOf, workPagesOf } from '@/pages/dashboard/today/tasks';

/**
 * A queue with nothing left in it: that it is done, what waits next (the
 * most urgent work this admin has, but for `kinds`: the kinds that were just
 * finished here) and the way there; with nothing else waiting, back to the
 * first page.
 */
export function QueueDone({ kinds, title }: { kinds: readonly string[]; title?: string | undefined }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const live = useStatsLive(can(me, 'dashboard.read'));
  const next = tasksOf(live.data, workPagesOf(placesOf(me)), t, locale).find((task) => !kinds.includes(task.key));
  const Icon = next?.icon;
  return (
    <section data-slot="queue-done" className="grid justify-items-center gap-2.5 rounded-2xl border bg-card px-5 py-12 text-center shadow-card sm:py-16">
      <span aria-hidden="true" className="grid size-14 animate-in place-items-center rounded-full bg-success-soft text-success duration-320 ease-enter zoom-in-75">
        <CircleCheckBig className="size-7" strokeWidth={1.75} />
      </span>
      <h2 className="text-base font-bold">{title ?? t('queue.done')}</h2>
      {next && Icon ? (
        <>
          <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('queue.done.next')}</p>
          <Link
            to={`/${next.path}`}
            className="mt-1 flex min-h-16 w-full max-w-sm items-center gap-3.5 rounded-xl border bg-card px-4 py-2.5 text-start transition-colors duration-160 ease-standard hover:bg-accent"
          >
            <span aria-hidden="true" className={next.urgent ? 'grid size-9 shrink-0 place-items-center rounded-[11px] bg-destructive-soft text-destructive' : 'grid size-9 shrink-0 place-items-center rounded-[11px] bg-secondary text-secondary-foreground'}>
              <Icon className="size-[18px]" strokeWidth={1.75} />
            </span>
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-[0.9375rem] leading-6 font-semibold">{next.name}</span>
              <span className="text-[0.8125rem] leading-[1.6] text-pretty text-muted-foreground">{next.hint}</span>
            </span>
            <span className={next.urgent ? 'text-xl leading-none font-bold text-destructive' : 'text-xl leading-none font-bold'}>
              {formatNumber(next.waits.count, locale)}
              {next.waits.more && '+'}
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" />
          </Link>
        </>
      ) : (
        <>
          <p className="max-w-72 text-[0.8125rem] leading-6 text-muted-foreground">{t('queue.done.hint')}</p>
          <Button asChild variant="outline" className="mt-1.5">
            <Link to="/">{t('queue.done.home')}</Link>
          </Button>
        </>
      )}
    </section>
  );
}
