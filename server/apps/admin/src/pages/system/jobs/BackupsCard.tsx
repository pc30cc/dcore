import {
  backupOnlyHere,
  BACKUP_LATE_MS,
  RESTORE_DRILL_LATE_MS,
  type AdminBackupRun,
  type AdminKvCopy,
  type AdminRestoreDrill,
  type AdminSystemBackups,
  type BackupOutcome,
  type BackupState,
  type KvBackupOutcome,
  type RestoreDrillState,
} from '@app/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleDashed, Clock, DatabaseBackup, RefreshCw, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardBody } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Worded } from '@/i18n/Worded';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, formatTime, unbreakable } from '@/lib/format';
import { formatBytes, formatPeriodLength, formatShortSpan, type Tone } from '@/lib/system';
import { cn } from '@/lib/utils';
import { BackupCopies, BackupStateBadge } from '@/pages/app/storage/parts';
import { CardQuery, Fact, SystemCard, TONE_TEXT } from './parts';

/** The scheduled task that writes the runs (the database container's nightly job). */
const TASK = 'pg-backup';

/** A run's result as a pill: done green; written and uploaded but old copies left amber; no usable off-site copy or none at all red. */
const OUTCOME_BADGE: Readonly<Record<BackupOutcome, 'success' | 'warning' | 'destructive'>> = {
  done: 'success',
  not_written: 'destructive',
  upload_failed: 'destructive',
  offsite_settings: 'destructive',
  offsite_kept: 'warning',
  prune_failed: 'warning',
};

const STATE_ICON: Readonly<Record<BackupState, LucideIcon>> = { ok: CircleCheck, late: Clock, failing: CircleAlert, never: CircleDashed };

/** The newest restore drill as a pill: done green, done but over 35 days ago amber, any other end red. */
const DRILL_BADGE: Readonly<Record<RestoreDrillState, 'success' | 'warning' | 'destructive'>> = { ok: 'success', late: 'warning', failing: 'destructive' };

/** The newest kv-core copy run as a pill: as a backup run's, and grey while it found no place to upload to. */
const KV_COPY_BADGE: Readonly<Record<KvBackupOutcome, 'success' | 'warning' | 'destructive' | 'muted'>> = {
  ...OUTCOME_BADGE,
  not_set_up: 'muted',
};

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The state's tone: a failing run that still wrote and uploaded its copy (old copies left) is amber, any other failure red. */
function stateTone(data: AdminSystemBackups, onlyHere: boolean): Tone {
  if (data.state === 'ok') return onlyHere ? 'amber' : 'green';
  if (data.state === 'failing') return OUTCOME_BADGE[data.runs[0]?.outcome ?? 'not_written'] === 'warning' ? 'amber' : 'red';
  return 'amber';
}

/**
 * The nightly database backups (pg-backup's runs): whether they are up to
 * date, late or failing, the last good backup (when, its size, its off-site
 * copy), how long copies are kept, the storage pool's stores that take a
 * copy of each (for the owner by name: their newest copy, its size and
 * state; for the other roles one line: how many, the worst state), the
 * newest restore drill (when, how it ended, the backup's age then, how long
 * the restore took) and the newest kv-core copy run (when, how it ended, its
 * size, or not set up), and the newest runs. Read every 5 minutes while the
 * tab is visible; its own "Updated" and Refresh beside the page's. Nothing in
 * it names a person.
 */
export function BackupsCard({ query }: { query: UseQueryResult<AdminSystemBackups> }) {
  const { t, locale } = useI18n();
  const loaded = query.data !== undefined;
  // A poll that failed while the card still shows its last answer.
  const stale = query.isError && loaded;
  return (
    <SystemCard
      title={t('jobs.backups.title')}
      icon={DatabaseBackup}
      action={
        <>
          {loaded && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', stale ? 'bg-warning-dot' : 'bg-success-dot')} />
              {t('dashboard.updated', { time: formatTime(new Date(query.dataUpdatedAt).toISOString(), locale) })}
            </span>
          )}
          <Button variant="ghost" size="icon" aria-label={t('jobs.backups.refresh')} title={t('jobs.backups.refresh')} disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className={cn(query.isFetching && 'animate-spin')} aria-hidden="true" />
          </Button>
        </>
      }
    >
      <CardQuery query={query}>
        {(data) => (
          <>
            <Summary data={data} />
            <Checks data={data} />
            {data.stores !== undefined && data.stores.length > 0 && <Stores stores={data.stores} />}
            {data.stores === undefined && data.storesSummary !== undefined && data.storesSummary.count > 0 && <StoresSummary summary={data.storesSummary} />}
            {data.runs.length > 0 && <Runs runs={data.runs} />}
          </>
        )}
      </CardQuery>
    </SystemCard>
  );
}

function Summary({ data }: { data: AdminSystemBackups }) {
  const { t, locale } = useI18n();
  const onlyHere = backupOnlyHere(data);
  const tone = stateTone(data, onlyHere);
  const newest = data.runs[0];
  const kept = formatPeriodLength(data.keepDays, 'day', locale);
  // The last good run's size and off-site copy, when it is among the runs listed (the newest 30).
  const lastGood = data.lastSuccessAt === undefined ? undefined : data.runs.find((run) => run.outcome === 'done' && run.finishedAt === data.lastSuccessAt);
  const line =
    data.state === 'late' && data.lastSuccessAt !== undefined
      ? t('jobs.backups.state.late', { when: formatDateTime(data.lastSuccessAt, locale) })
      : data.state === 'failing' && newest !== undefined && newest.outcome !== 'done'
        ? t('jobs.backups.state.failing', { why: t(`jobs.backups.why.${newest.outcome}`) })
        : data.state === 'never'
          ? t('jobs.backups.state.never')
          : t(onlyHere ? 'jobs.backups.state.onlyHere' : 'jobs.backups.state.ok');
  return (
    <CardBody className="grid gap-4">
      <div className="flex items-start gap-2.5">
        <IconChip icon={STATE_ICON[data.state]} tone={tone} size="sm" />
        <div className="grid min-w-0 gap-0.5 pt-0.5">
          <p data-state={data.state} className={cn('text-sm font-semibold', TONE_TEXT[tone])}>
            {line}
          </p>
          {onlyHere && <p className="text-xs text-muted-foreground">{t('jobs.backups.onlyHere.hint')}</p>}
          {data.state === 'never' && (
            <p className="text-xs text-muted-foreground">
              <Worded text={(say) => say('jobs.backups.never.hint', { task: TASK })} />
            </p>
          )}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 sm:grid-cols-4">
        <Fact label={t('jobs.backups.lastGood')}>{data.lastSuccessAt === undefined ? t('jobs.backups.lastGood.none') : unbreakable(formatDateTime(data.lastSuccessAt, locale))}</Fact>
        <Fact label={t('jobs.backups.col.size')}>{lastGood?.sizeBytes === undefined ? t('common.none') : formatBytes(lastGood.sizeBytes, locale)}</Fact>
        <Fact label={t('jobs.backups.col.offsite')}>{lastGood === undefined ? t('common.none') : t(`jobs.backups.offsite.${lastGood.offsite}`)}</Fact>
        <Fact label={t('jobs.backups.kept')}>{kept}</Fact>
      </dl>
    </CardBody>
  );
}

/**
 * Two lines: the newest restore drill (when it finished, how it ended, how
 * old the backup it restored was when it began, how long the restore took)
 * and the newest kv-core copy run (when, how it ended, its size; "no copy
 * yet" while none ran, "not set up" when it found no place to upload to). An
 * answer from before these fields draws neither; a kv-core copy that could
 * not be read, a dash.
 */
function Checks({ data }: { data: AdminSystemBackups }) {
  const { t } = useI18n();
  if (data.drill === undefined && data.kvCopy === undefined) return null;
  return (
    <CardBody className="border-t" data-slot="backup-checks">
      <dl className="grid gap-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-line="drill">
          <dt className="text-sm text-muted-foreground">{t('jobs.backups.drill')}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">{data.drill === undefined || data.drill === null ? t('jobs.backups.drill.none') : <DrillLine drill={data.drill} />}</dd>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-line="kv-copy">
          <dt className="text-sm text-muted-foreground">{t('jobs.backups.kvCopy')}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {data.kvCopy === undefined
              ? t('common.none')
              : data.kvCopy === null
                ? t('jobs.backups.kvCopy.none')
                : data.kvCopy.state === 'not_set_up'
                  ? t('jobs.backups.kvCopy.outcome.not_set_up')
                  : <KvCopyLine copy={data.kvCopy} />}
          </dd>
        </div>
      </dl>
    </CardBody>
  );
}

function DrillLine({ drill }: { drill: AdminRestoreDrill }) {
  const { t, locale } = useI18n();
  return (
    <>
      <span className="whitespace-nowrap">{unbreakable(formatDateTime(drill.finishedAt, locale))}</span>
      <Badge variant={DRILL_BADGE[drill.state]} dot>
        {drill.state === 'late' ? t('jobs.backups.drill.late', { days: Math.round(RESTORE_DRILL_LATE_MS / DAY_MS) }) : t(`jobs.backups.drill.outcome.${drill.outcome}`)}
      </Badge>
      {drill.backupAt !== undefined && (
        <span className="whitespace-nowrap">{t('jobs.backups.drill.backupAge', { age: formatShortSpan(Math.max(0, Date.parse(drill.startedAt) - Date.parse(drill.backupAt)), locale) })}</span>
      )}
      {drill.restoreMs !== undefined && <span className="whitespace-nowrap">{t('jobs.backups.drill.took', { span: formatShortSpan(drill.restoreMs, locale) })}</span>}
    </>
  );
}

function KvCopyLine({ copy }: { copy: AdminKvCopy }) {
  const { t, locale } = useI18n();
  return (
    <>
      <span className="whitespace-nowrap">{unbreakable(formatDateTime(copy.at, locale))}</span>
      <Badge variant={copy.state === 'late' ? 'warning' : KV_COPY_BADGE[copy.outcome]} dot>
        {copy.state === 'late' ? t('jobs.backups.kvCopy.late', { hours: formatNumber(BACKUP_LATE_MS / HOUR_MS, locale) }) : t(`jobs.backups.kvCopy.outcome.${copy.outcome}`)}
      </Badge>
      {copy.sizeBytes !== undefined && <span className="whitespace-nowrap">{formatBytes(copy.sizeBytes, locale)}</span>}
    </>
  );
}

/** The stores marked for the backup copies, by id: each one's newest copy (its run's time), size and state. */
function Stores({ stores }: { stores: NonNullable<AdminSystemBackups['stores']> }) {
  const { t } = useI18n();
  return (
    <CardBody className="grid gap-2.5 border-t" data-slot="backup-stores">
      <h3 className="text-sm font-semibold">{t('jobs.backups.stores')}</h3>
      <ul className="grid gap-3">
        {stores.map((store) => (
          <li key={store.memberId} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5" data-member={store.memberId}>
            <bdi className="min-w-0 text-sm font-medium break-words">{store.name}</bdi>
            <BackupCopies backups={store} />
          </li>
        ))}
      </ul>
    </CardBody>
  );
}

/** For the roles other than the owner: how many stores take a copy and the worst of their states, no store named. */
function StoresSummary({ summary }: { summary: NonNullable<AdminSystemBackups['storesSummary']> }) {
  const { t } = useI18n();
  return (
    <CardBody className="grid gap-2.5 border-t" data-slot="backup-stores-summary">
      <h3 className="text-sm font-semibold">{t('jobs.backups.stores')}</h3>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <span>{t('jobs.backups.storesCount', { count: summary.count })}</span>
        {summary.worst !== null && <BackupStateBadge state={summary.worst} />}
      </p>
    </CardBody>
  );
}

/** The newest runs, newest first; the table scrolls inside the card (sideways, and down past its capped height under a header kept on top). */
function Runs({ runs }: { runs: readonly AdminBackupRun[] }) {
  const { t, locale } = useI18n();
  return (
    <div className="min-w-0">
      <Table containerClassName={cn('max-h-[28rem] overflow-y-auto border-t')}>
        <TableHeader className="sticky top-0 z-10">
          <TableRow className="hover:bg-transparent">
            <TableHead>{t('jobs.backups.col.finished')}</TableHead>
            <TableHead>{t('jobs.backups.col.took')}</TableHead>
            <TableHead>{t('jobs.backups.col.result')}</TableHead>
            <TableHead className="text-end">{t('jobs.backups.col.size')}</TableHead>
            <TableHead>{t('jobs.backups.col.offsite')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => (
            <TableRow key={`${run.finishedAt}/${run.startedAt}`}>
              <TableCell className="whitespace-nowrap">{unbreakable(formatDateTime(run.finishedAt, locale))}</TableCell>
              <TableCell className="whitespace-nowrap">{formatShortSpan(Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt)), locale)}</TableCell>
              <TableCell>
                <Badge variant={OUTCOME_BADGE[run.outcome]} dot>
                  {t(`jobs.backups.outcome.${run.outcome}`)}
                </Badge>
              </TableCell>
              <TableCell className="text-end whitespace-nowrap">{run.sizeBytes === undefined ? t('common.none') : formatBytes(run.sizeBytes, locale)}</TableCell>
              <TableCell className="whitespace-nowrap">{t(`jobs.backups.offsite.${run.offsite}`)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
