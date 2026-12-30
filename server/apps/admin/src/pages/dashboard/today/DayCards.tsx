import type { Locale } from '@app/shared';
import { Triangle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Spark } from '@/components/charts/Spark';
import { Skeleton } from '@/components/ui/skeleton';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { shortMoney } from '@/lib/money';
import { cellRate, daysOf, formatPercent, mergeLines, microsToUnits, ratio, seriesValues, statsRange, useStatsRetention, useStatsRevenue, useStatsSeries, type CohortLine } from '@/lib/stats';
import { cn } from '@/lib/utils';

/** Two weeks: the line, and the same day of the week before to compare with. */
const DAYS = 14;
const WEEK = 7;
/** Read with yesterday's figure: what a day's sign-ups came back a week later needs three weeks. */
const STAY_DAYS = 3 * WEEK;
/** Under this a percentage of a day says nothing («۱۰۰٪ بیشتر» is one person): the difference itself is said. */
const PERCENT_FROM = 20;

/** The metrics of the cards that count things. */
const COUNTED = ['signups', 'matches', 'messages'] as const;

/** The days of the statistics are counted in UTC. */
const weekdayOf = (day: string, locale: Locale) => new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

/** Which way it went, and how that is said. */
type Change = { up: boolean; words: string } | 'same' | null;

/** What a day is against the same day a week before. */
function changeOf(now: number | null, before: number | null, day: string, t: Translate, locale: Locale): Change {
  if (now === null || before === null) return null;
  if (now === before) return 'same';
  const by = before >= PERCENT_FROM ? formatPercent(Math.abs(now / before - 1), locale, 0) : formatNumber(Math.abs(now - before), locale);
  return { up: now > before, words: t(now > before ? 'today.more' : 'today.less', { by, day }) };
}

/**
 * Yesterday in four figures, each with the way it goes: who joined, who
 * found each other, what was sold (or said, for whom the money is not to
 * be seen), and how many of a week's new people are still here a week later.
 * What was sold leads to the purchases themselves for who may read them.
 */
export function DayCards({ revenue, purchases }: { revenue: boolean; purchases: boolean }) {
  const { t, locale } = useI18n();
  const [range] = useState(() => statsRange(DAYS));
  const [stayRange] = useState(() => statsRange(STAY_DAYS));
  const days = daysOf(range);
  const yesterday = range.to;
  const day = weekdayOf(yesterday, locale);
  const series = useStatsSeries(COUNTED, range);
  const sales = useStatsRevenue(range, null, revenue);
  const stay = useStatsRetention(stayRange);

  const counted = (metric: (typeof COUNTED)[number], label: string) => {
    const values = seriesValues(series.data, metric, days);
    const now = values[values.length - 1] ?? null;
    return <DayCard label={label} loading={series.isPending} value={now === null ? null : formatNumber(now, locale)} values={values} change={changeOf(now, values[values.length - 1 - WEEK] ?? null, day, t, locale)} same={t('today.same.day', { day })} />;
  };

  const sold = () => {
    const data = sales.data;
    const known = new Map(data?.days.map((it) => [it.day, Number(microsToUnits(it.grossMicros))]));
    // A day of the range that is rolled up and sold nothing has no row: nothing was sold, which is a figure.
    const last = data?.lastDay ?? null;
    const values = days.map((it) => known.get(it) ?? (last !== null && it <= last ? 0 : null));
    const now = values[values.length - 1] ?? null;
    const money = now === null ? null : shortMoney(now, data?.currency ?? 'IRR', locale);
    return (
      <DayCard
        to={purchases ? '/revenue/purchases' : undefined}
        label={t('today.sales')}
        loading={sales.isPending}
        value={money?.figure ?? null}
        unit={money?.toman ? t('money.toman') : undefined}
        values={values}
        change={changeOf(now, values[values.length - 1 - WEEK] ?? null, day, t, locale)}
        same={t('today.same.day', { day })}
      />
    );
  };

  const stayed = () => {
    const lines = (stay.data?.cohorts ?? []).map((cohort): CohortLine => ({ day: cohort.day, signups: cohort.signups, cells: [cohort.d7 === null ? null : { reached: cohort.d7, base: cohort.signups }] }));
    const measured = lines.filter((line) => line.cells[0]).slice(-2 * WEEK);
    const rate = (part: readonly CohortLine[]) => (part.length === 0 ? null : cellRate(mergeLines(part[0]!.day, part).cells[0]));
    const now = rate(measured.slice(-WEEK));
    const before = measured.length > WEEK ? rate(measured.slice(0, -WEEK)) : null;
    // A share against a share: the one before says it plainest («هفته‌ی پیش ۸۲٪ بود»).
    const points = now === null || before === null ? null : Math.round(now * 100) - Math.round(before * 100);
    const change: Change = points === null || before === null ? null : points === 0 ? 'same' : { up: points > 0, words: t('today.was.week', { rate: formatPercent(before, locale, 0) }) };
    return (
      <DayCard
        label={t('today.stay')}
        loading={stay.isPending}
        value={now === null ? null : formatPercent(now, locale, 0)}
        values={measured.map((line) => ratio(line.cells[0]?.reached ?? null, line.cells[0]?.base ?? null))}
        change={change}
        same={t('today.same.week')}
      />
    );
  };

  const signups = counted('signups', t('today.signups'));
  const matches = counted('matches', t('today.matches'));
  const messages = counted('messages', t('today.messagesSent'));
  return (
    <section aria-label={t('today.yesterday')} className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      {signups}
      {matches}
      {revenue ? sold() : messages}
      {stayed()}
    </section>
  );
}

function DayCard({
  to = '/stats',
  label,
  value,
  unit,
  values,
  change,
  same,
  loading,
}: {
  to?: string | undefined;
  label: string;
  /** Null: not counted yet. */
  value: ReactNode;
  unit?: string | undefined;
  values: readonly (number | null)[];
  change: Change;
  /** The words for no change. */
  same: string;
  loading: boolean;
}) {
  const { t } = useI18n();
  return (
    <Link to={to} className="grid min-w-0 content-between gap-2 rounded-2xl border bg-card p-4 shadow-card transition-[box-shadow,border-color] duration-160 ease-standard hover:border-border-strong hover:shadow-raised sm:px-[1.125rem]">
      <span className="text-[0.8125rem] leading-5 font-medium text-secondary-foreground">{label}</span>
      {loading ? (
        <Skeleton aria-hidden="true" className="h-9 w-24" />
      ) : (
        <span className="flex min-w-0 items-end justify-between gap-x-3 gap-y-1 max-sm:grid">
          <span className={cn('text-kpi shrink-0 max-sm:text-2xl', value === null && 'text-muted-foreground')}>
            {value ?? '—'}
            {unit !== undefined && value !== null && <span className="ms-1 text-xs font-medium text-muted-foreground">{unit}</span>}
          </span>
          <Spark values={values} className="min-w-8 shrink max-sm:h-8 max-sm:w-full" />
        </span>
      )}
      <span className="min-h-5 text-[0.78125rem] leading-5 text-balance text-muted-foreground">
        {change === null ? (
          value === null && !loading && t('today.notYet')
        ) : change === 'same' ? (
          same
        ) : (
          <>
            <Triangle aria-hidden="true" className={cn('me-1.5 inline-block size-2 fill-current align-[0.05em]', change.up ? 'text-success' : 'rotate-180 text-destructive')} />
            {change.words}
          </>
        )}
      </span>
    </Link>
  );
}
