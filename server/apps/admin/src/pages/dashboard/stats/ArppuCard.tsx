import { Coins } from 'lucide-react';
import { useState } from 'react';
import { Figures, StatsCard, StatsTableView } from '@/components/charts/StatsCard';
import { NativeSelect } from '@/components/ui/select';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { cardState, csvName, currencyName, formatMoney, formatStatsMonth, useStatsArppu, type StatsRange, type StatsTable } from '@/lib/stats';

/** The card's name in its CSV file's name. */
const CSV = 'arppu';

/**
 * Net store revenue per paying person, per month of the range (whole
 * months; the newest to the last day rolled up), in one currency (never
 * converted; the one with the most paying people first). A month is a
 * Gregorian UTC month: a panel language of another calendar labels it by
 * its days. Only with `dashboard.revenue`.
 */
export function ArppuCard({ range, className }: { range: StatsRange; className?: string | undefined }) {
  const { t, locale } = useI18n();
  const [picked, setPicked] = useState<string | null>(null);
  const query = useStatsArppu(range, true);
  const data = query.data;
  const payers = new Map<string, number>();
  for (const month of data?.months ?? []) payers.set(month.currency, (payers.get(month.currency) ?? 0) + month.payers);
  const currencies = [...payers.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code);
  const currency = picked !== null && currencies.includes(picked) ? picked : (currencies[0] ?? null);
  const months = (data?.months ?? []).filter((m) => m.currency === currency);
  const newest = months.at(-1);
  const title = t('stats.arppu.title');
  const table: StatsTable | undefined = currency
    ? {
        columns: [
          { label: t('stats.arppu.col.month'), kind: 'month' },
          { label: t('stats.revenue.net'), kind: 'money', currency },
          { label: t('stats.arppu.payers'), kind: 'count' },
          { label: t('stats.arppu.value'), kind: 'money', currency },
        ],
        rows: [...months].reverse().map((m) => [m.month, m.netMicros, m.payers, m.arppuMicros]),
      }
    : undefined;

  return (
    <StatsCard
      title={title}
      icon={Coins}
      className={className}
      actions={
        currencies.length > 1 && currency ? (
          <div className="w-48">
            <NativeSelect aria-label={t('stats.revenue.currency')} value={currency} onChange={(event) => setPicked(event.target.value)}>
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {currencyName(code, locale)}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : undefined
      }
      state={cardState(query)}
      empty={currency === null || months.length === 0}
      file={csvName(CSV, range, currency)}
      tableOnly
      table={table}
    >
      {currency && table && newest && (
        <>
          <Figures
            fit
            items={[
              {
                key: 'arppu',
                label: t('stats.arppu.value'),
                value: newest.arppuMicros === null ? null : formatMoney(newest.arppuMicros, currency, locale),
                sub: formatStatsMonth(newest.month, locale),
              },
              { key: 'net', label: t('stats.revenue.net'), value: formatMoney(newest.netMicros, currency, locale) },
              { key: 'payers', label: t('stats.arppu.payers'), value: formatNumber(newest.payers, locale) },
            ]}
          />
          <StatsTableView table={table} caption={title} />
        </>
      )}
    </StatsCard>
  );
}
