import {
  statsAddDays,
  statsDay,
  statsDaysBetween,
  statsInstallSources,
  statsLtvDays,
  type AdminStatsArppu,
  type AdminStatsConversion,
  type AdminStatsFunnel,
  type AdminStatsLive,
  type AdminStatsLtv,
  type AdminStatsModeration,
  type AdminStatsPlaces,
  type AdminStatsRenewals,
  type AdminStatsRetention,
  type AdminStatsRevenue,
  type AdminStatsSeries,
  type AdminStatsSources,
  type Locale,
  type StatsApiSurface,
  type StatsInstallSource,
  type StatsSeriesMetric,
} from '@app/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { apiRequest } from './api';
import type { CsvCell } from './csv';
import { formatNumber, formatTime } from './format';
import { onlyCountry } from './market';

/**
 * The dashboard's and the statistics page's reads (`GET /v1/admin/stats/*`)
 * and the helpers that turn their answers into what the pages show. Days are
 * UTC `YYYY-MM-DD`; the statistics cover closed days, so a range ends
 * yesterday (UTC). The live read costs the database nothing and is polled
 * while the tab is visible; every other read is one statement and kept for
 * a few minutes (the figures change once a night).
 */

export const LIVE_POLL_MS = 30_000;
const DAILY_STALE_MS = 300_000;

/** The ranges the statistics page offers, in days. */
export const statsRanges = [7, 30, 90, 365] as const;
export type StatsRangeDays = (typeof statsRanges)[number];
export const DEFAULT_RANGE: StatsRangeDays = 30;

/** `?days=` of the address as a range the page offers; anything else is the default. */
export function rangeDaysOf(value: string | null): StatsRangeDays {
  const days = Number(value);
  return (statsRanges as readonly number[]).includes(days) ? (days as StatsRangeDays) : DEFAULT_RANGE;
}

export interface StatsRange {
  from: string;
  to: string;
}

/** The last `days` closed UTC days: `to` is yesterday. */
export function statsRange(days: number, now: number = Date.now()): StatsRange {
  const to = statsAddDays(statsDay(now), -1);
  return { from: statsAddDays(to, -(days - 1)), to };
}

/** Every day of a range, oldest first. */
export function daysOf(range: StatsRange): string[] {
  const count = statsDaysBetween(range.from, range.to);
  return Array.from({ length: count }, (_, i) => statsAddDays(range.from, i));
}

export const statsKeys = {
  live: ['stats', 'live'] as const,
  daily: (metrics: readonly string[], range: StatsRange) => ['stats', 'daily', metrics.join(','), range.from, range.to] as const,
  retention: (range: StatsRange) => ['stats', 'retention', range.from, range.to] as const,
  funnel: (range: StatsRange) => ['stats', 'funnel', range.from, range.to] as const,
  places: (kind: PlaceKind) => ['stats', 'places', kind] as const,
  revenue: (range: StatsRange, currency: string | null) => ['stats', 'revenue', range.from, range.to, currency ?? ''] as const,
  conversion: (range: StatsRange) => ['stats', 'conversion', range.from, range.to] as const,
  sources: (range: StatsRange) => ['stats', 'sources', range.from, range.to] as const,
  ltv: (range: StatsRange, currency: string | null) => ['stats', 'ltv', range.from, range.to, currency ?? ''] as const,
  arppu: (range: StatsRange) => ['stats', 'arppu', range.from, range.to] as const,
  renewals: (range: StatsRange) => ['stats', 'renewals', range.from, range.to] as const,
  moderation: (range: StatsRange) => ['stats', 'moderation', range.from, range.to] as const,
};

const rangeQuery = (range: StatsRange) => `from=${range.from}&to=${range.to}`;

/** Today's figures, read again every 30 s while the tab is visible; a failed poll keeps the last answer. */
export function useStatsLive(enabled = true) {
  return useQuery({
    queryKey: statsKeys.live,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminStatsLive>('/v1/admin/stats/live', { signal }),
    staleTime: 0,
    refetchInterval: LIVE_POLL_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
  });
}

/** Daily values of up to 8 metrics. */
export function useStatsSeries(metrics: readonly StatsSeriesMetric[], range: StatsRange) {
  return useQuery({
    queryKey: statsKeys.daily(metrics, range),
    queryFn: ({ signal }) => apiRequest<AdminStatsSeries>(`/v1/admin/stats/daily?metrics=${metrics.join(',')}&${rangeQuery(range)}`, { signal }),
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function useStatsRetention(range: StatsRange) {
  return useQuery({
    queryKey: statsKeys.retention(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsRetention>(`/v1/admin/stats/retention?${rangeQuery(range)}`, { signal }),
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function useStatsFunnel(range: StatsRange) {
  return useQuery({
    queryKey: statsKeys.funnel(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsFunnel>(`/v1/admin/stats/funnel?${rangeQuery(range)}`, { signal }),
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export type PlaceKind = AdminStatsPlaces['kind'];
/** What the places card can count by: cities, and countries where the app is for several. */
export const placeKinds: readonly PlaceKind[] = onlyCountry === null ? ['city', 'country'] : ['city'];

/** The newest day's places (the range does not apply: they are the last 7 days' active profiles). */
export function useStatsPlaces(kind: PlaceKind) {
  return useQuery({
    queryKey: statsKeys.places(kind),
    queryFn: ({ signal }) => apiRequest<AdminStatsPlaces>(`/v1/admin/stats/places?by=${kind}`, { signal }),
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Money figures (`dashboard.revenue`): never requested without it. */
export function useStatsRevenue(range: StatsRange, currency: string | null, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.revenue(range, currency),
    queryFn: ({ signal }) =>
      apiRequest<AdminStatsRevenue>(`/v1/admin/stats/revenue?${rangeQuery(range)}${currency ? `&currency=${currency}` : ''}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Paying sign-ups (`dashboard.revenue`): never requested without it. */
export function useStatsConversion(range: StatsRange, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.conversion(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsConversion>(`/v1/admin/stats/conversion?${rangeQuery(range)}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Sign-ups by install source (`dashboard.revenue`): never requested without it. */
export function useStatsSources(range: StatsRange, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.sources(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsSources>(`/v1/admin/stats/sources?${rangeQuery(range)}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Cohort LTV in one currency (`dashboard.revenue`): never requested without it. */
export function useStatsLtv(range: StatsRange, currency: string | null, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.ltv(range, currency),
    queryFn: ({ signal }) => apiRequest<AdminStatsLtv>(`/v1/admin/stats/ltv?${rangeQuery(range)}${currency ? `&currency=${currency}` : ''}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Net per paying person by month (`dashboard.revenue`): never requested without it. */
export function useStatsArppu(range: StatsRange, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.arppu(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsArppu>(`/v1/admin/stats/arppu?${rangeQuery(range)}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Failed and recovered renewals (`dashboard.revenue`): never requested without it. */
export function useStatsRenewals(range: StatsRange, enabled: boolean) {
  return useQuery({
    queryKey: statsKeys.renewals(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsRenewals>(`/v1/admin/stats/renewals?${rangeQuery(range)}`, { signal }),
    enabled,
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function useStatsModeration(range: StatsRange) {
  return useQuery({
    queryKey: statsKeys.moderation(range),
    queryFn: ({ signal }) => apiRequest<AdminStatsModeration>(`/v1/admin/stats/moderation?${rangeQuery(range)}`, { signal }),
    staleTime: DAILY_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/**
 * When every statistics read on screen has failed with nothing to show (the
 * API down, a deploy): the first one's error and a retry of them all, so the
 * page shows one notice instead of one per card. Null otherwise.
 */
export function useStatsPageFailure(): { error: unknown; retry: () => void } | null {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const subscribe = useCallback((onChange: () => void) => cache.subscribe(onChange), [cache]);
  const failedHash = useSyncExternalStore(subscribe, () => {
    const queries = cache.findAll({ queryKey: ['stats'], type: 'active' }).filter((q) => q.queryKey[1] !== 'live');
    const failed = queries.length > 1 && queries.every((q) => q.state.status === 'error' && q.state.data === undefined);
    return failed ? queries[0]!.queryHash : null;
  });
  const retry = useCallback(() => {
    void client.refetchQueries({ queryKey: ['stats'], type: 'active', predicate: (q) => q.queryKey[1] !== 'live' });
  }, [client]);
  if (failedHash === null) return null;
  return { error: cache.get(failedHash)?.state.error ?? null, retry };
}

// ─── Series ──────────────────────────────────────────────────────────────

/** The active-people card's metrics (its read also gives the page its newest day). */
export const ACTIVE_METRICS = ['dau', 'wau', 'mau'] as const satisfies readonly StatsSeriesMetric[];

/** One value per day of `days` for `metric` (a day without a row is null: not rolled up). */
export function seriesValues(answer: AdminStatsSeries | undefined, metric: StatsSeriesMetric, days: readonly string[]): (number | null)[] {
  const points = new Map(answer?.series.find((s) => s.metric === metric)?.points.map((p) => [p.day, p.value]));
  return days.map((day) => points.get(day) ?? null);
}

/** The sum of the known values (null when none is known). */
export function sumOf(values: readonly (number | null)[]): number | null {
  let total: number | null = null;
  for (const value of values) if (value !== null) total = (total ?? 0) + value;
  return total;
}

/** The newest known value. */
export function lastOf(values: readonly (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) if (values[i] !== null && values[i] !== undefined) return values[i]!;
  return null;
}

/** `part ÷ whole`, null when the whole is not known or zero. */
export function ratio(part: number | null, whole: number | null): number | null {
  return part === null || whole === null || whole === 0 ? null : part / whole;
}

/** A group of days: its first and last day and how many days it holds. */
export interface DaySpan {
  from: string;
  to: string;
  days: number;
}

/**
 * Days summed in groups of `size` counted back from the last day, so the
 * newest group is always whole and only the oldest may be short: each
 * group's first day, its span and the sum of its known values.
 */
export function bucketDays(
  days: readonly string[],
  series: readonly (readonly (number | null)[])[],
  size: number,
): { days: string[]; spans: DaySpan[]; series: (number | null)[][] } {
  const step = Math.max(1, Math.floor(size));
  const bounds: [number, number][] = [];
  for (let end = days.length; end > 0; end -= step) bounds.unshift([Math.max(0, end - step), end]);
  const spans = bounds.map(([start, end]) => ({ from: days[start]!, to: days[end - 1]!, days: end - start }));
  return { days: spans.map((span) => span.from), spans, series: series.map((values) => bounds.map(([start, end]) => sumOf(values.slice(start, end)))) };
}

// ─── Cohorts (retention and conversion) ──────────────────────────────────

/** A rate measured over a group of cohorts: how many of `base` sign-ups did it. */
export interface CohortCell {
  reached: number;
  base: number;
}

export interface CohortLine {
  /** The first day of the cohort (or of the week). */
  day: string;
  signups: number;
  /** One cell per measure (day 1, 7, 30...); null: not measurable yet. */
  cells: (CohortCell | null)[];
}

/** One line per sign-up day from each day's sign-ups and measured counts. */
export function cohortLines<T extends { day: string; signups: number }>(cohorts: readonly T[], measures: (cohort: T) => readonly (number | null)[]): CohortLine[] {
  return cohorts.map((cohort) => ({
    day: cohort.day,
    signups: cohort.signups,
    cells: measures(cohort).map((reached) => (reached === null ? null : { reached, base: cohort.signups })),
  }));
}

/** Lines merged into one: each measure over the cohorts where it was measured (sign-ups weighted). */
export function mergeLines(day: string, lines: readonly CohortLine[]): CohortLine {
  const width = lines[0]?.cells.length ?? 0;
  const cells = Array.from({ length: width }, (_, i) => {
    let reached = 0;
    let base = 0;
    let measured = false;
    for (const line of lines) {
      const cell = line.cells[i];
      if (!cell) continue;
      measured = true;
      reached += cell.reached;
      base += cell.base;
    }
    return measured ? { reached, base } : null;
  });
  return { day, signups: lines.reduce((sum, line) => sum + line.signups, 0), cells };
}

/** Daily lines, newest first; past a month, weeks counted back from the newest day (only the oldest may be short). */
export function cohortTable(lines: readonly CohortLine[]): CohortLine[] {
  const size = lines.length > 31 ? 7 : 1;
  const groups: CohortLine[] = [];
  for (let end = lines.length; end > 0; end -= size) {
    const part = lines.slice(Math.max(0, end - size), end);
    groups.push(size === 1 ? part[0]! : mergeLines(part[0]!.day, part));
  }
  return groups;
}

export const cellRate = (cell: CohortCell | null | undefined): number | null => (cell ? ratio(cell.reached, cell.base) : null);

// ─── LTV ─────────────────────────────────────────────────────────────────

/** Net micros and the sign-ups they were measured on. */
export interface LtvCell {
  net: string;
  signups: number;
}

export interface LtvLine {
  /** The first day of the week (or of the range, for its oldest, short week). */
  day: string;
  source: StatsInstallSource;
  signups: number;
  /** At 7, 30 and 90 days: the cohorts measured so far; null: none old enough. */
  cells: (LtvCell | null)[];
}

/** Net per sign-up in micros (rounded down); null: nothing measured. */
export function ltvPerSignup(cell: LtvCell | null | undefined): string | null {
  return cell && cell.signups > 0 ? (BigInt(cell.net) / BigInt(cell.signups)).toString() : null;
}

function addCell(into: LtvCell | null, net: string | null, signups: number): LtvCell | null {
  if (net === null) return into;
  return { net: addMicros(into?.net ?? '0', net), signups: (into?.signups ?? 0) + signups };
}

/**
 * The sign-up days of the range in weeks counted back from its last day (only
 * the oldest may be short), one line per week and install source, newest
 * first; each window over the days of the week measured at it.
 */
export function ltvLines(cohorts: AdminStatsLtv['cohorts'], range: StatsRange): LtvLine[] {
  const count = statsDaysBetween(range.from, range.to);
  const lines = new Map<string, LtvLine>();
  for (const cohort of cohorts) {
    const index = statsDaysBetween(range.from, cohort.day) - 1;
    if (index < 0 || index >= count) continue;
    const start = Math.max(0, count - 7 * (Math.floor((count - 1 - index) / 7) + 1));
    const day = statsAddDays(range.from, start);
    const key = `${day}|${cohort.source}`;
    const line = lines.get(key) ?? { day, source: cohort.source, signups: 0, cells: statsLtvDays.map(() => null) };
    line.signups += cohort.signups;
    line.cells = [cohort.d7, cohort.d30, cohort.d90].map((net, i) => addCell(line.cells[i] ?? null, net, cohort.signups));
    lines.set(key, line);
  }
  return [...lines.values()].sort((a, b) => b.day.localeCompare(a.day) || statsInstallSources.indexOf(a.source) - statsInstallSources.indexOf(b.source));
}

/** Every line merged: each window over the cohorts measured at it. */
export function ltvTotal(lines: readonly LtvLine[]): (LtvCell | null)[] {
  return statsLtvDays.map((_, i) => lines.reduce<LtvCell | null>((sum, line) => addCell(sum, line.cells[i]?.net ?? null, line.cells[i]?.signups ?? 0), null));
}

// ─── Subscriptions ───────────────────────────────────────────────────────

/** Fewer days of snapshots than this give no churn rate (too noisy). */
export const CHURN_MIN_DAYS = 7;

/**
 * Churn per 30 days over the days of the range that have a subscription
 * snapshot: the subscriptions that ended on those days ÷ the average active
 * ones, scaled to 30 days. Null with fewer than a week of snapshots.
 */
export function monthlyChurn(data: Pick<AdminStatsRevenue, 'subscriptions' | 'churn'>): { ended: number; rate: number | null } {
  const days = new Set(data.subscriptions.map((s) => s.day));
  const ended = data.churn.filter((c) => days.has(c.day)).reduce((sum, c) => sum + c.ended, 0);
  if (days.size < CHURN_MIN_DAYS) return { ended, rate: null };
  const average = data.subscriptions.reduce((sum, s) => sum + s.active, 0) / days.size;
  const rate = ratio(ended, average);
  return { ended, rate: rate === null ? null : (rate * 30) / days.size };
}

// ─── Money ───────────────────────────────────────────────────────────────

/** Decimal micros of a currency as an exact decimal string of units ("12345670" → "12.34567"). */
export function microsToUnits(micros: string): string {
  const negative = micros.startsWith('-');
  const digits = (negative ? micros.slice(1) : micros).replace(/^0+(?=\d)/, '').padStart(7, '0');
  const whole = digits.slice(0, -6).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** The sum of decimal micros (exact). */
export function addMicros(...values: readonly string[]): string {
  return values.reduce((sum, value) => sum + BigInt(value), 0n).toString();
}

/** `a − b` of decimal micros (exact). */
export function subMicros(a: string, b: string): string {
  return (BigInt(a) - BigInt(b)).toString();
}

/** A word currency ("ریال", a code), as against a symbol ($, €). */
const WORD_CURRENCY = /\p{L}{2,}/u;

/**
 * An amount in its currency in the panel's language (Persian digits in
 * Persian); never converted. Persian writes a currency named by a word
 * after the amount («۱٬۹۹۰٬۰۰۰ ریال»), where Intl puts it first; a symbol
 * keeps Intl's place. The amount is an isolate, so its sign stays with it
 * in a right-to-left line.
 */
export function formatMoney(micros: string, currency: string, locale: Locale): string {
  try {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
    // A decimal string keeps every digit (Intl reads it exactly); rounding to the currency's own digits is Intl's.
    const value = microsToUnits(micros) as `${number}`;
    if (locale === 'fa') {
      const parts = format.formatToParts(value);
      const unit = parts.find((part) => part.type === 'currency')?.value ?? '';
      if (WORD_CURRENCY.test(unit)) {
        const amount = parts
          .filter((part) => part.type !== 'currency' && !(part.type === 'literal' && part.value.trim() === ''))
          .map((part) => part.value)
          .join('')
          .replace(/[\u200e\u200f]/g, '');
        return `\u2066${amount}\u2069 ${unit}`;
      }
    }
    return format.format(value);
  } catch {
    return `${microsToUnits(micros)} ${currency}`;
  }
}

/** A short amount of units for an axis or a readout ("$1.2K"), in its currency. */
export function formatUnitsShort(units: number, currency: string, locale: Locale): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(units);
  } catch {
    return `${formatCount(units, locale)} ${currency}`;
  }
}

/** An axis label of units: two significant digits, as many as any tick has ("$0.25", never "$0.3"). */
export function formatUnitsTick(units: number, currency: string, locale: Locale): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumSignificantDigits: 2 }).format(units);
  } catch {
    return `${formatCount(units, locale)} ${currency}`;
  }
}

/** Decimal micros as a number of units, for drawing (exact enough for a chart, never for a sum). */
export const unitsOf = (micros: string) => Number(microsToUnits(micros));

/** A currency's name in the panel's language ("US dollar"); the code when the runtime does not know it. */
export function currencyName(code: string, locale: Locale): string {
  try {
    return new Intl.DisplayNames(locale, { type: 'currency', fallback: 'code' }).of(code) ?? code;
  } catch {
    return code;
  }
}

// ─── The API's response time (`/`) ───────────────────────────────────────

/** Under this many requests in the 5 minutes, the figures get no colour ("Few requests"). */
export const API_FEW_REQUESTS = 50;
/** p95 from which a surface is amber, and red. */
export const API_P95_AMBER_MS = 800;
export const API_P95_RED_MS = 2_000;
/** The share of 5xx answers from which a surface is amber, and red. */
export const API_ERRORS_AMBER = 0.01;
export const API_ERRORS_RED = 0.05;
/** The minutes the summary covers. */
export const API_RECENT_MINUTES = 5;
/** The last bucket's floor: a percentile in it reads "over 10 sec" (the server sends 10000 with `capped`). */
export const API_CAP_MS = 10_000;

/** `waiting`: no figures (no snapshot, or one an older background service wrote); `none`: no request in the 5 minutes. */
export type ApiLevel = 'waiting' | 'none' | 'few' | 'ok' | 'amber' | 'red';
export type ApiFigureLevel = 'ok' | 'amber' | 'red';

export interface ApiReading {
  level: ApiLevel;
  /**
   * The 5 minutes' requests, their average a minute, the percentiles in
   * whole ms and the share of 5xx to one decimal of a percent (the figures
   * as the card shows them, which its colours are decided on); null without
   * figures.
   */
  figures: { requests: number; perMinute: number; p50: number; p95: number; capped: boolean; errorRate: number; p95Level: ApiFigureLevel; errorsLevel: ApiFigureLevel } | null;
}

const levelOf = (value: number, amber: number, red: number): ApiFigureLevel => (value >= red ? 'red' : value >= amber ? 'amber' : 'ok');

/**
 * One surface's last 5 minutes as the health card shows them: amber at p95
 * ≥ 800 ms or 5xx ≥ 1 %, red at p95 ≥ 2000 ms or 5xx ≥ 5 %, and no colour
 * under 50 requests (`few`; the figures keep their level for the table).
 * The colours are decided on the figures as shown: p95 in whole ms, the
 * share of 5xx rounded to one decimal (0.996 % shows "1.0 %" and is amber).
 */
export function apiReading(surface: StatsApiSurface | null | undefined): ApiReading {
  if (!surface) return { level: 'waiting', figures: null };
  const last5 = surface.last5;
  if (!last5 || last5.requests === 0) return { level: 'none', figures: null };
  const p95 = Math.round(last5.p95);
  // To a tenth of a percent from the whole counts (no ratio rounded twice): 19 of 2,000 (0.95 %) shows and counts as 1.0 %.
  const errorRate = Math.round((last5.serverErrors * 1_000) / last5.requests) / 1_000;
  const p95Level = levelOf(p95, API_P95_AMBER_MS, API_P95_RED_MS);
  const errorsLevel = levelOf(errorRate, API_ERRORS_AMBER, API_ERRORS_RED);
  const worst: ApiFigureLevel = p95Level === 'red' || errorsLevel === 'red' ? 'red' : p95Level === 'amber' || errorsLevel === 'amber' ? 'amber' : 'ok';
  return {
    level: last5.requests < API_FEW_REQUESTS ? 'few' : worst,
    figures: { requests: last5.requests, perMinute: last5.requests / API_RECENT_MINUTES, p50: Math.round(last5.p50), p95, capped: last5.capped, errorRate, p95Level, errorsLevel },
  };
}

/** The share of server errors as the card shows it: always one decimal ("1.0%", "0.1%", "0.0%"). */
export function formatErrorShare(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}

/**
 * A duration in ms in the panel's language: whole ms under a second ("180
 * ms"), else seconds to one place, cut rather than rounded ("1.9 sec" for
 * 1,999 ms), so a figure never reads as a threshold (2 sec) it is under.
 */
export function formatMs(ms: number, locale: Locale): string {
  const whole = Math.round(ms);
  if (whole < 1_000) return new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 0 }).format(whole);
  return new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1 }).format(Math.floor(whole / 100) / 10);
}

/** A rate a minute: whole from 10, else to one place ("0.4"). */
export function formatPerMinute(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
}

/** The minutes' CSV file's name: `api-<surface>-<first minute>-<last minute>.csv`, the minutes as `YYYYMMDDTHHMMZ`. */
export function apiCsvName(surface: StatsApiSurface['surface'], minutes: readonly { at: string }[]): string {
  const compact = (iso: string | undefined) => `${(iso ?? '').slice(0, 16).replace(/[-:]/g, '')}Z`;
  return `api-${surface}-${compact(minutes[0]?.at)}-${compact(minutes.at(-1)?.at)}.csv`;
}

// ─── Words ───────────────────────────────────────────────────────────────

const DAY_STYLES = {
  short: { timeZone: 'UTC', day: 'numeric', month: 'short' },
  numeric: { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' },
  month: { timeZone: 'UTC', month: 'short', year: 'numeric' },
  medium: { timeZone: 'UTC', dateStyle: 'medium' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** A UTC day in the panel's language and calendar: `short` "20 Nov" and `month` "Nov 2026" for axes, `numeric` "11/20/2026" for a narrow column, `medium` with the year. */
export function formatStatsDay(day: string, locale: Locale, style: keyof typeof DAY_STYLES = 'medium'): string {
  const date = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat(locale, DAY_STYLES[style]).format(date);
}

/** A span of UTC days in the panel's language and calendar ("Nov 20 – 26, 2026", «۲۹ آبان تا ۵ آذر ۱۴۰۵»); a single day reads as that day. */
export function formatStatsSpan(from: string, to: string, locale: Locale): string {
  const start = new Date(`${from}T12:00:00.000Z`);
  const end = new Date(`${to}T12:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return from === to ? from : `${from} – ${to}`;
  return new Intl.DateTimeFormat(locale, DAY_STYLES.medium).formatRange(start, end);
}

/** Whether the panel's language counts in the Gregorian calendar (en and tr do; fa counts in the Persian one). */
function gregorianIn(locale: Locale): boolean {
  try {
    return new Intl.DateTimeFormat(locale).resolvedOptions().calendar === 'gregory';
  } catch {
    return true;
  }
}

/**
 * A row of one Gregorian UTC month (`month`, its first day) as the page
 * shows it: the month's name where the panel's calendar is Gregorian ("Nov
 * 2026"), else its exact span («۱۰ آبان تا ۹ آذر ۱۴۰۵»): a month of another
 * calendar would name other days.
 */
export function formatStatsMonth(month: string, locale: Locale): string {
  const first = `${month.slice(0, 7)}-01`;
  if (gregorianIn(locale) || Number.isNaN(Date.parse(`${first}T00:00:00.000Z`))) return formatStatsDay(month, locale, 'month');
  const last = statsAddDays(`${statsAddDays(first, 31).slice(0, 7)}-01`, -1);
  return formatStatsSpan(first, last, locale);
}

/** A number of days in words ("2 days", «۲ روز», "2 gün"). */
export function formatDayCount(count: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(count);
}

/** A ratio of two counts ("1.25", «۱٫۲۵»). */
export function formatRatio(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(value);
}

/** A share as a percentage in the panel's digits ("12.5%", «٪۱۲٫۵»). */
export function formatPercent(value: number, locale: Locale, fractionDigits = 1): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: fractionDigits }).format(value);
}

/** An axis label of a share: two significant digits, as many as any tick has ("0.05%", never "0.1%" twice). */
export function formatShareTick(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumSignificantDigits: 2 }).format(value);
}

/** A count for an axis or a tile: in full under 10,000, then compact ("12K", «۱۲ هزار»). */
export function formatCount(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, Math.abs(value) < 10_000 ? { maximumFractionDigits: 0 } : { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

/** A length of time in the largest unit that fits ("45 sec", "12 min", "3.5 hr", "2 days"). */
export function formatSpan(seconds: number, locale: Locale): string {
  const unit = (value: number, name: 'second' | 'minute' | 'hour' | 'day', digits = 0) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'short', maximumFractionDigits: digits }).format(value);
  if (seconds < 60) return unit(Math.round(seconds), 'second');
  if (seconds < 3_600) return unit(Math.round(seconds / 60), 'minute');
  if (seconds < 172_800) return unit(seconds / 3_600, 'hour', 1);
  return unit(seconds / 86_400, 'day', 1);
}

/**
 * A clean upper bound and the ticks of an axis from 0: four steps of 1, 2,
 * 2.5 or 5 times a power of ten. `whole` (counts): every step a whole
 * number and only as many as reach the top (a top of 1 reads 0 and 1).
 */
export function niceTicks(max: number, whole = false): number[] {
  if (whole) {
    const top = max > 0 ? Math.ceil(max) : 1;
    if (top <= 4) return Array.from({ length: top + 1 }, (_, i) => i);
    const raw = top / 4;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw && Number.isInteger(s)) ?? Math.ceil(raw);
    return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
  }
  if (!(max > 0)) return [0, 1, 2, 3, 4].map((n) => n / 4);
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  return [0, 1, 2, 3, 4].map((n) => n * step);
}

/**
 * An axis's ticks and their labels. Where the formatter would round a
 * label onto another (a share of 0.05 % shown to one place), only every
 * other tick is kept, then only the ends: no label is shown twice.
 */
export function axisTicks(max: number, format: (value: number) => string, whole = false): { ticks: number[]; texts: string[] } {
  const all = niceTicks(max, whole);
  const steps = all.length - 1;
  let ticks = all;
  let texts = all.map(format);
  for (let every = 2; every <= steps && new Set(texts).size < texts.length; every += 1) {
    if (steps % every !== 0) continue;
    ticks = all.filter((_, i) => i % every === 0);
    texts = ticks.map(format);
  }
  return { ticks, texts };
}

// ─── Tables (a card's "Show table" and its CSV) ──────────────────────────

export type StatsColumnKind = 'day' | 'month' | 'time' | 'count' | 'percent' | 'ratio' | 'money' | 'span' | 'ms' | 'text';

export interface StatsColumn {
  label: string;
  kind: StatsColumnKind;
  /** The currency of a money column. */
  currency?: string;
  /** Below this width the column leaves the table for a line under the first cell (a secondary figure). */
  narrow?: 'sm' | 'md';
}

/** A cell: a day, a time (ISO, shown as the time of day), a count, a ratio (percent), decimal micros (money), seconds (span), ms or text; a string in a count column is shown as it is ("<5"). */
export type StatsCellValue = string | number | null;

export interface StatsTable {
  columns: StatsColumn[];
  rows: StatsCellValue[][];
}

/** A cell as the page shows it (the panel's digits and calendar); null is a dash. */
export function statsCellText(value: StatsCellValue, column: StatsColumn, locale: Locale): string {
  if (value === null) return '—';
  if (typeof value === 'string' && column.kind !== 'day' && column.kind !== 'month' && column.kind !== 'time' && column.kind !== 'money' && column.kind !== 'text') return value;
  switch (column.kind) {
    case 'day':
      return formatStatsDay(String(value), locale);
    case 'month':
      return formatStatsMonth(String(value), locale);
    case 'time':
      return formatTime(String(value), locale);
    case 'count':
      return formatNumber(Number(value), locale);
    case 'percent':
      return formatPercent(Number(value), locale);
    case 'ratio':
      return formatRatio(Number(value), locale);
    case 'money':
      return formatMoney(String(value), column.currency ?? 'XXX', locale);
    case 'span':
      return formatSpan(Number(value), locale);
    case 'ms':
      return formatMs(Number(value), locale);
    case 'text':
      return String(value);
  }
}

/** Bidirectional isolates (a text shown in a table is isolated; its CSV cell is not). */
const ISOLATES = /[\u2066-\u2069]/g;

/** The same rows for a CSV file: ISO days, plain numbers, ratios to 4 places, amounts in units, texts without isolates. */
export function statsCsvRows(table: StatsTable): CsvCell[][] {
  return table.rows.map((row) =>
    row.map((value, i) => {
      const column = table.columns[i];
      if (value === null || !column) return value;
      if (column.kind === 'money') return microsToUnits(String(value));
      if ((column.kind === 'percent' || column.kind === 'ratio') && typeof value === 'number') return Math.round(value * 10_000) / 10_000;
      if (typeof value === 'string') return value.replace(ISOLATES, '');
      return value;
    }),
  );
}

/** A CSV file's name: `stats-<card>[-<part>]-<from>-<to>.csv` (the part: a currency). */
export const csvName = (card: string, range: StatsRange, part?: string | null) => `stats-${card}${part ? `-${part}` : ''}-${range.from}-${range.to}.csv`;

/** The places' CSV file's name: `stats-places-<kind>-<day>.csv`. */
export const placesCsvName = (kind: PlaceKind, day: string) => `stats-places-${kind}-${day}.csv`;

interface QueryLike {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: unknown;
  isPlaceholderData?: boolean;
  isFetching?: boolean;
  refetch: () => unknown;
}

/** What a card shows of its reads: loading (none answered yet), failed (one failed with nothing to show), refreshing (an older answer shown meanwhile). */
export interface CardState {
  pending: boolean;
  error: unknown;
  refreshing: boolean;
  retry: () => void;
}

export function cardState(...queries: readonly QueryLike[]): CardState {
  const failed = queries.find((q) => q.isError && q.data === undefined);
  return {
    pending: !failed && queries.some((q) => q.isPending),
    error: failed ? failed.error : null,
    refreshing: queries.some((q) => q.isPlaceholderData === true),
    retry: () => {
      for (const q of queries) if (q.isError) void q.refetch();
    },
  };
}
