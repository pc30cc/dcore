import type { AdminProductList, AppStore } from '@app/shared';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Store } from 'lucide-react';
import { Link } from 'react-router';
import { IconChip } from '@/components/ui/icon-chip';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { mainStore, shopOf } from '@/lib/products';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';

const looks = {
  sale: { icon: Store, tone: 'green', title: 'shop.sale' },
  preview: { icon: Eye, tone: 'amber', title: 'shop.preview' },
  empty: { icon: EyeOff, tone: 'neutral', title: 'shop.empty' },
} as const;

/**
 * What people see of the prices now and why, in the same words on the page
 * of the plans and of the prices. `prices` adds the way to the prices;
 * `price` says, once, whose price it is that people pay.
 */
export function ShopNotice({ list, store = mainStore, prices = false, price = false }: { list: AdminProductList; store?: AppStore; prices?: boolean; price?: boolean }) {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const shop = shopOf(list, store);
  if (!shop) return null;
  const { icon, tone, title } = looks[shop.state];
  const on = list.items.filter((item) => item.store === store && item.active).length;
  const why: MessageKey = shop.state === 'sale' ? 'shop.sale.why' : !shop.connected ? 'shop.why.notConnected' : on > 0 ? 'shop.why.planOff' : shop.state === 'preview' ? 'shop.why.nothingOn' : 'shop.why.nothing';
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const link = 'inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline';
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-2xl border bg-card px-4 py-3 shadow-card sm:px-5">
      <IconChip icon={icon} tone={tone} size="lg" />
      <p className="grid min-w-0 flex-1 basis-52 gap-0.5">
        <span className="text-[0.9375rem] leading-6 font-semibold">{t(title)}</span>
        <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(why, { count: formatNumber(on, locale), store: t(`store.${store}`) })}</span>
      </p>
      {shop.state !== 'sale' && !shop.connected && can(me, 'config.providers') ? (
        <Link to="/app/providers" className={link}>
          {t('shop.connect')}
          <Chevron className="size-4" aria-hidden="true" />
        </Link>
      ) : (
        prices && (
          <Link to="/revenue/products" className={link}>
            {t('nav.products')}
            <Chevron className="size-4" aria-hidden="true" />
          </Link>
        )
      )}
      {price && <p className="mt-2 basis-full border-t pt-3 text-[0.8125rem] leading-[1.8] text-secondary-foreground">{t('shop.price', { store: t(`store.${store}`) })}</p>}
    </div>
  );
}
