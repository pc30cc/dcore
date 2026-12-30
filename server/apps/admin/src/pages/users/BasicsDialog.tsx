import type { AdminUserDetail, SideEffects } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { ageOn, BIRTH_DATE_MIN, latestBirthDate, REASON_MAX, REASON_MIN, type BasicsPart } from '@/lib/basics';
import { formatDate, joinFacts } from '@/lib/format';
import { gendersOffered } from '@/lib/genders';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { can } from '@/lib/session';
import { ticketTitle, useUserTickets } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { SheetFooter, SheetForm } from './Sheet';

interface Problems {
  value?: string;
  reason?: string;
  ticket?: string;
}

/**
 * Corrects a birth date or a gender a person asked to change through
 * support: the new value, an internal reason, and the request it came in
 * (optional; offered to a role that reads support).
 */
export function BasicsDialog({
  user,
  part,
  onClose,
  onDone,
}: {
  user: AdminUserDetail;
  part: BasicsPart;
  onClose: () => void;
  onDone: (result: { user: AdminUserDetail; sideEffects: SideEffects }) => void;
}) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const current = part === 'birthDate' ? (user.birthDate ?? '') : (user.gender ?? '');
  const [value, setValue] = useState<string>(current);
  const [reason, setReason] = useState('');
  const [ticketId, setTicketId] = useState('');
  const [error, setError] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const name = user.name ?? t('users.noName');
  const latest = latestBirthDate(user.createdAt);

  function check(): Problems {
    const problems: Problems = {};
    if (!value) problems.value = t('form.required');
    else if (value === current) problems.value = t('basics.same');
    else if (part === 'birthDate' && value < BIRTH_DATE_MIN) problems.value = t('form.day.beforeMin', { day: formatDate(`${BIRTH_DATE_MIN}T12:00:00.000Z`, locale) });
    else if (part === 'birthDate' && value > latest) problems.value = t('basics.error.underAge');
    const trimmed = reason.trim();
    if (!trimmed) problems.reason = t('form.required');
    else if (trimmed.length < REASON_MIN) problems.reason = t('basics.reason.short', { min: REASON_MIN });
    return problems;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = check();
    setError(problems);
    if (Object.keys(problems).length > 0 || busy) return;
    setBusy(true);
    try {
      onDone(
        await apiRequest(`/v1/admin/users/${user.id}/basics`, {
          method: 'PATCH',
          body: { [part]: value, reason: reason.trim(), ...(ticketId ? { ticketId } : {}) },
        }),
      );
    } catch (failure) {
      const problem = asApiError(failure);
      const issue = problem.errors[0];
      if (issue?.code === 'under_age') setError({ value: t('basics.error.underAge') });
      else if (issue?.code === 'not_their_ticket') setError({ ticket: t('basics.error.ticket') });
      else showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  const age = part === 'birthDate' && value && !error.value ? ageOn(value, new Date()) : null;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{part === 'birthDate' ? t('basics.title.birthDate', { name }) : t('basics.title.gender', { name })}</DialogTitle>
          <DialogDescription>{t('basics.intro')}</DialogDescription>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
          {part === 'birthDate' ? (
            <Field id={`${id}-value`} label={t('user.field.birthDate')} error={error.value} hint={age !== null && age >= 0 ? t('basics.ageToday', { age }) : undefined}>
              {(control) => <DayField {...control} value={value} min={BIRTH_DATE_MIN} max={latest} onChange={setValue} />}
            </Field>
          ) : (
            <Field id={`${id}-value`} label={t('user.field.gender')} error={error.value}>
              {(control) => (
                <NativeSelect {...control} value={value} onChange={(event) => setValue(event.target.value)}>
                  {!current && <option value="">{t('form.choose')}</option>}
                  {gendersOffered(user.gender ? [user.gender] : []).map((g) => (
                    <option key={g} value={g}>
                      {t(`gender.${g}` as MessageKey)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          <Field id={`${id}-reason`} label={t('basics.reason')} hint={t('basics.reason.hint')} error={error.reason}>
            {(control) => <Textarea {...control} rows={3} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />}
          </Field>
          {can(me, 'support.read') && <TicketField userId={user.id} id={`${id}-ticket`} value={ticketId} error={error.ticket} onChange={setTicketId} />}
          <SheetFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('basics.correct')}
            </Button>
          </SheetFooter>
        </SheetForm>
      </DialogContent>
    </Dialog>
  );
}

/** The person's support requests (the newest 20), to name the one the correction was asked in. */
function TicketField({ userId, id, value, error, onChange }: { userId: string; id: string; value: string; error: string | undefined; onChange: (value: string) => void }) {
  const { t, locale } = useI18n();
  const pages = useUserTickets(userId);
  const tickets = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Field
      id={id}
      label={t('basics.ticket')}
      optional={t('form.optional')}
      error={error}
      hint={
        // A failed read is said, not shown as a person without requests.
        pages.isError ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-2 text-destructive">
            {t('basics.ticket.error')}
            <Button type="button" variant="link" size="sm" onClick={() => void pages.refetch()}>
              {t('common.retry')}
            </Button>
          </span>
        ) : undefined
      }
    >
      {(control) => (
        <NativeSelect {...control} value={value} disabled={pages.isPending || pages.isError} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t('basics.ticket.none')}</option>
          {tickets.map((ticket) => (
            <option key={ticket.id} value={ticket.id}>
              {joinFacts([ticketTitle(ticket, t), formatDate(ticket.createdAt, locale)], locale)}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}
