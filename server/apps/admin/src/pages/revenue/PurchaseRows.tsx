import type { AdminPlan, AdminPurchaseListItem, AdminPurchaseSummary, AppStore } from '@app/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { Avatar } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { formatDate } from '@/lib/format';
import { listState } from '@/lib/listState';
import { isRefunded, purchaseName, whenText } from '@/lib/purchases';
import { cn } from '@/lib/utils';
import { PlanMark } from '../plans/PlanMark';
import { planLook } from '../plans/planText';
import { Amount, PurchaseStateDot, WalletItemChip } from './parts';
import { buyerName, storeName } from './purchaseText';

type Row = AdminPurchaseListItem | AdminPurchaseSummary;

/** The name of a row, and what stands under it. */
const NAME = 'truncate text-[0.9375rem] leading-6 font-semibold';
const UNDER = 'truncate text-[0.8125rem] leading-[1.6] text-muted-foreground';

/**
 * Purchases, one row each, the whole row its page's link: who bought what
 * and when, how much it was and how it stands. In one person's list
 * (`mine`) what was bought takes the place of the name and the face. A
 * purchase of another store than the list's says which.
 */
export function PurchaseRows({ rows, plans, store, mine = false }: { rows: readonly Row[]; plans: readonly AdminPlan[]; store: AppStore; mine?: boolean }) {
  const { t, locale, dir } = useI18n();
  // The purchase's page goes back to this list.
  const from = listState(useLocation().search);
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <ul className="divide-y">
      {rows.map((row) => {
        const what = purchaseName(t, locale, row, plans);
        const when = whenText(t, locale, row.purchasedAt);
        // Until when they still have it, where the state alone would say less than that.
        const until = (row.state === 'canceled' || row.state === 'grace') && row.expiresAt !== null ? t('purchases.until', { date: formatDate(row.expiresAt, locale) }) : null;
        return (
          <li key={row.id}>
            <Link to={`/revenue/purchases/${row.id}`} state={from} className="flex min-h-17 items-center gap-3.5 px-4 py-3 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5">
              {mine ? <Thing row={row} plans={plans} /> : <Avatar url={row.user?.photoUrl} size={40} />}
              <span className={cn('grid min-w-0 flex-1 md:items-center md:gap-4', mine ? 'md:grid-cols-[minmax(0,1fr)_10rem]' : 'md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem]')}>
                {!mine && (
                  <span dir="auto" className={cn(NAME, 'text-start', !row.user?.name && 'font-medium text-muted-foreground')}>
                    {buyerName(t, row)}
                  </span>
                )}
                <span className="flex min-w-0 items-center gap-2">
                  <span className={mine ? NAME : cn(UNDER, 'md:text-sm md:text-foreground')}>{what}</span>
                  {row.isTest && <Badge variant="secondary">{t('purchases.test')}</Badge>}
                  {row.store !== store && <Badge variant="outline">{storeName(t, row)}</Badge>}
                </span>
                <span className={UNDER}>{when}</span>
              </span>
              <span className="grid shrink-0 justify-items-end gap-1 md:min-w-64 md:grid-cols-[minmax(0,1fr)_8rem] md:items-center md:gap-4">
                <span className="md:justify-self-end">
                  {row.amount === null ? (
                    // The store never named one.
                    <span className="text-sm text-muted-foreground">{t('common.none')}</span>
                  ) : (
                    <Amount micros={row.amount.micros} currency={row.amount.currency} back={isRefunded(row)} />
                  )}
                </span>
                <span className="grid justify-items-end gap-0.5 md:justify-items-start">
                  <PurchaseStateDot state={row.state} />
                  {until && <span className="text-xs leading-5 text-muted-foreground">{until}</span>}
                </span>
              </span>
              <Chevron className="size-4 shrink-0 text-muted-foreground max-md:hidden" aria-hidden="true" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** What was bought, as the app draws it: the plan's round mark, a pack's chip. */
function Thing({ row, plans }: { row: Row; plans: readonly AdminPlan[] }) {
  const plan = plans.find((item) => item.key === row.plan);
  if (plan) return <PlanMark look={planLook(plan, plans)} className="size-10 shadow-none" />;
  if (row.item !== null) return <WalletItemChip item={row.item} size="lg" />;
  return <span className="size-10 shrink-0" />;
}

/** The rows while they load: the same heights, so that nothing jumps when they come. */
export function PurchaseRowsSkeleton({ rows }: { rows: number }) {
  const { t } = useI18n();
  return (
    <div className="divide-y" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex min-h-24 items-center gap-3.5 px-4 py-3 sm:px-5 md:min-h-17">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-20 md:hidden" />
          </span>
          <span className="grid justify-items-end gap-2">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-5 w-16 rounded-full md:hidden" />
          </span>
        </div>
      ))}
    </div>
  );
}
