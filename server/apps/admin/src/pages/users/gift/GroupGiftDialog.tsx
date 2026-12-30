import { GROUP_GIFT_EVERY_DAYS, GROUP_GIFT_PEOPLE_MAX, GROUP_GIFT_WAIT_SECONDS } from '@app/shared';
import { Info, Users } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Field } from '@/components/form/Field';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { typedCount } from '@/lib/bulk';
import { focusContent } from '@/lib/dialogFocus';
import { formatNumber } from '@/lib/format';
import { firstAmount, giftFilterOf, giftText, giveToGroup, useGroupPreview, type GiftDraft } from '@/lib/gifts';
import { newRequestId } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { isEverybody, type PeoplePart, type PeopleView } from '@/lib/people';
import { problemText } from '@/lib/problemText';
import { usePlans } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { ViewChips } from '../PeopleChips';
import { GiftFields } from './GiftFields';
import { SheetFooter, SheetForm } from '../Sheet';

/** What a group is made of: a complaint is no reason for a gift. */
const PARTS: readonly PeoplePart[] = ['new', 'plan', 'unliked'];

/**
 * A gift for everybody the chips leave, the owner's alone: whom, how many
 * they are, what each gets; then the total, which is typed before anything
 * is given. The server gives it out in steps (`/revenue/grants?tab=group`
 * shows how far it is), and it can be stopped.
 */
export function GroupGiftDialog({ from = {}, onClose }: { from?: PeopleView; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const navigate = useNavigate();
  const plans = usePlans().data?.items ?? [];
  const [view, setView] = useState<PeopleView>(() => giftFilterOf(from));
  const preview = useGroupPreview(giftFilterOf(view), true);
  const [draft, setDraft] = useState<GiftDraft>({ what: 'superlike', amount: firstAmount('group', 'superlike'), note: '' });
  const [step, setStep] = useState<'gift' | 'total'>('gift');
  const [typed, setTyped] = useState('');
  const [requestId, setRequestId] = useState(newRequestId);
  const [busy, setBusy] = useState(false);
  const people = preview.data?.people ?? 0;
  const ready = preview.isSuccess && !preview.isFetching && !preview.data.tooMany && people > 0;
  const total = people * draft.amount;

  function back() {
    // Whatever is changed after going back is another gift, confirmed again.
    setTyped('');
    setRequestId(newRequestId());
    setStep('gift');
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    const confirm = typedCount(typed);
    if (busy || confirm !== total) return;
    const begun = () => {
      showToast((t) => t('gift.group.started'));
      onClose();
      void navigate('/revenue/grants?tab=group');
    };
    setBusy(true);
    try {
      await giveToGroup({ requestId, filter: giftFilterOf(view), people, confirm, gift: draft });
      begun();
    } catch (error) {
      const failure = asApiError(error);
      // The first press began it (its answer was lost): it is on its way.
      if (failure.reason === 'duplicate_request') return begun();
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      if (failure.reason === 'gift_changed' || failure.errors.some((issue) => issue.pointer === '/filter')) {
        back();
        void preview.refetch();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="outline-none">
        <DialogHeader>
          <DialogTitle>{t('gift.group.title')}</DialogTitle>
        </DialogHeader>
        {step === 'gift' ? (
          <SheetForm
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) setStep('total');
            }}
          >
            <section aria-label={t('gift.group.whom')} className="grid grid-cols-1 gap-2.5">
              <span className="text-sm font-medium">{t('gift.group.whom')}</span>
              <div className="flex flex-wrap gap-2">
                <ViewChips view={view} parts={PARTS} onChange={setView} />
              </div>
              <div aria-live="polite" className="flex min-h-12 items-start gap-2.5 rounded-xl bg-muted px-3.5 py-3 text-sm leading-6">
                <Users className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {preview.isError ? (
                  <LoadError error={preview.error} onRetry={() => void preview.refetch()} />
                ) : preview.data === undefined || preview.isFetching ? (
                  <Skeleton className="mt-1.5 h-3.5 w-40" />
                ) : (
                  <span>
                    <strong className="font-semibold">
                      {preview.data.tooMany
                        ? t('gift.group.tooMany', { max: GROUP_GIFT_PEOPLE_MAX })
                        : people === 0
                          ? t('gift.error.nobody')
                          : t('gift.group.count', { count: formatNumber(people, locale) })}
                    </strong>
                    {isEverybody(view) && people > 0 && !preview.data.tooMany && <span className="block text-[0.8125rem] text-muted-foreground">{t('gift.group.all')}</span>}
                    {preview.data.lately > 0 && <span className="block text-[0.8125rem] text-muted-foreground">{t('gift.group.lately', { count: preview.data.lately, days: GROUP_GIFT_EVERY_DAYS })}</span>}
                  </span>
                )}
              </div>
            </section>
            <GiftFields to="group" plans={plans} draft={draft} onChange={setDraft} />
            <SheetFooter>
              <Button type="submit" size="lg" disabled={!ready}>
                {t('gift.group.next')}
              </Button>
            </SheetFooter>
          </SheetForm>
        ) : (
          <SheetForm onSubmit={(event) => void start(event)}>
            <div className="grid justify-items-center gap-1 rounded-2xl bg-primary-soft px-4 py-5 text-center">
              <span className="text-[0.8125rem] font-medium text-primary">{t('gift.group.total')}</span>
              <span className="text-[1.625rem] leading-10 font-bold text-primary">{giftText(t, { ...draft, amount: total }, plans, locale)}</span>
              <span className="text-sm text-secondary-foreground">{t('gift.group.each', { count: formatNumber(people, locale), gift: giftText(t, draft, plans, locale) })}</span>
            </div>
            <p className="flex items-start gap-2.5 text-[0.8125rem] leading-6 text-muted-foreground">
              <Info className="mt-1 size-4 shrink-0" aria-hidden="true" />
              {t('gift.group.wait', { seconds: GROUP_GIFT_WAIT_SECONDS })}
            </p>
            <Field id={`${id}-confirm`} label={t('bulk.confirm.label', { count: formatNumber(total, locale) })}>
              {(control) => <Input {...control} inputMode="numeric" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} className="h-10 max-w-40 max-sm:h-12" />}
            </Field>
            <SheetFooter>
              <Button type="button" variant="outline" size="lg" disabled={busy} onClick={back}>
                {t('bulk.back')}
              </Button>
              <Button type="submit" gradient size="lg" disabled={busy || typedCount(typed) !== total}>
                {busy ? t('common.saving') : t('gift.group.start')}
              </Button>
            </SheetFooter>
          </SheetForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
