import { FREE_PLAN_KEY, type AdminPlan, type AdminProductItem } from '@app/shared';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { microsOf, moneyParts } from '@/lib/money';
import { periodName, productsOfPlan } from '@/lib/products';
import { cn } from '@/lib/utils';

/** How many have a plan now, and how many of them paid for it. */
export function Holders({ plan, end = false }: { plan: AdminPlan; end?: boolean }) {
  const { t, locale } = useI18n();
  if (plan.key === FREE_PLAN_KEY) {
    return (
      <span className={cn('grid', end && 'justify-items-end text-end')}>
        <span className="text-lg leading-9 font-bold">{t('plans.everybody')}</span>
        {!end && <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plans.everybody.about')}</span>}
      </span>
    );
  }
  if (plan.holders.people === 0) return <span className={cn('text-lg leading-9 font-bold', end && 'text-end')}>{t('plans.nobody')}</span>;
  return (
    <span className={cn('grid', end && 'justify-items-end text-end')}>
      <span className="flex items-baseline gap-1.5">
        <span className="text-[1.75rem] leading-9 font-bold">{formatNumber(plan.holders.people, locale)}</span>
        <span className="text-sm text-secondary-foreground">{t('plans.people')}</span>
      </span>
      <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{plan.holders.paid === 0 ? t('plans.paid.none') : t('plans.paid', { count: formatNumber(plan.holders.paid, locale) })}</span>
    </span>
  );
}

/** What a plan costs, period by period, in toman. */
export function Prices({ plan, products }: { plan: AdminPlan; products: readonly AdminProductItem[] }) {
  const { t, locale } = useI18n();
  if (plan.key === FREE_PLAN_KEY) return <span className="text-sm leading-6 font-medium">{t('plans.free')}</span>;
  const shown = productsOfPlan(plan, products);
  if (shown.length === 0) return <span className="text-[0.8125rem] leading-6 text-muted-foreground">{t('plans.noPrice')}</span>;
  return (
    <ul className="grid gap-1.5">
      {shown.map((item) => {
        const money = item.listPrice === null ? null : moneyParts(microsOf(item.listPrice), item.listPrice.currency, locale);
        return (
          <li key={item.id} className="flex items-baseline justify-between gap-2">
            <span className="text-[0.8125rem] leading-6 text-secondary-foreground">{item.active ? periodName(t, item.period) : t('plans.prices.off', { period: periodName(t, item.period) })}</span>
            {money ? (
              <span className={cn('whitespace-nowrap', !item.active && 'text-muted-foreground')}>
                <span className="text-[0.9375rem] leading-6 font-bold">{money.figure}</span> {money.unit && <span className="text-xs text-muted-foreground">{money.unit}</span>}
              </span>
            ) : (
              <span className="text-[0.8125rem] leading-6 text-muted-foreground">{t('product.noPrice')}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
