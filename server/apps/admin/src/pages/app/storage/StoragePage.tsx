import type { AdminStorageMember, AdminStoragePool } from '@app/shared';
import { ArrowLeft, ArrowRight, HardDrive, Lock, MemoryStick, Plus, ShieldOff, TriangleAlert } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { isOwner } from '@/lib/session';
import { refreshStoragePool, resyncStorageMember, setStorageMemberBackups, setStorageMemberState, storageChanged, useStoragePool } from '@/lib/storagePool';
import { useNow } from '@/lib/support';
import { formatBytes } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { PendingPage } from '../PendingPage';
import { MarkDialog } from './MarkDialog';
import { MemberCard, NoticeText } from './MemberCard';
import { MemberDialog } from './MemberDialog';
import { Line } from './parts';
import { RemoveDialog } from './RemoveDialog';
import { TestDialog } from './TestDialog';
import { TurnOnDialog } from './TurnOnDialog';
import { memberName, noticeTone, type MemberAction } from './words';

type Open =
  | { kind: 'add' }
  | { kind: 'edit' | 'test' | 'on' | 'off' | 'mark'; member: AdminStorageMember }
  | { kind: 'remove'; member: AdminStorageMember; mode?: 'wiped' | 'same_store' };

const DAY_MS = 86_400_000;

/**
 * `/app/providers/storage` (the owner only): the deployment's store, the
 * primary, first, then every store added here, each a card. Under the head,
 * the lines that need the owner: the second factor off, the deployment's
 * switches, deletes waiting too long (7 and 30 days), the primary's notices,
 * the repair lists' memory. A store's database backup copies are switched
 * on its card. The page reads the pool again every 10 s while a
 * walk runs or a store is being emptied, and after every change.
 */
export function StoragePage() {
  const { t } = useI18n();
  const { me } = useSession();
  const owner = isOwner(me);
  const pool = useStoragePool({ enabled: owner });
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  // The store whose database backups switch is being saved.
  const [backupsBusy, setBackupsBusy] = useState<number | null>(null);
  // The dialogs open from page state (no trigger of their own): focus goes back to the button that opened one, or on a
  // phone to its card's menu button (the menu item is gone by then). A dialog handed over to the next keeps it.
  const opener = useRef<HTMLElement | null>(null);
  const openRef = useRef<Open | null>(null);
  openRef.current = open;
  const remember = (memberId?: number) => {
    const active = document.activeElement;
    const fromMenu = active instanceof HTMLElement && active.closest('[role="menu"]') !== null;
    opener.current = fromMenu && memberId !== undefined ? document.querySelector<HTMLElement>(`[data-member-menu="${memberId}"]`) : active instanceof HTMLElement ? active : null;
  };
  const returnFocus = useCallback((event: Event) => {
    const element = opener.current;
    if (openRef.current === null && !element?.isConnected) return;
    event.preventDefault();
    if (openRef.current === null) element?.focus();
  }, []);
  const header = (actions?: ReactNode) => <PageHeader title={t('storage.title')} crumb={t('storage.title')} eyebrow={<BackLink />} actions={actions} />;

  if (!owner) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        {header()}
        <Card className="py-0">
          <EmptyState icon={Lock} title={t('storage.ownerOnly')} />
        </Card>
      </div>
    );
  }
  if (pool.isPending || pool.isError) return <PendingPage title={t('storage.title')} description="" width="max-w-6xl" query={pool} rows={8} />;
  const data = pool.data;
  const others = data.members.filter((m) => m.id !== data.primaryId);

  async function turnOff(member: AdminStorageMember) {
    setBusy(true);
    try {
      await setStorageMemberState(member.id, { baseVersion: member.version, enabled: false });
      showToast((t) => t('common.saved'));
      setOpen(null);
    } catch (error) {
      setOpen(null);
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
      } else showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  async function resync(member: AdminStorageMember) {
    try {
      await resyncStorageMember(member.id, member.version);
      showToast((t) => t('storage.resync.started'));
    } catch (error) {
      if (storageChanged(error)) void refreshStoragePool();
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    }
  }

  async function setBackups(member: AdminStorageMember, on: boolean) {
    setBackupsBusy(member.id);
    try {
      await setStorageMemberBackups(member.id, { baseVersion: member.version, on });
      showToast((t) => t(on ? 'storage.backups.turnedOn' : 'storage.backups.turnedOff'));
    } catch (error) {
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
      } else showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBackupsBusy(null);
    }
  }

  function act(action: MemberAction, member: AdminStorageMember) {
    remember(member.id);
    switch (action) {
      case 'resync':
        void resync(member);
        return;
      case 'remove':
        setOpen({ kind: 'remove', member });
        return;
      case 'wiped':
        setOpen({ kind: 'remove', member, mode: 'wiped' });
        return;
      case 'sameStore':
        setOpen({ kind: 'remove', member, mode: 'same_store' });
        return;
      default:
        setOpen({ kind: action, member });
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {header(
        <Button
          gradient
          onClick={() => {
            remember();
            setOpen({ kind: 'add' });
          }}
        >
          <Plus aria-hidden="true" />
          {t('storage.add')}
        </Button>,
      )}
      <PoolLines pool={data} />
      <div className="grid gap-4" data-slot="members">
        {data.members.map((member) => (
          <MemberCard key={member.id} member={member} pool={data} onAction={act} onBackups={(m, on) => void setBackups(m, on)} backupsBusy={backupsBusy === member.id} />
        ))}
      </div>
      {others.length === 0 && (
        <Card className="py-0">
          <EmptyState
            icon={HardDrive}
            title={t('storage.empty')}
            action={
              <Button
                variant="outline"
                onClick={() => {
                  remember();
                  setOpen({ kind: 'add' });
                }}
              >
                <Plus aria-hidden="true" />
                {t('storage.add')}
              </Button>
            }
          />
        </Card>
      )}

      {open?.kind === 'add' && (
        <MemberDialog
          insecure={data.flags.insecure}
          onCloseAutoFocus={returnFocus}
          onClose={() => setOpen(null)}
          onSaved={(member, test) => setOpen(test ? { kind: 'test', member } : null)}
        />
      )}
      {open?.kind === 'edit' && (
        <MemberDialog
          key={open.member.id}
          member={open.member}
          insecure={data.flags.insecure}
          onCloseAutoFocus={returnFocus}
          onClose={() => setOpen(null)}
          onSaved={(member, test) => setOpen(test ? { kind: 'test', member } : null)}
        />
      )}
      {open?.kind === 'test' && (
        <TestDialog key={`test-${open.member.id}`} member={open.member} onCloseAutoFocus={returnFocus} onClose={() => setOpen(null)} onTurnOn={(member) => setOpen({ kind: 'on', member })} />
      )}
      {open?.kind === 'on' && <TurnOnDialog member={open.member} photoEstimate={data.photoEstimate} onCloseAutoFocus={returnFocus} onClose={() => setOpen(null)} />}
      {open?.kind === 'mark' && <MarkDialog member={open.member} onCloseAutoFocus={returnFocus} onClose={() => setOpen(null)} />}
      {open?.kind === 'remove' && (
        <RemoveDialog member={open.member} initialMode={open.mode} backupKeepDays={data.flags.backupKeepDays} onCloseAutoFocus={returnFocus} onClose={() => setOpen(null)} />
      )}
      <ConfirmDialog
        open={open?.kind === 'off'}
        onOpenChange={(shown) => !shown && !busy && setOpen(null)}
        title={open?.kind === 'off' ? t('storage.off.title', { name: memberName(open.member, t) }) : ''}
        description={t('storage.off.confirm')}
        confirmLabel={t('storage.action.off')}
        busy={busy}
        onCloseAutoFocus={returnFocus}
        onConfirm={() => open?.kind === 'off' && void turnOff(open.member)}
      />
    </div>
  );
}

function BackLink() {
  const { t, dir } = useI18n();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to="/app/providers" className="inline-flex items-center gap-1.5 rounded-md hover:text-foreground">
      <Arrow className="size-3.5" aria-hidden="true" />
      {t('providers.title')}
    </Link>
  );
}

/** The lines under the head: what the deployment allows, deletes waiting too long, the primary's notices, the repair lists' memory. */
export function PoolLines({ pool, nowMs }: { pool: AdminStoragePool; nowMs?: number }) {
  const clock = useNow();
  const now = nowMs ?? clock;
  const { t, locale } = useI18n();
  const named = (ids: readonly { id: number; name: string }[]) => ids.map((m) => memberName(m, t)).join(locale === 'fa' ? '، ' : ', ');
  const week = pool.alert.filter((a) => now - Date.parse(a.since) > 7 * DAY_MS);
  const month = week.filter((a) => now - Date.parse(a.since) > 30 * DAY_MS);
  const lines: ReactNode[] = [];
  if (pool.flags.mfaOff) lines.push(<Line key="mfa" tone="red" icon={ShieldOff}>{t('storage.mfaOff')}</Line>);
  if (month.length > 0) {
    lines.push(
      <Line key="month" tone="red">
        <Worded text={(t) => t('storage.alert.month', { names: named(month) })} />
      </Line>,
    );
  } else if (week.length > 0) {
    lines.push(
      <Line key="week" tone="red">
        <Worded text={(t) => t('storage.alert.week', { names: named(week) })} />
      </Line>,
    );
  }
  for (const member of pool.members) {
    if (member.id !== pool.primaryId && member.role !== 'retired') continue;
    for (const notice of member.notices) {
      lines.push(
        <Line key={`${member.id}-${notice.code}`} tone={noticeTone(notice.code)}>
          <NoticeText code={notice.code} count={notice.count} />
        </Line>,
      );
    }
  }
  if (pool.flags.insecure) lines.push(<Line key="insecure" tone="amber">{t('storage.flags.insecure')}</Line>);
  const facts: string[] = [];
  if (pool.flags.privateAllow > 0) facts.push(t('storage.flags.private', { count: pool.flags.privateAllow }));
  if (pool.memory.repairBytes !== null && pool.members.some((m) => m.repairCount > 0)) facts.push(t('storage.memory.repair', { size: formatBytes(pool.memory.repairBytes, locale) }));
  if (pool.memory.usedBytes !== null && pool.members.some((m) => m.repairCount > 0)) {
    facts.push(
      pool.memory.maxBytes
        ? t('storage.memory.valkey', { used: formatBytes(pool.memory.usedBytes, locale), max: formatBytes(pool.memory.maxBytes, locale) })
        : t('storage.memory.valkeyNoMax', { used: formatBytes(pool.memory.usedBytes, locale) }),
    );
  }
  if (pool.appliedKnown && pool.applied.some((a) => a.rev < pool.rev)) lines.push(<Line key="applied" icon={TriangleAlert}>{t('storage.applied.waiting')}</Line>);
  if (lines.length === 0 && facts.length === 0) return null;
  return (
    <div className="grid gap-2" data-slot="pool-lines">
      {lines}
      {facts.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-muted-foreground">
          <MemoryStick className="size-3.5 shrink-0" aria-hidden="true" />
          {facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
        </p>
      )}
    </div>
  );
}
