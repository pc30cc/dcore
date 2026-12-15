import { REPORT_ANSWER_MS, type AdminReportSummary, type AdminReportView, type SpamDetector } from '@app/shared';
import { Bot, CheckCheck, ChevronDown, Flag } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { listState } from '@/lib/listState';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { detectorWord, isReportView, priorityTone, reportViews } from '@/lib/moderation';
import { useReports } from '@/lib/queries';
import { useNow } from '@/lib/support';
import { cn } from '@/lib/utils';
import { DueChip } from '../support/parts';
import { ListKeysHint } from '../users/parts';
import { RefreshButton } from './QueueParts';

/**
 * `/moderation/reports`: the queue (most urgent first), the admin's own, the
 * unassigned ones and the closed ones (`?view=`). An open report shows the
 * time left to answer it (REPORT_ANSWER_HOURS after its filing) or how far
 * past it is; the order stays the server's. J and K move through the rows,
 * Enter opens one (`useListKeys`).
 */
export function ReportsPage() {
  const { t, dir } = useI18n();
  const [params, setParams] = useSearchParams();
  const raw = params.get('view');
  const view: AdminReportView = isReportView(raw) ? raw : 'queue';
  const reports = useReports(view);
  const items = reports.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Flag} title={t('reports.title')} actions={<RefreshButton onClick={() => void reports.refetch()} busy={reports.isFetching} />} />
      <Tabs value={view} onValueChange={(value) => setParams(value === 'queue' ? {} : { view: value }, { replace: true })} dir={dir} className="min-w-0 gap-0">
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <TabsScroller value={view} className="min-w-0 flex-1 sm:-mx-1 sm:px-1">
              <TabsList aria-label={t('reports.title')}>
                {reportViews.map((v) => (
                  <TabsTrigger key={v} value={v}>
                    {t(`reports.view.${v}` as MessageKey)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
          </div>
          <TabsContent value={view} className="flex flex-col">
            {reports.isPending ? (
              <TableSkeleton rows={6} />
            ) : reports.isError && items.length === 0 ? (
              <div className="p-4">
                <LoadError error={reports.error} onRetry={() => void reports.refetch()} />
              </div>
            ) : items.length === 0 ? (
              <EmptyState icon={view === 'resolved' ? CheckCheck : Flag} tone={view === 'resolved' ? 'neutral' : 'green'} title={view === 'resolved' ? t('reports.emptyClosed') : t('queue.empty')} />
            ) : (
              <ReportTable rows={items} closed={view === 'resolved'} />
            )}
            {items.length > 0 && (
              <div className={cn('items-center justify-between gap-3 border-t px-4 py-3', reports.hasNextPage ? 'flex' : 'hidden md:flex')}>
                <ListKeysHint className="hidden md:flex" />
                {reports.hasNextPage && (
                  <Button variant="outline" size="sm" className="ms-auto" onClick={() => void reports.fetchNextPage()} disabled={reports.isFetchingNextPage}>
                    <ChevronDown aria-hidden="true" />
                    {t('common.loadMore')}
                  </Button>
                )}
              </div>
            )}
          </TabsContent>
        </Card>
      </Tabs>
    </div>
  );
}

export function PriorityCell({ priority }: { priority: number }) {
  const { locale } = useI18n();
  return (
    <StatusDot tone={priorityTone(priority)} className="tabular-nums">
      {formatNumber(priority, locale)}
    </StatusDot>
  );
}

export function ReasonBadge({ reason, className }: { reason: AdminReportSummary['reason']; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={reason === 'child_safety' ? 'destructive' : 'secondary'} className={className}>
      {t(`reportReason.${reason}` as MessageKey)}
    </Badge>
  );
}

/** A report the server filed by itself: a quiet round mark where a reporter's face would be, and the word (with its detector, when one filed it). */
function Automatic({ detector }: { detector: SpamDetector | undefined }) {
  const { t } = useI18n();
  return (
    <span className="flex items-center gap-3 text-sm text-muted-foreground">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent" aria-hidden="true">
        <Bot className="size-[18px]" strokeWidth={1.75} />
      </span>
      {t(detector ? detectorWord[detector] : 'common.automatic')}
    </span>
  );
}

/** When an open report should be answered by: its filing plus REPORT_ANSWER_HOURS; null for a closed one. */
function reportAnswerBy(report: Pick<AdminReportSummary, 'status' | 'filedAt'>): string | null {
  if (report.status !== 'open' && report.status !== 'in_review') return null;
  return new Date(Date.parse(report.filedAt) + REPORT_ANSWER_MS).toISOString();
}

function ReportTable({ rows, closed }: { rows: readonly AdminReportSummary[]; closed: boolean }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const now = useNow();
  // The report page's back link and its close return to this view.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows, open: (report) => void navigate(`/moderation/reports/${report.id}`, { state }) });
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="hidden sm:table-cell">{t('reports.col.priority')}</TableHead>
          <TableHead>{t('reports.col.reason')}</TableHead>
          <TableHead>{t('reports.col.reported')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('reports.col.reporter')}</TableHead>
          <TableHead className="hidden lg:table-cell">{t('reports.col.context')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('reports.col.filed')}</TableHead>
          {!closed && <TableHead className="hidden sm:table-cell">{t('reports.col.answerBy')}</TableHead>}
          {closed ? (
            <>
              <TableHead className="hidden md:table-cell">{t('reports.col.resolution')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('reports.col.closed')}</TableHead>
            </>
          ) : (
            <>
              <TableHead className="hidden md:table-cell">{t('reports.col.assignee')}</TableHead>
              <TableHead className="hidden lg:table-cell">{t('reports.col.evidence')}</TableHead>
            </>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((report, index) => {
          const answerBy = closed ? null : reportAnswerBy(report);
          return (
            // The reason is the row's link (keyboard, screen reader, a new tab); a click elsewhere on the row opens it too.
            <TableRow
              key={report.id}
              {...rowProps(index)}
              className="cursor-pointer"
              onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/moderation/reports/${report.id}`, { state })}
            >
              <TableCell className="hidden sm:table-cell">
                <PriorityCell priority={report.priority} />
              </TableCell>
              <TableCell>
                {/* On a phone the priority and the time to answer sit with the reason (their columns are the first to go). */}
                <span className="mb-1 flex flex-wrap items-center gap-1.5 sm:hidden">
                  <PriorityCell priority={report.priority} />
                  {answerBy && <DueChip dueAt={answerBy} now={now} />}
                </span>
                <Link
                  to={`/moderation/reports/${report.id}`}
                  state={state}
                  data-list-primary=""
                  aria-label={t('reports.openReport', {
                    reason: t(`reportReason.${report.reason}` as MessageKey),
                    name: report.reported.name ?? report.reported.id,
                  })}
                  className="inline-flex rounded-full"
                >
                  <ReasonBadge reason={report.reason} className="whitespace-normal sm:whitespace-nowrap" />
                </Link>
              </TableCell>
              <TableCell className="max-w-56">
                <UserRef user={report.reported} />
              </TableCell>
              <TableCell className="hidden max-w-56 md:table-cell">
                {report.reporter ? <UserRef user={report.reporter} /> : <Automatic detector={report.detector} />}
              </TableCell>
              <TableCell className="hidden text-sm lg:table-cell">{t(`reportContext.${report.context}` as MessageKey)}</TableCell>
              <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{formatDate(report.filedAt, locale)}</TableCell>
              {!closed && <TableCell className="hidden sm:table-cell">{answerBy && <DueChip dueAt={answerBy} now={now} />}</TableCell>}
              {closed ? (
                <>
                  <TableCell className="hidden text-sm md:table-cell">{report.resolution ? t(`resolution.${report.resolution}` as MessageKey) : t('common.none')}</TableCell>
                  <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{report.resolvedAt ? formatDate(report.resolvedAt, locale) : t('common.none')}</TableCell>
                </>
              ) : (
                <>
                  <TableCell className="hidden text-sm md:table-cell">{report.assignee?.displayName ?? t('common.none')}</TableCell>
                  <TableCell className="hidden text-sm lg:table-cell">{report.evidence === 'collecting' && <StatusDot tone="amber">{t('report.collecting')}</StatusDot>}</TableCell>
                </>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
