import { GRANT_START_AHEAD_DAYS_MAX, type AdminPerson, type AdminUserRef } from '@app/shared';
import { CalendarCheck2, CalendarPlus, Gift } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { focusContent } from '@/lib/dialogFocus';
import { formatDate, todayDay } from '@/lib/format';
import { firstAmount, gave, giftPeriod, giftText, giveTo, type GiftDraft } from '@/lib/gifts';
import { newRequestId } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import { usePlans } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { PersonField } from '@/pages/revenue/PersonField';
import { GiftFields } from './GiftFields';

/** Whom a gift is for: who they are, and the plan they have (days of a plan follow it). */
type Gifted = AdminUserRef & Pick<AdminPerson, 'plan'>;

const DAY_MS = 86_400_000;

/**
 * A gift for one person: what, how many, and it is sent. It opens on what
 * is given most (five super likes), so that is two presses from their page.
 * Without a person it asks for whom first.
 */
export function GiftDialog({ person: fixed, onClose }: { person: Gifted | null; onClose: () => void }) {
  const { t } = useI18n();
  const [person, setPerson] = useState(fixed);
  const [busy, setBusy] = useState(false);
  const name = person?.name ?? t('users.noName');
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="outline-none">
        {person ? (
          <>
            <DialogHeader className="flex-row items-center gap-3">
              <Avatar url={person.photoUrl} size={40} />
              <DialogTitle className="min-w-0">
                <Worded text={(t) => t('gift.titleFor', { name })} />
              </DialogTitle>
            </DialogHeader>
            <GiftForm key={person.id} person={person} busy={busy} setBusy={setBusy} onDone={onClose} onBack={fixed ? null : () => setPerson(null)} />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('gift.toWhom')}</DialogTitle>
            </DialogHeader>
            <PersonField label={t('gift.toWhom')} onFound={setPerson} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function GiftForm({ person, busy, setBusy, onDone, onBack }: { person: Gifted; busy: boolean; setBusy: (busy: boolean) => void; onDone: () => void; onBack: (() => void) | null }) {
  const { t, locale } = useI18n();
  const id = useId();
  const { me } = useSession();
  const plans = usePlans(can(me, 'billing.read')).data?.items ?? [];
  const [requestId, setRequestId] = useState(newRequestId);
  // The dialog's own clock: the days it shows count from its opening.
  const [openedAt] = useState(() => Date.now());
  const [draft, setDraft] = useState<GiftDraft>({ what: 'superlike', amount: firstAmount('person', 'superlike'), note: '' });
  const [errors, setErrors] = useState<{ amount?: string | undefined; from?: string | undefined; note?: string | undefined }>({});
  const days = draft.what === 'plan_days';
  const later = days && draft.from !== undefined;
  const period = giftPeriod(person, draft, openedAt);

  function change(next: GiftDraft) {
    setDraft(next);
    setErrors({});
    // Something else is another gift: a refused request's id is not its own.
    if (next.what !== draft.what || next.plan !== draft.plan || next.amount !== draft.amount || next.from !== draft.from) setRequestId(newRequestId());
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    // Days that begin on a later day come up by themselves one morning: the team should then know why.
    const missing = { ...(later && !draft.from ? { from: t('form.required') } : {}), ...(later && draft.note.trim() === '' ? { note: t('form.required') } : {}) };
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;
    setBusy(true);
    try {
      const sideEffects = await giveTo(person.id, requestId, draft);
      gave(person.id);
      if (sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
      else showToast((t, lang) => t('gift.sent', { gift: giftText(t, draft, plans, lang), name: person.name ?? t('users.noName') }));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.reason === 'duplicate_request') {
        // The first press gave it (its answer was lost): nothing more to do.
        gave(person.id);
        showToast((t) => t('gift.already'), 'info');
        onDone();
        return;
      }
      const at = (...pointers: string[]) => {
        const issue = failure.errors.find((it) => pointers.includes(it.pointer));
        return issue ? (fieldText(issue.code, t, issue.pointer) ?? undefined) : undefined;
      };
      const amount = at('/amount', '/days');
      const from = at('/startsAt');
      if (amount !== undefined || from !== undefined) setErrors({ amount, from });
      else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-5" onSubmit={(event) => void send(event)} noValidate>
      <GiftFields to="person" plans={plans} draft={draft} onChange={change} amountError={errors.amount} noteError={errors.note} noteNeeded={later}>
        {later && (
          <Field id={`${id}-from`} label={t('gift.from')} error={errors.from}>
            {(control) => <DayField {...control} value={draft.from ?? ''} min={todayDay(new Date(openedAt + DAY_MS))} max={todayDay(new Date(openedAt + GRANT_START_AHEAD_DAYS_MAX * DAY_MS))} onChange={(from) => change({ ...draft, from })} />}
          </Field>
        )}
      </GiftFields>
      <div aria-live="polite" className="flex items-start gap-2.5 rounded-xl bg-muted px-3.5 py-3 text-sm leading-6 text-secondary-foreground">
        {days ? <CalendarCheck2 className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <Gift className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <span className="grid gap-1">
          <span>
            {!days
              ? t('gift.then.wallet')
              : later
                ? draft.from
                  ? t('gift.then.from', { from: formatDate(period.from ?? period.until, locale), date: formatDate(period.until, locale) })
                  : t('gift.then.choose')
                : period.from
                  ? t('gift.then.daysAfter', { from: formatDate(period.from, locale), date: formatDate(period.until, locale) })
                  : t('gift.then.days', { date: formatDate(period.until, locale) })}
          </span>
          {days && !later && person.plan?.renews && <span className="text-[0.8125rem] text-muted-foreground">{t('gift.then.renews')}</span>}
          {days && (
            <button
              type="button"
              className="flex min-h-8 w-fit items-center gap-1.5 text-[0.8125rem] font-medium text-primary underline-offset-4 hover:underline max-sm:min-h-10"
              onClick={() => {
                const { from: _from, ...now } = draft;
                change(later ? now : { ...now, from: '' });
              }}
            >
              <CalendarPlus className="size-4" aria-hidden="true" />
              {t(later ? 'gift.from.now' : 'gift.from.later')}
            </button>
          )}
        </span>
      </div>
      <DialogFooter>
        {onBack && (
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onBack} className="max-sm:h-12">
            {t('bulk.back')}
          </Button>
        )}
        <Button type="submit" gradient size="lg" disabled={busy} className="max-sm:h-12 sm:min-w-32">
          {busy ? t('common.saving') : t('gift.send')}
        </Button>
      </DialogFooter>
    </form>
  );
}
