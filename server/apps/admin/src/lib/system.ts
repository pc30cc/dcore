import {
  PARTITION_XID_AGE_WARN,
  PROCESS_STALE_MS,
  SYSTEM_JOB_ACTION_MAX,
  VALKEY_MEMORY_DANGER,
  VALKEY_MEMORY_WARN,
  type AdminDeadLetter,
  type AdminDeadLetterDelete,
  type AdminQueue,
  type AdminAlertTestResult,
  type AdminRun,
  type AdminSystemAlerts,
  type AdminSystemBackups,
  type AdminSystemHealth,
  type AdminSystemNews,
  type AdminSystemPartitions,
  type AdminSystemQueues,
  type AdminSystemStreams,
  type AdminTask,
  type AlertKind,
  type AlertMuteHours,
  type AuditEntry,
  type Locale,
  type SideEffects,
  type StreamName,
} from '@app/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage, type Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { formatDateTime, formatNumber, unbreakable } from './format';
import { queryClient } from './queries';
import { formatSpan } from './stats';

/**
 * The jobs and health page's reads (`GET /v1/admin/system/*`) and writes,
 * and the helpers that turn their answers into what the page shows. The
 * health, queue and stream reads cost the database nothing (one cached
 * readiness probe at most) and are polled every 30 s while the tab is
 * visible, and so are the alerts (Valkey only) and how the phones get their
 * pushes (one statement every ten minutes); the partitions (one catalog
 * statement) and the backup runs (one statement) every 5 minutes. A failed
 * poll keeps the last answer.
 */

export const SYSTEM_POLL_MS = 30_000;
export const PARTITIONS_POLL_MS = 300_000;
export const BACKUPS_POLL_MS = 300_000;
export const DEAD_LETTER_PAGE = 50;

/** A saving queue this far behind is amber, and red from the second. */
export const LAG_WARN_MS = 60_000;
export const LAG_DANGER_MS = 600_000;

export const systemKeys = {
  all: ['system'] as const,
  health: ['system', 'health'] as const,
  queues: ['system', 'queues'] as const,
  streams: ['system', 'streams'] as const,
  partitions: ['system', 'partitions'] as const,
  backups: ['system', 'backups'] as const,
  alerts: ['system', 'alerts'] as const,
  news: ['system', 'news'] as const,
  deadLetters: (stream: StreamName) => ['system', 'dead-letters', stream] as const,
};

const polled = (ms: number) => ({ staleTime: 0, refetchInterval: ms, refetchIntervalInBackground: false, placeholderData: keepPreviousData });

export function useSystemHealth() {
  return useQuery({ queryKey: systemKeys.health, queryFn: ({ signal }) => apiRequest<AdminSystemHealth>('/v1/admin/system/health', { signal }), ...polled(SYSTEM_POLL_MS) });
}

export function useSystemQueues() {
  return useQuery({ queryKey: systemKeys.queues, queryFn: ({ signal }) => apiRequest<AdminSystemQueues>('/v1/admin/system/queues', { signal }), ...polled(SYSTEM_POLL_MS) });
}

export function useSystemStreams() {
  return useQuery({ queryKey: systemKeys.streams, queryFn: ({ signal }) => apiRequest<AdminSystemStreams>('/v1/admin/system/streams', { signal }), ...polled(SYSTEM_POLL_MS) });
}

export function useSystemPartitions() {
  return useQuery({
    queryKey: systemKeys.partitions,
    queryFn: ({ signal }) => apiRequest<AdminSystemPartitions>('/v1/admin/system/partitions', { signal }),
    ...polled(PARTITIONS_POLL_MS),
  });
}

export function useSystemBackups(enabled = true) {
  return useQuery({
    enabled,
    queryKey: systemKeys.backups,
    queryFn: ({ signal }) => apiRequest<AdminSystemBackups>('/v1/admin/system/backups', { signal }),
    ...polled(BACKUPS_POLL_MS),
  });
}

export function useSystemAlerts() {
  return useQuery({ queryKey: systemKeys.alerts, queryFn: ({ signal }) => apiRequest<AdminSystemAlerts>('/v1/admin/system/alerts', { signal }), ...polled(SYSTEM_POLL_MS) });
}

/** How the phones get their pushes, and how many went each way today. */
export function useSystemNews() {
  return useQuery({ queryKey: systemKeys.news, queryFn: ({ signal }) => apiRequest<AdminSystemNews>('/v1/admin/system/news', { signal }), ...polled(SYSTEM_POLL_MS) });
}

/** A stream's failed entries, newest first, a page at a time (read while its dialog is open). */
export function useDeadLetters(stream: StreamName, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: systemKeys.deadLetters(stream),
    enabled,
    staleTime: 0,
    initialPageParam: null as string | null,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor,
    queryFn: ({ pageParam, signal }) =>
      apiRequest<{ items: AdminDeadLetter[]; nextCursor: string | null }>(
        `/v1/admin/system/streams/${stream}/dead-letters?limit=${DEAD_LETTER_PAGE}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { signal },
      ),
  });
}

/** Reads every card of the page again (the page's Refresh). */
export function refreshSystem(): Promise<void> {
  return queryClient.refetchQueries({ queryKey: systemKeys.all, type: 'active' });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export interface DeadLettersDeleted {
  deleted: number;
  sideEffects: SideEffects;
}

export interface JobGroupResult {
  matched: number;
  done: number;
  more: boolean;
  sideEffects: SideEffects;
}

export interface TaskRunResult {
  queued: boolean;
  /** This minute's run was started already: nothing was added. */
  already: boolean;
  jobId: string;
  sideEffects: SideEffects;
}

export function deleteDeadLetters(body: AdminDeadLetterDelete): Promise<DeadLettersDeleted> {
  return apiRequest<DeadLettersDeleted>('/v1/admin/system/dead-letters/delete', { method: 'POST', body });
}

/** Retries or removes a failed group; `max` bounds it to the count the page showed (else the server's own bound). */
export function actOnFailedJobs(action: 'retry' | 'remove', queue: string, name: string, max?: number): Promise<JobGroupResult> {
  return apiRequest<JobGroupResult>(`/v1/admin/system/jobs/${action}`, { method: 'POST', body: max === undefined ? { queue, name } : { queue, name, max } });
}

/**
 * How many jobs a retry or remove of a shown group acts on: the count shown
 * when the page counted every failed job of the queue (`max` sent), else
 * the server's bound (no `max`: the count shown is partial).
 */
export function groupAction(queue: Pick<AdminQueue, 'failed'>, count: number): { max: number | undefined; exact: boolean } {
  if (queue.failed.more) return { max: undefined, exact: false };
  return { max: Math.min(Math.max(1, count), SYSTEM_JOB_ACTION_MAX), exact: true };
}

export function runTask(queue: string, name: string): Promise<TaskRunResult> {
  return apiRequest<TaskRunResult>('/v1/admin/system/tasks/run', { method: 'POST', body: { queue, name } });
}

export interface AlertMuted {
  kind: AlertKind;
  mutedUntil: string;
  sideEffects: SideEffects;
}

export function muteAlert(kind: AlertKind, hours: AlertMuteHours): Promise<AlertMuted> {
  return apiRequest<AlertMuted>('/v1/admin/system/alerts/mute', { method: 'POST', body: { kind, hours } });
}

/** A test message to every alert channel that is set up; each channel's answer comes back. */
export function sendAlertTest(): Promise<AdminAlertTestResult> {
  return apiRequest<AdminAlertTestResult>('/v1/admin/system/alerts/test', { method: 'POST', body: {} });
}

/** The words of the send failures the server names (`http_<status>` aside). */
const ALERT_FAILURE_TEXT: Readonly<Record<string, MessageKey>> = {
  timeout: 'jobs.alerts.failure.timeout',
  dns: 'jobs.alerts.failure.dns',
  refused: 'jobs.alerts.failure.refused',
  reset: 'jobs.alerts.failure.reset',
  tls: 'jobs.alerts.failure.tls',
  connection: 'jobs.alerts.failure.connection',
  redirect: 'jobs.alerts.failure.redirect',
  insecure_transport: 'jobs.alerts.failure.insecure_transport',
};

/** Why a channel did not take a message, in words; a code this build has no words for stays a code. */
export function alertFailureText(code: string, t: Translate): string {
  const http = /^http_([0-9]{3})$/.exec(code);
  if (http) return t('jobs.alerts.failure.http', { status: http[1]! });
  const key = Object.hasOwn(ALERT_FAILURE_TEXT, code) ? ALERT_FAILURE_TEXT[code] : undefined;
  return key ? t(key) : code;
}

// ─── Words ──────────────────────────────────────────────────────────────────

/** A shown name, and whether it is a code (drawn in mono, left to right). */
export interface ShownName {
  name: string;
  mono: boolean;
}

/** A job queue's words (the dashboard's); one this build has no words for keeps its code. */
export function queueLabel(queue: string, t: Translate): ShownName {
  const key = `dashboard.queue.${queue}`;
  return hasMessage(key) ? { name: t(key), mono: false } : { name: queue, mono: true };
}

/** A scheduled task's words (`jobs.task.<queue>.<name>`); one without keeps `queue/name`. */
export function taskLabel(queue: string, name: string, t: Translate): ShownName {
  const key = `jobs.task.${queue}.${name}`;
  return hasMessage(key) ? { name: t(key), mono: false } : { name: `${queue}/${name}`, mono: true };
}

/** A failed group's job: a task's words where it has them, `other` worded, any other name as its code. */
export function failedJobLabel(queue: string, name: string, t: Translate): ShownName {
  if (name === 'other') return { name: t('jobs.failed.other'), mono: false };
  const key = `jobs.task.${queue}.${name}`;
  return hasMessage(key) ? { name: t(key), mono: false } : { name, mono: true };
}

/** A failed entry's kind: a message's in the panel's words for message kinds, a like's in the page's. */
export function deadLetterKindText(entry: Pick<AdminDeadLetter, 'stream' | 'kind'>, t: Translate): string {
  if (entry.kind === null) return t('common.none');
  if (entry.stream === 'msg') {
    const key = `messageKind.${entry.kind}`;
    return hasMessage(key) ? t(key) : entry.kind;
  }
  const key = `jobs.dead.kind.${entry.kind}`;
  return hasMessage(key) ? t(key) : entry.kind;
}

// ─── Audit rows ─────────────────────────────────────────────────────────────

/** What a jobs page action of the audit log acted on: its kind (a task, a queue) and its parts, read one after another. */
export interface SystemAuditSubject {
  kind: string;
  parts: ShownName[];
}

/**
 * The subject of a `system.*` audit row, from the detail its route writes:
 * a started task by its words; a retry or remove by its queue, job and
 * count; a delete of failed entries by its stream and count (a delete "up
 * to" written before the count was recorded names the stream alone); a
 * muted alert by its condition and hours. A count never breaks from its
 * noun. Null for any other row, or a detail
 * this build cannot read.
 */
export function systemAuditSubject(entry: Pick<AuditEntry, 'action' | 'detail'>, t: Translate): SystemAuditSubject | null {
  const detail = entry.detail ?? {};
  const text = (key: string): string | null => {
    const value = detail[key];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const whole = (key: string): number | null => {
    const value = detail[key];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  };
  const words = (name: string): ShownName => ({ name, mono: false });
  const counted = (count: number, key: MessageKey): ShownName => words(unbreakable(t(key, { count })));
  const queue = text('queue');
  const name = text('name');
  switch (entry.action) {
    case 'system.task_run':
      return queue && name ? { kind: t('jobs.col.task'), parts: [taskLabel(queue, name, t)] } : null;
    case 'system.jobs_retry':
    case 'system.jobs_remove': {
      if (!queue || !name) return null;
      const count = whole('count');
      return { kind: t('jobs.col.queue'), parts: [queueLabel(queue, t), failedJobLabel(queue, name, t), ...(count !== null ? [counted(count, 'jobs.audit.jobs')] : [])] };
    }
    case 'system.dead_letters_delete': {
      const stream = text('stream');
      if (!stream) return null;
      const ids = detail['ids'];
      const count = Array.isArray(ids) ? ids.length : whole('count');
      const key = `dashboard.stream.${stream}`;
      const label = hasMessage(key) ? words(t(key)) : { name: stream, mono: true };
      return { kind: t('jobs.col.stream'), parts: [label, ...(count !== null ? [counted(count, 'jobs.audit.entries')] : [])] };
    }
    case 'system.alert_mute': {
      const kind = text('kind');
      if (!kind) return null;
      const hours = whole('hours');
      const key = `jobs.alerts.kind.${kind}`;
      const label = hasMessage(key) ? words(t(key)) : { name: kind, mono: true };
      return { kind: t('jobs.audit.alert'), parts: [label, ...(hours !== null ? [counted(hours, 'jobs.audit.hours')] : [])] };
    }
    default:
      return null;
  }
}

// ─── Schedules ──────────────────────────────────────────────────────────────

export type Schedule =
  | { kind: 'every'; ms: number }
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; day: number; hour: number; minute: number }
  | { kind: 'cron'; pattern: string; utc: boolean }
  | { kind: 'unscheduled' };

const FIELD = /^(\d{1,2})$/;

/**
 * What a task's schedule is: every so long, an hourly, daily or weekly cron,
 * any other cron as written, or none (a task "Run now" lists whose
 * scheduler no worker has registered yet).
 */
export function scheduleOf(task: Pick<AdminTask, 'every' | 'pattern' | 'tz'>): Schedule {
  if (task.every !== null) return { kind: 'every', ms: task.every };
  if (task.pattern === null) return { kind: 'unscheduled' };
  const utc = task.tz === null || task.tz === 'UTC' || task.tz === 'Etc/UTC';
  const parts = task.pattern.trim().split(/\s+/);
  if (utc && parts.length === 5) {
    const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
    const minute = FIELD.test(m) ? Number(m) : NaN;
    const hour = FIELD.test(h) ? Number(h) : NaN;
    if (minute >= 0 && minute < 60 && dom === '*' && mon === '*') {
      if (h === '*' && dow === '*') return { kind: 'hourly', minute };
      if (hour >= 0 && hour < 24) {
        if (dow === '*') return { kind: 'daily', hour, minute };
        if (/^[0-7]$/.test(dow)) return { kind: 'weekly', day: Number(dow) % 7, hour, minute };
      }
    }
  }
  return { kind: 'cron', pattern: task.pattern, utc };
}

/**
 * A time of day as the panel writes every time (`formatTime`, the time of
 * `formatDateTime`: «۳:۱۷», "3:17 AM", "03:17"), in the browser's zone (or
 * `timeZone`), so a schedule reads like the next run beside it.
 */
export function clockOf(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** A weekday's name in the panel's language, in the browser's zone (or `timeZone`). */
export function weekdayOf(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** An hourly cron's minute in the browser's time zone (or `timeZone`): a zone a half hour off UTC moves it («۱۷» is «۴۷» in Tehran). */
export function localMinuteOf(utcMinute: number, now: Date = new Date(), timeZone?: string): number {
  const hour = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), utcMinute);
  const at = new Date(hour < now.getTime() ? hour + 3_600_000 : hour);
  const minute = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: 'numeric', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).formatToParts(at).find((part) => part.type === 'minute');
  return minute ? Number(minute.value) : utcMinute;
}

/** A daily or weekly cron's next moment from `now` (UTC hour and minute, and weekday 0 Sunday). */
export function nextCronAt(schedule: { hour: number; minute: number; day?: number }, now: Date = new Date()): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), schedule.hour, schedule.minute);
  let at = today < now.getTime() ? today + 86_400_000 : today;
  if (schedule.day !== undefined) at += ((schedule.day - new Date(at).getUTCDay() + 7) % 7) * 86_400_000;
  return new Date(at);
}

/**
 * A schedule in words ("Every 30 sec", "Hourly, minute 47", "Daily, 6:47 AM"):
 * an hourly, daily or weekly cron in the browser's time (minute, time of day
 * and weekday), as every other time on the page, the time of day and the
 * hourly "minute 47" never broken across lines (the templates join the word
 * and its number with U+00A0); a cron no rule reads is shown as written.
 */
export function scheduleText(schedule: Schedule, t: Translate, locale: Locale, now: Date = new Date()): string {
  switch (schedule.kind) {
    case 'every':
      return t('jobs.task.every', { duration: formatSpan(schedule.ms / 1000, locale) });
    case 'hourly':
      return t('jobs.task.hourly', { minute: localMinuteOf(schedule.minute, now) });
    case 'daily':
      return t('jobs.task.daily', { time: unbreakable(clockOf(nextCronAt(schedule, now), locale)) });
    case 'weekly': {
      const at = nextCronAt(schedule, now);
      return t('jobs.task.weekly', { day: weekdayOf(at, locale), time: unbreakable(clockOf(at, locale)) });
    }
    case 'cron':
      return schedule.pattern;
    case 'unscheduled':
      return t('jobs.task.notScheduled');
  }
}

/** An hourly, daily or weekly cron as written, in UTC ("Hourly, minute 17 UTC", "3:17 AM UTC", "Sunday 4:41 AM UTC"), for a hover title; null for the others. */
export function scheduleUtc(schedule: Schedule, t: Translate, locale: Locale, now: Date = new Date()): string | null {
  if (schedule.kind === 'hourly') return `${t('jobs.task.hourly', { minute: schedule.minute })} UTC`;
  if (schedule.kind !== 'daily' && schedule.kind !== 'weekly') return null;
  const at = nextCronAt(schedule, now);
  const clock = `${clockOf(at, locale, 'UTC')} UTC`;
  return schedule.kind === 'weekly' ? `${weekdayOf(at, locale, 'UTC')} ${clock}` : clock;
}

// ─── Runs and tones ─────────────────────────────────────────────────────────

export type RunState = 'ok' | 'skipped' | 'retrying' | 'failed';

/** How a task's last run ended: done, done without work (another run held the lease), failed with retries left, or failed. */
export function runState(run: Pick<AdminRun, 'ok' | 'willRetry' | 'summary'>): RunState {
  if (run.ok) return run.summary['leased'] === false ? 'skipped' : 'ok';
  return run.willRetry ? 'retrying' : 'failed';
}

/** A run's own figures (what it made, dropped, held...), without `leased`, which its state already shows. */
export function runFigures(run: Pick<AdminRun, 'summary'>): [string, number | boolean][] {
  return Object.entries(run.summary).filter(([key]) => key !== 'leased');
}

/** The figures a task reports as milliseconds (`<queue>/<name>` → its keys): shown as a length of time. */
const RUN_SPAN_FIGURES: Readonly<Record<string, readonly string[]>> = { 'maint/fields-resync': ['again'] };
/** The figures a task reports as a moment (Unix milliseconds): shown as a date and time. */
const RUN_TIME_FIGURES: Readonly<Record<string, readonly string[]>> = { 'iap/voided': ['fromMs', 'toMs'] };

/** A run figure's words (`jobs.summary.<queue>.<name>.<key>`); one without keeps the key as the job names it. */
export function runFigureLabel(queue: string, name: string, key: string, t: Translate): ShownName {
  const message = `jobs.summary.${queue}.${name}.${key}`;
  return hasMessage(message) ? { name: t(message), mono: false } : { name: key, mono: true };
}

/** A run figure's value in the panel's digits: a length of time later for a span ("2 min later"), a date and time for a moment, yes or no, else a number. */
export function runFigureValue(queue: string, name: string, key: string, value: number | boolean, t: Translate, locale: Locale): string {
  if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
  if (RUN_SPAN_FIGURES[`${queue}/${name}`]?.includes(key)) return t('jobs.summary.later', { duration: unbreakable(formatShortSpan(value, locale)) });
  if (RUN_TIME_FIGURES[`${queue}/${name}`]?.includes(key)) {
    const at = new Date(value);
    if (!Number.isNaN(at.getTime())) return formatDateTime(at.toISOString(), locale);
  }
  return formatNumber(value, locale);
}

export const runTone: Readonly<Record<RunState, 'green' | 'gray' | 'amber' | 'red'>> = { ok: 'green', skipped: 'gray', retrying: 'amber', failed: 'red' };
export const runWords: Readonly<Record<RunState, MessageKey>> = { ok: 'jobs.task.ok', skipped: 'jobs.task.skipped', retrying: 'jobs.task.retrying', failed: 'jobs.task.failed' };

export type Tone = 'green' | 'amber' | 'red';

/** Valkey memory in use: amber from 70 %, red from 90 % (no limit: green). */
export function memoryTone(used: number | null, max: number | null): Tone {
  if (used === null || max === null || max <= 0) return 'green';
  const share = used / max;
  return share >= VALKEY_MEMORY_DANGER ? 'red' : share >= VALKEY_MEMORY_WARN ? 'amber' : 'green';
}

/** A saving queue's delay: the larger of its oldest unsaved entry and its watermark; null when neither is known. */
export function streamDelayMs(stream: Pick<AdminSystemStreams['streams'][number], 'lagMs' | 'watermarkLagMs'>): number | null {
  if (stream.lagMs === null && stream.watermarkLagMs === null) return null;
  return Math.max(stream.lagMs ?? 0, stream.watermarkLagMs ?? 0);
}

export function lagTone(ms: number | null): Tone {
  if (ms === null) return 'green';
  return ms > LAG_DANGER_MS ? 'red' : ms > LAG_WARN_MS ? 'amber' : 'green';
}

/** A partitioned table's state: red with no partition for now, amber with fewer made ahead than planned or an old transaction age. */
export function partitionTone(parent: Pick<AdminSystemPartitions['parents'][number], 'current' | 'ahead' | 'premake' | 'maxXidAge'>): Tone {
  if (!parent.current) return 'red';
  if (parent.ahead < parent.premake || parent.maxXidAge >= PARTITION_XID_AGE_WARN) return 'amber';
  return 'green';
}

/** Whether a process's settings are older than the current ones. */
export function behind(cfgVersion: number | null, current: number | null): boolean {
  return cfgVersion !== null && current !== null && cfgVersion < current;
}

/** Processes are listed while heard from within this long (the server leaves older ones out). */
export const PROCESS_STALE_SECONDS = PROCESS_STALE_MS / 1000;

// ─── Numbers ────────────────────────────────────────────────────────────────

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

/** A size in the largest unit that fits (1,024 steps), in the panel's digits and words ("1.5 GB", «۱٫۵ گیگابایت»). */
export function formatBytes(bytes: number, locale: Locale): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // Persian reads the units in words (ICU's short ones are Latin); bytes alone too ("512 bytes").
  const display = locale === 'fa' || unit === 0 ? 'long' : 'short';
  return new Intl.NumberFormat(locale, { style: 'unit', unit: BYTE_UNITS[unit], unitDisplay: display, maximumFractionDigits: unit === 0 || value >= 100 ? 0 : 1 }).format(value);
}

/** A run's length: milliseconds under a second, 0 included ("0 ms", "240 ms"), else as the statistics write it ("12 sec", "3 min"). */
export function formatShortSpan(ms: number, locale: Locale): string {
  if (ms < 1000) return formatMs(Math.min(ms, 999), locale);
  return formatSpan(ms / 1000, locale);
}

/** Milliseconds as such ("4 ms", «۴ میلی‌ثانیه»): a round trip. */
export function formatMs(ms: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 0 }).format(Math.max(0, Math.round(ms)));
}

/** A probe's round trip in whole milliseconds; 0 is what the server answers for anything under 1 ms ("<1 ms", «کمتر از ۱ میلی‌ثانیه»). */
export function formatLatency(ms: number, locale: Locale, t: Translate): string {
  return ms < 1 ? t('jobs.health.under', { value: formatMs(1, locale) }) : formatMs(ms, locale);
}

/** A share in whole percents; anything under 1 % reads "<1%" («کمتر از ۱٪»), never a rounded 0 % or 1 %. */
export function formatShare(share: number, locale: Locale, t: Translate): string {
  const percent = (value: number) => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(value);
  return share < 0.01 ? t('jobs.health.under', { value: percent(0.01) }) : percent(share);
}

/** A length of months or days in words ("12 months", «۱۲ ماه»). */
export function formatPeriodLength(value: number, unit: 'month' | 'day', locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 0 }).format(value);
}
