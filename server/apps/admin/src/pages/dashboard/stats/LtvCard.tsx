import { TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { FactLine, Figures, StatsCard, StatsTableView } from '@/components/charts/StatsCard';
import { NativeSelect } from '@/components/ui/select';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { installSourceKeys } from '@/lib/installSource';
import {
  cardState,
  csvName,
  currencyName,
  formatMoney,
  ltvLines,
  ltvPerSignup,
  ltvTotal,
  unitsOf,
  useStatsLtv,
  type LtvCell,
  type StatsColumn,
  type StatsRange,
  type StatsTable,
} from '@/lib/stats';

/** The card's name in its CSV file's name. */
const CSV = 'ltv';

/**
 * Net store revenue per sign-up within 7, 30 and 90 days of signing up, by
 * sign-up week and install source, in one currency (never converted). A
 * window shows a dash until it is computed (the cohort old enough and its
 * day rolled up); each figure is written once, so a later refund is not
 * taken back. With no currency (no cohort of the range paid) the cohorts are
 * listed all the same, a computed window as a plain 0. Only with
 * `dashboard.revenue`.
 */
export function LtvCard({ range, className }: { range: StatsRange; className?: string | undefined }) {
  const { t, locale } = useI18n();
  const [picked, setPicked] = useState<string | null>(null);
  const query = useStatsLtv(range, picked, true);
  const data = query.data;
  const currency = data?.currency ?? null;
  const lines = data ? ltvLines(data.cohorts, range) : [];
  const total = ltvTotal(lines);
  const windows = [t('stats.ltv.d7'), t('stats.ltv.d30'), t('stats.ltv.d90')];
  const title = t('stats.ltv.title');
  // Without a currency nothing was paid: an amount in units, shown without a currency sign.
  const windowColumn = (label: string): StatsColumn => (currency ? { label, kind: 'money', currency } : { label, kind: 'count' });
  const perSignup = (cell: LtvCell | null | undefined): string | number | null => {
    const micros = ltvPerSignup(cell);
    return micros === null || currency ? micros : unitsOf(micros);
  };
  const shown = (micros: string | null): string | null =>
    micros === null ? null : currency ? formatMoney(micros, currency, locale) : formatNumber(unitsOf(micros), locale);
  const table: StatsTable = {
    columns: [
      { label: t('stats.col.week'), kind: 'day' },
      { label: t('stats.sources.col.source'), kind: 'text' },
      { label: t('stats.cohort.signups'), kind: 'count' },
      ...windows.map(windowColumn),
    ],
    rows: lines.map((line) => [line.day, t(installSourceKeys[line.source]), line.signups, ...line.cells.map(perSignup)]),
  };

  return (
    <StatsCard
      title={title}
      icon={TrendingUp}
      className={className}
      actions={
        data && data.currencies.length > 1 && currency ? (
          <div className="w-48">
            <NativeSelect aria-label={t('stats.revenue.currency')} value={currency} onChange={(event) => setPicked(event.target.value)}>
              {data.currencies.map((code) => (
                <option key={code} value={code}>
                  {currencyName(code, locale)}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : undefined
      }
      state={cardState(query)}
      empty={!data || lines.length === 0}
      file={csvName(CSV, range, currency)}
      tableOnly
      table={table}
    >
      {lines.length > 0 && (
        <>
          <Figures
            fit
            items={windows.map((label, i) => {
              const cell = total[i] ?? null;
              return {
                key: `d${i}`,
                label,
                value: shown(ltvPerSignup(cell)),
                sub: cell ? <FactLine facts={[t('stats.cohort.base', { count: formatNumber(cell.signups, locale) })]} /> : undefined,
              };
            })}
          />
          <StatsTableView table={table} caption={title} />
          <p className="text-xs text-muted-foreground">{t('stats.ltv.note')}</p>
        </>
      )}
    </StatsCard>
  );
}
