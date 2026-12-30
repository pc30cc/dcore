import type { AdminPlan, AdminPurchaseDetail } from '@app/shared';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { ApiError } from '@/lib/http';
import { useFromList } from '@/lib/listState';
import { mainStore } from '@/lib/products';
import { nothingArrived, purchaseName, usePurchase, type PurchaseButton } from '@/lib/purchases';
import { usePlans } from '@/lib/queries';
import { PurchaseStateDot } from './parts';
import { PurchaseActionDialog } from './PurchaseActionDialog';
import { PurchaseAnswer } from './PurchaseAnswer';
import { MoneyBackFold, PurchaseHelpFold, TechnicalFold } from './PurchaseHelp';
import { PurchaseStory } from './PurchaseStory';
import { storeName } from './purchaseText';

/**
 * `/revenue/purchases/:id`: what came of one purchase, in one sentence, and
 * asking the store again; its story in time; what to do when the money was
 * taken and nothing arrived, or is wanted back. The ids are at the end.
 */
export function PurchasePage() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const purchase = usePurchase(id);
  const plans = usePlans();
  // The names of what was bought come with the plans; without them the page still answers.
  if (purchase.data && !plans.isPending) return <Purchase key={purchase.data.id} purchase={purchase.data} plans={plans.data?.items ?? []} />;
  const missing = purchase.error instanceof ApiError && (purchase.error.status === 404 || purchase.error.status === 400);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader eyebrow={<BackToPurchases />} title={missing ? t('purchase.notFound') : purchase.isError ? t('purchases.title') : <Skeleton className="h-9 w-56" aria-hidden="true" />} />
      {missing ? null : purchase.isError ? <LoadError error={purchase.error} onRetry={() => void purchase.refetch()} /> : <PurchaseSkeleton />}
    </div>
  );
}

/** The way back: to the list this page came from; opened directly, to the list of the purchase's own store. */
function BackToPurchases({ store = mainStore }: { store?: AdminPurchaseDetail['store'] }) {
  const { t } = useI18n();
  const from = useFromList();
  return (
    <Link to={`/revenue/purchases${from || (store === 'play' ? '?store=play' : '')}`} className="hover:text-foreground hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:min-w-10 max-sm:items-center">
      {t('purchases.title')}
    </Link>
  );
}

function Purchase({ purchase, plans }: { purchase: AdminPurchaseDetail; plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const [acting, setActing] = useState<Exclude<PurchaseButton, 'recheck'> | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const name = purchaseName(t, locale, purchase, plans);
  const stuck = nothingArrived(purchase);
  // Nothing is missing where the money went back, or another subscription took this one's place.
  const help = purchase.state !== 'revoked' && purchase.state !== 'replaced' && <PurchaseHelpFold purchase={purchase} plans={plans} />;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        crumb={name}
        eyebrow={<BackToPurchases store={purchase.store} />}
        title={
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="truncate">{name}</span>
            <PurchaseStateDot state={purchase.state} />
            {purchase.isTest && <Badge variant="secondary">{t('purchases.test')}</Badge>}
            {purchase.store !== mainStore && <Badge variant="outline">{storeName(t, purchase)}</Badge>}
          </span>
        }
      />
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22.5rem)]">
        <div className="grid min-w-0 grid-cols-1 gap-6">
          <div ref={answer} tabIndex={-1} className="rounded-2xl outline-none">
            <PurchaseAnswer purchase={purchase} plans={plans} />
          </div>
          {stuck && help}
          <PurchaseStory purchase={purchase} plans={plans} />
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-6">
          {!stuck && help}
          <MoneyBackFold purchase={purchase} plans={plans} onAct={setActing} />
          <TechnicalFold purchase={purchase} />
        </div>
      </div>
      {acting && <PurchaseActionDialog key={acting} purchase={purchase} plans={plans} action={acting} after={answer} onClose={() => setActing(null)} />}
    </div>
  );
}

function PurchaseSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22.5rem)]" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <div aria-hidden="true" className="grid gap-6">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-52 rounded-2xl" />
      </div>
      <div aria-hidden="true" className="grid gap-6">
        <Skeleton className="h-18 rounded-2xl" />
        <Skeleton className="h-18 rounded-2xl" />
        <Skeleton className="h-18 rounded-2xl" />
      </div>
    </div>
  );
}
