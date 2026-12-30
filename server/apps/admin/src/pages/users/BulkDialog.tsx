import { adminBulkOutcomes, type AdminBulkKind, type AdminBulkOutcome, type AdminBulkResult, type AdminUserSummary, type Locale, type ModerationReason } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { MessageField, NOTE_MAX, ReasonField, UntilFields } from '@/components/moderation/ActionDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { bulkBody, bulkLanguages, bulkProblems, outcomeCounts, typedCount, type BulkField, type BulkForm, type BulkProblems } from '@/lib/bulk';
import { formatDate, formatNumber } from '@/lib/format';
import { newRequestId } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { useReasons } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { endField, endOf, prefilledMessage } from '@/lib/users';
import { PersonMarks, StatusBadge } from './parts';

const titles: Readonly<Record<AdminBulkKind, MessageKey>> = {
  warn: 'bulk.title.warn',
  suspend: 'bulk.title.suspend',
  ban: 'bulk.title.ban',
  shadowban: 'bulk.title.shadowban',
  'revoke-sessions': 'bulk.title.signOut',
};

const outcomeWords: Readonly<Record<AdminBulkOutcome, MessageKey>> = {
  done: 'bulk.outcome.done',
  already: 'bulk.outcome.already',
  missing: 'bulk.outcome.missing',
  failed: 'bulk.outcome.failed',
};

/**
 * The same action on the chosen people, in two steps and an answer: the
 * form (the reason, the message in each language they read, pre-filled
 * from the reason with how many read it, the end, the note), then the
 * review (the people with their state, what will happen, the count typed
 * to confirm, Persian digits too), then each person's outcome. The
 * request id is made when the dialog opens: a send repeated after a lost
 * answer is refused once it wrote someone, never written twice.
 */
export function BulkDialog({
  kind,
  people,
  onClose,
  onAnswered,
}: {
  kind: AdminBulkKind;
  people: readonly AdminUserSummary[];
  onClose: () => void;
  onAnswered: (result: AdminBulkResult) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  // The people as chosen when the dialog opened (the list's choice moves after the answer).
  const [chosen] = useState(people);
  const [requestId] = useState(newRequestId);
  const [openedAt] = useState(() => Date.now());
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [result, setResult] = useState<AdminBulkResult | null>(null);
  const penalty = kind !== 'revoke-sessions';
  const reasons = useReasons(penalty && kind !== 'shadowban');
  const languages = bulkLanguages(chosen);
  const [reason, setReason] = useState<ModerationReason | ''>('');
  // A language's message is the reason's text in it until the admin edits it.
  const [edited, setEdited] = useState<Partial<Record<Locale, string>>>({});
  const [until, setUntil] = useState<BulkForm['until']>(kind === 'suspend' ? '' : 'permanent');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [problems, setProblems] = useState<BulkProblems>({});
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const messages = Object.fromEntries(languages.map(({ language }) => [language, edited[language] ?? prefilledMessage(reasons.data, reason, language)])) as Partial<Record<Locale, string>>;
  const form: BulkForm = { reason, messages, until, date, note };
  const count = chosen.length;

  function clearProblem(...fields: BulkField[]) {
    setProblems((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  }

  function review(event: FormEvent) {
    event.preventDefault();
    const found = bulkProblems(
      kind,
      form,
      languages.map((entry) => entry.language),
    );
    setProblems(found);
    if (Object.keys(found).length === 0) setStep('review');
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const confirm = typedCount(typed);
    if (busy || confirm !== count) return;
    setBusy(true);
    try {
      const body = bulkBody(kind, form, { requestId, people: chosen, languages: languages.map((entry) => entry.language), confirm });
      const answer = await apiRequest<AdminBulkResult>(`/v1/admin/users/bulk/${kind}`, { method: 'POST', body });
      setResult(answer);
      onAnswered(answer);
    } catch (error) {
      const failure = asApiError(error);
      const code = failure.errors[0]?.code;
      if (code === 'ends_in_past' || code === 'ends_too_far') {
        setProblems({ [endField(form)]: code === 'ends_in_past' ? 'action.error.untilPast' : 'action.error.untilFar' });
        setStep('form');
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>{t(titles[kind], { count })}</DialogTitle>
        </DialogHeader>
        {result ? (
          <BulkAnswer result={result} people={chosen} onClose={onClose} />
        ) : step === 'form' ? (
          <form className="grid gap-5" onSubmit={review} noValidate>
            {!penalty && <DialogDescription>{t('bulk.what.signOut')}</DialogDescription>}
            {penalty && (
              <ReasonField
                id={`${id}-reason`}
                value={reason}
                error={problems.reason ? t(problems.reason) : undefined}
                onChange={(value) => {
                  setReason(value);
                  clearProblem('reason');
                }}
              />
            )}
            {penalty &&
              kind !== 'shadowban' &&
              languages.map(({ language, count: readers }) => {
                const field: BulkField = `message.${language}`;
                const problem = problems[field];
                const value = messages[language] ?? '';
                return (
                  <MessageField
                    key={language}
                    id={`${id}-message-${language}`}
                    label={t('bulk.message', { count: readers })}
                    language={language}
                    value={value}
                    error={problem && value.trim() === '' ? t(problem) : undefined}
                    onChange={(text) => {
                      setEdited((current) => ({ ...current, [language]: text }));
                      clearProblem(field);
                    }}
                  />
                );
              })}
            {kind !== 'revoke-sessions' && kind !== 'warn' && (
              <UntilFields
                id={id}
                kind={kind}
                until={until}
                date={date}
                openedAt={openedAt}
                untilError={problems.until}
                dateError={problems.date}
                onUntil={(value) => {
                  setUntil(value);
                  clearProblem('until', 'date');
                }}
                onDate={(value) => {
                  setDate(value);
                  clearProblem('date');
                }}
              />
            )}
            <Field id={`${id}-note`} label={t('action.note')} optional={t('form.optional')}>
              {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('bulk.next')}</Button>
            </DialogFooter>
          </form>
        ) : (
          <form className="grid gap-5" onSubmit={(event) => void send(event)} noValidate>
            <section className="grid gap-2" aria-labelledby={`${id}-people`}>
              <h3 id={`${id}-people`} className="text-sm font-medium">
                {t('bulk.people')}
              </h3>
              <ul className="grid max-h-64 gap-1 overflow-y-auto rounded-lg border p-1">
                {chosen.map((person) => (
                  <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5">
                    <UserRef user={person} link={false} className="min-w-0" />
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={person.status} />
                      <PersonMarks verified={person.verified} shadowbanned={person.shadowbanned} test={person.test} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <WhatHappens kind={kind} reason={reason} until={until} date={date} openedAt={openedAt} />
            <Field id={`${id}-confirm`} label={t('bulk.confirm.label', { count })}>
              {(control) => <Input {...control} inputMode="numeric" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} className="max-w-32" />}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  // A change made after going back is confirmed again.
                  setTyped('');
                  setStep('form');
                }}
                disabled={busy}
              >
                {t('bulk.back')}
              </Button>
              <Button type="submit" variant={kind === 'ban' || kind === 'suspend' ? 'destructive' : 'default'} disabled={busy || typedCount(typed) !== count}>
                {busy ? t('common.saving') : t('bulk.confirm.submit')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** What the request will do to each person, in words: the kind, the reason, the end, who is left as they are. */
function WhatHappens({ kind, reason, until, date, openedAt }: { kind: AdminBulkKind; reason: ModerationReason | ''; until: BulkForm['until']; date: string; openedAt: number }) {
  const { t, locale } = useI18n();
  const label = reason ? t(`reason.moderation.${reason}` as MessageKey) : '';
  const endsAt = endOf(until, date, openedAt).endsAt;
  const end = endsAt ? formatDate(endsAt, locale) : '';
  let text: string;
  switch (kind) {
    case 'warn':
      text = t('bulk.what.warn', { reason: label });
      break;
    case 'suspend':
      text = t('bulk.what.suspend', { reason: label, date: end });
      break;
    case 'ban':
      text = endsAt ? t('bulk.what.banUntil', { reason: label, date: end }) : t('bulk.what.ban', { reason: label });
      break;
    case 'shadowban':
      text = endsAt ? t('bulk.what.shadowbanUntil', { reason: label, date: end }) : t('bulk.what.shadowban', { reason: label });
      break;
    case 'revoke-sessions':
      text = t('bulk.what.signOut');
      break;
  }
  return <p className="rounded-lg bg-muted px-3.5 py-2.5 text-sm leading-relaxed">{text}</p>;
}

/** The answer: each outcome counted, then the people it was not done for. */
export function BulkAnswer({ result, people, onClose }: { result: AdminBulkResult; people: readonly AdminUserSummary[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const counts = outcomeCounts(result.results);
  const byId = new Map(people.map((person) => [person.id, person]));
  const notDone = result.results.filter((item) => item.outcome !== 'done');
  const late = result.results.some((item) => item.sideEffects === 'failed');
  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {adminBulkOutcomes.map((outcome) => (
          <div key={outcome} className="rounded-lg border px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t(outcomeWords[outcome])}</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatNumber(counts[outcome], locale)}</dd>
          </div>
        ))}
      </dl>
      {notDone.length > 0 && (
        <section className="grid gap-2" aria-labelledby={`${id}-not-done`}>
          <h3 id={`${id}-not-done`} className="text-sm font-medium">
            {t('bulk.result.notDone')}
          </h3>
          <ul className="grid max-h-64 gap-1 overflow-y-auto rounded-lg border p-1">
            {notDone.map((item) => {
              const person = byId.get(item.user.id);
              return (
                <li key={item.user.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5">
                  {person ? <UserRef user={person} link={false} className="min-w-0" /> : <span className="font-mono text-sm">{item.user.id}</span>}
                  <span className="text-sm text-muted-foreground">{t(outcomeWords[item.outcome])}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {counts.failed > 0 && <p className="text-sm text-muted-foreground">{t('bulk.result.failedKept')}</p>}
      {!result.summaryRecorded && <p className="text-sm text-muted-foreground">{t('bulk.result.noSummary')}</p>}
      {late && <p className="text-sm text-muted-foreground">{t('common.sideEffectsLate')}</p>}
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t('common.close')}
        </Button>
      </DialogFooter>
    </div>
  );
}
