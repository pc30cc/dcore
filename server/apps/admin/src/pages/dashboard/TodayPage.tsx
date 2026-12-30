import type { ControlId, Locale } from '@app/shared';
import { ChevronRight, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ReviewDialog } from '@/components/control/ReviewDialog';
import { SaveCapsule } from '@/components/control/SaveCapsule';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { dropDraft, useControlDraft, useControls } from '@/lib/controls';
import { formatNumber } from '@/lib/format';
import { placesOf } from '@/lib/sections';
import { can } from '@/lib/session';
import { useStatsLive } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { AtHandCard } from './today/AtHandCard';
import { DayCards } from './today/DayCards';
import { HealthLine } from './today/HealthLine';
import { LastChangesCard } from './today/LastChangesCard';
import { OnlineHero } from './today/OnlineHero';
import { tasksOf, workPagesOf, type Task } from './today/tasks';
import { UnreadRows } from './today/UnreadRows';
import { WaitingCard } from './today/WaitingCard';

/** The admin's own day («چهارشنبه، ۹ دی»). */
function dayName(locale: Locale): string {
  const now = new Date();
  // ICU's Persian pattern puts the weekday last: it leads here, as Persian says a day.
  if (locale === 'fa') return `${new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now)}، ${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(now)}`;
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
}

/**
 * `/`: the day at a glance, for the owner's first look in the morning on a
 * phone or at a desk: what waits for somebody, who is here now, how
 * yesterday went, the switches one reaches for, what was changed last with
 * a way back, and whether everything works. All that is measured about
 * today is on `/stats/now`.
 */
export function TodayPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const live = useStatsLive();
  const data = live.data;
  const seesControls = can(me, 'config.read');
  const seesMoney = can(me, 'dashboard.revenue');
  const seesPurchases = can(me, 'billing.read');
  const controls = useControls(seesControls);
  const items = useMemo(() => controls.data?.items ?? [], [controls.data]);
  const draft = useControlDraft();
  const [reviewing, setReviewing] = useState(false);
  const work = useMemo(() => workPagesOf(placesOf(me)), [me]);
  const tasks = tasksOf(data, work, t, locale);
  const waiting = items.filter((item) => draft.has(item.id)).length;
  const mayMend = (id: ControlId) => {
    const write = items.find((item) => item.id === id)?.write ?? 'config.write';
    return can(me, write);
  };

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={dayName(locale)}
        description={data && work.size > 0 && <Lead tasks={tasks} counted={data.queues !== null} />}
        meta={
          data &&
          live.isError && (
            <span className="flex items-center gap-1.5 font-medium text-warning" role="status">
              <TriangleAlert className="size-3.5" aria-hidden="true" />
              {t('dashboard.stale')}
            </span>
          )
        }
      />
      {live.isPending ? (
        <TodaySkeleton />
      ) : !data ? (
        <LoadError error={live.error} onRetry={() => void live.refetch()} />
      ) : (
        <>
          {seesControls && data.unread && data.unread.length > 0 && <UnreadRows ids={data.unread} may={mayMend} />}
          <div className={cn('grid grid-cols-1 gap-4 sm:gap-5', work.size > 1 && 'xl:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]')}>
            {/* On a phone, and for who has one kind of work, that comes first; beside each other the picture opens the page. */}
            {work.size > 0 && <WaitingCard tasks={tasks} kinds={work.size} counted={data.queues !== null} className={cn(work.size > 1 && 'xl:order-2')} />}
            <OnlineHero data={data} />
          </div>
          <DayCards revenue={seesMoney} purchases={seesPurchases} />
          <div className={cn('grid grid-cols-1 items-start gap-4 sm:gap-5', seesControls && 'xl:grid-cols-2')}>
            {seesControls && (controls.isError && items.length === 0 ? <LoadError error={controls.error} onRetry={() => void controls.refetch()} /> : <AtHandCard items={items} draft={draft} />)}
            <div className="grid min-w-0 gap-4 sm:gap-5">
              {seesControls && <LastChangesCard />}
              {me?.totpRequired === false && <FactorOff />}
              <HealthLine data={data} />
            </div>
          </div>
        </>
      )}
      <SaveCapsule count={waiting} onDrop={() => dropDraft()} onReview={() => setReviewing(true)} />
      <ReviewDialog open={reviewing} onOpenChange={setReviewing} items={items} draft={draft} />
    </div>
  );
}

/** One sentence for the whole of it: how much waits, and whether some of it cannot. */
function Lead({ tasks, counted }: { tasks: readonly Task[]; counted: boolean }) {
  const { t, locale } = useI18n();
  if (!counted) return t('dashboard.waiting');
  const count = tasks.reduce((sum, { waits }) => sum + waits.count, 0);
  if (count === 0) return t('today.lead.none');
  // A long queue is counted only so far: «۱۰٬۰۸۲+».
  const n = `${formatNumber(count, locale)}${tasks.some(({ waits }) => waits.more) ? '+' : ''}`;
  const urgent = tasks.reduce((sum, task) => sum + (task.urgent ? task.waits.count : 0), 0);
  return urgent > 0 ? t('today.lead.urgent', { n, urgent: formatNumber(urgent, locale) }) : t('today.lead', { n });
}

/** While the server signs admins in without a second step: said here once, not on every page. */
function FactorOff() {
  const { t } = useI18n();
  return (
    <Link to="/me/security" className="flex items-center gap-3.5 rounded-2xl border border-warning/25 bg-warning-soft px-4 py-3.5 text-warning transition-[filter] duration-160 ease-standard hover:brightness-[0.98] sm:px-5">
      <ShieldAlert aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
      <span className="min-w-0 flex-1 text-sm leading-6 font-medium">{t('shell.totpOff')}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 rtl:-scale-x-100" />
    </Link>
  );
}

function TodaySkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-6" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]">
        <Skeleton aria-hidden="true" className="h-[17rem] rounded-3xl" />
        <Skeleton aria-hidden="true" className="h-[17rem] rounded-2xl" />
      </div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} aria-hidden="true" className="h-32 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
