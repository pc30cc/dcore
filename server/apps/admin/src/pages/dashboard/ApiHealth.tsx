import type { AdminStatsLive, StatsApiSurface } from '@app/shared';
import { ChartColumn, Download, Gauge, Hourglass, Table2, TriangleAlert } from 'lucide-react';
import { Fragment, useId, useState } from 'react';
import { MinuteBars, MinuteBarsLegend } from '@/components/charts/MinuteBars';
import { StatsTableView } from '@/components/charts/StatsCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import { Segmented } from '@/components/ui/segmented';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { csvBlob } from '@/lib/csv';
import { saveBlob } from '@/lib/download';
import { factSeparator, formatNumber, formatTime } from '@/lib/format';
import {
  API_CAP_MS,
  API_RECENT_MINUTES,
  apiCsvName,
  apiReading,
  formatErrorShare,
  formatMs,
  formatPercent,
  formatPerMinute,
  statsCsvRows,
  type ApiFigureLevel,
  type ApiLevel,
  type StatsTable,
} from '@/lib/stats';
import { cn } from '@/lib/utils';

type Surface = StatsApiSurface['surface'];
const SURFACES: readonly Surface[] = ['app', 'admin'];

/** The state's pill: green, amber, red; grey without colour (few or no requests, no figures). */
const BADGE = { ok: 'success', amber: 'warning', red: 'destructive', few: 'muted', none: 'muted', waiting: 'muted' } as const satisfies Record<ApiLevel, string>;
const CHIP = { ok: 'green', amber: 'amber', red: 'red', few: 'neutral', none: 'neutral', waiting: 'neutral' } as const satisfies Record<ApiLevel, Tone>;
/** The state's word. */
const STATE_WORD = {
  ok: 'dashboard.api.state.ok',
  amber: 'dashboard.api.state.amber',
  red: 'dashboard.api.state.red',
  few: 'dashboard.api.state.few',
  none: 'dashboard.api.state.none',
} as const satisfies Record<Exclude<ApiLevel, 'waiting'>, MessageKey>;
/** A figure past a threshold: the state's soft pill and a warning sign (not by colour alone). */
const FIGURE_ALERT = { amber: 'bg-warning-soft text-warning', red: 'bg-destructive-soft text-destructive' } as const;

const surfaceOf = (api: AdminStatsLive['api'], surface: Surface) => api?.surfaces.find((entry) => entry.surface === surface);

/**
 * The API in the health card: the app's requests over the last 5 minutes
 * (requests a minute, the median, the time 95 % of them stay under, the
 * share of server errors), amber or red past the panel's thresholds (on the
 * figures as shown) and without colour under 50 requests, then a smaller
 * line for the panel's own requests. "Last hour" opens a column a minute of
 * the 95 % figure, the minutes with server errors marked, with its table and
 * CSV. Without the background service's figures: "—" and why, once in the
 * card (`cardWaits`: the card already says it, having no snapshot at all).
 */
export function ApiHealth({ api, cardWaits = false }: { api: AdminStatsLive['api']; cardWaits?: boolean }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const chartId = useId();
  const app = surfaceOf(api, 'app');
  const admin = surfaceOf(api, 'admin');
  return (
    <section className="grid gap-3" aria-labelledby={`${chartId}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h3 id={`${chartId}-title`} className="text-xs font-semibold text-muted-foreground">
          {t('dashboard.api.title')}
          {factSeparator(locale)}
          <span className="font-normal">{t('dashboard.api.window', { minutes: API_RECENT_MINUTES })}</span>
        </h3>
        {api && (
          <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={open ? chartId : undefined} onClick={() => setOpen(!open)}>
            <ChartColumn aria-hidden="true" />
            {t('dashboard.api.lastHour')}
          </Button>
        )}
      </div>
      <SurfaceRow surface={app} name={t('dashboard.api.app')} waiting={api === null} saysWaiting={!cardWaits} />
      <SurfaceLine surface={admin} name={t('dashboard.api.admin')} waiting={api === null} />
      {api && open && <LastHour id={chartId} api={api} />}
    </section>
  );
}

function useApiWords() {
  const { t, locale } = useI18n();
  const over = t('dashboard.api.over', { value: formatMs(API_CAP_MS, locale) });
  const ms = (value: number, capped: boolean) => (capped && value >= API_CAP_MS ? over : formatMs(value, locale));
  const share = formatPercent(0.95, locale);
  return { t, locale, ms, over, share };
}

/** The app's row: its name and state, then its four figures (a dash each while there are none), and why there are none when the card does not say it. */
function SurfaceRow({ surface, name, waiting, saysWaiting }: { surface: StatsApiSurface | undefined; name: string; waiting: boolean; saysWaiting: boolean }) {
  const { t, locale, ms, share } = useApiWords();
  const reading = apiReading(waiting ? null : surface);
  const figures = reading.figures;
  const coloured = reading.level !== 'few';
  const items: { key: string; label: string; value: string; level?: ApiFigureLevel | undefined }[] = [
    { key: 'rate', label: t('dashboard.api.perMinute'), value: figures ? formatPerMinute(figures.perMinute, locale) : reading.level === 'none' ? formatNumber(0, locale) : '—' },
    { key: 'p50', label: t('dashboard.api.median'), value: figures ? ms(figures.p50, figures.capped) : '—' },
    { key: 'p95', label: t('dashboard.api.p95', { share }), value: figures ? ms(figures.p95, figures.capped) : '—', level: coloured ? figures?.p95Level : undefined },
    { key: 'errors', label: t('dashboard.api.errors'), value: figures ? formatErrorShare(figures.errorRate, locale) : '—', level: coloured ? figures?.errorsLevel : undefined },
  ];
  return (
    <div data-api-surface="app" data-level={reading.level} className="grid gap-3 rounded-xl border px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="flex min-w-0 items-center gap-2.5 text-sm font-semibold">
          <IconChip icon={Gauge} tone={CHIP[reading.level]} />
          {name}
        </span>
        {reading.level !== 'waiting' && (
          <Badge variant={BADGE[reading.level]} dot>
            {t(STATE_WORD[reading.level])}
          </Badge>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 sm:grid-cols-4">
        {items.map((item) => (
          <div key={item.key} data-figure={item.key} className="grid min-w-0 content-start gap-0.5">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="text-base font-bold tabular-nums">
              {item.level && item.level !== 'ok' ? (
                <span data-alert={item.level} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-px', FIGURE_ALERT[item.level])}>
                  <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  {item.value}
                </span>
              ) : (
                item.value
              )}
            </dd>
          </div>
        ))}
      </dl>
      {reading.level === 'waiting' && saysWaiting && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Hourglass className="size-3.5 shrink-0" aria-hidden="true" />
          {t('dashboard.waiting')}
        </p>
      )}
    </div>
  );
}

/** The panel's line: smaller, its figures on one wrapping line. */
function SurfaceLine({ surface, name, waiting }: { surface: StatsApiSurface | undefined; name: string; waiting: boolean }) {
  const { t, locale, ms, share } = useApiWords();
  const reading = apiReading(waiting ? null : surface);
  const figures = reading.figures;
  const facts = figures
    ? [
        `${t('dashboard.api.perMinute')} ${formatPerMinute(figures.perMinute, locale)}`,
        `${t('dashboard.api.median')} ${ms(figures.p50, figures.capped)}`,
        `${t('dashboard.api.p95', { share })} ${ms(figures.p95, figures.capped)}`,
        `${t('dashboard.api.errors')} ${formatErrorShare(figures.errorRate, locale)}`,
      ]
    : ['—'];
  return (
    <div data-api-surface="admin" data-level={reading.level} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1 text-xs">
      <span className="font-semibold">{name}</span>
      {reading.level !== 'waiting' && <Badge variant={BADGE[reading.level]}>{t(STATE_WORD[reading.level])}</Badge>}
      <span className="min-w-0 text-muted-foreground tabular-nums">
        {facts.map((fact, i) => (
          <Fragment key={i}>
            {/* The dot stays with the fact before it, so a wrapped line never starts with it. */}
            {i > 0 && factSeparator(locale).replace(/^ /, '\u00a0')}
            <span className="whitespace-nowrap">{fact}</span>
          </Fragment>
        ))}
      </span>
    </div>
  );
}

/**
 * The last hour of one surface: a column a minute of its 95 % figure, the
 * minutes with server errors marked, its table and CSV. A minute whose 95 %
 * figure is over 10 s reads "over 10 sec" in the readout, the table and the
 * CSV (a text cell there, never the floor as a figure).
 */
function LastHour({ id, api }: { id: string; api: NonNullable<AdminStatsLive['api']> }) {
  const { t, locale, over, share } = useApiWords();
  const [surface, setSurface] = useState<Surface>('app');
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  const name = (value: Surface) => t(value === 'app' ? 'dashboard.api.app' : 'dashboard.api.admin');
  const minutes = surfaceOf(api, surface)?.minutes ?? [];
  const label = t('dashboard.api.chart.label', { surface: name(surface), share });
  /** A minute's 95 % figure: ms, "over 10 sec" when capped, null without a request. */
  const p95Of = (minute: StatsApiSurface['minutes'][number]) => (minute.p95 !== null && minute.capped ? over : minute.p95);
  const table: StatsTable = {
    columns: [
      { label: t('dashboard.api.col.minute'), kind: 'time' },
      { label: t('dashboard.api.col.requests'), kind: 'count' },
      { label: t('dashboard.api.p95', { share }), kind: 'ms' },
      { label: t('dashboard.api.errors'), kind: 'count' },
    ],
    rows: minutes.map((minute) => [minute.at, minute.requests, p95Of(minute), minute.serverErrors]),
  };
  const download = () => saveBlob(csvBlob(table.columns.map((column) => column.label), statsCsvRows(table)), apiCsvName(surface, minutes));
  return (
    <div id={id} className="grid min-w-0 gap-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label={t('dashboard.api.surface')} value={surface} options={SURFACES} text={name} onChange={setSurface} />
        <span className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" aria-expanded={showTable} aria-controls={showTable ? tableId : undefined} onClick={() => setShowTable(!showTable)}>
            <Table2 aria-hidden="true" />
            {showTable ? t('stats.table.hide') : t('stats.table.show')}
          </Button>
          <Button variant="ghost" size="sm" onClick={download}>
            <Download aria-hidden="true" />
            {t('stats.csv')}
          </Button>
        </span>
      </div>
      <MinuteBars
        bars={minutes.map((minute) => ({ at: minute.at, value: minute.p95, marked: minute.serverErrors > 0 }))}
        label={label}
        formatValue={(value) => formatMs(value, locale)}
        formatTime={(iso) => formatTime(iso, locale)}
        readout={(index) => {
          const minute = minutes[index]!;
          const p95 = p95Of(minute);
          return [
            { label: t('dashboard.api.col.requests'), value: formatNumber(minute.requests, locale) },
            { label: t('dashboard.api.p95', { share }), value: p95 === null ? '—' : typeof p95 === 'string' ? p95 : formatMs(p95, locale) },
            { label: t('dashboard.api.errors'), value: formatNumber(minute.serverErrors, locale) },
          ];
        }}
      />
      <MinuteBarsLegend valueLabel={t('dashboard.api.p95', { share })} markLabel={t('dashboard.api.chart.errorMinute')} />
      {showTable && (
        <div id={tableId}>
          <StatsTableView table={table} caption={label} />
        </div>
      )}
    </div>
  );
}
