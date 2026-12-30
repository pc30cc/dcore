import { REVENUE_NOTE_MAX, type AdminPlan, type AdminPurchaseActionResult, type AdminPurchaseDetail } from '@app/shared';
import { TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent, type RefObject } from 'react';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { focusContent, useReturnFocus } from '@/lib/dialogFocus';
import { formatDate } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { actionRequest, givenName, isMoved, outcomeMessage, purchaseKeys, refundModes, storePurchase, type PurchaseButton } from '@/lib/purchases';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { buyerName, plainText, readyNote, storeName } from './purchaseText';

type Action = Exclude<PurchaseButton, 'recheck'>;

const words: Readonly<Record<Action, { title: MessageKey; body: MessageKey; bodyPack: MessageKey; do: MessageKey }>> = {
  revoke: { title: 'purchase.revoke.title', body: 'purchase.revoke.body', bodyPack: 'purchase.revoke.bodyPack', do: 'purchase.revoke.do' },
  refund: { title: 'purchase.refund.title', body: 'purchase.refund.body', bodyPack: 'purchase.refund.bodyPack', do: 'purchase.refund' },
  cancel: { title: 'purchase.cancel.title', body: 'purchase.cancel.body', bodyPack: 'purchase.cancel.body', do: 'purchase.cancel' },
};

/**
 * One thing done to a purchase: what happens to whom, how much of the money
 * goes back where the store lets one choose, and a note for colleagues (the
 * buyer never sees it; without one, what was done is written there). The
 * request carries the state the page showed, so a purchase that moved
 * meanwhile is refused rather than acted on. `after`: what takes the focus
 * when the button that opened this is gone with what it did.
 */
export function PurchaseActionDialog({
  purchase,
  plans,
  action,
  after,
  onClose,
}: {
  purchase: AdminPurchaseDetail;
  plans: readonly AdminPlan[];
  action: Action;
  after: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const focus = useReturnFocus();
  const modes = action === 'refund' ? refundModes(purchase.available) : [];
  const [mode, setMode] = useState<'full' | 'prorated'>(modes[0] ?? 'full');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const pack = purchase.kind === 'consumable';
  const values = {
    name: givenName(t, locale, purchase, plans),
    store: storeName(t, purchase),
    person: buyerName(t, purchase),
    date: purchase.expiresAt === null ? t('common.none') : formatDate(purchase.expiresAt, locale),
  };
  const word = words[action];
  const takes = pack && action === 'revoke';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const kept = note.trim() || plainText(t(readyNote[action], values));
      const result = await apiRequest<AdminPurchaseActionResult>(`/v1/admin/purchases/${purchase.id}/${action}`, { method: 'POST', body: actionRequest(action, purchase, kept, mode === 'prorated') });
      storePurchase(result.purchase);
      const done = result.sideEffects === 'failed' ? 'common.sideEffectsLate' : outcomeMessage(action, result);
      showToast((t) => t(done, { store: storeName(t, purchase) }), result.outcome === 'pending' ? 'info' : 'success', 6_000);
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (isMoved(failure.reason)) {
        showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: purchaseKeys.detail(purchase.id) });
        onClose();
        return;
      }
      setNotice((t, lang) => problemText(failure, t, lang));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          focus.onOpenAutoFocus();
          // Read first: the note is optional, and a phone's keyboard would cover what happens.
          focusContent(event);
        }}
        onCloseAutoFocus={(event) => {
          focus.onCloseAutoFocus(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          after.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(takes ? 'purchase.revoke.titlePack' : word.title, values)}</DialogTitle>
          <DialogDescription>{t(pack ? word.bodyPack : word.body, values)}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          {action === 'revoke' && <p className="rounded-xl bg-warning-soft px-4 py-3 text-[0.8125rem] leading-6 font-medium text-warning">{t('purchase.revoke.final')}</p>}
          {modes.length > 1 && (
            <div className="grid gap-2">
              <span className="text-sm font-medium">{t('purchase.refund.mode')}</span>
              <Segmented label={t('purchase.refund.mode')} value={mode} options={modes} text={(option) => t(`purchase.refund.${option}`)} onChange={setMode} />
            </div>
          )}
          <Field id={`${id}-note`} label={t('purchase.note')} optional={t('form.optional')} hint={t('purchase.note.who')}>
            {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={REVENUE_NOTE_MAX} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />}
          </Field>
          {notice && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={notice} />
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={action === 'cancel' ? 'default' : 'destructive'} disabled={busy}>
              {busy ? t('common.saving') : t(takes ? 'purchase.revoke.doPack' : word.do)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
