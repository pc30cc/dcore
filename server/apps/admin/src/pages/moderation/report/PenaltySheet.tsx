import type { AdminPenaltyKind, AdminReportDetail } from '@app/shared';
import { ChevronRight } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { MessageField, NOTE_MAX, ReasonField } from '@/components/moderation/ActionDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDate, todayDay } from '@/lib/format';
import { useReasons } from '@/lib/queries';
import { whomOf } from '@/lib/reports';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { endOf, penaltyBody, penaltyProblems, personLocale, prefilledMessage, untilPresets, type PenaltyForm, type PenaltyProblems, type UntilChoice } from '@/lib/users';
import type { ReportPress } from './Decisions';

/** The sheet is called what the pressed row was, and so is its button. */
const WORDS: Readonly<Record<AdminPenaltyKind, { title: MessageKey; effect: MessageKey }>> = {
  warn: { title: 'report.do.warn', effect: 'report.effect.warn.write' },
  suspend: { title: 'report.do.suspend', effect: 'report.effect.suspend' },
  ban: { title: 'report.do.ban', effect: 'report.effect.ban' },
  shadowban: { title: 'report.do.shadowban', effect: 'report.effect.shadowban' },
};
const DID: Readonly<Record<AdminPenaltyKind, MessageKey>> = { warn: 'queue.did.report.warn', suspend: 'queue.did.report.suspend', ban: 'queue.did.report.ban', shadowban: 'queue.did.report.shadowban' };
/** What is offered for how long: some days, or a day of one's own; hiding somebody can last. */
const TIMES: readonly Exclude<UntilChoice, ''>[] = [...untilPresets, 'date'];
const LENGTHS: Readonly<Record<Exclude<UntilChoice, ''>, MessageKey>> = {
  '1d': 'action.preset.1d',
  '3d': 'action.preset.3d',
  '7d': 'action.preset.7d',
  '30d': 'action.preset.30d',
  date: 'action.preset.date',
  permanent: 'action.permanent',
};

/**
 * A penalty about a complaint, ready to press: the reason is the
 * complaint's own, the message its words in the person's language, a time
 * out a week. All of it can be changed first; the button says how long.
 */
export function PenaltySheet({ report, kind, onSend, onClose }: { report: AdminReportDetail; kind: AdminPenaltyKind; onSend: (press: ReportPress) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const reasons = useReasons(kind !== 'shadowban');
  const language = personLocale(report.locale ?? 'fa');
  const [openedAt] = useState(() => Date.now());
  const [form, setForm] = useState<PenaltyForm>({ reason: report.reason === 'other' ? '' : report.reason, message: '', until: kind === 'suspend' ? '7d' : 'permanent', date: '', note: '' });
  const [written, setWritten] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [problems, setProblems] = useState<PenaltyProblems>({});
  // Until somebody writes another, the message is the reason's own.
  const message = written ? form.message : prefilledMessage(reasons.data, form.reason, language);
  const whom = whomOf(t, report);
  const offerSignIn = kind === 'ban' && can(me, 'moderation.device_bans');
  const words = WORDS[kind];
  const { endsAt } = endOf(form.until, form.date, openedAt);
  const ownDay = form.until === 'date';
  const times = kind === 'shadowban' ? (['permanent', ...TIMES] as const) : TIMES;
  const change = (next: Partial<PenaltyForm>) => {
    setForm({ ...form, ...next });
    setProblems({});
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    const now = Date.now();
    const current = { ...form, message };
    const found = penaltyProblems(kind, current, now);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    const body = penaltyBody(kind, current, now);
    const until = typeof body.endsAt === 'string' ? body.endsAt : null;
    onSend({
      path: 'penalty',
      body: { kind, ...body, ...(offerSignIn && signIn ? { signIn: true } : {}) },
      refusal: kind !== 'warn',
      text: (t, locale) => t(DID[kind], { name: whomOf(t, report), ...(until ? { date: formatDate(until, locale) } : {}) }),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(words.title)}</DialogTitle>
          <DialogDescription>
            <Worded text={(t) => t(words.effect, { whom })} />
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={submit} noValidate>
          {(kind === 'suspend' || kind === 'shadowban') && (
            <div className="grid gap-2.5">
              <fieldset>
                <legend className="mb-2 text-sm font-medium">{t('report.howLong')}</legend>
                <div className="flex flex-wrap gap-2">
                  {times.map((choice) => (
                    <label
                      key={choice}
                      className="inline-flex h-10 cursor-pointer items-center rounded-full border border-border-strong bg-card px-3.5 text-sm font-medium transition-colors duration-160 ease-standard hover:bg-accent has-checked:border-primary has-checked:bg-primary-soft has-checked:font-semibold has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
                    >
                      <input type="radio" name={`${id}-until`} value={choice} checked={form.until === choice} onChange={() => change({ until: choice })} className="sr-only" />
                      {t(LENGTHS[choice])}
                    </label>
                  ))}
                </div>
              </fieldset>
              {ownDay && (
                <Field id={`${id}-date`} label={t('action.date')} error={problems.date ? t(problems.date) : undefined}>
                  {(control) => <DayField {...control} value={form.date} min={todayDay()} onChange={(date) => change({ date })} />}
                </Field>
              )}
            </div>
          )}
          <ReasonField id={`${id}-reason`} value={form.reason} error={problems.reason ? t(problems.reason) : undefined} onChange={(reason) => change({ reason })} />
          {kind !== 'shadowban' && (
            <MessageField
              id={`${id}-message`}
              label={t('action.message', { name: whom })}
              language={language}
              value={message}
              error={problems.message ? t(problems.message) : undefined}
              onChange={(next) => {
                setWritten(true);
                change({ message: next });
              }}
            />
          )}
          {offerSignIn && (
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-strong px-3.5 py-3 text-sm transition-colors duration-160 ease-standard hover:bg-muted has-checked:border-primary has-checked:bg-primary-soft">
              <input type="checkbox" checked={signIn} onChange={(event) => setSignIn(event.target.checked)} className="mt-1 size-[18px] shrink-0 accent-primary" />
              <span className="grid gap-0.5">
                <span className="leading-6 font-medium">{t('report.signIn')}</span>
                <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{t('report.signIn.hint')}</span>
              </span>
            </label>
          )}
          <details className="group -my-2">
            <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm font-medium text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
              {t('report.note')}
            </summary>
            <Textarea id={`${id}-note`} dir="auto" rows={2} maxLength={NOTE_MAX} value={form.note} onChange={(event) => change({ note: event.target.value })} aria-label={t('report.note')} className="mt-1" />
          </details>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={kind === 'warn' ? 'default' : 'destructive'}>
              {kind === 'suspend' && endsAt ? t('report.submit.until', { date: formatDate(endsAt, locale) }) : t(words.title)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
