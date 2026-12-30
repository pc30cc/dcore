import { isDangerReport, type AdminReportDetail, type AdminReportSummary } from '@app/shared';
import { ArrowLeft, ArrowRight, Landmark } from 'lucide-react';
import { useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { undoLast } from '@/lib/decisions';
import { formatAgo, formatDateTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { listState, useFromList } from '@/lib/listState';
import { openReport } from '@/lib/moderation';
import { useReport } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { decideReport, reportAnswerBy, reportSentence, useSendOnLeave } from '@/lib/reports';
import { can } from '@/lib/session';
import { DUE_SOON_MS, useNow } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { DueChip } from '../support/parts';
import { Chat } from './report/Chat';
import { Danger } from './report/Danger';
import { Decisions, ToDecisions, type ReportPress } from './report/Decisions';
import { Kept, Outcome, Steps } from './report/Outcome';
import { Before, Proof, WhoSaysWhat } from './report/Story';

/**
 * `/moderation/reports/:id`: a complaint as a story, from top to bottom.
 * Its sentence; where somebody may be in danger, whom to call and what is
 * kept, before anything else; who complains about whom and in what words;
 * the proof as it looked; what was decided about them before; then the
 * answers, which stand beside the story on a wide screen and after it on a
 * phone, a button at the thumb leading there. An answer waits its ten
 * seconds over the list, where the next one is.
 */
export function ReportPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const report = useReport(id);
  useSendOnLeave();
  useQueueKeys({ onUndo: undoLast });
  const code = report.isError ? asApiError(report.error).code : null;
  const missing = code === 'not_found' || code === 'validation_failed';
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {report.isSuccess ? (
        <Complaint key={id} report={report.data} />
      ) : (
        <>
          <PageHeader eyebrow={<Back />} crumb={t('report.title')} title={missing ? t('report.notFound') : report.isPending ? <Skeleton className="h-8 w-72 max-w-full" aria-hidden="true" /> : t('report.title')} />
          {report.isPending && <StorySkeleton />}
          {report.isError && !missing && <LoadError error={report.error} onRetry={() => void report.refetch()} />}
        </>
      )}
      <UndoStrip />
    </div>
  );
}

/** Back to the list this one was opened from. */
function Back() {
  const { t, dir } = useI18n();
  const from = useFromList();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={`/moderation/reports${from}`} className="inline-flex items-center gap-1 rounded-sm hover:text-foreground max-sm:-my-2 max-sm:min-h-10">
      <Arrow className="size-4" aria-hidden="true" />
      {t('reports.title')}
    </Link>
  );
}

function Complaint({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const from = useFromList();
  const now = useNow();
  const answers = useRef<HTMLDivElement>(null);
  const open = openReport(report);
  const danger = open && isDangerReport(report.reason);
  const answerBy = reportAnswerBy(report);
  const chat = report.context === 'chat' || report.conversationId !== null || report.detector === 'copied_messages' || report.detector === 'early_links' || report.filings.some((filing) => filing.conversationId !== undefined);

  /** Decided: the list is next, and «Undo» leads back here. */
  function decide(press: ReportPress, also: readonly AdminReportSummary[]) {
    decideReport({ report, also, ...press, onUndo: () => void navigate(`/moderation/reports/${report.id}`, { state: listState(from) }) });
    void navigate(`/moderation/reports${from}`);
  }

  return (
    <>
      <PageHeader
        eyebrow={<Back />}
        crumb={t('report.title')}
        title={
          <span className="text-pretty whitespace-normal">
            <Worded text={(t) => reportSentence(t, report)} />
          </span>
        }
        meta={
          <>
            {answerBy !== null && Date.parse(answerBy) - now < DUE_SOON_MS && <DueChip dueAt={answerBy} now={now} />}
            {report.resolution && <Badge variant={report.status === 'actioned' ? 'success' : 'muted'}>{t(`resolution.${report.resolution}` as MessageKey)}</Badge>}
            {report.filing && (
              <Badge variant="destructive">
                <Landmark aria-hidden="true" />
                {t('report.filed')}
              </Badge>
            )}
            <Badge variant="secondary">{t(`reportContext.${report.context}` as MessageKey)}</Badge>
            <time dateTime={report.filedAt} title={formatDateTime(report.filedAt, locale)}>
              {formatAgo(report.filedAt, locale, now)}
            </time>
            {open && report.assignee && <span>{report.assignee.id === me?.id ? t('reports.withYou') : t('reports.with', { name: report.assignee.displayName })}</span>}
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_23.5rem] lg:gap-6">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:gap-6">
          {danger && <Danger report={report} />}
          <WhoSaysWhat report={report} />
          {chat && <Chat report={report} />}
          <Proof report={report} />
          <Before report={report} state={listState(from)} />
        </div>
        <div ref={answers} tabIndex={-1} className="grid min-w-0 scroll-mt-20 gap-4 outline-none lg:sticky lg:top-20 lg:row-span-2">
          {!open && <Outcome report={report} />}
          <Decisions report={report} onDecide={decide} />
          {!danger && <Kept report={report} />}
        </div>
        <Steps history={report.history} />
      </div>
      {open && can(me, 'reports.resolve') && <ToDecisions target={answers} />}
    </>
  );
}

/** The story's own shape while it is read (a fast answer shows none of it). */
function StorySkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className="grid animate-in items-start gap-6 fill-mode-both delay-150 duration-240 fade-in-0 lg:grid-cols-[minmax(0,1fr)_23.5rem]">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton aria-hidden="true" className="h-72 rounded-2xl" />
      <Skeleton aria-hidden="true" className="h-96 rounded-2xl max-lg:hidden" />
    </div>
  );
}
