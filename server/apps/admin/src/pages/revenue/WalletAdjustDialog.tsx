import { REVENUE_NOTE_MAX, WALLET_CORRECTION_MAX, type AdminUserRef, type AdminUserWallet, type AdminWalletAdjustResult, type WalletBalance, type WalletItem } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError } from '@/components/QueryState';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { focusContent } from '@/lib/dialogFocus';
import { formatNumber, formatPlain } from '@/lib/format';
import { balanceOf, giftsChanged, newRequestId, walletBalances, walletItems } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { Stepper } from '@/pages/users/gift/Stepper';
import { PersonField } from './PersonField';

const balanceText: Readonly<Record<WalletBalance, MessageKey>> = { gifts: 'store.admin', play: 'store.play', bazaar: 'store.bazaar' };

/**
 * Puts one of a person's balances right (with billing.grant): how many
 * there are now, and how many there should be. The difference is what is
 * sent, so it is right even when the person spends one meanwhile; never
 * below zero.
 */
export function WalletAdjustDialog({ person: fixed, onClose }: { person: AdminUserRef | null; onClose: () => void }) {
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
                <Worded text={(t) => t('walletAdjust.titleFor', { name })} />
              </DialogTitle>
            </DialogHeader>
            <Balances key={person.id} person={person} busy={busy} setBusy={setBusy} onDone={onClose} onBack={fixed ? null : () => setPerson(null)} />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('walletAdjust.whose')}</DialogTitle>
            </DialogHeader>
            <PersonField label={t('walletAdjust.whose')} onFound={setPerson} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Balances({ person, busy, setBusy, onDone, onBack }: { person: AdminUserRef; busy: boolean; setBusy: (busy: boolean) => void; onDone: () => void; onBack: (() => void) | null }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [requestId, setRequestId] = useState(newRequestId);
  const [item, setItem] = useState<WalletItem>('superlike');
  const [balance, setBalance] = useState<WalletBalance>('gifts');
  /** How many there should be; null while it is what it is. */
  const [wanted, setWanted] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ amount?: string; note?: string }>({});
  // The balances only (the ledger's first row is enough): its own key, beside the wallet's pages.
  const wallet = useQuery({
    queryKey: ['user', person.id, 'wallet', 'balances'],
    queryFn: ({ signal }) => apiRequest<AdminUserWallet>(`/v1/admin/users/${person.id}/wallet?limit=1`, { signal }),
  });
  const now = balanceOf(wallet.data, item, balance);
  const target = wanted ?? now ?? 0;
  const delta = now === null ? 0 : target - now;

  function pick(next: { item?: WalletItem; balance?: WalletBalance; wanted?: number }) {
    setItem(next.item ?? item);
    setBalance(next.balance ?? balance);
    setWanted(next.wanted ?? null);
    setErrors({});
    setRequestId(newRequestId());
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || delta === 0) return;
    if (note.trim() === '') {
      setErrors({ note: t('form.required') });
      return;
    }
    setBusy(true);
    try {
      const body = { kind: 'correction', requestId, item, balance, delta, note: note.trim() };
      const result = await apiRequest<AdminWalletAdjustResult>(`/v1/admin/users/${person.id}/wallet-adjust`, { method: 'POST', body });
      giftsChanged(person.id);
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
      else showToast((t, lang) => t('walletAdjust.done', { now: formatNumber(result.entry.balanceAfter, lang) }));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.reason === 'duplicate_request') {
        giftsChanged(person.id);
        showToast((t) => t('revenue.error.duplicate'), 'info');
        onDone();
        return;
      }
      if (failure.errors.some((issue) => issue.code === 'insufficient_balance')) {
        // They spent some meanwhile: the number shown is read again.
        setErrors({ amount: t('walletAdjust.insufficient') });
        setWanted(null);
        void wallet.refetch();
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  if (wallet.isError && !wallet.data) return <LoadError error={wallet.error} onRetry={() => void wallet.refetch()} />;
  return (
    <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
      <div role="group" aria-label={t('wallet.col.item')} className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {walletItems.map((it) => {
          const on = it === item;
          const has = balanceOf(wallet.data, it, balance);
          return (
            <button
              key={it}
              type="button"
              aria-pressed={on}
              onClick={() => !on && pick({ item: it })}
              className={cn(
                'grid min-h-18 content-center justify-items-center gap-1 rounded-2xl border bg-card px-1.5 py-2.5 text-center text-[0.8125rem] leading-5 font-semibold text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent dark:bg-muted',
                on && 'border-primary-line bg-primary-soft text-primary hover:bg-primary-soft dark:bg-primary-soft',
              )}
            >
              {has === null ? <Skeleton className="h-6 w-6" /> : <span className="text-lg leading-6 font-bold">{formatPlain(has, locale)}</span>}
              <span>{t(`walletItem.${it}` as MessageKey)}</span>
            </button>
          );
        })}
      </div>
      <div className="grid gap-2">
        <span className="text-sm font-medium">{t('walletAdjust.from')}</span>
        <Segmented label={t('walletAdjust.from')} value={balance} options={walletBalances} text={(option) => t(balanceText[option])} onChange={(option) => pick({ balance: option })} />
      </div>
      <div className="grid gap-2">
        {now === null ? <Skeleton className="h-22 rounded-2xl" /> : <Stepper key={`${item}-${balance}`} label={t('walletAdjust.should')} value={target} min={0} max={now + WALLET_CORRECTION_MAX} onChange={(n) => pick({ wanted: n })} />}
        <p aria-live="polite" className="min-h-6 text-[0.8125rem] leading-6 text-muted-foreground">
          {errors.amount ? <span className="text-destructive">{errors.amount}</span> : now === null ? null : delta === 0 ? t('walletAdjust.current', { now: formatNumber(now, locale) }) : t('walletAdjust.preview', { now: formatNumber(now, locale), after: formatNumber(target, locale) })}
        </p>
      </div>
      <Field id={`${id}-note`} label={t('gift.why')} hint={t('gift.why.hint')} error={errors.note}>
        {(control) => (
          <Input
            {...control}
            dir="auto"
            autoComplete="off"
            maxLength={REVENUE_NOTE_MAX}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setErrors(({ amount }) => (amount === undefined ? {} : { amount }));
            }}
            className="h-10 max-sm:h-12"
          />
        )}
      </Field>
      <DialogFooter>
        {onBack && (
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onBack} className="max-sm:h-12">
            {t('bulk.back')}
          </Button>
        )}
        <Button type="submit" size="lg" disabled={busy || delta === 0} className="max-sm:h-12 sm:min-w-32">
          {busy ? t('common.saving') : t('walletAdjust.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
