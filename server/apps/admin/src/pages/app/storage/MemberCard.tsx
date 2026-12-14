import type { AdminStorageMember, AdminStoragePool, StorageNoticeCode } from '@app/shared';
import { Archive, DatabaseBackup, Info, KeyRound, MoreHorizontal, RefreshCw, ShieldAlert, Stamp } from 'lucide-react';
import { Fragment, useId, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import { Switch } from '@/components/ui/switch';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDate, formatDateTime, formatNumber, unbreakable } from '@/lib/format';
import { useNow } from '@/lib/support';
import { cn } from '@/lib/utils';
import { BackupCopies, CodeWord, Fact, Fingerprints, Line, StateBadge } from './parts';
import { ACTION, memberActions, memberIcon, memberName, NOTICE, noticeTone, shownState, useWide, type MemberAction } from './words';

/** A date and time kept on one line inside a sentence ("Dec 2, 2026, 6:47 AM"; «۱۱ آذر ۱۴۰۵، ۶:۴۷»). */
const cardTime = (iso: string, locale: Parameters<typeof formatDateTime>[1]): string => unbreakable(formatDateTime(iso, locale));

/** A notice's words (a move names the photos the old place may hold, when the worker counted them). */
export function NoticeText({ code, count }: { code: StorageNoticeCode; count: number | null }) {
  if (code === 'moved') return <Worded text={(t) => (count === null ? t('storage.notice.movedAll') : t('storage.notice.moved', { n: count }))} />;
  return <Worded text={(t) => t(NOTICE[code].key)} />;
}

const DAY_MS = 86_400_000;

/**
 * One store of the pool: its name and badges (kind, role, encrypted, largest
 * size only, state), the lines that need the owner, where it is (addresses
 * left to right) with its key fingerprints, today's and the week's figures
 * (a store no copies go to shows only its deletes), and its last walk,
 * check, sweep, Test and error. Its actions are buttons, or one
 * menu on a phone. A store of the panel also carries its database backup
 * copies: the switch (while it is on or off) and their state.
 */
export function MemberCard({
  member,
  pool,
  onAction,
  onBackups,
  backupsBusy = false,
  nowMs,
}: {
  member: AdminStorageMember;
  pool: AdminStoragePool;
  onAction: (action: MemberAction, member: AdminStorageMember) => void;
  /** Turns the database backup copies on or off (absent: the switch is not offered). */
  onBackups?: (member: AdminStorageMember, on: boolean) => void;
  backupsBusy?: boolean;
  nowMs?: number;
}) {
  const { t, locale } = useI18n();
  const clock = useNow();
  const now = nowMs ?? clock;
  const headingId = useId();
  const name = memberName(member, t);
  const primary = member.role === 'primary';
  /** Copies go to it (not the primary they go out from, nor a store that was left or abandoned). */
  const receives = !primary && member.role !== 'retired' && member.role !== 'abandoned';
  const actions = memberActions(member);
  const state = shownState(member);
  const tone: Tone = state === 'unreadable' || state === 'unreachable' ? 'red' : state === 'needsTest' || state === 'walkNeeded' || state === 'behind' ? 'amber' : primary ? 'violet' : 'neutral';
  const pending = member.pendingDeletes;
  const oldestMs = pending?.oldestAt ? Date.parse(pending.oldestAt) : null;
  const time = (iso: string) => cardTime(iso, locale);
  const count = (value: number) => formatNumber(value, locale);

  const lines: ReactNode[] = [];
  if (member.source === 'unreadable') lines.push(<Line key="unreadable" tone="red" icon={KeyRound}>{t('storage.unreadable.help')}</Line>);
  if (member.role === 'abandoned' && !member.encrypt) {
    lines.push(
      <Line key="readable" tone="amber" icon={ShieldAlert}>
        <Worded text={(t) => t('storage.abandoned.readable', { name })} />
        {pending && pending.count > 0 && (
          <>
            {' '}
            <Worded text={(t) => t('storage.abandoned.pending', { n: pending.count })} />
          </>
        )}
      </Line>,
    );
  }
  if (member.role === 'abandoned' && member.backups && member.backups.copies > 0) {
    lines.push(
      <Line key="backups" icon={DatabaseBackup}>
        <Worded text={(t) => t('storage.abandoned.backups', { name })} />
      </Line>,
    );
  }
  if (member.role === 'abandoned' && member.encrypt) {
    lines.push(
      <Line key="shredded" icon={Archive}>
        {t('storage.abandoned.shredded')}
        {pending && pending.count > 0 && (
          <>
            {' '}
            <Worded text={(t) => t('storage.abandoned.pending', { n: pending.count })} />
          </>
        )}
      </Line>,
    );
  }
  // The primary's and an old deployment store's notices lead the page (PoolLines); the others' stay on their card.
  for (const notice of primary || member.role === 'retired' ? [] : member.notices) {
    lines.push(
      <Line key={notice.code} tone={noticeTone(notice.code)}>
        <NoticeText code={notice.code} count={notice.count} />
      </Line>,
    );
  }
  if (member.role !== 'abandoned' && member.role !== 'retired' && oldestMs !== null && now - oldestMs > DAY_MS) {
    lines.push(
      <Line key="alert" tone={now - oldestMs > 7 * DAY_MS ? 'red' : 'amber'}>
        <Worded text={(t) => t('storage.alert.day', { time: time(pending!.oldestAt!) })} />
      </Line>,
    );
  }
  if (member.walkNeeded) {
    const reason = member.walkNeeded.reason;
    lines.push(
      <Line key="walk" tone="amber" icon={RefreshCw}>
        <Worded text={(t) => t('storage.walk.needed', { reason: t(`storage.walkReason.${reason}` as MessageKey) })} />
      </Line>,
    );
  }
  if (member.markMissing) lines.push(<Line key="mark" tone="amber" icon={Stamp}>{t('storage.error.mark_missing')}</Line>);
  if (member.lastTest?.listMode === 'list') lines.push(<Line key="list" icon={Info}>{t('storage.test.listPlain')}</Line>);
  if (member.lastSweep && member.lastSweep.tmpStuck > 0) {
    const stuck = member.lastSweep.tmpStuck;
    lines.push(
      <Line key="tmp" tone="amber">
        <Worded text={(t) => t('storage.sweep.tmpStuck', { n: stuck })} />
      </Line>,
    );
  }

  return (
    <Card role="region" className="gap-0 overflow-hidden py-0" aria-labelledby={headingId} data-member={member.id}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <IconChip icon={memberIcon(member)} tone={tone} className="mt-0.5 max-sm:hidden" />
        <div className="grid min-w-0 flex-1 basis-60 gap-2">
          {/* The heading keeps the page's direction; a name in another script is isolated, not the whole line. */}
          <h2 id={headingId} className="text-card-title min-w-0 font-semibold break-words">
            <bdi>{name}</bdi>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5" data-slot="member-badges">
            <Badge variant="outline">{member.source === 'env' || member.role === 'retired' ? t('storage.deployment') : t(`storage.preset.${member.type}`)}</Badge>
            <Badge variant={primary ? 'default' : member.role === 'abandoned' || member.role === 'retired' ? 'muted' : 'secondary'}>{t(`storage.role.${member.role}`)}</Badge>
            {member.encrypt && <Badge variant="info">{t('storage.encrypted')}</Badge>}
            {member.copies === 'largest' && <Badge variant="muted">{t('storage.largestOnly')}</Badge>}
            {member.pinned && <Badge variant="muted">{t('storage.pinned')}</Badge>}
            <StateBadge member={member} photoEstimate={pool.photoEstimate} />
          </div>
        </div>
        <Actions member={member} name={name} actions={actions} onAction={onAction} />
      </div>

      {lines.length > 0 && <div className="grid gap-2 px-4 pb-4 sm:px-5">{lines}</div>}

      <div className={cn('grid gap-5 border-t px-4 py-4 sm:px-5', member.location && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8')}>
        {member.location && (
          <div className="grid content-start gap-3">
            <dl className="grid grid-cols-1 gap-x-5 gap-y-2.5 sm:grid-cols-2">
              {member.location.endpoint && (
                <Fact label={t('storage.field.endpoint')} ltr className="sm:col-span-2">
                  {member.location.endpoint}
                </Fact>
              )}
              {member.location.host && (
                <Fact label={t('storage.field.host')} ltr>
                  {member.location.port ? `${member.location.host}:${member.location.port}` : member.location.host}
                </Fact>
              )}
              {member.location.folder && (
                <Fact label={t('storage.field.folder')} ltr>
                  {member.location.folder}
                </Fact>
              )}
              {member.location.region && (
                <Fact label={t('storage.field.region')} ltr>
                  {member.location.region}
                </Fact>
              )}
              {member.location.privateBucket && (
                <Fact label={t('storage.field.privateBucket')} ltr>
                  {member.location.privateBucket}
                </Fact>
              )}
              {member.location.mediaBucket && (
                <Fact label={t('storage.field.mediaBucket')} ltr>
                  {member.location.mediaBucket}
                </Fact>
              )}
            </dl>
            <Fingerprints member={member} />
          </div>
        )}
        <dl className="grid grid-cols-2 content-start gap-x-4 gap-y-3 sm:grid-cols-4">
          {receives && <Figure label={t('storage.counters.copied')} value={count(member.counters.today.copied)} />}
          {receives && <Figure label={t('storage.counters.copiedWeek')} value={count(member.counters.week.copied)} />}
          <Figure label={t('storage.counters.failed')} value={count(member.counters.week.copyFailed + member.counters.week.deleteFailed)} alert={member.counters.week.copyFailed + member.counters.week.deleteFailed > 0} />
          {receives && (
            <Figure label={t('storage.counters.repair')} value={member.repairOver ? t('storage.counters.capped', { count: member.repairCount }) : count(member.repairCount)} alert={member.repairOver} />
          )}
          <Figure
            label={t('storage.counters.pendingDeletes')}
            value={pending ? (pending.capped ? t('storage.counters.capped', { count: pending.count }) : count(pending.count)) : '—'}
            alert={oldestMs !== null && now - oldestMs > DAY_MS}
          />
          <Figure label={t('storage.counters.oldest')} value={pending?.oldestAt ? formatDate(pending.oldestAt, locale) : '—'} small />
          <Figure label={t('storage.counters.held')} value={pending ? count(pending.held) : '—'} />
          {receives && <Figure label={t('storage.counters.sourceMissing')} value={count(member.counters.week.sourceMissing)} alert={member.counters.week.sourceMissing > 0} />}
        </dl>
      </div>

      {member.backups && <BackupsRow member={member} backups={member.backups} name={name} keepDays={pool.flags.backupKeepDays} onBackups={onBackups} busy={backupsBusy} />}

      <dl className="grid grid-cols-1 gap-x-6 gap-y-3.5 border-t bg-muted/40 px-4 py-4 sm:grid-cols-2 sm:px-5 xl:grid-cols-5">
        <Fact label={t('storage.walk.title')}>
          <WalkText member={member} />
        </Fact>
        <Fact label={t('storage.check.title')}>
          <CheckText member={member} heldAt={primary ? pool.heldCheck.at : undefined} />
        </Fact>
        <Fact label={t('storage.sweep.title')}>
          {member.lastSweep ? (
            member.lastSweep.skipped || !member.lastSweep.ok ? (
              <span className="text-warning">
                <Worded text={(t) => t('storage.sweep.skipped', { time: time(member.lastSweep!.at) })} />
              </span>
            ) : (
              <Worded text={(t) => t('storage.sweep.ok', { time: time(member.lastSweep!.at) })} />
            )
          ) : (
            <span className="text-muted-foreground">{t('storage.never')}</span>
          )}
        </Fact>
        <Fact label={t('storage.test.last')}>
          <TestText member={member} />
        </Fact>
        <Fact label={t('storage.lastError')}>
          {member.counters.lastError ? (
            <span className="grid gap-0.5">
              <span className="text-destructive">
                <CodeWord code={member.counters.lastError.code} />
              </span>
              <span className="text-xs text-muted-foreground">{time(member.counters.lastError.at)}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </Fact>
      </dl>
    </Card>
  );
}

/**
 * The database backup copies: the switch while the store is on or off (turning it on needs the store on; the API also
 * asks for a fresh passing Test), and the copies' state once it is on or holds any. An emptied store's copies go with
 * it; an abandoned one's stay (its card says so).
 */
function BackupsRow({
  member,
  backups,
  name,
  keepDays,
  onBackups,
  busy,
}: {
  member: AdminStorageMember;
  backups: NonNullable<AdminStorageMember['backups']>;
  name: string;
  keepDays: number;
  onBackups: ((member: AdminStorageMember, on: boolean) => void) | undefined;
  busy: boolean;
}) {
  const { t } = useI18n();
  const switchId = useId();
  const helpId = useId();
  const switchable = onBackups !== undefined && (member.status === 'on' || member.status === 'off');
  if (!switchable && !backups.on && backups.copies === 0) return null;
  const needsOn = switchable && !backups.on && member.status !== 'on';
  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-3 border-t px-4 py-4 sm:px-5" data-slot="member-backups">
      <div className="grid min-w-0 flex-1 basis-64 gap-1">
        <label htmlFor={switchable ? switchId : undefined} className="flex items-center gap-2 text-sm font-medium">
          <DatabaseBackup className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {t('storage.backups.title')}
        </label>
        <p id={helpId} className="text-xs text-muted-foreground">
          {needsOn ? t('storage.backups.needsOn') : t('storage.backups.help', { days: keepDays })}
        </p>
      </div>
      {(backups.on || backups.copies > 0) && <BackupCopies backups={backups} />}
      {switchable && onBackups !== undefined && (
        <Switch
          id={switchId}
          className="mt-0.5"
          checked={backups.on}
          disabled={busy || needsOn}
          aria-describedby={helpId}
          aria-label={`${t('storage.backups.title')} — ${name}`}
          onCheckedChange={(on) => onBackups(member, on)}
        />
      )}
    </div>
  );
}

function Figure({ label, value, alert = false, small = false }: { label: string; value: string; alert?: boolean; small?: boolean }) {
  return (
    <div className="grid min-w-0 content-start gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 font-semibold tabular-nums break-words', small ? 'text-sm' : 'text-lg leading-7', alert ? 'text-destructive' : 'text-foreground')}>{value}</dd>
    </div>
  );
}

/** Figures one after another («ناموفق ۱۰، …»): a line may break between two, never inside one. */
function Figures({ items }: { items: readonly string[] }) {
  const { locale } = useI18n();
  const separator = locale === 'fa' ? '، ' : ', ';
  return items.map((item, index) => (
    <Fragment key={index}>
      {index > 0 && separator}
      <span className="whitespace-nowrap">{item}</span>
    </Fragment>
  ));
}

function WalkText({ member }: { member: AdminStorageMember }) {
  const { t, locale } = useI18n();
  const walk = member.walk;
  if (!walk) return <span className="text-muted-foreground">{t('storage.never')}</span>;
  const mode = t(`storage.walk.mode.${walk.mode}`);
  // A walk whose next run is delayed (a back-off after a failed run, a wait for held keys) waits: it is not running.
  const head = walk.waitingUntil
    ? t('storage.walk.waiting', { mode, time: cardTime(walk.waitingUntil, locale) })
    : walk.running || (!walk.done && walk.endedAt === null)
    ? t('storage.walk.running', { mode, time: cardTime(walk.startedAt, locale) })
    : walk.error
      ? t('storage.walk.stopped', { mode, time: cardTime(walk.endedAt ?? walk.startedAt, locale) })
      : t('storage.walk.ended', { mode, time: cardTime(walk.endedAt ?? walk.startedAt, locale) });
  const figures: [MessageKey, number][] = [
    ['storage.walk.scanned', walk.scanned],
    ['storage.walk.copied', walk.copied],
    ['storage.walk.deleted', walk.deleted],
    ['storage.walk.failed', walk.failed],
  ];
  return (
    <span className="grid gap-0.5">
      <span>{head}</span>
      {walk.error && (
        <span className="text-xs text-destructive">
          <CodeWord code={walk.error} />
        </span>
      )}
      <span className="text-xs text-muted-foreground">
        <Figures items={figures.filter(([, value]) => value > 0).map(([key, value]) => `${t(key)} ${formatNumber(value, locale)}`)} />
      </span>
    </span>
  );
}

function CheckText({ member, heldAt }: { member: AdminStorageMember; heldAt: string | null | undefined }) {
  const { t, locale } = useI18n();
  const check = member.lastCheck;
  const verdict = member.bucketVerdict;
  return (
    <span className="grid gap-0.5">
      {check ? <span>{cardTime(check.at, locale)}</span> : <span className="text-muted-foreground">{t('storage.never')}</span>}
      {verdict && <span className={cn('text-xs', verdict.verdict === 'off' ? 'text-muted-foreground' : 'text-destructive')}>{t(`storage.verdict.${verdict.verdict}`)}</span>}
      {check && (check.missing > 0 || check.mismatched > 0) && (
        <span className="text-xs text-warning">
          <Figures items={[`${t('storage.check.missing')} ${formatNumber(check.missing, locale)}`, `${t('storage.check.mismatched')} ${formatNumber(check.mismatched, locale)}`]} />
        </span>
      )}
      {heldAt !== undefined && <span className="text-xs text-muted-foreground">{heldAt ? t('storage.check.heldAt', { time: cardTime(heldAt, locale) }) : t('storage.check.heldNever')}</span>}
    </span>
  );
}

function TestText({ member }: { member: AdminStorageMember }) {
  const { t, locale } = useI18n();
  const test = member.lastTest;
  if (!test) return <span className="text-muted-foreground">{t('storage.never')}</span>;
  const failed = test.steps.find((step) => !step.ok);
  return (
    <span className="grid gap-0.5">
      <span className={test.ok ? 'text-success' : 'text-destructive'}>{t(test.ok ? 'storage.test.passedAt' : 'storage.test.failedAt', { time: cardTime(test.at, locale) })}</span>
      {failed && (
        <span className="text-xs text-muted-foreground">
          {t(`storage.test.step.${failed.step}`)}
          {failed.code && (
            <>
              {locale === 'fa' ? '، ' : ': '}
              <CodeWord code={failed.code} />
            </>
          )}
        </span>
      )}
      {!test.current && <span className="text-xs text-warning">{t('storage.test.old')}</span>}
    </span>
  );
}

function Actions({ member, name, actions, onAction }: { member: AdminStorageMember; name: string; actions: MemberAction[]; onAction: (action: MemberAction, member: AdminStorageMember) => void }) {
  const { t } = useI18n();
  const wide = useWide();
  if (actions.length === 0) return null;
  if (!wide) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" className="ms-auto size-10" aria-label={t('storage.action.more', { name })} data-member-menu={member.id}>
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.map((action) => {
            const { icon: Icon, label } = ACTION[action];
            return (
              <DropdownMenuItem key={action} destructive={action === 'remove'} onSelect={() => onAction(action, member)}>
                <Icon aria-hidden="true" />
                {t(label)}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <div className="ms-auto flex max-w-full shrink-0 flex-wrap justify-end gap-2">
      {actions.map((action) => {
        const { icon: Icon, label } = ACTION[action];
        return (
          <Button
            key={action}
            size="sm"
            variant={action === 'remove' ? 'ghost' : 'outline'}
            className={cn(action === 'remove' && 'text-destructive hover:bg-destructive-soft hover:text-destructive')}
            onClick={() => onAction(action, member)}
            aria-label={`${t(label)} — ${name}`}
          >
            <Icon aria-hidden="true" />
            {t(label)}
          </Button>
        );
      })}
    </div>
  );
}
