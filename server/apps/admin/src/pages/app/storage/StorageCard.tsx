import type { AdminStorageLive, AdminStoragePool, StorageState } from '@app/shared';
import { ArrowLeft, ArrowRight, HardDrive, History, ShieldOff } from 'lucide-react';
import { Link } from 'react-router';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDateTime } from '@/lib/format';
import { useStoragePool } from '@/lib/storagePool';
import { useNow } from '@/lib/support';
import { NoticeText } from './MemberCard';
import { Line } from './parts';
import { memberName, noticeTone, shownState } from './words';

const DAY_MS = 86_400_000;
const BEHIND: readonly StorageState[] = ['behind', 'copying', 'never', 'walkNeeded', 'heldWait'];
const ATTENTION: readonly StorageState[] = ['needsTest', 'unreadable', 'unreachable'];

const needsAttention = (m: AdminStoragePool['members'][number]) => m.state !== null && ATTENTION.includes(m.state);

/**
 * The pool in a few words: the primary, how many stores are in sync,
 * starting, behind, off or need the owner (each counted once: one that
 * needs the owner is not also counted as off), and the deletes pending.
 */
function poolSummary(pool: AdminStoragePool) {
  const others = pool.members.filter((m) => m.id !== pool.primaryId && m.role !== 'retired');
  const primary = pool.members.find((m) => m.id === pool.primaryId);
  return {
    primary,
    synced: others.filter((m) => shownState(m) === 'synced').length,
    // A store that is on and starting is counted apart (its processes have not loaded the turn-on yet).
    starting: others.filter((m) => shownState(m) === 'starting').length,
    behind: others.filter((m) => {
      const state = shownState(m);
      return state !== null && state !== 'starting' && BEHIND.includes(state);
    }).length,
    attention: pool.members.filter((m) => needsAttention(m)).length,
    off: others.filter((m) => m.role === 'off' && !needsAttention(m)).length,
    pending: pool.members.reduce((sum, m) => sum + (m.pendingDeletes?.count ?? 0), 0),
  };
}

/** Deletes waiting more than 7 (or 30) days, by member names: the red banner of D27. */
function AlertLine({ alert, nowMs }: { alert: readonly { id: number; name: string; since: string }[]; nowMs: number }) {
  const { t, locale } = useI18n();
  const week = alert.filter((a) => nowMs - Date.parse(a.since) > 7 * DAY_MS);
  if (week.length === 0) return null;
  const month = week.filter((a) => nowMs - Date.parse(a.since) > 30 * DAY_MS);
  const names = (month.length > 0 ? month : week).map((a) => memberName(a, t)).join(locale === 'fa' ? '، ' : ', ');
  return (
    <Line tone="red">
      <Worded text={(t) => t(month.length > 0 ? 'storage.alert.month' : 'storage.alert.week', { names })} />
    </Line>
  );
}

/**
 * `/app/providers`' storage card for the owner: the primary, the other
 * stores' states in a line, the pending deletes, the 7- and 30-day banner,
 * the second factor off, and the way to the storage page.
 */
export function StorageCard({ nowMs }: { nowMs?: number }) {
  const clock = useNow();
  const { t, dir } = useI18n();
  const pool = useStoragePool();
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  return (
    <Card className="gap-0 overflow-hidden py-0" data-slot="storage-card">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <IconChip icon={HardDrive} className="mt-0.5 max-sm:hidden" />
        <div className="grid min-w-0 flex-1 basis-56 gap-2.5">
          {pool.isPending ? (
            <Skeleton aria-hidden="true" className="h-12 rounded-lg" />
          ) : pool.isError ? (
            <LoadError error={pool.error} onRetry={() => void pool.refetch()} />
          ) : (
            <StorageSummary pool={pool.data} nowMs={nowMs ?? clock} />
          )}
        </div>
        <Button variant="outline" size="sm" className="ms-auto shrink-0" asChild>
          <Link to="/app/providers/storage">
            {t('storage.manage')}
            <Arrow aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </Card>
  );
}

function StorageSummary({ pool, nowMs }: { pool: AdminStoragePool; nowMs: number }) {
  const { t } = useI18n();
  const s = poolSummary(pool);
  return (
    <>
      {s.primary && (
        <p className="min-h-8 content-center font-medium">
          <Worded text={(t) => t('storage.summary.primary', { name: memberName(s.primary!, t) })} />
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {s.synced > 0 && (
          <Badge variant="success" dot>
            {t('storage.summary.synced', { count: s.synced })}
          </Badge>
        )}
        {s.starting > 0 && (
          <Badge variant="info" dot>
            {t('storage.summary.starting', { count: s.starting })}
          </Badge>
        )}
        {s.behind > 0 && (
          <Badge variant="warning" dot>
            {t('storage.summary.behind', { count: s.behind })}
          </Badge>
        )}
        {s.attention > 0 && (
          <Badge variant="destructive" dot>
            {t('storage.summary.attention', { count: s.attention })}
          </Badge>
        )}
        {s.off > 0 && <Badge variant="muted">{t('storage.summary.off', { count: s.off })}</Badge>}
        {s.pending > 0 && <Badge variant="outline">{t('storage.summary.pending', { count: s.pending })}</Badge>}
      </div>
      <AlertLine alert={pool.alert} nowMs={nowMs} />
      {pool.flags.mfaOff && (
        <Line tone="red" icon={ShieldOff}>
          {t('storage.mfaOff')}
        </Line>
      )}
    </>
  );
}

/** The dashboard health card's storage lines for the owner: deletes waiting too long, a moved deployment store, recent changes. */
export function StorageHealth({ storage, nowMs }: { storage: AdminStorageLive; nowMs?: number }) {
  const clock = useNow();
  const { t, locale } = useI18n();
  const recent = storage.recent.slice(0, 5);
  if (storage.alert.length === 0 && storage.notices.length === 0 && recent.length === 0) return null;
  return (
    <div className="grid gap-2" data-slot="storage-health">
      <div className="text-xs font-semibold text-muted-foreground">{t('storage.title')}</div>
      <AlertLine alert={storage.alert} nowMs={nowMs ?? clock} />
      {storage.notices.map((notice) => (
        <Line key={`${notice.memberId}-${notice.code}`} tone={noticeTone(notice.code)}>
          <NoticeText code={notice.code} count={notice.count} />
        </Line>
      ))}
      {recent.length > 0 && (
        <div className="grid gap-1.5 border-t pt-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <History className="size-3.5" aria-hidden="true" />
            {t('storage.recent')}
          </div>
          <ul className="grid gap-1 text-sm">
            {recent.map((entry) => (
              <li key={`${entry.at}-${entry.action}-${entry.memberName}`} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0">
                  <Worded text={(t) => t(`storage.recent.${entry.action}`, { name: entry.memberName })} />
                </span>
                <span className="text-xs text-muted-foreground">{formatDateTime(entry.at, locale)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
