import { backupOnlyHere, type AdminStatsLive } from '@app/shared';
import { Activity, ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { healthOf, PROVIDER_ALERT, type Health } from '@/lib/health';
import { can } from '@/lib/session';
import { ratio } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { useSystemBackups } from '@/lib/system';
import { cn } from '@/lib/utils';

const CHIP: Readonly<Record<Health, string>> = {
  ok: 'bg-success-soft text-success',
  slow: 'bg-warning-soft text-warning',
  down: 'bg-destructive-soft text-destructive',
  unknown: 'bg-secondary text-secondary-foreground',
};

/** What each part of the server is doing, in one line of names with a light each; the page behind it says the rest. */
export function HealthLine({ data }: { data: AdminStatsLive }) {
  const { t } = useI18n();
  const { me } = useSession();
  const backups = useSystemBackups(can(me, 'system.read'));
  const onlyHere = backups.data !== undefined && backupOnlyHere(backups.data);
  const live = healthOf(data);
  // All works, and one lost disk would still take every account.
  const health = live === 'ok' && onlyHere ? 'slow' : live;
  const parts = [
    { key: 'worker', name: t('today.health.worker'), state: data.worker.alive ? ('ok' as const) : ('bad' as const) },
    ...data.providers.map(({ name, ok, failed }) => {
      const rate = ratio(failed, ok + failed);
      return { key: name, name: t(`stats.provider.${name}` as MessageKey), state: rate === null ? ('idle' as const) : rate >= PROVIDER_ALERT ? ('bad' as const) : ('ok' as const) };
    }),
  ];
  const inside = (
    <>
      <span aria-hidden="true" className={cn('grid size-10 shrink-0 place-items-center rounded-xl', CHIP[health])}>
        <Activity className="size-5" strokeWidth={1.9} />
      </span>
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="text-[0.9375rem] leading-6 font-bold">{t(`frame.health.${health}`)}</span>
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          {parts.map(({ key, name, state }) => (
            <span key={key} className="inline-flex items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', state === 'ok' ? 'bg-success-dot' : state === 'bad' ? 'bg-destructive-dot' : 'bg-muted-foreground/45')} />
              {name}
              <span className="sr-only">{t(`today.health.${state}`)}</span>
            </span>
          ))}
        </span>
        {onlyHere && <span className="text-[0.8125rem] leading-5 font-semibold text-warning">{t('jobs.backups.onlyHere.short')}</span>}
      </span>
    </>
  );
  const box = 'flex items-center gap-3.5 rounded-2xl border bg-card px-4 py-3.5 shadow-card sm:px-5';
  return can(me, 'system.read') ? (
    <Link to="/system/jobs" className={cn(box, 'transition-colors duration-160 ease-standard hover:bg-accent')}>
      {inside}
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" />
    </Link>
  ) : (
    <div className={box}>{inside}</div>
  );
}
