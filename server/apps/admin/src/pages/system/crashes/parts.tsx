import type { AdminCrashFault, CrashKind } from '@app/shared';
import { CalendarDays, CircleX, Cpu, Hourglass, MemoryStick, type LucideIcon } from 'lucide-react';
import { Fragment } from 'react';
import { StatsCard } from '@/components/charts/StatsCard';
import { TimeChart } from '@/components/charts/TimeChart';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { crashKindText, crashName, crashPlace, crashStateText, crashStateTone } from '@/lib/crashes';
import { formatNumber } from '@/lib/format';
import { cardState, formatCount, formatStatsDay } from '@/lib/stats';
import { cn } from '@/lib/utils';

const KIND_ICON: Readonly<Record<CrashKind, LucideIcon>> = { crash: CircleX, anr: Hourglass, native: Cpu, memory: MemoryStick };

/**
 * What happened: it ended with an error, stopped answering, failed in native
 * code, or was ended for want of memory. A fault without an error's class is
 * named by this already, and gets none.
 */
export function KindBadge({ fault }: { fault: Pick<AdminCrashFault, 'kind' | 'error'> }) {
  const { t } = useI18n();
  if (fault.error === null) return null;
  const Icon = KIND_ICON[fault.kind];
  return (
    <Badge variant="secondary">
      <Icon aria-hidden="true" />
      {t(crashKindText[fault.kind])}
    </Badge>
  );
}

/** Where a fault stands: open grey, solved green with its build, back again amber. */
export function StateBadge({ fault }: { fault: Pick<AdminCrashFault, 'state' | 'solvedBuild'> }) {
  const { t } = useI18n();
  return (
    <Badge variant={crashStateTone[fault.state]} dot>
      {fault.state === 'solved' && fault.solvedBuild !== null ? t('crashes.solvedIn', { build: fault.solvedBuild }) : t(crashStateText[fault.state])}
    </Badge>
  );
}

/** A name out of the code, which may wrap between its words and after its dots, never inside a word: many are wider than a phone. */
export function CodeName({ text }: { text: string }) {
  return text.split(/(?<=[a-z\d])(?=[A-Z])|(?<=\.)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** A fault's name: its error's class as code, read left to right, or what happened in words. */
export function FaultName({ fault, className }: { fault: Pick<AdminCrashFault, 'kind' | 'error'>; className?: string }) {
  const { t } = useI18n();
  const name = crashName(fault, t);
  if (!name.code) return <span className={className}>{name.text}</span>;
  return (
    <span dir="ltr" title={fault.error ?? undefined} className={cn('font-mono', className)}>
      {name.text}
    </span>
  );
}

/** Where a fault is: its frame as code, or its screen in words; nothing when the reports name neither. */
export function FaultPlace({ fault, className }: { fault: Pick<AdminCrashFault, 'place'>; className?: string }) {
  const { t } = useI18n();
  const place = crashPlace(fault, t);
  if (place === null) return null;
  return place.code ? (
    <span dir="ltr" title={place.text} className={cn('font-mono text-xs', className)}>
      <CodeName text={place.text} />
    </span>
  ) : (
    <span className={cn('text-xs', className)}>{place.text}</span>
  );
}

/** The reports of the last days as columns, with their table and its CSV. */
export function DaysCard({ title, days, file, height = 180 }: { title: string; days: readonly { day: string; reports: number }[]; file: string; height?: number }) {
  const { t, locale } = useI18n();
  const total = days.reduce((sum, day) => sum + day.reports, 0);
  const from = days[0]?.day ?? '';
  const to = days.at(-1)?.day ?? '';
  return (
    <StatsCard
      icon={CalendarDays}
      title={title}
      meta={t('crashes.reports', { count: formatNumber(total, locale) })}
      state={cardState()}
      empty={total === 0}
      table={{
        columns: [
          { label: t('crashes.col.day'), kind: 'day' },
          { label: t('crashes.col.reports'), kind: 'count' },
        ],
        rows: days.map((day) => [day.day, day.reports]),
      }}
      file={file}
    >
      <TimeChart
        days={days.map((day) => day.day)}
        series={[{ key: 'reports', label: t('crashes.col.reports'), slot: 1, values: days.map((day) => day.reports) }]}
        label={t('stats.chart.label', { title, from: formatStatsDay(from, locale), to: formatStatsDay(to, locale) })}
        bars
        whole
        formatValue={(value) => formatNumber(value, locale)}
        formatTick={(value) => formatCount(value, locale)}
        height={height}
      />
    </StatsCard>
  );
}
