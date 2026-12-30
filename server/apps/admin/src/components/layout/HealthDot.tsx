import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import { healthOf, type Health } from '@/lib/health';
import { can } from '@/lib/session';
import { useStatsLive } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const LIGHT: Readonly<Record<Health, string>> = {
  ok: 'bg-success-dot ring-success-dot/20',
  slow: 'bg-warning-dot ring-warning-dot/25',
  down: 'bg-destructive-dot ring-destructive-dot/25',
  unknown: 'bg-muted-foreground/60 ring-muted-foreground/15',
};

/**
 * One light for the whole server beside the account: green says nothing
 * (its words are read out, and written where there is room), anything else
 * says so in words and leads to the page that tells what.
 */
export function HealthDot() {
  const { t } = useI18n();
  const { me } = useSession();
  const asked = can(me, 'dashboard.read');
  const live = useStatsLive(asked);
  if (!asked || live.isPending) return null;
  const health = healthOf(live.data);
  const words = t(`frame.health.${health}`);
  const inside = (
    <>
      <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full ring-4', LIGHT[health])} />
      <span className={cn('text-[0.8125rem] font-medium', health === 'ok' ? 'sr-only min-[90rem]:not-sr-only' : 'max-lg:sr-only text-foreground')}>{words}</span>
    </>
  );
  const box = 'flex h-9 min-w-9 items-center justify-center gap-2.5 rounded-full px-2 text-secondary-foreground max-lg:h-10 max-lg:min-w-10';
  return can(me, 'system.read') ? (
    <Link to="/system/jobs" title={words} className={cn(box, 'transition-colors duration-160 ease-standard hover:bg-accent')}>
      {inside}
    </Link>
  ) : (
    <span title={words} className={box}>
      {inside}
    </span>
  );
}
