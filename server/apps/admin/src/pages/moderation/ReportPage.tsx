import {
  sharedDeviceCounts,
  type AdminEvidence,
  type AdminPenaltyKind,
  type AdminReportDetail,
  type AdminReportFiling,
  type AdminReportHistoryEntry,
  type AdminReportSummary,
  type ReportResolution,
} from '@app/shared';
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  Bot,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Eye,
  Files,
  Flag,
  Gavel,
  History,
  Image as ImageIcon,
  ImageOff,
  Lock,
  MessageSquare,
  MessagesSquare,
  Play,
  Plus,
  Quote,
  ShieldAlert,
  ShieldOff,
  TriangleAlert,
  UserCheck,
  UserMinus,
  UserRound,
  UserX,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useFromList } from '@/lib/listState';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { CopyId } from '@/components/CopyId';
import { PageHeader } from '@/components/layout/PageHeader';
import { ActionDialog } from '@/components/moderation/ActionDialog';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { apiFile, apiRequest } from '@/lib/api';
import { auditActionLabel } from '@/lib/audit';
import { formatDate, formatDateTime, formatDuration, formatNumber, localized } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { detectorWord, holdKindTone, openReport, priorityTone, reportStatusTone, resolutionOfPenalty } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, storeUser, useReport, useUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { SectionCard } from '../users/SectionCard';
import { CaseNumber, NewHoldDialog } from './HoldsPage';
import { CloseDialog, HoldAndFileDialog, type CloseMode } from './ReportDialogs';
import { PriorityCell, ReasonBadge } from './ReportsPage';

/** A report's state and priority as the pills of its head. */
const STATUS_BADGE = {
  amber: 'warning',
  blue: 'info',
  green: 'success',
  gray: 'muted',
} as const;
const PRIORITY_BADGE = {
  red: 'destructive',
  amber: 'warning',
  gray: 'secondary',
} as const;

/** A fact of the page's head: an optional quiet icon and its words. */
function Fact({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {Icon && <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** An arrow toward the line's end (left in Persian): a row that opens something. */
function Forward({ className }: { className?: string }) {
  const { dir } = useI18n();
  const Icon = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return <Icon className={className} aria-hidden="true" />;
}

type Open = { kind: 'close'; mode: CloseMode; initial?: ReportResolution } | { kind: 'file' } | { kind: 'hold' } | { kind: 'penalty'; penalty: AdminPenaltyKind } | null;

/** `/moderation/reports/:id`: one report, its evidence, the people in it and what was done. */
export function ReportPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const report = useReport(id);
  if (report.isSuccess) return <ReportView report={report.data} />;
  const code = report.isError ? asApiError(report.error).code : null;
  const missing = code === 'not_found' || code === 'validation_failed';
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader eyebrow={<BackToReports />} title={missing ? t('report.notFound') : report.isPending ? <Skeleton className="h-7 w-48" aria-hidden="true" /> : t('report.title')} />
      {report.isPending && <TableSkeleton rows={4} />}
      {report.isError && !missing && <LoadError error={report.error} onRetry={() => void report.refetch()} />}
    </div>
  );
}

function BackToReports() {
  const { t, dir } = useI18n();
  const from = useFromList();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={`/moderation/reports${from}`} className="inline-flex items-center gap-1 hover:text-foreground">
      <Back className="size-4" aria-hidden="true" />
      {t('reports.title')}
    </Link>
  );
}

/** Puts the report as a write answered it into the cache, reads it again behind it (its history), and drops the lists it moved in. */
function storeReport(report: AdminReportDetail, summary: AdminReportSummary): void {
  queryClient.setQueryData(queryKeys.report(report.id), {
    ...report,
    ...summary,
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.report(report.id) });
  void queryClient.invalidateQueries({ queryKey: ['reports'] });
}

/** The actions of a report's history by name; consecutive chat views (or plays) by the same admin are one line with a count. */
const HISTORY_ACTIONS = new Set(['report.view_chat', 'report.assign', 'report.resolve', 'report.dismiss', 'report.file']);
const REPEATED_ACTIONS = new Set(['report.view_chat', 'report.listen_recording', 'report.view_photo']);

function historyLines(history: readonly AdminReportHistoryEntry[]): { entry: AdminReportHistoryEntry; count: number }[] {
  const lines: { entry: AdminReportHistoryEntry; count: number }[] = [];
  for (const entry of history) {
    const last = lines.at(-1);
    if (last && REPEATED_ACTIONS.has(entry.action) && last.entry.action === entry.action && last.entry.admin?.id === entry.admin?.id) last.count += 1;
    else lines.push({ entry, count: 1 });
  }
  return lines;
}

function ReportView({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const from = useFromList();
  const isOpen = openReport(report);
  const allow = {
    assign: isOpen && can(me, 'reports.assign'),
    resolve: isOpen && can(me, 'reports.resolve'),
    file: report.filing === null && can(me, 'reports.hold'),
    hold: can(me, 'reports.hold'),
  };
  // The authority filing is for child safety and threats; on any other report it stays a secondary action.
  const urgent = report.reason === 'child_safety' || report.reason === 'threat';
  const mine = me !== null && report.assignee?.id === me.id;
  // A shared-device report's line, in the panel's language: a lower bound of the accounts that used the device.
  const device = report.detector === 'shared_device' ? sharedDeviceCounts(report.details) : null;

  async function assign(to: string | null) {
    if (busy) return;
    setBusy(true);
    try {
      const summary = await apiRequest<AdminReportSummary>(`/v1/admin/reports/${report.id}/assign`, { method: 'POST', body: { to, from: report.assignee?.id ?? null } });
      storeReport(report, summary);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      if (failure.code === 'conflict')
        void queryClient.invalidateQueries({
          queryKey: queryKeys.report(report.id),
        });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        eyebrow={<BackToReports />}
        crumb={t('report.title')}
        title={t(`reportReason.${report.reason}` as MessageKey)}
        meta={
          <>
            <Badge variant={STATUS_BADGE[reportStatusTone[report.status]]} dot>
              {t(`reportStatus.${report.status}` as MessageKey)}
            </Badge>
            <Badge variant={PRIORITY_BADGE[priorityTone(report.priority)]} className="tabular-nums">
              {t('reports.col.priority')}
              <span className="font-semibold">{formatNumber(report.priority, locale)}</span>
            </Badge>
            <Badge variant="secondary">{t(`reportContext.${report.context}` as MessageKey)}</Badge>
            {report.resolution && <Badge variant="outline">{t(`resolution.${report.resolution}` as MessageKey)}</Badge>}
            {report.filed && (
              <Badge variant="destructive">
                <Lock aria-hidden="true" />
                {t('report.filed')}
              </Badge>
            )}
            <Fact icon={CalendarDays}>
              <time dateTime={report.filedAt} className="tabular-nums">
                {formatDateTime(report.filedAt, locale)}
              </time>
            </Fact>
            {report.assignee && <Fact icon={UserRound}>{t('report.assignedTo', { name: report.assignee.displayName })}</Fact>}
            <Fact>
              {t('holds.col.report')}
              <CopyId value={report.id} />
            </Fact>
            {report.conversationId && (
              <Fact>
                {t('holds.conversationWord')}
                <CopyId value={report.conversationId} />
              </Fact>
            )}
          </>
        }
        actions={
          <>
            {allow.assign &&
              (mine ? (
                <Button variant="outline" onClick={() => void assign(null)} disabled={busy}>
                  <UserMinus aria-hidden="true" />
                  {t('report.unassign')}
                </Button>
              ) : (
                <Button variant="outline" onClick={() => me && void assign(me.id)} disabled={busy}>
                  <UserCheck aria-hidden="true" />
                  {t('report.assignToMe')}
                </Button>
              ))}
            {allow.resolve && (
              <>
                {/* The screen's one gradient action, unless the strong red Hold and report is offered (child safety, a threat). */}
                <Button gradient={!(urgent && allow.file)} onClick={() => setOpen({ kind: 'close', mode: 'resolve' })}>
                  <Gavel aria-hidden="true" />
                  {t('report.resolve')}
                </Button>
                <Button variant="outline" onClick={() => setOpen({ kind: 'close', mode: 'dismiss' })}>
                  <XCircle aria-hidden="true" />
                  {t('report.dismiss')}
                </Button>
              </>
            )}
            {allow.file && (
              <Button variant={urgent ? 'destructive' : 'outline'} className={cn(!urgent && 'text-destructive hover:text-destructive')} onClick={() => setOpen({ kind: 'file' })}>
                <Lock aria-hidden="true" />
                {t('report.holdAndFile')}
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-6">
          {/* The reporter's words once: a filing that carries them shows them already. */}
          {report.details && !report.filings.some((filing) => filing.details === report.details) && (
            <SectionCard icon={Quote} title={t('report.details')}>
              <p className="rounded-lg border bg-muted px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap bidi-plain">
                {device ? t('report.sharedDevice', { accounts: formatNumber(device.accounts, locale), days: formatNumber(device.days, locale) }) : report.details}
              </p>
            </SectionCard>
          )}
          <SectionCard icon={Files} title={t('report.filings')} hint={report.filings.length > 1 ? formatNumber(report.filings.length, locale) : undefined}>
            {report.filings.length === 0 ? <EmptyState compact icon={Files} title={t('report.noFilings')} /> : <FilingList filings={report.filings} veiled={report.reason === 'child_safety'} />}
          </SectionCard>
          {/* Only a report about a conversation has a chat to show. */}
          {(report.context === 'chat' || report.conversationId !== null || report.filings.some((filing) => filing.conversationId !== undefined)) && <ChatCard report={report} />}
        </div>
        <div className="contents lg:grid lg:content-start lg:gap-6">
          <PersonCard report={report} onPenalty={(penalty) => setOpen({ kind: 'penalty', penalty })} />
          <SectionCard icon={UserRound} title={t('reports.col.reporter')}>
            {report.reporter ? (
              <UserRef user={report.reporter} size={40} wrap />
            ) : (
              <p className="flex items-center gap-2.5 text-sm text-muted-foreground">
                <IconChip icon={Bot} />
                {t(report.detector ? detectorWord[report.detector] : 'common.automatic')}
              </p>
            )}
          </SectionCard>
          {(report.holds.length > 0 || report.filing !== null || allow.hold) && (
            <SectionCard
              icon={Lock}
              tone={report.holds.length > 0 || report.filing !== null ? 'amber' : 'neutral'}
              title={t('report.holdsAndFiling')}
              actions={
                allow.hold && (
                  <Button size="sm" variant="outline" onClick={() => setOpen({ kind: 'hold' })}>
                    <Plus aria-hidden="true" />
                    {t('holds.new')}
                  </Button>
                )
              }
            >
              <div className="grid gap-3 text-sm">
                {report.filing && (
                  <div className="grid gap-1 rounded-lg border bg-muted px-3.5 py-2.5">
                    <span className="font-semibold">{t(`authority.${report.filing.authority}` as MessageKey)}</span>
                    {report.filing.externalRef && (
                      <span className="text-[0.8125rem] text-secondary-foreground">
                        <CaseNumber value={report.filing.externalRef} />
                      </span>
                    )}
                    <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                      <span className="tabular-nums">{formatDate(report.filing.filedAt, locale)}</span>
                      {report.filing.filedBy && <bdi>{report.filing.filedBy.displayName}</bdi>}
                    </span>
                  </div>
                )}
                {report.holds.length > 0 && (
                  <ul className="grid gap-2">
                    {report.holds.map((hold) => (
                      <li key={hold.id} className="flex flex-wrap items-center gap-2">
                        <Badge variant={holdKindTone[hold.kind]}>{t(`holdKind.${hold.kind}` as MessageKey)}</Badge>
                        <span className="text-muted-foreground">
                          {hold.user
                            ? t('holds.account')
                            : t('holds.conversation', {
                                id: hold.conversationId ?? '',
                              })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {!report.filing && report.holds.length === 0 && <p className="text-muted-foreground">{t('holds.empty')}</p>}
                {allow.hold && (report.holds.length > 0 || report.filing !== null) && (
                  <Link to="/moderation/holds" className="inline-flex w-fit items-center gap-1 rounded-sm text-[0.8125rem] font-medium text-primary hover:underline">
                    {t('holds.title')}
                    <Forward className="size-3.5" aria-hidden="true" />
                  </Link>
                )}
              </div>
            </SectionCard>
          )}
          {report.otherOpen.length > 0 && (
            <SectionCard icon={Flag} tone="red" title={t('report.otherOpen')} hint={formatNumber(report.otherOpen.length, locale)} flush>
              <ul className="grid divide-y">
                {report.otherOpen.map((other) => (
                  <li key={other.id}>
                    <Link to={`/moderation/reports/${other.id}`} className="flex flex-wrap items-center gap-2.5 px-5 py-3 text-sm transition-colors hover:bg-muted/70">
                      <ReasonBadge reason={other.reason} />
                      <span className="text-muted-foreground tabular-nums">{formatDate(other.filedAt, locale)}</span>
                      <span className="ms-auto flex items-center gap-1.5">
                        <PriorityCell priority={other.priority} />
                        <Forward className="size-4 text-muted-foreground" aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}
          {(report.history.length > 0 || report.reporterNotified) && (
            <SectionCard icon={History} title={t('report.history')}>
              {report.history.length > 0 && (
                <ol className="relative grid gap-4 ps-6 before:absolute before:inset-y-2 before:start-[5px] before:w-px before:bg-border-strong">
                  {historyLines(report.history).map(({ entry, count }, i) => (
                    <li key={entry.id} className="relative grid gap-0.5 text-sm">
                      <span
                        aria-hidden="true"
                        className={cn('absolute -start-6 top-1.5 size-[11px] rounded-full border-2 border-card', i === 0 ? 'bg-primary ring-1 ring-primary-line' : 'bg-border-strong')}
                      />
                      <span className="font-medium">
                        {HISTORY_ACTIONS.has(entry.action) ? (
                          t(`report.event.${entry.action.slice('report.'.length)}` as MessageKey)
                        ) : hasMessage(`auditAction.${entry.action}`) ? (
                          auditActionLabel(entry.action, t)
                        ) : (
                          <bdi dir="ltr" className="font-mono text-xs">
                            {entry.action}
                          </bdi>
                        )}
                        {count > 1 && <span className="font-normal text-muted-foreground"> ×{formatNumber(count, locale)}</span>}
                      </span>
                      <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        <span className="tabular-nums">{formatDateTime(entry.at, locale)}</span>
                        {entry.admin ? <bdi>{entry.admin.displayName}</bdi> : <span>{t('audit.system')}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {/* The reporter was sent the outcome when the report was closed (never which action). */}
              {report.reporterNotified && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <BellRing className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  {t('report.reporterTold')}
                </p>
              )}
            </SectionCard>
          )}
        </div>
      </div>

      {open?.kind === 'close' && (
        <CloseDialog
          report={report}
          mode={open.mode}
          initial={open.initial}
          penalties={penaltiesFor(me)}
          onPenalty={(penalty) => setOpen({ kind: 'penalty', penalty })}
          onClose={() => setOpen(null)}
          onDone={(items) => {
            const own = items.find((item) => item.id === report.id);
            if (own) storeReport(report, own);
            for (const item of items)
              if (item.id !== report.id)
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.report(item.id),
                });
            showToast((t) => (items.length > 1 ? t('report.closedMany', { count: items.length }) : t('report.closed')));
            setOpen(null);
            // Back to the list view the report was opened from, for the next one.
            void navigate(`/moderation/reports${from}`);
          }}
        />
      )}
      {open?.kind === 'file' && (
        <HoldAndFileDialog
          report={report}
          onClose={() => setOpen(null)}
          onDone={(result) => {
            queryClient.setQueryData(queryKeys.report(report.id), {
              ...report,
              filing: result.filing,
              holds: result.holds,
              filed: true,
            });
            void queryClient.invalidateQueries({
              queryKey: queryKeys.report(report.id),
            });
            void queryClient.invalidateQueries({ queryKey: ['holds'] });
            showToast((t) => t('report.filedToast'));
            setOpen(null);
          }}
        />
      )}
      {open?.kind === 'hold' && (
        <NewHoldDialog
          initial={{
            kind: report.reason === 'child_safety' ? 'child_safety' : report.reason === 'threat' ? 'threat' : 'authority',
            user: report.reported.id,
            conversationId: report.conversationId ?? undefined,
            reportId: report.id,
          }}
          onClose={() => setOpen(null)}
          onDone={() => {
            void queryClient.invalidateQueries({
              queryKey: queryKeys.report(report.id),
            });
            void queryClient.invalidateQueries({ queryKey: ['holds'] });
            showToast((t) => t('common.saved'));
            setOpen(null);
          }}
        />
      )}
      {open?.kind === 'penalty' && (
        <PenaltyFromReport report={report} penalty={open.penalty} onClose={() => setOpen(null)} onCloseReport={(initial) => setOpen({ kind: 'close', mode: 'resolve', initial })} />
      )}
    </div>
  );
}

/** The penalties this admin may take on the reported person. */
function penaltiesFor(me: ReturnType<typeof useSession>['me']): AdminPenaltyKind[] {
  return (['warn', 'suspend', 'ban', 'shadowban'] as const).filter((kind) => can(me, `users.${kind}`));
}

/** The action dialog of the user pages, about the reported person and naming this report; when done, closing the report follows. */
function PenaltyFromReport({
  report,
  penalty,
  onClose,
  onCloseReport,
}: {
  report: AdminReportDetail;
  penalty: AdminPenaltyKind;
  onClose: () => void;
  onCloseReport: (initial: ReportResolution) => void;
}) {
  const { me } = useSession();
  const user = useUser(report.reported.id);
  if (!user.data) return null;
  return (
    <ActionDialog
      kind={penalty}
      user={user.data}
      reportId={report.id}
      // The report's reason is a moderation reason too: the person's message starts from it ("other" leaves the choice open).
      initialReason={report.reason === 'other' ? undefined : report.reason}
      onClose={onClose}
      onDone={(result) => {
        storeUser(result.user, ['moderation', 'audit']);
        void queryClient.invalidateQueries({
          queryKey: queryKeys.report(report.id),
        });
        savedToast(result.sideEffects);
        // The report the penalty was taken on is closed next, with the matching resolution.
        if (openReport(report) && can(me, 'reports.resolve')) onCloseReport(resolutionOfPenalty[penalty]);
        else onClose();
      }}
    />
  );
}

function PersonCard({ report, onPenalty }: { report: AdminReportDetail; onPenalty: (penalty: AdminPenaltyKind) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const canRead = can(me, 'users.read');
  const live = report.reported.status !== 'deleted' && report.reported.status !== 'purged';
  const penalties: {
    kind: AdminPenaltyKind;
    label: MessageKey;
    icon: typeof ShieldAlert;
    shown: boolean;
  }[] = [
    {
      kind: 'warn',
      label: 'action.menu.warn',
      icon: TriangleAlert,
      shown: can(me, 'users.warn'),
    },
    {
      kind: 'suspend',
      label: 'action.menu.suspend',
      icon: ShieldAlert,
      shown: can(me, 'users.suspend'),
    },
    {
      kind: 'ban',
      label: 'action.menu.ban',
      icon: ShieldOff,
      shown: can(me, 'users.ban'),
    },
    {
      kind: 'shadowban',
      label: 'action.menu.shadowban',
      icon: UserX,
      shown: can(me, 'users.shadowban'),
    },
  ];
  const shown = canRead && live ? penalties.filter((p) => p.shown) : [];
  return (
    <SectionCard icon={UserX} tone="red" title={t('reports.col.reported')}>
      <UserRef user={report.reported} link={canRead} size={40} wrap />
      {report.actions.length > 0 && (
        <ul className="grid gap-2 border-t pt-3.5 text-sm">
          {report.actions.map((action) => (
            <li key={action.id} className="flex flex-wrap items-center gap-2">
              <Badge variant={action.kind === 'ban' ? 'destructive' : action.kind === 'lift' ? 'secondary' : 'warning'} dot>
                {t(`kind.action.${action.kind}` as MessageKey)}
              </Badge>
              <span className="text-xs text-muted-foreground">{action.admin?.displayName ?? t('common.automatic')}</span>
            </li>
          ))}
        </ul>
      )}
      {shown.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {shown.map(({ kind, label, icon: Icon }) => (
            <Button key={kind} variant="outline" size="sm" onClick={() => onPenalty(kind)} className={cn(kind === 'ban' && 'text-destructive hover:text-destructive')}>
              <Icon aria-hidden="true" />
              {t(label)}
            </Button>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function FilingList({ filings, veiled }: { filings: readonly AdminReportFiling[]; veiled: boolean }) {
  const { t, locale } = useI18n();
  return (
    <ul className="grid gap-4">
      {filings.map((filing) => (
        <li key={filing.id} className="overflow-hidden rounded-lg border text-sm">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b bg-muted px-3.5 py-2.5">
            <ReasonBadge reason={filing.reason} />
            <span className="text-secondary-foreground">{t(`reportContext.${filing.context}` as MessageKey)}</span>
            {filing.messages > 0 && (
              <Badge variant="warning" className="tabular-nums">
                <MessageSquare aria-hidden="true" />
                {t('report.messagesNamed', { count: filing.messages })}
              </Badge>
            )}
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">{formatDateTime(filing.at, locale)}</span>
          </div>
          {(filing.details || filing.photo || filing.profile) && (
            <div className="grid gap-3.5 px-3.5 py-3.5">
              {filing.details && <p className="border-s-2 border-primary-line ps-3 leading-relaxed whitespace-pre-wrap bidi-plain">{filing.details}</p>}
              {filing.photo && <Thumb url={filing.photo.url} status={filing.photo.status} large veiled={veiled} />}
              {filing.profile && (
                <div className="grid gap-2.5">
                  <span className="text-xs font-semibold text-muted-foreground">{t('report.profileThen')}</span>
                  <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                    {filing.profile.name && <Snapshot label={t('action.rename.name')}>{filing.profile.name}</Snapshot>}
                    {filing.profile.job && <Snapshot label={t('user.field.job')}>{filing.profile.job}</Snapshot>}
                    {filing.profile.about && (
                      <Snapshot label={t('user.field.about')} wide>
                        {filing.profile.about}
                      </Snapshot>
                    )}
                    {filing.profile.prompts.map((p, i) => (
                      <Snapshot key={`${p.promptId}-${i}`} label={localized(p.question, locale, t('texts.part.prompt', { n: i + 1 }))} wide>
                        {p.answer ?? <span className="text-muted-foreground italic">{t('user.voiceAnswer')}</span>}
                      </Snapshot>
                    ))}
                    {filing.profile.opener && (
                      <Snapshot label={t('texts.part.opener')} wide>
                        {filing.profile.opener.text}
                      </Snapshot>
                    )}
                  </dl>
                  {filing.profile.photos.length > 0 && (
                    <ul className="flex flex-wrap gap-2">
                      {filing.profile.photos.map((photo) => (
                        <li key={photo.id}>
                          <Thumb url={photo.thumbUrl} status={photo.status} veiled={veiled} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A field of the profile as it was: the person's text in its own script, aligned with its label. */
function Snapshot({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('grid content-start gap-0.5', wide && 'sm:col-span-2')}>
      <dt className="text-xs text-muted-foreground bidi-plain">{label}</dt>
      <dd className="leading-relaxed whitespace-pre-wrap bidi-plain">{children}</dd>
    </div>
  );
}

/** A photo of the evidence; on a child-safety report it is veiled until the admin chooses to look. */
function Thumb({ url, status, large = false, veiled = false }: { url?: string | undefined; status?: string | undefined; large?: boolean; veiled?: boolean }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const label = status ? t(`photoStatus.${status}` as MessageKey) : t('report.photoGone');
  const hidden = veiled && !shown && url !== undefined;
  return (
    <span className={cn('relative block overflow-hidden bg-muted ring-1 ring-border', large ? 'aspect-[4/5] w-40 rounded-lg' : 'size-16 rounded-lg')} title={label}>
      {url ? (
        <img src={url} alt="" loading="lazy" className={cn('size-full object-cover', hidden && 'scale-110 blur-xl')} />
      ) : (
        <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
          <ImageOff className="size-4" />
        </span>
      )}
      {hidden && (
        <Button
          type="button"
          variant="outline"
          size={large ? 'sm' : 'icon'}
          className={cn('absolute inset-0 m-auto w-fit shadow-raised', !large && 'size-8')}
          onClick={() => setShown(true)}
          aria-label={large ? undefined : t('photos.show')}
        >
          <Eye aria-hidden="true" />
          {large && t('photos.show')}
        </Button>
      )}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** The chat evidence: asked for (and audited) only on "Show chat". */
function ChatCard({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [evidence, setEvidence] = useState<AdminEvidence | null>(null);
  const [busy, setBusy] = useState(false);
  const canView = can(me, 'reports.view_chat');
  const collecting = report.evidence === 'collecting';

  async function show() {
    if (busy) return;
    setBusy(true);
    try {
      setEvidence(await apiRequest<AdminEvidence>(`/v1/admin/reports/${report.id}/evidence`, { method: 'POST', body: {} }));
      // The view is audited: the history shows it on the next read.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.report(report.id),
      });
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  const snapshots = evidence?.chat ?? [];
  const sample = evidence?.sample;
  return (
    <SectionCard
      icon={MessagesSquare}
      title={t('report.chat')}
      actions={
        canView &&
        evidence === null && (
          <Button size="sm" variant="outline" onClick={() => void show()} disabled={busy}>
            <Eye aria-hidden="true" />
            {t('report.showChat')}
          </Button>
        )
      }
    >
      {evidence === null ? (
        collecting ? (
          <StatusDot tone="amber">{t('report.collecting')}</StatusDot>
        ) : !canView ? (
          <p className="flex items-center gap-2.5 text-sm text-muted-foreground">
            <IconChip icon={MessageSquare} />
            {t('report.chatNoAccess')}
          </p>
        ) : (
          // Nothing is read until "Show chat": the card says what that does instead of standing empty.
          <p className="text-sm text-muted-foreground">{t('report.chatHint')}</p>
        )
      ) : sample !== undefined && snapshots.length === 0 ? (
        // A detector's report keeps the text alone (no conversation is named): the copied one, or the latest with a link.
        <figure className="grid gap-2">
          <figcaption className="text-xs font-medium text-muted-foreground">{t(report.detector === 'early_links' ? 'report.sampleEarlyLinks' : 'report.sample')}</figcaption>
          <blockquote dir="auto" className="rounded-lg border bg-muted/50 px-3.5 py-2.5 text-sm break-words whitespace-pre-line">
            {sample}
          </blockquote>
          <p className="text-xs text-muted-foreground">{t('report.sampleHint')}</p>
        </figure>
      ) : snapshots.length === 0 ? (
        <EmptyState compact icon={MessagesSquare} title={collecting ? t('report.collecting') : t('report.noChat')} />
      ) : (
        <div className="grid gap-5">
          {snapshots.map((snapshot) => (
            <div key={snapshot.filingId} className="grid gap-3">
              <div className="flex items-center gap-3 text-xs text-muted-foreground" role="presentation">
                <span className="h-px flex-1 bg-border" aria-hidden="true" />
                <span className="tabular-nums">
                  {t('report.takenAt', {
                    date: formatDateTime(snapshot.takenAt, locale),
                  })}
                </span>
                <span className="h-px flex-1 bg-border" aria-hidden="true" />
              </div>
              <ol className="grid gap-2.5">
                {snapshot.messages.map((m) => (
                  <EvidenceBubble key={m.id} from={m.from} at={m.at} kind={m.kind} flags={m.photo?.viewOnce ? m.flags.filter((flag) => flag !== 'view_once' && flag !== 'view_once_cleared') : m.flags} late={m.late} named={m.named}>
                    {m.call ? (
                      <span className="text-muted-foreground">
                        {t('chats.call.detail', {
                          call: t(m.call.kind === 'video' ? 'evidence.call.video' : 'evidence.call.audio'),
                          detail: m.call.outcome === 'completed' ? formatDuration(m.call.durationSeconds, locale) : t(`chats.call.${m.call.outcome}` as MessageKey),
                        })}
                      </span>
                    ) : m.voice ? (
                      <EvidenceVoice reportId={report.id} messageId={m.id} durationMs={m.voice.durationMs} />
                    ) : m.photo ? (
                      <EvidencePhoto reportId={report.id} messageId={m.id} width={m.photo.width} height={m.photo.height} viewOnce={m.photo.viewOnce === true} cleared={m.photo.cleared === true} />
                    ) : m.gif ? (
                      <EvidenceGif gif={m.gif} />
                    ) : (
                      m.body
                    )}
                  </EvidenceBubble>
                ))}
                {snapshot.requests.map((r) => (
                  <EvidenceBubble key={r.id} from={r.from} at={r.at} kind="request" flags={[]} late={false} named={false}>
                    {r.body}
                  </EvidenceBubble>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

/**
 * A voice message of the evidence: its length, and "Listen", which fetches
 * the copy the report kept (each play is audited) and plays it from memory.
 */
function EvidenceVoice({ reportId, messageId, durationMs }: { reportId: string; messageId: string; durationMs: number }) {
  const { t, locale } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The bytes live only as long as the card shows them.
  useEffect(() => () => {
    if (src) URL.revokeObjectURL(src);
  }, [src]);

  async function listen() {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await apiFile(`/v1/admin/reports/${reportId}/evidence/${messageId}/recording`, { method: 'POST', body: {}, accept: 'audio/*' });
      setSrc(URL.createObjectURL(blob));
      void queryClient.invalidateQueries({ queryKey: queryKeys.report(reportId) });
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  const length = formatDuration(Math.round(durationMs / 1_000), locale);
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
        <span>{t('evidence.voice.length', { length })}</span>
        {src === null && (
          <Button size="sm" variant="outline" onClick={() => void listen()} disabled={busy}>
            <Play aria-hidden="true" />
            {t('evidence.voice.listen')}
          </Button>
        )}
      </span>
      {src !== null && <audio controls autoPlay src={src} aria-label={t('evidence.voice.player')} className="h-9 w-full max-w-xs" />}
    </span>
  );
}

/**
 * A photo message of the evidence: its size, and "Show photo", which fetches
 * the copy the report kept (each view is audited) and shows it from memory.
 * A view-once photo says so; one whose file was deleted before the evidence
 * was taken has no copy, so it says that instead of offering to show it.
 */
function EvidencePhoto({
  reportId,
  messageId,
  width,
  height,
  viewOnce = false,
  cleared = false,
}: {
  reportId: string;
  messageId: string;
  width: number;
  height: number;
  viewOnce?: boolean;
  cleared?: boolean;
}) {
  const { t, locale } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The bytes live only as long as the card shows them.
  useEffect(() => () => {
    if (src) URL.revokeObjectURL(src);
  }, [src]);

  async function show() {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await apiFile(`/v1/admin/reports/${reportId}/evidence/${messageId}/photo`, { method: 'POST', body: {}, accept: 'image/*' });
      setSrc(URL.createObjectURL(blob));
      void queryClient.invalidateQueries({ queryKey: queryKeys.report(reportId) });
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  const size = t('evidence.photo.size', { width: formatNumber(width, locale), height: formatNumber(height, locale) });
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
        {viewOnce && (
          <Badge variant="secondary">
            <Eye aria-hidden="true" />
            {t('evidence.photo.viewOnce')}
          </Badge>
        )}
        <span>{size}</span>
        {cleared ? (
          <span>{t('evidence.photo.cleared')}</span>
        ) : (
          src === null && (
            <Button size="sm" variant="outline" onClick={() => void show()} disabled={busy}>
              <ImageIcon aria-hidden="true" />
              {t('evidence.photo.show')}
            </Button>
          )
        )}
      </span>
      {src !== null && (
        <img src={src} alt={t('evidence.photo.alt')} width={width} height={height} className="h-auto max-h-96 w-auto max-w-full rounded-md border border-border object-contain" />
      )}
    </span>
  );
}

/**
 * A GIF of the evidence: the picture through the media host's GIF route
 * (no copy is kept: the provider's file, as anyone in the chat saw it), and
 * its id, which the evidence keeps.
 */
function EvidenceGif({ gif }: { gif: NonNullable<AdminEvidence['chat'][number]['messages'][number]['gif']> }) {
  const { t } = useI18n();
  return (
    <span className="grid gap-2">
      {gif.url && (
        <img
          src={gif.url}
          alt={t('evidence.gif.alt')}
          width={gif.width}
          height={gif.height}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="h-auto max-h-64 w-auto max-w-full rounded-md border border-border object-contain"
        />
      )}
      <code dir="ltr" className="text-xs break-all text-muted-foreground">
        {gif.id}
      </code>
    </span>
  );
}

/** An evidence message by its sender's role: the reported person at the end, the reporter at the start, anyone else dashed. */
function EvidenceBubble({
  from,
  at,
  kind,
  flags,
  late,
  named,
  children,
}: {
  from: AdminEvidence['chat'][number]['messages'][number]['from'];
  at: string;
  kind: string;
  flags: string[];
  late: boolean;
  named: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <ChatBubble
      side={from === 'reported' ? 'end' : 'start'}
      tone={from === 'reported' ? 'end' : from === 'reporter' ? 'start' : 'dashed'}
      label={t(`evidence.from.${from}` as MessageKey)}
      badges={named && <Badge variant="warning">{t('evidence.named')}</Badge>}
      kind={kind}
      flags={flags}
      ring={named}
      at={at}
      note={late ? t('evidence.late') : undefined}
    >
      {children}
    </ChatBubble>
  );
}
