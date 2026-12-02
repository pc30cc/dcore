import { PARTITION_XID_AGE_WARN, type AdminSystemPartitions } from '@app/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { ChevronDown, Table2 } from 'lucide-react';
import { CardBody } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Wash } from '@/components/ui/tile';
import { hasMessage } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber } from '@/lib/format';
import { formatBytes, formatPeriodLength, partitionTone } from '@/lib/system';
import { cn } from '@/lib/utils';
import { CardQuery, Fact, SystemCard, TONE_TEXT } from './parts';

type Parent = AdminSystemPartitions['parents'][number];

/**
 * The partitioned tables (messages, likes, the audit log): how many periods
 * are made ahead, how long partitions are kept and when the oldest goes,
 * the planner's row and size estimates, and the oldest transaction age; the
 * partitions themselves folded.
 */
export function PartitionsCard({ query }: { query: UseQueryResult<AdminSystemPartitions> }) {
  const { t } = useI18n();
  return (
    <SystemCard title={t('jobs.partitions.title')} icon={Table2}>
      <CardQuery query={query}>
        {(data) =>
          data.parents.length === 0 ? (
            <EmptyState compact icon={Table2} title={t('jobs.partitions.empty')} />
          ) : (
            <CardBody className="grid gap-4 lg:grid-cols-3">
              {data.parents.map((parent) => (
                <ParentBlock key={parent.parent} parent={parent} />
              ))}
            </CardBody>
          )
        }
      </CardQuery>
    </SystemCard>
  );
}

const DOT = { green: 'bg-success-dot', amber: 'bg-warning-dot', red: 'bg-destructive-dot' } as const;

function ParentBlock({ parent }: { parent: Parent }) {
  const { t, locale } = useI18n();
  const key = `jobs.parent.${parent.parent}`;
  const name = hasMessage(key) ? t(key) : parent.parent;
  const tone = partitionTone(parent);
  const aheadTone = !parent.current ? 'red' : parent.ahead < parent.premake ? 'amber' : 'green';
  const xidHigh = parent.maxXidAge >= PARTITION_XID_AGE_WARN;
  const kept =
    parent.retention === null
      ? t('jobs.partitions.forever')
      : parent.retention.months > 0
        ? formatPeriodLength(parent.retention.months, 'month', locale)
        : formatPeriodLength(parent.retention.days, 'day', locale);
  return (
    <section className="relative isolate grid min-w-0 grid-cols-1 content-start gap-4 overflow-hidden rounded-xl border bg-card p-4 shadow-card">
      {tone !== 'green' && <Wash tone={tone} />}
      <h3 className="flex items-center gap-2.5 text-sm font-semibold">
        <IconChip icon={Table2} tone={tone === 'green' ? 'neutral' : tone} size="sm" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span className={cn('size-2 shrink-0 rounded-full', DOT[tone])} aria-hidden="true" />
      </h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5">
        <Fact label={t('jobs.partitions.col.period')}>{t(`jobs.partitions.period.${parent.period}`)}</Fact>
        <Fact label={t('jobs.partitions.col.ahead')}>
          <span className={cn('tabular-nums', TONE_TEXT[aheadTone])}>{formatNumber(parent.ahead, locale)}</span>
          {aheadTone !== 'green' && (
            <span className={cn('block text-xs', TONE_TEXT[aheadTone])}>{t(parent.current ? 'jobs.partitions.aheadLow' : 'jobs.partitions.noCurrent', { premake: parent.premake })}</span>
          )}
        </Fact>
        <Fact label={t('jobs.partitions.col.kept')}>{kept}</Fact>
        <Fact label={t('jobs.partitions.col.nextDrop')}>{parent.nextDropAfter ? formatDate(parent.nextDropAfter, locale) : t('common.none')}</Fact>
        <Fact label={t('jobs.partitions.col.rows')}>
          <span className="tabular-nums">{formatNumber(parent.rowsEstimate, locale)}</span>
        </Fact>
        <Fact label={t('jobs.partitions.col.size')}>{formatBytes(parent.bytesEstimate, locale)}</Fact>
        <Fact label={t('jobs.partitions.col.xid')}>
          <span className={cn('tabular-nums', xidHigh && TONE_TEXT.amber)}>{formatNumber(parent.maxXidAge, locale)}</span>
          {xidHigh && <span className={cn('block text-xs', TONE_TEXT.amber)}>{t('jobs.partitions.xidHigh')}</span>}
        </Fact>
      </dl>
      <details className="group border-t pt-3 text-sm">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
          {t('jobs.partitions.list', { count: parent.partitions.length })}
        </summary>
        {/* A partition is named by its period (its name, the parent's and the period's first day, on hover). Its end (the next row's
            start) is shown from sm up while the blocks stand one under another; three side by side (lg up) keep the first day and
            the rows, and the size from xl, so the columns fit the block. The table scrolls inside the block as a last resort. */}
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-1.5 pe-2 text-start font-medium">{t('jobs.partitions.col.from')}</th>
                <th className="hidden py-1.5 pe-2 text-start font-medium sm:table-cell lg:hidden">{t('jobs.partitions.col.to')}</th>
                <th className="py-1.5 pe-2 text-end font-medium">{t('jobs.partitions.col.rows')}</th>
                <th className="py-1.5 text-end font-medium lg:max-xl:hidden">{t('jobs.partitions.col.size')}</th>
              </tr>
            </thead>
            <tbody className="divide-y border-t">
              {parent.partitions.map((partition) => (
                <tr key={partition.name} title={partition.name}>
                  <td className="py-1.5 pe-2 whitespace-nowrap">{formatDate(partition.from, locale)}</td>
                  <td className="hidden py-1.5 pe-2 whitespace-nowrap sm:table-cell lg:hidden">{formatDate(partition.to, locale)}</td>
                  <td className="py-1.5 pe-2 text-end whitespace-nowrap">{partition.rowsEstimate === null ? t('common.none') : formatNumber(partition.rowsEstimate, locale)}</td>
                  <td className="py-1.5 text-end whitespace-nowrap lg:max-xl:hidden">{formatBytes(partition.bytesEstimate, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
