import type { AdminPlan, AdminProductItem } from '@app/shared';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { RowSwitch } from '@/components/form/RowSwitch';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { formatDateTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { formatPrice, priceOfToman, tomanOf } from '@/lib/money';
import { problemText } from '@/lib/problemText';
import { besideOf, isOffered, looksLikeRials, otherPriceInStore, PRICE_MAX_TOMAN, productName, productNameInNotice, refreshShop, updateProduct } from '@/lib/products';
import { showToast } from '@/lib/toast';
import { useReturnFocus } from '@/lib/dialogFocus';
import { CopyLine } from '../revenue/parts';
import { TomanField } from './TomanField';

/**
 * A product's price and its place among those beside it. What it gives does
 * not change here: another one is another product. The store charges its own
 * price, so the dialog says where the same number has to be written too.
 */
export function ProductSheet({ product, items, plans, onClose }: { product: AdminProductItem; items: readonly AdminProductItem[]; plans: readonly AdminPlan[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const focus = useReturnFocus();
  const was = tomanOf(product.listPrice);
  const [toman, setToman] = useState(was);
  const [offered, setOffered] = useState(isOffered(product));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const name = productName(t, locale, product, plans);
  const store = t(`store.${product.store}`);
  // A price in another currency (another store's) is shown, and only written over by a new one in toman.
  const foreign = product.listPrice !== null && was === null;
  const priced = toman !== null && toman >= 1 && toman <= PRICE_MAX_TOMAN;
  const newPrice = toman !== was && priced;
  // Without a price nobody sees it; one that is on needs one.
  const cleared = toman === null && was !== null;
  const needed = cleared && product.active;
  const changed = newPrice || cleared || offered !== isOffered(product);
  const seen = otherPriceInStore(product);
  const choices = besideOf(product, items).length > 0;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changed || needed) return;
    setBusy(true);
    setNotice(null);
    try {
      await updateProduct(product.id, {
        ...(newPrice || cleared ? { listPrice: newPrice ? priceOfToman(toman) : null } : {}),
        ...(offered !== isOffered(product) ? { badge: offered ? 'popular' : null } : {}),
      });
      await refreshShop();
      showToast((t, lang) => (newPrice ? t('product.saved.price', { store: t(`store.${product.store}`), name: productNameInNotice(t, lang, product, plans) }) : t('common.saved')), 'success', newPrice ? 7_000 : undefined);
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>{t('product.price.about', { store })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void save(event)} noValidate className="grid gap-5">
          <div className="grid gap-3">
            <TomanField
              id={`${id}-price`}
              label={t('product.price')}
              value={toman}
              onChange={setToman}
              disabled={busy}
              error={toman !== null && !priced ? t('product.price.wrong') : needed ? t('product.price.needed') : undefined}
              hint={foreign ? t('product.price.foreign', { price: formatPrice(product.listPrice!, locale) }) : undefined}
            />
            {newPrice && looksLikeRials(product.listPrice, toman) && (
              <p role="status" className="flex items-start gap-2 rounded-xl bg-warning-soft px-4 py-3 text-[0.8125rem] leading-[1.8] font-medium text-warning">
                <TriangleAlert className="mt-1 size-4 shrink-0" aria-hidden="true" />
                {t('product.price.rials', { was: formatPrice(product.listPrice!, locale) })}
              </p>
            )}
            {seen !== null && (
              <div role="status" className="grid gap-2 rounded-xl bg-warning-soft px-4 py-3 text-[0.8125rem] leading-[1.8] font-medium text-warning">
                <p>{t('product.price.other', { store, price: formatPrice(seen, locale) })}</p>
                {tomanOf(seen) !== null && toman !== tomanOf(seen) && (
                  <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setToman(tomanOf(seen))}>
                    {t('product.price.takeOther')}
                  </Button>
                )}
              </div>
            )}
          </div>

          {choices && (
            <div className="flex items-start justify-between gap-4 border-t pt-4">
              <div className="grid gap-0.5">
                <label htmlFor={`${id}-offered`} className="text-[0.9375rem] leading-6 font-semibold">
                  {t('product.offered')}
                </label>
                <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(product.kind === 'subscription' ? 'product.offered.about' : 'product.offered.aboutPack')}</p>
              </div>
              <RowSwitch id={`${id}-offered`} checked={offered} onCheckedChange={setOffered} disabled={busy} />
            </div>
          )}

          <details className="group border-t pt-3">
            <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-medium text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              {t('tech.title')}
              <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="mt-2 grid gap-3">
              <CopyLine label={t('product.id', { store })} value={product.productId} code />
              {product.basePlanId !== null && <CopyLine label={t('product.basePlan')} value={product.basePlanId} code />}
              <p className="text-xs leading-[1.8] text-muted-foreground">
                {t(product.hasPurchases ? 'product.fixed.bought' : 'product.fixed')} {t('tech.changed', { date: formatDateTime(product.updatedAt, locale) })}
              </p>
            </div>
          </details>

          {notice && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={notice} />
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" gradient disabled={busy || !changed || needed || (toman !== null && !priced)}>
              {busy ? t('common.saving') : t('product.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
