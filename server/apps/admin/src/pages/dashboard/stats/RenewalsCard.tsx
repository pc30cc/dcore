import { RefreshCw } from 'lucide-react';
import { FactLine, Figures, StatsCard } from '@/components/charts/StatsCard';
import { ChartLegend, TimeChart, type ChartSeries } from '@/components/charts/TimeChart';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { cardState, csvName, daysOf, formatCount, formatPercent, formatStatsDay, ratio, useStatsRenewals, type StatsRange } from '@/lib/stats';

/** The card's name in its CSV file's name. */
const CSV = 'renewals';

const STORES = ['play', 'bazaar'] as const;

/**
 * Subscriptions whose renewal failed each day (entering the grace period or
 * on hold, once per purchase) and those recovered, by store. Only with
 * `dashboard.revenue`.
 */
export function RenewalsCard({ range, className }: { range: StatsRange; className?: string | undefined }) {
  const { t, locale } = useI18n();
  const query = useStatsRenewals(range, true);
  const data = query.data;
  const days = daysOf(range);
  const byDay = new Map((data?.days ?? []).map((d) => [d.day, d]));
  const sum = (pick: 'failed' | 'recovered', store?: (typeof STORES)[number]) =>
    (data?.days ?? []).reduce((total, d) => total + (store ? d[pick][store] : d[pick].play + d[pick].bazaar), 0);
  const failed = sum('failed');
  const recovered = sum('recovered');
  const series: ChartSeries[] = (['failed', 'recovered'] as const).map((pick, i) => ({
    key: pick,
    label: pick === 'failed' ? t('stats.renewals.failed') : t('stats.renewals.recovered'),
    slot: (i + 1) as 1 | 2,
    values: days.map((day) => {
      const d = byDay.get(day);
      return d ? d[pick].play + d[pick].bazaar : null;
    }),
  }));
  const storeFacts = (pick: 'failed' | 'recovered') => (
    <FactLine facts={STORES.map((store) => t('stats.conversion.store', { store: t(`store.${store}`), count: formatNumber(sum(pick, store), locale) }))} />
  );
  const share = ratio(recovered, failed);
  const title = t('stats.renewals.title');
  return (
    <StatsCard
      title={title}
      icon={RefreshCw}
      className={className}
      state={cardState(query)}
      empty={!data || data.days.length === 0}
      file={csvName(CSV, range)}
      table={
        data && {
          columns: [
            { label: t('stats.col.day'), kind: 'day' },
            ...(['failed', 'recovered'] as const).flatMap((pick) =>
              STORES.map((store) => ({
                label: t('stats.renewals.col', { what: pick === 'failed' ? t('stats.renewals.failed') : t('stats.renewals.recovered'), store: t(`store.${store}`) }),
                kind: 'count' as const,
              })),
            ),
          ],
          rows: data.days.map((d) => [d.day, d.failed.play, d.failed.bazaar, d.recovered.play, d.recovered.bazaar]),
        }
      }
    >
      {data && (
        <>
          <Figures
            fit
            items={[
              { key: 'failed', label: t('stats.renewals.failed'), value: formatNumber(failed, locale), sub: storeFacts('failed'), slot: 1 },
              { key: 'recovered', label: t('stats.renewals.recovered'), value: formatNumber(recovered, locale), sub: storeFacts('recovered'), slot: 2 },
              { key: 'share', label: t('stats.renewals.share'), value: share === null ? null : formatPercent(share, locale) },
            ]}
          />
          <ChartLegend series={series} bars />
          <TimeChart
            bars
            weeks
            whole
            days={days}
            series={series}
            label={t('stats.chart.label', { title, from: formatStatsDay(range.from, locale), to: formatStatsDay(range.to, locale) })}
            formatValue={(value) => formatCount(value, locale)}
            height={160}
          />
        </>
      )}
    </StatsCard>
  );
}
