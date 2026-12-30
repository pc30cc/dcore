import { ChevronDown, ChevronRight, Flag, Siren } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { OldestWait } from '@/components/moderation/OldestWait';
import { QueueDone } from '@/components/moderation/QueueDone';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { undoLast, useUndecided } from '@/lib/decisions';
import { formatAgo, formatDate, joinFacts } from '@/lib/format';
import { useListKeys, type ListKeys } from '@/lib/listKeys';
import { listState } from '@/lib/listState';
import { LATE_COMPLAINT_MINUTES } from '@/lib/moderation';
import { useReports } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { inDanger, reportAnswerBy, reportKey, reportSentence, rowsByPerson, useSendOnLeave, type ReportRow } from '@/lib/reports';
import { DUE_SOON_MS, useNow } from '@/lib/support';
import { useLookAgain } from '@/lib/useQueue';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { DueChip } from '../support/parts';
import { ListKeysHint } from '../users/parts';
import { RefreshButton } from './QueueParts';

type View = 'queue' | 'mine' | 'resolved';
const VIEWS: Readonly<Record<View, MessageKey>> = { queue: 'reports.view.queue', mine: 'reports.view.mine', resolved: 'reports.view.resolved' };
/** What is finished once this list is (`QueueDone` leads to something else). */
const FINISHED = ['reports', 'urgent'] as const;
const BOX = 'min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card';

/**
 * `/moderation/reports`: who complains about whom, each in a sentence. The
 * most urgent first (the server's order), where somebody may be in danger
 * before everything else; one row a person, however many complain about
 * them. A row says where and how long ago, and is marked once its answer is
 * nearly or already late. `?view=`: the ones this admin has taken, and the
 * closed ones with what came of them. J and K move, Enter opens.
 */
export function ReportsPage() {
  const { t } = useI18n();
  const wide = useWide();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = params.get('view');
  const view: View = raw === 'mine' || raw === 'resolved' ? raw : 'queue';
  const closed = view === 'resolved';
  const reports = useReports(view);
  const loaded = useMemo(() => reports.data?.pages.flatMap((page) => page.items) ?? [], [reports.data]);
  const undecided = useUndecided(loaded, reportKey);
  const rows = useMemo(() => {
    if (closed) return loaded.map((report) => ({ report, more: 0 }));
    const people = rowsByPerson(undecided);
    return [...people.filter(inDanger), ...people.filter((row) => !inDanger(row))];
  }, [closed, loaded, undecided]);
  const urgent = closed ? 0 : rows.filter(inDanger).length;
  const { waiting, oldestAt } = reports.data?.pages.at(-1) ?? {};
  const left = waiting === undefined ? undefined : Math.max(undecided.length, waiting - (loaded.length - undecided.length));
  // A complaint's way back, and «Undo», return to this view.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows, open: ({ report }) => void navigate(`/moderation/reports/${report.id}`, { state }) });
  useQueueKeys({ onUndo: undoLast });
  useSendOnLeave();
  useLookAgain(view === 'queue' && reports.isSuccess && rows.length === 0 && !reports.hasNextPage, reports.refetch);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('reports.title')}
        meta={
          left !== undefined &&
          left > 0 && (
            <>
              <span className="font-medium text-secondary-foreground">{t('reports.waiting', { n: left })}</span>
              {oldestAt !== undefined && <OldestWait since={oldestAt} late={LATE_COMPLAINT_MINUTES} />}
              <ListKeysHint className="hidden lg:flex" />
            </>
          )
        }
        actions={
          <>
            <Segmented
              label={t('reports.views')}
              value={view}
              options={['queue', 'mine', 'resolved'] as const}
              text={(option) => t(VIEWS[option])}
              onChange={(next) => setParams(next === 'queue' ? {} : { view: next }, { replace: true })}
              className="max-sm:w-full"
            />
            {wide && <RefreshButton onClick={() => void reports.refetch()} busy={reports.isFetching} />}
          </>
        }
      />
      {reports.isPending ? (
        <RowsSkeleton />
      ) : reports.isError && loaded.length === 0 ? (
        <LoadError error={reports.error} onRetry={() => void reports.refetch()} />
      ) : rows.length === 0 ? (
        view === 'queue' ? (
          <QueueDone kinds={FINISHED} title={t('reports.done')} />
        ) : (
          <div className={BOX}>
            <EmptyState icon={Flag} title={t(closed ? 'reports.emptyClosed' : 'reports.emptyMine')} body={closed ? undefined : t('reports.emptyMine.hint')} />
          </div>
        )
      ) : (
        <div data-list-scope="" className="grid min-w-0 gap-4">
          {urgent > 0 && (
            <Rows rows={rows.slice(0, urgent)} first={0} rowProps={rowProps} state={state} title={t('reports.first')} urgent />
          )}
          {rows.length > urgent && (
            <Rows rows={rows.slice(urgent)} first={urgent} rowProps={rowProps} state={state} title={urgent > 0 ? t('reports.rest') : undefined} />
          )}
          {reports.hasNextPage && (
            <Button variant="outline" className="mx-auto" onClick={() => void reports.fetchNextPage()} disabled={reports.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          )}
        </div>
      )}
      <UndoStrip />
    </div>
  );
}

/** Complaints one under the other; `first`: the place of the first of them in the whole list (the keys count on). */
function Rows({ rows, first, rowProps, state, title, urgent = false }: { rows: readonly ReportRow[]; first: number; rowProps: ListKeys['rowProps']; state: unknown; title?: string | undefined; urgent?: boolean }) {
  return (
    <section className={cn(BOX, urgent && 'border-destructive/30')}>
      {title !== undefined && (
        <h2 className={cn('flex min-h-12 items-center gap-2.5 border-b px-4 py-2.5 text-[0.9375rem] leading-6 font-semibold sm:px-5', urgent && 'border-destructive/20 bg-destructive-soft text-destructive')}>
          {urgent && <Siren className="size-[18px] shrink-0" strokeWidth={1.9} aria-hidden="true" />}
          {title}
        </h2>
      )}
      <ul className="grid divide-y">
        {rows.map((row, index) => (
          <li key={row.report.id} {...rowProps(first + index)} className="scroll-mt-20 scroll-mb-4 data-active:bg-muted">
            <Row {...row} state={state} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A complaint in a sentence, with the face it is about; the whole row opens it. */
function Row({ report, more, state }: ReportRow & { state: unknown }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const now = useNow();
  const answerBy = reportAnswerBy(report);
  return (
    <Link
      to={`/moderation/reports/${report.id}`}
      state={state}
      data-list-primary=""
      className="flex min-h-[4.5rem] items-center gap-3.5 px-4 py-3 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5"
    >
      <Avatar url={report.reported.photoUrl} size={40} />
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] items-center justify-items-start gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <span className="grid min-w-0 gap-0.5">
          <span className="text-[0.9375rem] leading-6 font-semibold text-pretty">
            <Worded text={(t) => reportSentence(t, report)} />
          </span>
          <span className="text-[0.8125rem] leading-5 text-muted-foreground">
            {joinFacts(
              [
                ...(report.resolution && report.resolvedAt
                  ? [t(`resolution.${report.resolution}` as MessageKey), formatDate(report.resolvedAt, locale)]
                  : [
                      t(`reportContext.${report.context}` as MessageKey),
                      formatAgo(report.filedAt, locale, now),
                      ...(report.assignee ? [report.assignee.id === me?.id ? t('reports.withYou') : t('reports.with', { name: report.assignee.displayName })] : []),
                      ...(report.evidence === 'collecting' ? [t('report.collecting')] : []),
                    ]),
                ...(more > 0 ? [t('reports.more', { n: more })] : []),
              ],
              locale,
            )}
          </span>
        </span>
        <Late answerBy={answerBy} now={now} />
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" />
    </Link>
  );
}

/** Only what is late, or nearly: how long ago each came is said already. */
function Late({ answerBy, now }: { answerBy: string | null; now: number }): ReactNode {
  return answerBy !== null && Date.parse(answerBy) - now < DUE_SOON_MS && <DueChip dueAt={answerBy} now={now} />;
}

/** The list's own shape while it is read (a fast answer shows none of it). */
function RowsSkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className={cn(BOX, 'animate-in divide-y fill-mode-both delay-150 duration-240 fade-in-0')}>
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex min-h-[4.5rem] items-center gap-3.5 px-4 py-3 sm:px-5">
          <Skeleton className="size-10 rounded-full" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-3/5 rounded-md" />
            <Skeleton className="h-3 w-2/5 rounded-md" />
          </span>
        </div>
      ))}
    </div>
  );
}
