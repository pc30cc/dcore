import type { AdminPlan, AdminProductItem, AdminProductList, AppStore } from '@app/shared';
import { ChevronDown, Layers, MessageCircle, Plus, ShoppingBag, Sparkles, Star, TriangleAlert, Zap, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { formatPrice, microsOf, moneyParts, priceOfToman } from '@/lib/money';
import { mayChangeCatalogue } from '@/lib/plans';
import { isInUse, isOffered, mainStore, otherPriceInStore, otherStores, productGroups, productName, productsOf, seenText, shopOf, tomanEach, useShop, type ProductGroup } from '@/lib/products';
import { usePlans } from '@/lib/queries';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { PlanMark } from '../plans/PlanMark';
import { planLook } from '../plans/planText';
import { NewProductDialog } from './NewProductDialog';
import { ProductSheet } from './ProductSheet';
import { ShopNotice } from './ShopNotice';
import { SwitchDialog } from './SwitchDialog';

const groups: Readonly<Record<ProductGroup, { icon: LucideIcon; title: MessageKey; about: MessageKey }>> = {
  subscriptions: { icon: Layers, title: 'products.subscriptions', about: 'products.subscriptions.about' },
  messages: { icon: MessageCircle, title: 'products.messages', about: 'products.messages.about' },
  extras: { icon: Sparkles, title: 'products.extras', about: 'products.extras.about' },
};

type Open = { what: 'new'; plan?: string } | { what: 'sheet' | 'switch' | 'made'; id: string };

/**
 * `/revenue/products`: everything the app sells and for how much, in the
 * app's own words, with what people see of it now. The app is sold on Cafe
 * Bazaar; another store is one tap away only once it sells something.
 */
export function ProductsPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const plans = usePlans();
  const shop = useShop();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Open | null>(() => (params.has('new') ? { what: 'new', plan: params.get('new')! } : null));
  const mayChange = mayChangeCatalogue(me);
  const failed = plans.isError ? plans : shop.isError ? shop : null;
  const ready = plans.data !== undefined && shop.data !== undefined;

  const others = shop.data ? otherStores(shop.data) : [];
  const store: AppStore = others.find((item) => item === params.get('store')) ?? mainStore;
  const product = open !== null && open.what !== 'new' ? shop.data?.items.find((item) => item.id === open.id) : undefined;

  function close() {
    setOpen(null);
    if (params.has('new')) setParams({}, { replace: true });
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={ShoppingBag}
        title={t('nav.products')}
        description={t('products.intro')}
        actions={
          mayChange && (
            <Button gradient className="max-sm:h-11" onClick={() => setOpen({ what: 'new' })} disabled={!ready}>
              <Plus aria-hidden="true" />
              {t('products.new')}
            </Button>
          )
        }
      />

      {failed && !ready ? (
        <LoadError error={failed.error} onRetry={() => void failed.refetch()} />
      ) : !ready ? (
        <ProductsSkeleton />
      ) : (
        <>
          {others.length > 0 && <Segmented label={t('products.store')} value={store} options={[mainStore, ...others]} text={(item) => t(`store.${item}`)} onChange={(next) => setParams(next === mainStore ? {} : { store: next }, { replace: true })} className="w-fit" />}
          <ShopNotice list={shop.data} store={store} price />
          {productGroups.map((group) => (
            <Group key={group} group={group} store={store} list={shop.data} plans={plans.data.items} mayChange={mayChange} onOpen={(id) => setOpen({ what: 'sheet', id })} onSwitch={(id) => setOpen({ what: 'switch', id })} onNew={() => setOpen({ what: 'new' })} />
          ))}
        </>
      )}

      {ready && open?.what === 'new' && <NewProductDialog items={shop.data.items} plans={plans.data.items} plan={open.plan} onMade={(id) => setOpen({ what: 'made', id })} onOpen={(id) => setOpen({ what: 'sheet', id })} onClose={close} />}
      {ready && product && open?.what === 'sheet' && <ProductSheet key={product.id} product={product} items={shop.data.items} plans={plans.data.items} onClose={close} />}
      {ready && product && (open?.what === 'switch' || open?.what === 'made') && <SwitchDialog key={product.id} product={product} list={shop.data} plans={plans.data.items} made={open.what === 'made'} onClose={close} />}
    </div>
  );
}

/** One group: what is sold or has a price, and folded under it what could be sold. */
function Group({
  group,
  store,
  list,
  plans,
  mayChange,
  onOpen,
  onSwitch,
  onNew,
}: {
  group: ProductGroup;
  store: AppStore;
  list: AdminProductList;
  plans: readonly AdminPlan[];
  mayChange: boolean;
  onOpen: (id: string) => void;
  onSwitch: (id: string) => void;
  onNew: () => void;
}) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const { icon, title, about } = groups[group];
  const items = productsOf(list.items, group, plans).filter((item) => item.store === store);
  const archived = new Set(plans.filter((plan) => plan.archivedAt !== null).map((plan) => plan.key));
  const used = items.filter((item) => isInUse(item) && !archived.has(item.plan ?? ''));
  const rest = items.filter((item) => !used.includes(item));
  return (
    <section aria-label={t(title)} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div className="flex min-h-18 items-center gap-3.5 px-4 py-3 sm:px-5">
        <IconChip icon={icon} tone="violet" size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base leading-7 font-bold">{t(title)}</h2>
          <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(about)}</p>
        </div>
      </div>
      {used.length === 0 && !all && (
        <EmptyState
          compact
          className="border-t"
          title={t('products.none')}
          action={
            mayChange && (
              <Button type="button" variant="outline" size="sm" onClick={onNew}>
                <Plus aria-hidden="true" />
                {t('products.new')}
              </Button>
            )
          }
        />
      )}
      {(used.length > 0 || all) && (
        <ul className="divide-y border-t">
          {[...used, ...(all ? rest : [])].map((item) => (
            <Row key={item.id} item={item} list={list} plans={plans} mayChange={mayChange} onOpen={() => onOpen(item.id)} onSwitch={() => onSwitch(item.id)} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 border-t px-4 text-[0.8125rem] font-medium text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent"
        >
          {all ? t('products.less') : t('products.rest', { count: formatNumber(rest.length, locale) })}
          <ChevronDown className={cn('size-4 transition-transform duration-160 ease-standard', all && 'rotate-180')} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

const itemIcon = { dm: MessageCircle, superlike: Star, boost: Zap, spotlight: Sparkles } as const;
const dot = { green: 'bg-success-dot', amber: 'bg-warning-dot', gray: 'bg-muted-foreground/50' } as const;

/** One thing that is sold: its name, what people see of it and why, its price, and whether it is on. */
function Row({ item, list, plans, mayChange, onOpen, onSwitch }: { item: AdminProductItem; list: AdminProductList; plans: readonly AdminPlan[]; mayChange: boolean; onOpen: () => void; onSwitch: () => void }) {
  const { t, locale } = useI18n();
  const name = productName(t, locale, item, plans);
  const seen = seenText(item, shopOf(list, item.store), plans);
  const other = otherPriceInStore(item);
  const each = tomanEach(item);
  const money = item.listPrice === null ? null : moneyParts(microsOf(item.listPrice), item.listPrice.currency, locale);
  const plan = plans.find((candidate) => candidate.key === item.plan);
  return (
    <li className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 px-4 py-3.5 transition-colors duration-160 ease-standard hover:bg-accent/60 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-5 sm:px-5">
      {plan ? <PlanMark look={planLook(plan, plans)} className="size-10 sm:row-span-2 sm:self-center [&_svg]:size-4.5" /> : <IconChip icon={itemIcon[item.item ?? 'dm']} tone={item.item === 'superlike' ? 'pink' : 'neutral'} size="lg" className="rounded-full sm:row-span-2 sm:self-center" />}
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 max-sm:min-h-8">
        {/* The whole row opens it; the switch lies above. */}
        <button type="button" onClick={onOpen} disabled={!mayChange} className="text-start text-[0.9375rem] leading-6 font-semibold after:absolute after:inset-0 disabled:after:hidden">
          {name}
        </button>
        {isOffered(item) && <Badge variant="default">{t('product.offered')}</Badge>}
      </p>
      <p className={cn('flex flex-wrap items-baseline gap-x-2 max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 sm:row-span-2 sm:flex-col sm:items-end sm:self-center', money === null && 'max-sm:hidden')}>
        {money === null ? (
          <span className="text-sm text-muted-foreground">{t('product.noPrice')}</span>
        ) : (
          <>
            <span className="whitespace-nowrap">
              <span className="text-xl leading-8 font-bold">{money.figure}</span> {money.unit !== null && <span className="text-[0.8125rem] text-secondary-foreground">{money.unit}</span>}
            </span>
            {each !== null && <span className="text-xs leading-5 text-muted-foreground">{t(item.kind === 'subscription' ? 'product.each.month' : 'product.each.piece', { price: formatPrice(priceOfToman(each), locale) })}</span>}
          </>
        )}
      </p>
      <div className="relative max-sm:col-start-3 max-sm:row-start-1 sm:row-span-2 sm:self-center">
        {/* A tap beside the switch is still a tap on it, not on the row under it. */}
        {mayChange ? <Switch checked={item.active} onCheckedChange={onSwitch} aria-label={t('product.switch', { name })} className="relative before:absolute before:-inset-x-3 before:-inset-y-2.5" /> : <span className="text-[0.8125rem] leading-8 text-secondary-foreground">{t(item.active ? 'controls.on' : 'controls.off')}</span>}
      </div>
      <p className="flex items-start gap-2 text-[0.8125rem] leading-[1.7] text-muted-foreground max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-3 sm:col-start-2 sm:row-start-2">
        <span aria-hidden="true" className={cn('mt-[7px] size-1.5 shrink-0 rounded-full', dot[seen.tone])} />
        {t(seen.key, { store: t(`store.${item.store}`) })}
      </p>
      {other !== null && (
        <p className="col-start-2 -col-end-1 mt-1.5 flex items-start gap-2 text-[0.8125rem] leading-[1.7] font-medium text-warning">
          <TriangleAlert className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          {t('product.price.other', { store: t(`store.${item.store}`), price: formatPrice(other, locale) })}
        </p>
      )}
    </li>
  );
}

/** As tall as what comes, so nothing jumps. */
function ProductsSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-6" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton className="h-[74px] rounded-2xl" />
      <Skeleton className="h-[440px] rounded-2xl" />
      <Skeleton className="h-[220px] rounded-2xl" />
      <Skeleton className="h-[180px] rounded-2xl" />
    </div>
  );
}
