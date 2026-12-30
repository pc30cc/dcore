import { isDangerReport, type AdminAction, type AdminPenaltyKind, type AdminReportDetail, type AdminReportSummary, type ReportResolution } from '@app/shared';
import { ArrowDown, ChevronRight, CircleCheckBig, DoorClosed, EyeOff, Hand, Hourglass, Landmark, Lock, PencilLine, ThumbsUp, TriangleAlert, Undo2, UserCheck, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { toneChip, type Tone } from '@/components/ui/icon-chip';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { useCovered, useDecisions } from '@/lib/decisions';
import { asApiError } from '@/lib/http';
import { openReport, resolutionOfPenalty } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, useReasons } from '@/lib/queries';
import { reportKey, whomOf, whoOf } from '@/lib/reports';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { motionBehavior } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';
import { personLocale, prefilledMessage } from '@/lib/users';
import { cn } from '@/lib/utils';
import { KeepDialog } from '../KeepDialog';
import { AuthorityDialog, CloseDialog } from './Dialogs';
import { Part } from './Part';
import { PenaltySheet } from './PenaltySheet';

/** One press on a complaint: what is asked of the API, what the strip of the ten seconds says, and the others that close with it. */
export interface ReportPress {
  path: string;
  body: Record<string, unknown>;
  text: Wording;
  refusal?: boolean;
}

type Sheet = AdminPenaltyKind | 'close' | 'authority' | 'keep';

/** What each penalty is called in the records (`AdminAction.kind`). */
const PENALTY_OF: Partial<Record<AdminAction['kind'], AdminPenaltyKind>> = { warning: 'warn', suspension: 'suspend', ban: 'ban', shadowban: 'shadowban' };

/**
 * What was decided about them since this complaint came (or on it), or that
 * they are out already: what it can be closed with, without doing it again.
 */
function enoughAlready({ actions, record = [], filedAt, reported }: AdminReportDetail): ReportResolution | null {
  const since = [...actions, ...record.filter((action) => action.startsAt >= filedAt)].find((action) => action.revokedAt === null && PENALTY_OF[action.kind] !== undefined);
  const kind = since && PENALTY_OF[since.kind];
  if (kind) return resolutionOfPenalty[kind];
  return reported.status === 'suspended' || reported.status === 'banned' ? 'other_action' : null;
}

/**
 * What to do about a complaint: four answers, each with what happens to
 * both of them said before it is pressed. Nothing and a warning are one
 * press (ten seconds to take it back); what keeps somebody out asks for how
 * long and shows what they will read. The rest is folded under it. Only
 * what this admin's role may do is there.
 */
export function Decisions({ report, onDecide }: { report: AdminReportDetail; onDecide: (press: ReportPress, also: readonly AdminReportSummary[]) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [same, setSame] = useState(false);
  const decided = useCovered().has(reportKey(report));
  const open = openReport(report);
  const danger = isDangerReport(report.reason);
  const { status } = report.reported;
  const erased = status === 'purged';
  const mayClose = open && can(me, 'reports.resolve');
  // Nothing more to take from an account that is gone, or out for good.
  const may = (kind: AdminPenaltyKind) => mayClose && !erased && status !== 'banned' && can(me, `users.${kind}`);
  const [mayWarn, maySuspend, mayBan, mayHide] = [may('warn'), may('suspend'), may('ban'), may('shadowban')];
  const reasons = useReasons(mayWarn);
  const enough = enoughAlready(report);
  // Never danger: each of those is read by itself.
  const twins = danger ? [] : report.otherOpen.filter((other) => other.reason === report.reason);
  const also = same ? twins : [];
  const [who, whom] = [whoOf(t, report), whomOf(t, report)];
  const names = { who, whom };
  const told = report.reporter !== null;
  const mine = report.assignee !== null && report.assignee.id === me?.id;
  // A warning in one press only where its words are ready, and where a message is all it takes.
  const message = danger || report.reason === 'other' ? '' : prefilledMessage(reasons.data, report.reason, personLocale(report.locale ?? 'fa'));

  const send = (press: ReportPress) => {
    setSheet(null);
    onDecide({ ...press, path: `/v1/admin/reports/${report.id}/${press.path}`, body: { ...press.body, ...(also.length > 0 ? { sameTarget: true } : {}) } }, also);
  };
  /** What happens to them, then what the one who complained hears. What the server noticed itself hides them until somebody decides, and nobody is told. */
  const both = (effect: Wording | null, tell: 'report.tell.actioned' | 'report.tell.reviewed', stays = false): Wording => (t, locale) =>
    [effect?.(t, locale), told ? t(tell, names) : stays && t('report.effect.shown', names)].filter(Boolean).join(' ');
  const lines = {
    enough: both((t) => t(enough === 'other_action' ? 'report.effect.out' : 'report.effect.enough', names), 'report.tell.actioned'),
    nothing: both(told ? (t) => t('report.effect.nothing', names) : null, 'report.tell.reviewed', true),
    warn: both((t) => (message === '' ? t('report.effect.warn.write', names) : t('report.effect.warn', { whom, text: message })), 'report.tell.actioned', true),
    suspend: both((t) => t('report.effect.suspend', names), 'report.tell.actioned'),
    ban: both((t) => t('report.effect.ban', names), 'report.tell.actioned'),
  };
  const closed: Wording = (t) => t('queue.did.report.nothing', { name: whomOf(t, report) });
  /** A warning in one press where its words stand there, else the sheet to write them. */
  const warn = () =>
    message === '' ? setSheet('warn') : send({ path: 'penalty', body: { kind: 'warn', reason: report.reason, reasonText: message }, text: (t) => t('queue.did.report.warn', { name: whomOf(t, report) }) });

  const close = () => setSheet(null);
  const kept = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.report(report.id) });
    void queryClient.invalidateQueries({ queryKey: ['holds'] });
    close();
  };
  const sheets = (
    <>
      {(sheet === 'warn' || sheet === 'suspend' || sheet === 'ban' || sheet === 'shadowban') && <PenaltySheet report={report} kind={sheet} onClose={close} onSend={send} />}
      {sheet === 'close' && <CloseDialog report={report} also={also.length} onClose={close} onSend={send} />}
      {sheet === 'authority' && <AuthorityDialog report={report} onClose={close} onDone={kept} />}
      {sheet === 'keep' && <KeepDialog about={{ user: report.reported, conversationId: report.conversationId, reportId: report.id }} onClose={close} onDone={kept} />}
    </>
  );
  const more = <More report={report} mayClose={mayClose} mayHide={mayHide} onSheet={setSheet} />;

  if (!open)
    return (
      <>
        {more}
        {sheets}
      </>
    );
  return (
    <Part title={t('report.decide')}>
      {report.assignee && !mine && (
        <p className="flex items-center gap-2 rounded-xl bg-warning-soft px-3.5 py-2.5 text-[0.8125rem] leading-6 text-warning">
          <UserCheck className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          <Worded text={(t) => t('report.taken.by', { name: report.assignee!.displayName })} />
        </p>
      )}
      {decided ? (
        <p className="flex items-center gap-2.5 text-[0.9375rem] leading-7 font-semibold">
          <CircleCheckBig className="size-5 shrink-0 text-success" strokeWidth={1.75} aria-hidden="true" />
          {t('report.decided')}
        </p>
      ) : !mayClose ? (
        <p className="text-sm leading-7 text-muted-foreground">{t('report.readOnly')}</p>
      ) : (
        <>
          {erased && <p className="rounded-xl bg-muted px-3.5 py-2.5 text-[0.8125rem] leading-6 text-secondary-foreground">{t('report.erased')}</p>}
          <ul className="grid gap-2.5">
            {enough && <Choice icon={ThumbsUp} tone="green" title={t('report.do.enough')} line={lines.enough} onPress={() => send({ path: 'resolve', body: { resolution: enough }, text: closed })} />}
            <Choice icon={Hand} tone="neutral" title={t('report.do.nothing')} line={lines.nothing} onPress={() => send({ path: 'dismiss', body: { resolution: 'no_violation' }, text: closed })} />
            {mayWarn && (
              <Choice
                icon={TriangleAlert}
                tone="amber"
                title={t('report.do.warn')}
                line={lines.warn}
                opens={message === ''}
                onPress={warn}
                foot={
                  message !== '' && (
                    <button type="button" onClick={() => setSheet('warn')} className="flex min-h-10 w-full items-center gap-1.5 border-t px-3.5 text-[0.8125rem] font-semibold text-primary transition-colors duration-160 ease-standard hover:bg-accent">
                      <PencilLine className="size-4" strokeWidth={1.9} aria-hidden="true" />
                      {t('report.otherWords')}
                    </button>
                  )
                }
              />
            )}
            {maySuspend && <Choice icon={Hourglass} tone="red" title={t('report.do.suspend')} line={lines.suspend} opens onPress={() => setSheet('suspend')} />}
            {mayBan && <Choice icon={DoorClosed} tone="red" title={t('report.do.ban')} line={lines.ban} opens onPress={() => setSheet('ban')} />}
          </ul>
          {twins.length > 0 && (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl bg-muted px-3.5 py-2.5 text-[0.8125rem] leading-6 font-medium">
              <input type="checkbox" checked={same} onChange={(event) => setSame(event.target.checked)} className="size-[18px] shrink-0 accent-primary" />
              {t('report.same', { n: twins.length })}
            </label>
          )}
        </>
      )}
      {!decided && more}
      {sheets}
    </Part>
  );
}

/** One answer: what it is and, in a line, what happens to both. `opens`: it asks for something first. */
function Choice({ icon: Icon, tone, title, line, opens = false, onPress, foot }: { icon: LucideIcon; tone: Tone; title: string; line: Wording; opens?: boolean; onPress: () => void; foot?: ReactNode }) {
  return (
    <li className="overflow-hidden rounded-xl border">
      <button type="button" onClick={onPress} className="flex w-full items-start gap-3 px-3.5 py-3 text-start transition-colors duration-160 ease-standard hover:bg-accent">
        <span aria-hidden="true" className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-[11px]', toneChip[tone])}>
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-[0.9375rem] leading-6 font-semibold">{title}</span>
          <span className="text-[0.8125rem] leading-[1.7] text-pretty text-muted-foreground">
            <Worded text={line} />
          </span>
        </span>
        {opens && <ChevronRight className="mt-3 size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />}
      </button>
      {foot}
    </li>
  );
}

/** What is seldom needed, folded: taking it, closing it another way, and what the law asks for. */
function More({ report, mayClose, mayHide, onSheet }: { report: AdminReportDetail; mayClose: boolean; mayHide: boolean; onSheet: (sheet: Sheet) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [busy, setBusy] = useState(false);
  const open = openReport(report);
  const danger = isDangerReport(report.reason);
  const mine = report.assignee !== null && report.assignee.id === me?.id;
  const mayTake = open && can(me, 'reports.assign');
  const mayKeep = can(me, 'reports.hold');
  const whom = whomOf(t, report);
  const id = me?.id ?? null;

  async function take(to: string | null) {
    if (busy) return;
    setBusy(true);
    try {
      const summary = await apiRequest<AdminReportSummary>(`/v1/admin/reports/${report.id}/assign`, { method: 'POST', body: { to, from: report.assignee?.id ?? null } });
      queryClient.setQueryData<AdminReportDetail>(queryKeys.report(report.id), (was) => was && { ...was, ...summary });
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      showToast((t) => t(to === null ? 'report.left' : 'report.tookIt'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.report(report.id) });
    }
  }

  const rows = [
    ...(mayTake ? [mine ? { key: 'leave', icon: Undo2, title: t('report.leave'), line: t('report.leave.hint'), onPress: () => void take(null) } : { key: 'take', icon: UserCheck, title: t('report.take'), line: t('report.take.hint'), onPress: () => void take(id) }] : []),
    ...(mayClose ? [{ key: 'close', icon: CircleCheckBig, title: t('report.close'), line: t('report.close.hint'), onPress: () => onSheet('close') }] : []),
    ...(mayHide ? [{ key: 'hide', icon: EyeOff, title: t('report.do.shadowban'), line: t('report.effect.shadowban', { whom }), onPress: () => onSheet('shadowban') }] : []),
    ...(mayKeep && report.filing === null ? [{ key: 'authority', icon: Landmark, title: t('report.authorityTold'), line: t('report.authorityTold.hint'), onPress: () => onSheet('authority') }] : []),
    ...(mayKeep && !danger && report.holds.length === 0 ? [{ key: 'keep', icon: Lock, title: t('report.keep'), line: t('report.keep.hint'), onPress: () => onSheet('keep') }] : []),
  ];
  if (rows.length === 0) return null;
  return (
    <details className={cn('group', open ? '-mb-2' : 'rounded-2xl border bg-card shadow-card')}>
      <summary className={cn('flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden', !open && 'min-h-14 px-4 sm:px-5')}>
        <span className="min-w-0 flex-1">{t('report.more')}</span>
        <ChevronRight className="size-4 text-muted-foreground transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
      </summary>
      <ul className={cn('grid gap-0.5 pt-1 pb-2', !open && 'px-2 pb-3 sm:px-3')}>
        {rows.map(({ key, icon: Icon, title, line, onPress }) => (
          <li key={key}>
            <button type="button" onClick={onPress} disabled={busy} className="flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-start transition-colors duration-160 ease-standard hover:bg-accent">
              <Icon className="mt-0.5 size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <span className="grid min-w-0 flex-1">
                <span className="text-sm leading-6 font-medium">{title}</span>
                <span className="text-[0.8125rem] leading-[1.6] text-pretty text-muted-foreground">{line}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** On a phone the story comes first: a button at the thumb leads to the answers while they are further down. It stands where lines of text end, to cover the least of them. */
export function ToDecisions({ target }: { target: RefObject<HTMLElement | null> }) {
  const { t } = useI18n();
  const [below, setBelow] = useState(false);
  // The strip of the last decision stands at the same foot: the button goes over it.
  const raised = useDecisions().some((decision) => decision.state === 'waiting');
  useEffect(() => {
    if (!target.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry) setBelow(!entry.isIntersecting && entry.boundingClientRect.top > 0);
      },
      { rootMargin: '0px 0px -160px 0px' },
    );
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [target]);
  if (!below) return null;
  return (
    <div
      data-slot="to-decisions"
      className={cn(
        'pointer-events-none fixed inset-x-3.5 z-20 flex justify-end transition-[bottom] duration-240 ease-standard lg:hidden',
        raised ? 'bottom-[calc(var(--shell-foot,0px)+4.25rem+env(safe-area-inset-bottom))]' : 'bottom-[calc(var(--shell-foot,0px)+0.875rem+env(safe-area-inset-bottom))]',
      )}
    >
      <Button
        type="button"
        gradient
        onClick={() => {
          target.current?.scrollIntoView({ block: 'start', behavior: motionBehavior() });
          target.current?.focus({ preventScroll: true });
        }}
        className="pointer-events-auto h-12 animate-in rounded-full px-6 text-[0.9375rem] font-bold duration-240 ease-enter fade-in-0 slide-in-from-bottom-3 max-sm:h-12"
      >
        {t('report.decide.go')}
        <ArrowDown aria-hidden="true" />
      </Button>
    </div>
  );
}
