import type { AdminReportDetail, AdminReportHistoryEntry } from '@app/shared';
import { BellRing, ChevronRight, CircleCheckBig, Landmark, Lock } from 'lucide-react';
import { Link } from 'react-router';
import { PenaltyList } from '@/components/moderation/Penalty';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { formatDateTime, joinFacts } from '@/lib/format';
import { holdSentence } from '@/lib/holds';
import { whoOf } from '@/lib/reports';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { Part } from './Part';

const CLOSED: ReadonlySet<string> = new Set(['report.resolve', 'report.dismiss']);

/** A complaint that is over: what came of it, when and by whom, and that the one who complained was told. */
export function Outcome({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const by = report.history.find((entry) => CLOSED.has(entry.action))?.admin;
  return (
    <Part title={t('report.outcome')}>
      <div className="flex gap-3">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-success-soft text-success">
          <CircleCheckBig className="size-5" strokeWidth={1.75} />
        </span>
        <div className="grid content-center gap-0.5">
          <p className="text-[0.9375rem] leading-6 font-semibold">{t(report.resolution ? (`resolution.${report.resolution}` as MessageKey) : (`reportStatus.${report.status}` as MessageKey))}</p>
          <p className="text-[0.8125rem] leading-5 text-muted-foreground">
            {joinFacts([...(report.resolvedAt ? [formatDateTime(report.resolvedAt, locale)] : []), ...(by ? [t('moderation.by', { name: by.displayName })] : [])], locale)}
          </p>
        </div>
      </div>
      {report.actions.length > 0 && <PenaltyList actions={report.actions} className="border-t pt-4" />}
      {report.reporterNotified && (
        <p className="flex items-center gap-2 text-[0.8125rem] leading-6 text-muted-foreground">
          <BellRing className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          {t('report.reporterTold', { who: whoOf(t, report) })}
        </p>
      )}
    </Part>
  );
}

/** What is kept for the law because of it, and which authority was told. */
export function Kept({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { holds, filing } = report;
  const seesAll = can(me, 'reports.hold');
  if (holds.length === 0 && filing === null) return null;
  return (
    <Part title={t('report.keptFor')}>
      <ul className="grid gap-3 text-sm leading-7">
        {filing && (
          <li className="flex gap-2.5">
            <Landmark className="mt-1.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0">
              {t('report.filing', { date: formatDateTime(filing.filedAt, locale), authority: t(`authority.${filing.authority}` as MessageKey) })}
              {filing.externalRef && (
                <>
                  {' '}
                  {t('report.caseNumber')}: <bdi className="font-medium">{filing.externalRef}</bdi>
                </>
              )}
            </span>
          </li>
        )}
        {holds.map((hold) => (
          <li key={hold.id} className="flex gap-2.5">
            <Lock className="mt-1.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0">{holdSentence(t, hold, locale)}</span>
          </li>
        ))}
      </ul>
      {seesAll && holds.length > 0 && (
        <Link to="/moderation/holds" className="inline-flex min-h-10 w-fit items-center gap-1 rounded-md text-sm font-medium text-primary hover:underline">
          {t('holds.title')}
          <ChevronRight className="size-4 rtl:-scale-x-100" aria-hidden="true" />
        </Link>
      )}
    </Part>
  );
}

/** What happens to a complaint, in its own words; the same thing by the same colleague in a row is one line with a count. */
const STEPS: Readonly<Record<string, MessageKey>> = {
  'report.view_chat': 'report.event.view_chat',
  'report.assign': 'report.event.assign',
  'report.resolve': 'report.event.resolve',
  'report.dismiss': 'report.event.dismiss',
  'report.file': 'report.event.file',
};
const REPEATED: ReadonlySet<string> = new Set(['report.view_chat', 'report.listen_recording', 'report.view_photo']);

function linesOf(history: readonly AdminReportHistoryEntry[]): { entry: AdminReportHistoryEntry; count: number }[] {
  const lines: { entry: AdminReportHistoryEntry; count: number }[] = [];
  for (const entry of history) {
    const last = lines.at(-1);
    if (last && REPEATED.has(entry.action) && last.entry.action === entry.action && last.entry.admin?.id === entry.admin?.id) last.count += 1;
    else lines.push({ entry, count: 1 });
  }
  return lines;
}

/** Who did what with the complaint, folded: nobody needs it to decide. */
export function Steps({ history }: { history: readonly AdminReportHistoryEntry[] }) {
  const { t, locale } = useI18n();
  if (history.length === 0) return null;
  return (
    <details className="group rounded-2xl border bg-card text-card-foreground shadow-card">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-2xl px-4 text-[0.9375rem] font-semibold select-none sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">{t('report.history')}</span>
        <ChevronRight className="size-4 text-muted-foreground transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
      </summary>
      <ol className="grid gap-3.5 px-4 pb-5 sm:px-5">
        {linesOf(history).map(({ entry, count }) => {
          const known = STEPS[entry.action];
          return (
            <li key={entry.id} className="grid gap-0.5">
              <span className="text-sm leading-6 font-medium">
                {known ? (
                  t(known)
                ) : hasMessage(`auditAction.${entry.action}`) ? (
                  auditActionLabel(entry.action, t)
                ) : (
                  <bdi dir="ltr" className="font-mono text-xs">
                    {entry.action}
                  </bdi>
                )}
                {count > 1 && <span className="font-normal text-muted-foreground"> {t('report.times', { n: count })}</span>}
              </span>
              <span className="text-[0.8125rem] leading-5 text-muted-foreground">{joinFacts([formatDateTime(entry.at, locale), entry.admin?.displayName ?? t('audit.system')], locale)}</span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
