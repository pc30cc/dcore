import type { AdminPlan, AdminProductItem, AdminProductList } from '@app/shared';
import { Info, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { useReturnFocus } from '@/lib/dialogFocus';
import { formatNumber, listOf } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { formatPrice, tomanOf } from '@/lib/money';
import { planName, waitsFor } from '@/lib/plans';
import { problemText } from '@/lib/problemText';
import { PRICE_MAX_TOMAN, periodName, productName, productNameInNotice, productsOfPlan, refreshShop, shopOf, switchProduct } from '@/lib/products';
import { showToast } from '@/lib/toast';
import { CopyLine } from '../revenue/parts';
import { TomanField } from './TomanField';

interface Props {
  product: AdminProductItem;
  list: AdminProductList;
  plans: readonly AdminPlan[];
  /** It was made a moment ago: the same question, said as what comes next. */
  made?: boolean;
  onClose: () => void;
}

/** Turning a product on or off, whichever it is not when the dialog opens. */
export function SwitchDialog(props: Props) {
  const [wasOn] = useState(props.product.active);
  return wasOn ? <SwitchOff {...props} /> : <SwitchOn {...props} />;
}

/**
 * Before a product is on: the one thing that has to be true (it was made in
 * the store's console, under this id and at this price), with both ready to
 * be copied, and what else the switch does.
 */
function SwitchOn({ product, list, plans, made = false, onClose }: Props) {
  const { t, locale } = useI18n();
  const id = useId();
  const focus = useReturnFocus();
  const [toman, setToman] = useState(tomanOf(product.listPrice));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const name = productName(t, locale, product, plans);
  const store = t(`store.${product.store}`);
  const shop = shopOf(list, product.store);
  const plan = plans.find((item) => item.key === product.plan);
  const old = plan ? waitsFor(plan, plans) : null;
  /** The periods the plan before is sold for that nothing is sold for after the switch: all of it leaves the shop at once. */
  const gone = old === null ? [] : productsOfPlan(old, list.items).filter((item) => item.active && item.period !== product.period);
  const first = shop?.connected === true && !list.items.some((item) => item.store === product.store && item.active);
  const priced = product.listPrice !== null;

  async function turnOn() {
    setBusy(true);
    setNotice(null);
    try {
      await switchProduct(product, true, priced ? undefined : (toman ?? undefined));
      await refreshShop();
      showToast((t, lang) => t('product.switchedOn', { name: productNameInNotice(t, lang, product, plans) }));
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
          <DialogTitle>{t(made ? 'product.made.title' : 'product.on.title', { name })}</DialogTitle>
          <DialogDescription>{t(made ? 'product.made.ask' : 'product.on.ask', { store })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <CopyLine label={t('product.id', { store })} value={product.productId} code />
          {priced ? (
            <CopyLine label={t('product.price')} value={formatPrice(product.listPrice!, locale)} {...(toman === null ? {} : { copied: String(toman) })} />
          ) : (
            <TomanField id={`${id}-price`} label={t('product.price')} value={toman} onChange={setToman} disabled={busy} hint={t('product.on.needsPrice', { store })} />
          )}
        </div>
        {(first || shop?.connected === false || old !== null) && (
          <ul className="grid gap-2.5 text-[0.8125rem] leading-[1.8] text-secondary-foreground">
            {shop?.connected === false && <Note>{t('product.on.notConnected', { store })}</Note>}
            {first && <Note>{t('product.on.first')}</Note>}
            {old !== null && <Note>{t(old.holders.people === 0 ? 'product.on.takesOver.nobody' : 'product.on.takesOver', { name: planName(old, locale), count: formatNumber(old.holders.people, locale), store })}</Note>}
            {plan && gone.length > 0 && <Note>{t('product.on.onlyThis', { name: planName(plan, locale), period: periodName(t, product.period), others: listOf(gone.map((item) => periodName(t, item.period)), locale) })}</Note>}
          </ul>
        )}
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
            {t(made ? 'product.made.later' : 'product.on.no')}
          </Button>
          <Button type="button" gradient disabled={busy || (!priced && (toman === null || toman < 1 || toman > PRICE_MAX_TOMAN))} onClick={() => void turnOn()}>
            {busy ? t('common.saving') : t(made ? 'product.made.on' : 'product.on.yes')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Note({ children }: { children: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <Info className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

/** Off again: nobody can buy it, whoever bought it keeps it. */
function SwitchOff({ product, list, plans, onClose }: Props) {
  const { t, locale } = useI18n();
  /** What it was opened from: it gets the focus back. */
  const [from] = useState(() => document.activeElement);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const last = !list.items.some((item) => item.store === product.store && item.active && item.id !== product.id);

  async function turnOff() {
    setBusy(true);
    setNotice(null);
    try {
      await switchProduct(product, false);
      await refreshShop();
      showToast((t, lang) => t('product.switchedOff', { name: productNameInNotice(t, lang, product, plans) }));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      onCloseAutoFocus={(event) => {
        if (!(from instanceof HTMLElement) || !from.isConnected) return;
        event.preventDefault();
        from.focus();
      }}
      title={t('product.off.title', { name: productName(t, locale, product, plans) })}
      description={
        <>
          <p>{t(product.kind === 'subscription' ? 'product.off.body' : 'product.off.bodyPack')}</p>
          {last && <p>{t('product.off.last')}</p>}
        </>
      }
      confirmLabel={busy ? t('common.saving') : t('product.off.yes')}
      busy={busy}
      onConfirm={() => void turnOff()}
    >
      {notice && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <Worded text={notice} />
          </AlertDescription>
        </Alert>
      )}
    </ConfirmDialog>
  );
}
