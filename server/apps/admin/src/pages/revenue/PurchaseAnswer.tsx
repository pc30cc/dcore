import type { AdminPlan, AdminPurchaseActionResult, AdminPurchaseDetail } from '@app/shared';
import { CircleAlert, MessageSquareQuote, PlugZap, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asApiError, type ApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { isMoved, isRefunded, purchaseKeys, storePurchase, whenText } from '@/lib/purchases';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { Amount } from './parts';
import { answerOf, buyerName, saysOf, storeName } from './purchaseText';

/** What came of asking the store: its answer (the purchase is as it says now), or why there is none. */
type Asked = { said: 'same' | 'changed' } | { failed: ApiError };

/**
 * The answer a purchase's page opens with: who paid how much, one sentence
 * that says what came of it, and the button that asks the store again. What
 * the store says to that stands under the button, in one sentence too.
 */
export function PurchaseAnswer({ purchase, plans }: { purchase: AdminPurchaseDetail; plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const { icon, tone, text, more } = answerOf(t, locale, purchase, plans);
  const store = storeName(t, purchase);
  const person = purchase.user !== null && purchase.user.status !== 'purged' ? purchase.user : null;
  const mayAsk = purchase.available.includes('recheck');

  async function ask() {
    setAsking(true);
    setAsked(null);
    try {
      const result = await apiRequest<AdminPurchaseActionResult>(`/v1/admin/purchases/${purchase.id}/recheck`, { method: 'POST', body: {} });
      storePurchase(result.purchase);
      setAsked({ said: result.outcome === 'unchanged' ? 'same' : 'changed' });
    } catch (error) {
      const failure = asApiError(error);
      setAsked({ failed: failure });
      if (isMoved(failure.reason)) void queryClient.invalidateQueries({ queryKey: purchaseKeys.detail(purchase.id) });
    } finally {
      setAsking(false);
    }
  }

  return (
    <section aria-label={t('purchase.answer')} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div className="flex items-center gap-3.5 border-b px-4 py-4 sm:px-5">
        <Avatar url={person?.photoUrl} size={56} />
        <div className="grid min-w-0 flex-1">
          <span dir="auto" className={cn('text-start text-[1.0625rem] leading-7 font-bold break-words', !person?.name && 'font-semibold text-muted-foreground')}>
            {buyerName(t, purchase)}
          </span>
          <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{whenText(t, locale, purchase.purchasedAt)}</span>
        </div>
        <Paid purchase={purchase} />
      </div>

      <div className="grid gap-5 px-4 py-5 sm:px-5">
        <div className="flex items-start gap-3.5">
          <IconChip icon={icon} tone={tone} size="lg" mirror={purchase.state === 'revoked'} />
          <div className="grid min-w-0 flex-1 gap-1">
            <p className="text-[1.0625rem] leading-8 font-semibold text-pretty">{text}</p>
            {more.map((line) => (
              <p key={line} className="text-sm leading-6 text-secondary-foreground">
                {line}
              </p>
            ))}
            {(purchase.replaces !== null || purchase.replacedBy !== null) && (
              <p className="flex flex-wrap gap-x-5 text-sm">
                {purchase.replacedBy !== null && <Beside id={purchase.replacedBy} words={t('purchase.after')} />}
                {purchase.replaces !== null && <Beside id={purchase.replaces} words={t('purchase.before')} />}
              </p>
            )}
          </div>
        </div>

        <div>
          {(mayAsk || person !== null) && (
            <div className="flex flex-wrap gap-2.5">
              {mayAsk && (
                <Button gradient className="max-sm:h-12 max-sm:w-full" disabled={asking} onClick={() => void ask()} title={t('purchase.check.about', { store })}>
                  <RefreshCw className={cn(asking && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
                  {t(asking ? 'purchase.checking' : 'purchase.check')}
                </Button>
              )}
              {person !== null && (
                <>
                  <Button asChild variant="outline" className="max-sm:h-11 max-sm:flex-1">
                    <Link to={`/revenue/purchases?person=${person.id}`}>{t('purchase.all')}</Link>
                  </Button>
                  {can(me, 'users.read') && (
                    <Button asChild variant="outline" className="max-sm:h-11 max-sm:flex-1">
                      <Link to={`/users/${person.id}`}>{t('purchases.of.page')}</Link>
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          <div role="status">
            {asked && 'said' in asked && (
              <div className="mt-5 flex items-start gap-3 rounded-xl bg-primary-soft px-4 py-3.5">
                <MessageSquareQuote className="mt-1 size-4 shrink-0 text-primary" aria-hidden="true" />
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-[0.9375rem] leading-7 font-semibold">{saysOf(t, locale, purchase, plans)}</p>
                  <p className="text-[0.8125rem] leading-6 text-secondary-foreground">{t(asked.said === 'same' ? 'purchase.checked.same' : 'purchase.checked.changed')}</p>
                </div>
              </div>
            )}
            {asked && 'failed' in asked && (
              <p className="mt-5 flex items-start gap-3 rounded-xl bg-warning-soft px-4 py-3.5 text-sm leading-6 font-medium text-warning">
                <CircleAlert className="mt-1 size-4 shrink-0" aria-hidden="true" />
                {asked.failed.reason === 'store_refused' ? t('purchase.check.unknown', { store }) : asked.failed.code === 'store_unavailable' ? t('purchase.check.silent', { store }) : problemText(asked.failed, t, locale)}
              </p>
            )}
          </div>
        </div>
      </div>

      {!purchase.connected && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-muted/50 px-4 py-3 text-[0.8125rem] leading-6 text-secondary-foreground sm:px-5">
          <PlugZap className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-56">{t('purchase.check.off', { store })}</span>
          {can(me, 'config.providers') && (
            <Link to="/app/providers" className="inline-flex min-h-10 items-center rounded-sm font-semibold text-primary hover:underline">
              {t('shop.connect')}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

/** What was paid, in large figures; struck through once it went back. */
function Paid({ purchase }: { purchase: AdminPurchaseDetail }) {
  const { t } = useI18n();
  if (purchase.amount === null) return null;
  const { micros, currency, estimated } = purchase.amount;
  const back = isRefunded(purchase);
  return (
    <div className="grid shrink-0 justify-items-end text-end">
      <Amount micros={micros} currency={currency} back={back} size="lg" />
      {back ? (
        <span className="text-[0.8125rem] leading-[1.7] font-semibold text-destructive">{t('purchase.price.back')}</span>
      ) : (
        estimated && <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('purchase.price.then')}</span>
      )}
    </div>
  );
}

/** A purchase that stood before this one, or stands in its place now. */
function Beside({ id, words }: { id: string; words: string }) {
  return (
    <Link to={`/revenue/purchases/${id}`} className="inline-flex min-h-10 items-center rounded-sm font-semibold text-primary hover:underline">
      {words}
    </Link>
  );
}
