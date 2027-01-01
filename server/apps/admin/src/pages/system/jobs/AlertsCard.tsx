import {
  ALERT_API_REPORT_MS,
  ALERT_CODES_NUMBERS,
  ALERT_CODES_WINDOW_MS,
  ALERT_CRASH_LINE,
  ALERT_DB_DOWN_CHECKS,
  ALERT_DEAD_LETTER_WINDOW_MS,
  ALERT_DISK_LINE,
  ALERT_JOBS_FAILED_LINE,
  ALERT_JOBS_FAILED_WINDOW_MS,
  ALERT_KV_MEMORY_LINE,
  ALERT_PARTITION_DROP_LATE_MS,
  ALERT_PARTITION_XID_AGE_MARGIN,
  ALERT_PARTITIONS_AHEAD_MIN,
  ALERT_STORE_ACK_LATE_MS,
  ALERT_STREAM_LAG_CHECKS,
  ALERT_STREAM_WAITING_LINE,
  ALERT_TESTS_PER_HOUR,
  ALERT_WB_DELIVERIES_LINE,
  ALERT_WB_FLUSH_LATE_MS,
  ALERT_WB_STREAM_BYTES_LINE,
  ALERT_WORKER_BEAT_MS,
  BACKUP_LATE_MS,
  REPORT_ANSWER_HOURS,
  RESTORE_DRILL_LATE_MS,
  alertMuteHours,
  type AdminSystemAlerts,
  type AlertChannelName,
  type AlertKind,
  type AlertMuteHours,
  type Locale,
} from '@app/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { Bell, BellOff, RefreshCw, Send } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardBody } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Segmented } from '@/components/ui/segmented';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDateTime, formatNumber, formatTime, listOf, unbreakable } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { alertFailureText, muteAlert, sendAlertTest, systemKeys } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { CardQuery, Fact, SystemCard } from './parts';

/** The variables that set a channel up, named in the hint (their values are never shown). */
const VARIABLES = { telegram: 'ALERT_TELEGRAM_BOT_TOKEN', chat: 'ALERT_TELEGRAM_CHAT_ID', webhook: 'ALERT_WEBHOOK_URL' } as const;

const CHANNEL_NAME: Readonly<Record<AlertChannelName, MessageKey>> = {
  telegram: 'jobs.alerts.channel.telegram',
  webhook: 'jobs.alerts.channel.webhook',
};

const KIND_NAME: Readonly<Record<AlertKind, MessageKey>> = {
  worker_down: 'jobs.alerts.kind.worker_down',
  kv_memory: 'jobs.alerts.kind.kv_memory',
  backup: 'jobs.alerts.kind.backup',
  dead_letters: 'jobs.alerts.kind.dead_letters',
  stream_lag: 'jobs.alerts.kind.stream_lag',
  partitions: 'jobs.alerts.kind.partitions',
  jobs_failed: 'jobs.alerts.kind.jobs_failed',
  kv_down: 'jobs.alerts.kind.kv_down',
  reports_overdue: 'jobs.alerts.kind.reports_overdue',
  photos_waiting: 'jobs.alerts.kind.photos_waiting',
  restore_drill: 'jobs.alerts.kind.restore_drill',
  db_down: 'jobs.alerts.kind.db_down',
  write_behind_stuck: 'jobs.alerts.kind.write_behind_stuck',
  store_ack: 'jobs.alerts.kind.store_ack',
  partition_xid_age: 'jobs.alerts.kind.partition_xid_age',
  app_crash: 'jobs.alerts.kind.app_crash',
  brake: 'jobs.alerts.kind.brake',
  danger: 'jobs.alerts.kind.danger',
  codes_not_sent: 'jobs.alerts.kind.codes_not_sent',
  disk: 'jobs.alerts.kind.disk',
  api_down: 'jobs.alerts.kind.api_down',
};

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

type KindEntry = AdminSystemAlerts['kinds'][number];

/** A kind's name; one this panel does not know yet (a newer server) shows as it is sent. */
function kindName(kind: string, t: Translate): string {
  const key = (KIND_NAME as Readonly<Record<string, MessageKey | undefined>>)[kind];
  return key !== undefined && hasMessage(key) ? t(key) : kind;
}

/**
 * Each kind's line, with the figures the checker uses (a count before a noun as a number, for its plural form);
 * partition_xid_age's comes from the server (its autovacuum_freeze_max_age), photos_waiting's from the photo rules (0: off);
 * none for a kind this panel does not know.
 */
function kindLine(entry: KindEntry, t: Translate, locale: Locale): string {
  const minutes = (ms: number) => Math.round(ms / MINUTE_MS);
  const kind: string = entry.kind;
  switch (kind as AlertKind) {
    case 'worker_down':
      return t('jobs.alerts.line.worker_down', { minutes: minutes(ALERT_WORKER_BEAT_MS) });
    case 'kv_memory':
      return t('jobs.alerts.line.kv_memory', { percent: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(ALERT_KV_MEMORY_LINE) });
    case 'backup':
      return t('jobs.alerts.line.backup', { hours: formatNumber(BACKUP_LATE_MS / HOUR_MS, locale) });
    case 'dead_letters':
      return t('jobs.alerts.line.dead_letters', { minutes: minutes(ALERT_DEAD_LETTER_WINDOW_MS) });
    case 'stream_lag':
      return t('jobs.alerts.line.stream_lag', { count: formatNumber(ALERT_STREAM_WAITING_LINE, locale), checks: formatNumber(ALERT_STREAM_LAG_CHECKS, locale) });
    case 'partitions':
      return t('jobs.alerts.line.partitions', { count: ALERT_PARTITIONS_AHEAD_MIN, days: Math.round(ALERT_PARTITION_DROP_LATE_MS / DAY_MS) });
    case 'jobs_failed':
      return t('jobs.alerts.line.jobs_failed', { count: ALERT_JOBS_FAILED_LINE, minutes: minutes(ALERT_JOBS_FAILED_WINDOW_MS) });
    case 'kv_down':
      return t('jobs.alerts.line.kv_down');
    case 'reports_overdue':
      return t('jobs.alerts.line.reports_overdue', { hours: REPORT_ANSWER_HOURS });
    case 'photos_waiting': {
      const line = entry.line ?? null;
      if (line === null) return t('jobs.alerts.line.photos_waiting_unread');
      return line === 0 ? t('jobs.alerts.line.photos_waiting_off') : t('jobs.alerts.line.photos_waiting', { minutes: line });
    }
    case 'restore_drill':
      return t('jobs.alerts.line.restore_drill', { days: Math.round(RESTORE_DRILL_LATE_MS / DAY_MS) });
    case 'db_down':
      return t('jobs.alerts.line.db_down', { checks: ALERT_DB_DOWN_CHECKS });
    case 'write_behind_stuck':
      return t('jobs.alerts.line.write_behind_stuck', {
        count: ALERT_WB_DELIVERIES_LINE,
        minutes: minutes(ALERT_WB_FLUSH_LATE_MS),
        gb: formatNumber(ALERT_WB_STREAM_BYTES_LINE / 1_073_741_824, locale),
      });
    case 'store_ack':
      return t('jobs.alerts.line.store_ack', { hours: Math.round(ALERT_STORE_ACK_LATE_MS / HOUR_MS) });
    case 'partition_xid_age': {
      const margin = formatNumber(ALERT_PARTITION_XID_AGE_MARGIN, locale);
      const line = entry.line ?? null;
      return line === null
        ? t('jobs.alerts.line.partition_xid_age_unread', { margin })
        : t('jobs.alerts.line.partition_xid_age', { count: formatNumber(line, locale), margin });
    }
    case 'app_crash':
      return t('jobs.alerts.line.app_crash', { count: ALERT_CRASH_LINE });
    case 'brake':
      return t('jobs.alerts.line.brake');
    case 'danger':
      return t('jobs.alerts.line.danger');
    case 'codes_not_sent':
      return t('jobs.alerts.line.codes_not_sent', { count: ALERT_CODES_NUMBERS, minutes: ALERT_CODES_WINDOW_MS / MINUTE_MS });
    case 'disk':
      return t('jobs.alerts.line.disk', { percent: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(ALERT_DISK_LINE) });
    case 'api_down':
      return t('jobs.alerts.line.api_down', { minutes: ALERT_API_REPORT_MS / MINUTE_MS });
    default:
      return '';
  }
}

type MuteChoice = `${AlertMuteHours}`;
const MUTE_CHOICES: readonly MuteChoice[] = alertMuteHours.map((hours) => `${hours}` as const);

/**
 * Operational alerts: whether a channel is set up (from the servers'
 * environment; never its values), each channel's last message and last
 * failure, and each condition's state (fine, firing since, muted until)
 * with its last message. With `system.write`, a condition can be muted for
 * 1, 6 or 24 hours and a test message sent. Read every 30 seconds while the
 * tab is visible; nothing in it names a person.
 */
export function AlertsCard({ query, canWrite }: { query: UseQueryResult<AdminSystemAlerts>; canWrite: boolean }) {
  const { t, locale } = useI18n();
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const loaded = query.data !== undefined;
  // A poll that failed while the card still shows its last answer.
  const stale = query.isError && loaded;
  const canTest = canWrite && query.data?.setUp === true;

  async function test() {
    setBusy(true);
    try {
      const result = await sendAlertTest();
      const refused = result.channels.filter((channel) => !channel.ok);
      if (result.sideEffects === 'failed') showToast((t) => t('common.error.unavailable'), 'error');
      else if (refused.length === 0) showToast((t) => t('jobs.alerts.test.sent'));
      else
        showToast(
          (t, lang) => t('jobs.alerts.test.failed', { channels: listOf(refused.map((channel) => `${t(CHANNEL_NAME[channel.name])} (${channel.code === null ? t('common.none') : alertFailureText(channel.code, t)})`), lang) }),
          'error',
          6_000,
        );
      setTesting(false);
    } catch (error) {
      const failure = asApiError(error);
      setTesting(false);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: systemKeys.alerts });
    }
  }

  return (
    <SystemCard
      title={t('jobs.alerts.title')}
      icon={Bell}
      action={
        <>
          {loaded && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', stale ? 'bg-warning-dot' : 'bg-success-dot')} />
              {t('dashboard.updated', { time: formatTime(new Date(query.dataUpdatedAt).toISOString(), locale) })}
            </span>
          )}
          {canTest && (
            <Button variant="outline" size="sm" onClick={() => setTesting(true)} aria-label={t('jobs.alerts.test')} title={t('jobs.alerts.test')}>
              <Send aria-hidden="true" />
              <span className="hidden sm:inline">{t('jobs.alerts.test')}</span>
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label={t('jobs.alerts.refresh')} title={t('jobs.alerts.refresh')} disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className={cn(query.isFetching && 'animate-spin')} aria-hidden="true" />
          </Button>
        </>
      }
    >
      <CardQuery query={query}>
        {(data) =>
          data.setUp ? (
            <>
              <Channels data={data} />
              <Kinds data={data} canWrite={canWrite} />
            </>
          ) : (
            <NotSetUp />
          )
        }
      </CardQuery>
      <ConfirmDialog
        open={testing}
        onOpenChange={(open) => !open && !busy && setTesting(false)}
        title={t('jobs.alerts.test.title')}
        description={t('jobs.alerts.test.body', { count: ALERT_TESTS_PER_HOUR })}
        confirmLabel={t('jobs.alerts.test')}
        busy={busy}
        onConfirm={() => void test()}
      />
    </SystemCard>
  );
}

function NotSetUp() {
  const { t } = useI18n();
  return (
    <CardBody className="grid gap-4">
      <div className="flex items-start gap-2.5">
        <IconChip icon={BellOff} tone="neutral" size="sm" />
        <div className="grid min-w-0 gap-0.5 pt-0.5">
          <p data-state="not-set-up" className="text-sm font-semibold">
            {t('jobs.alerts.notSetUp')}
          </p>
          <p className="text-xs text-muted-foreground">
            <Worded text={(say) => say('jobs.alerts.notSetUp.hint', VARIABLES)} />
          </p>
        </div>
      </div>
    </CardBody>
  );
}

/** Each channel: set up or not, its last message and its last failure. */
function Channels({ data }: { data: AdminSystemAlerts }) {
  const { t, locale } = useI18n();
  return (
    <CardBody>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
        {data.channels.map((channel) => (
          <Fact key={channel.name} label={t(CHANNEL_NAME[channel.name])}>
            <span className="grid justify-items-start gap-1" data-channel={channel.name}>
              <Badge variant={channel.setUp ? 'success' : 'muted'} dot>
                {t(channel.setUp ? 'jobs.alerts.channel.on' : 'jobs.alerts.channel.off')}
              </Badge>
              {channel.setUp && (
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {channel.lastSentAt === null ? t('jobs.alerts.channel.neverSent') : t('jobs.alerts.channel.lastSent', { when: unbreakable(formatDateTime(channel.lastSentAt, locale)) })}
                </span>
              )}
              {channel.setUp && channel.lastFailure !== null && (
                <span className="text-xs font-normal text-destructive">
                  {t('jobs.alerts.channel.lastFailure', { when: unbreakable(formatDateTime(channel.lastFailure.at, locale)), why: alertFailureText(channel.lastFailure.code, t) })}
                </span>
              )}
            </span>
          </Fact>
        ))}
      </dl>
    </CardBody>
  );
}

/** Each condition, its line, its state and its last message; with `system.write`, its mute. */
function Kinds({ data, canWrite }: { data: AdminSystemAlerts; canWrite: boolean }) {
  const { t, locale } = useI18n();
  const [muting, setMuting] = useState<AlertKind | null>(null);
  const [hours, setHours] = useState<MuteChoice>('1');
  const [busy, setBusy] = useState(false);

  async function mute() {
    if (!muting) return;
    setBusy(true);
    try {
      const result = await muteAlert(muting, Number(hours) as AlertMuteHours);
      if (result.sideEffects === 'failed') showToast((t) => t('common.error.unavailable'), 'error');
      else showToast((t, lang) => t('jobs.alerts.mute.done', { when: formatDateTime(result.mutedUntil, lang) }));
      setMuting(null);
    } catch (error) {
      const failure = asApiError(error);
      setMuting(null);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: systemKeys.alerts });
    }
  }

  return (
    <div className="min-w-0">
      <Table containerClassName={cn('border-t')}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t('jobs.alerts.col.kind')}</TableHead>
            <TableHead className="hidden sm:table-cell">{t('jobs.alerts.col.state')}</TableHead>
            <TableHead className="hidden md:table-cell">{t('jobs.alerts.col.lastSent')}</TableHead>
            {canWrite && (
              <TableHead className="w-12">
                <span className="sr-only">{t('common.actions')}</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.kinds.map((entry) => {
            const name = kindName(entry.kind, t);
            const lastSent = entry.lastSentAt === null ? t('common.none') : unbreakable(formatDateTime(entry.lastSentAt, locale));
            const state = (
              <>
                <Badge variant={entry.state === 'firing' ? 'destructive' : 'success'} dot>
                  {entry.state === 'firing' && entry.since !== null ? t('jobs.alerts.state.firing', { when: unbreakable(formatDateTime(entry.since, locale)) }) : t('jobs.alerts.state.fine')}
                </Badge>
                {entry.mutedUntil !== null && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <BellOff className="size-3.5" aria-hidden="true" />
                    {t('jobs.alerts.mutedUntil', { when: unbreakable(formatDateTime(entry.mutedUntil, locale)) })}
                  </span>
                )}
              </>
            );
            return (
              <TableRow key={entry.kind} data-kind={entry.kind} data-state={entry.state}>
                <TableCell className="max-w-80">
                  <span className="grid justify-items-start gap-0.5">
                    <span className="font-semibold">{name}</span>
                    {(() => {
                      const line = kindLine(entry, t, locale);
                      return line ? <span className="text-xs whitespace-normal text-muted-foreground">{line}</span> : null;
                    })()}
                    {/* On a phone the state sits here, below md the last message too (their columns are hidden). */}
                    <span className="my-1 grid justify-items-start gap-1 sm:hidden">{state}</span>
                    <span className="text-xs text-muted-foreground md:hidden">
                      {t('jobs.alerts.col.lastSent')} <span className="text-foreground">{lastSent}</span>
                    </span>
                  </span>
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <span className="grid justify-items-start gap-1">{state}</span>
                </TableCell>
                <TableCell className={cn('hidden text-sm whitespace-nowrap md:table-cell', entry.lastSentAt === null ? 'text-muted-foreground' : 'text-secondary-foreground')}>{lastSent}</TableCell>
                {canWrite && (
                  <TableCell className="text-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setHours('1');
                        setMuting(entry.kind);
                      }}
                      aria-label={t('jobs.alerts.muteOf', { kind: name })}
                      title={t('jobs.alerts.muteOf', { kind: name })}
                    >
                      <BellOff aria-hidden="true" />
                      <span className="hidden xl:inline">{t('jobs.alerts.mute')}</span>
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={muting !== null}
        onOpenChange={(open) => !open && !busy && setMuting(null)}
        title={muting ? t('jobs.alerts.mute.title', { kind: kindName(muting, t) }) : ''}
        description={t('jobs.alerts.mute.body')}
        confirmLabel={t('jobs.alerts.mute')}
        busy={busy}
        onConfirm={() => void mute()}
      >
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t('jobs.alerts.mute.for')}</span>
          <Segmented label={t('jobs.alerts.mute.for')} value={hours} options={MUTE_CHOICES} text={(option) => t('jobs.audit.hours', { count: Number(option) })} onChange={setHours} />
        </div>
      </ConfirmDialog>
    </div>
  );
}
