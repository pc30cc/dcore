import type { AdminUserPurchases } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { giftText } from '@/lib/gifts';
import { planName } from '@/lib/people';

type Purchase = AdminUserPurchases['items'][number];

/** What a purchase is, as its buyer would say it («پلاس، یک‌ماهه»، «۱۰ سوپرلایک»); the store's own name for it when nothing else is known. */
export function Bought({ purchase: { gives, productId, quantity } }: { purchase: Pick<Purchase, 'gives' | 'quantity'> & Partial<Pick<Purchase, 'productId'>> }) {
  const { t, locale } = useI18n();
  if (!gives) return productId ? <span dir="ltr">{productId}</span> : <>{t('common.none')}</>;
  if ('item' in gives) return <>{giftText(t, { what: gives.item, amount: gives.each * quantity }, [], locale)}</>;
  return <bdi>{joinFacts([planName({ key: gives.plan, names: gives.names }, locale), ...(gives.period ? [t(`period.${gives.period}` as MessageKey)] : [])], locale)}</bdi>;
}
