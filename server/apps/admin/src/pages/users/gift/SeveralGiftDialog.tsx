import type { AdminBulkResult, AdminPerson } from '@app/shared';
import { useState, type FormEvent } from 'react';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { focusContent } from '@/lib/dialogFocus';
import { listOf } from '@/lib/format';
import { firstAmount, gave, giftText, giveToSeveral, type GiftDraft } from '@/lib/gifts';
import { newRequestId } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { usePlans } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { BulkAnswer } from '../BulkDialog';
import { GiftFields } from './GiftFields';
import { SheetFooter, SheetForm } from '../Sheet';

const FACES = 5;
const NAMED = 2;

/** The same gift for each of the people chosen in the list: who they are, what each gets and what that comes to, then sent. */
export function SeveralGiftDialog({ people, onClose, onAnswered }: { people: readonly AdminPerson[]; onClose: () => void; onAnswered: (result: AdminBulkResult | null) => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  // The people as they were chosen when it opened (the list's choice moves with the answer).
  const [chosen] = useState(people);
  const plans = usePlans(can(me, 'billing.read')).data?.items ?? [];
  const [requestId, setRequestId] = useState(newRequestId);
  const [draft, setDraft] = useState<GiftDraft>({ what: 'superlike', amount: firstAmount('chosen', 'superlike'), note: '' });
  const [result, setResult] = useState<AdminBulkResult | null>(null);
  const [busy, setBusy] = useState(false);
  const count = chosen.length;
  const names = chosen.slice(0, NAMED).map((person) => person.name ?? t('users.noName'));
  const others = count - names.length;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const answer = await giveToSeveral(
        chosen.map((person) => person.id),
        requestId,
        draft,
      );
      for (const item of answer.results) if (item.outcome === 'done') gave(item.user.id);
      onAnswered(answer);
      const done = answer.results.filter((item) => item.outcome === 'done').length;
      if (done < count || !answer.summaryRecorded || answer.results.some((item) => item.sideEffects === 'failed')) setResult(answer);
      else {
        showToast((t, lang) => t('gift.several.sent', { gift: giftText(t, draft, plans, lang), count: done }));
        onClose();
      }
    } catch (error) {
      const failure = asApiError(error);
      if (failure.reason === 'duplicate_request') {
        // The first press gave it (its answer was lost): nobody stays chosen, or they would be given it again.
        for (const person of chosen) gave(person.id);
        onAnswered(null);
        showToast((t) => t('gift.already'), 'info');
        onClose();
        return;
      }
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="outline-none">
        <DialogHeader>
          <DialogTitle>{t('gift.several.title', { count })}</DialogTitle>
        </DialogHeader>
        {result ? (
          <BulkAnswer result={result} people={chosen} onClose={onClose} />
        ) : (
          <SheetForm onSubmit={(event) => void send(event)}>
            <div className="flex items-center gap-3">
              <span className="flex shrink-0 -space-x-2.5" aria-hidden="true">
                {chosen.slice(0, FACES).map((person) => (
                  <Avatar key={person.id} url={person.photoUrl} size={36} className="ring-2 ring-popover" />
                ))}
              </span>
              <p className="min-w-0 truncate text-sm text-secondary-foreground">
                {others > 0 ? <Worded text={(t) => t('gift.several.others', { names: names.join(locale === 'fa' ? '، ' : ', '), count: others })} /> : listOf(names, locale)}
              </p>
            </div>
            <GiftFields
              to="chosen"
              plans={plans}
              draft={draft}
              onChange={(next) => {
                setDraft(next);
                if (next.what !== draft.what || next.plan !== draft.plan || next.amount !== draft.amount) setRequestId(newRequestId());
              }}
            />
            <p aria-live="polite" className="rounded-xl bg-muted px-3.5 py-3 text-sm leading-6 text-secondary-foreground">
              {t('gift.several.each', { gift: giftText(t, draft, plans, locale), total: giftText(t, { ...draft, amount: draft.amount * count }, plans, locale) })}
            </p>
            <SheetFooter>
              <Button type="submit" gradient size="lg" disabled={busy}>
                {busy ? t('common.saving') : t('gift.several.send', { count })}
              </Button>
            </SheetFooter>
          </SheetForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
