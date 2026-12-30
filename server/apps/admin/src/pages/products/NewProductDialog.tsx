import { FREE_PLAN_KEY, type AdminPlan, type AdminProductItem, type WalletItem } from '@app/shared';
import { MessageCircle, Layers, Sparkles, Star, TriangleAlert, Zap, type LucideIcon } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Stepper } from '@/components/form/Stepper';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { useReturnFocus } from '@/lib/dialogFocus';
import { factsOf, formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { formatPrice, priceOfToman } from '@/lib/money';
import { planNameBeside } from '@/lib/plans';
import { problemText } from '@/lib/problemText';
import {
  billingPeriods,
  createProduct,
  mainStore,
  newProductId,
  packName,
  periodName,
  PRICE_MAX_TOMAN,
  productCreateBody,
  productName,
  productsOfPlan,
  refreshShop,
  sameProduct,
  sellablePlans,
  updateProduct,
  walletItems,
  type BillingPeriod,
  type NewProduct,
} from '@/lib/products';
import { TomanField } from './TomanField';

/** The most of a thing one pack holds (the API's bound). */
const PACK_MAX = 1_000;

type What = WalletItem | 'plan';
const whatIcon: Readonly<Record<What, LucideIcon>> = { dm: MessageCircle, superlike: Star, boost: Zap, spotlight: Sparkles, plan: Layers };

/**
 * Something new to sell in three answers: what, how much of it, for how many
 * toman. Its id is made here; what comes next (the same product in the
 * store's console, then on) is the next dialog's, `onMade`. What is there
 * already is not made twice: it gets the price, or is opened.
 */
export function NewProductDialog({ items, plans, plan: forPlan, onMade, onOpen, onClose }: { items: readonly AdminProductItem[]; plans: readonly AdminPlan[]; plan?: string | undefined; onMade: (id: string) => void; onOpen: (id: string) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const focus = useReturnFocus();
  const sellable = sellablePlans(plans);
  const choices: readonly What[] = sellable.length > 0 ? [...walletItems, 'plan'] : walletItems;
  const [what, setWhat] = useState<What>(forPlan !== undefined && sellable.some((plan) => plan.key === forPlan) ? 'plan' : 'dm');
  const [count, setCount] = useState(50);
  const [planKey, setPlanKey] = useState(sellable.find((plan) => plan.key === forPlan)?.key ?? sellable[0]?.key ?? FREE_PLAN_KEY);
  const [period, setPeriod] = useState<BillingPeriod>('P1M');
  const [toman, setToman] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();

  const made: NewProduct = what === 'plan' ? { kind: 'subscription', plan: planKey, period } : { kind: 'consumable', item: what, quantity: count };
  const same = sameProduct(made, items);
  const there = same !== null && same.listPrice !== null;
  const plan = plans.find((item) => item.key === planKey);
  const beside = (what === 'plan' ? (plan ? productsOfPlan(plan, items) : []) : items.filter((item) => item.store === mainStore && item.item === what && item.listPrice !== null).sort((a, b) => a.quantity! - b.quantity!)).filter((item) => item.listPrice !== null);
  const fits = toman !== null && toman >= 1 && toman <= PRICE_MAX_TOMAN;

  async function create(event: FormEvent) {
    event.preventDefault();
    if (there) return onOpen(same.id);
    if (!fits) return;
    setBusy(true);
    setNotice(null);
    try {
      const product = same === null ? await createProduct(productCreateBody(made, newProductId(made, items), toman, items)) : await updateProduct(same.id, { listPrice: priceOfToman(toman) });
      await refreshShop();
      onMade(product.id);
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
          <DialogTitle>{t('product.new.title')}</DialogTitle>
          <DialogDescription>{t('product.new.about')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void create(event)} noValidate className="grid gap-5">
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{t('product.new.what')}</legend>
            <div className="grid auto-cols-[minmax(min-content,1fr)] grid-flow-col gap-1.5">
              {choices.map((option) => {
                const Icon = whatIcon[option];
                return (
                  <label
                    key={option}
                    className="grid cursor-pointer content-start justify-items-center gap-1.5 rounded-xl border bg-card px-1 pt-3 pb-2.5 text-center text-xs leading-4 font-medium text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent has-checked:border-primary has-checked:bg-primary-soft has-checked:font-semibold has-checked:text-primary has-focus-visible:ring-2 has-focus-visible:ring-ring"
                  >
                    <input type="radio" name={`${id}-what`} value={option} checked={what === option} onChange={() => setWhat(option)} className="sr-only" />
                    <Icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    {t(`product.what.${option}`)}
                  </label>
                );
              })}
            </div>
          </fieldset>

          {what === 'plan' ? (
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="grid content-start gap-2">
                <Label htmlFor={`${id}-plan`}>{t('product.new.which')}</Label>
                <NativeSelect id={`${id}-plan`} value={planKey} onChange={(event) => setPlanKey(event.target.value)} className="max-sm:h-12">
                  {sellable.map((item) => (
                    <option key={item.key} value={item.key}>
                      {planNameBeside(t, locale, item, plans)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="grid content-start gap-2">
                <Label asChild>
                  <span>{t('product.new.period')}</span>
                </Label>
                <Segmented label={t('product.new.period')} value={period} options={billingPeriods} text={(option) => periodName(t, option)} onChange={setPeriod} className="[&>button]:px-1" />
              </div>
            </div>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor={`${id}-count`} id={`${id}-count-label`}>
                {t('product.new.count')}
              </Label>
              <Stepper id={`${id}-count`} value={count} onChange={setCount} text={formatNumber(count, locale)} min={1} max={PACK_MAX} step={count >= 10 ? 5 : 1} labelledBy={`${id}-count-label`} className="h-12" />
            </div>
          )}

          {there ? (
            <p role="status" className="rounded-xl bg-info-soft px-4 py-3 text-[0.8125rem] leading-[1.8] font-medium text-info">
              {t('product.new.there', { name: productName(t, locale, same, plans), price: formatPrice(same.listPrice!, locale) })}
            </p>
          ) : (
            <TomanField
              id={`${id}-price`}
              label={t('product.price')}
              value={toman}
              onChange={setToman}
              disabled={busy}
              error={toman !== null && !fits ? t('product.price.wrong') : undefined}
              hint={
                beside.length > 0
                  ? t('product.new.beside', {
                      prices: factsOf(
                        beside.map((item) => t('product.new.besideOne', { name: item.kind === 'subscription' ? periodName(t, item.period) : packName(t, locale, item.item, item.quantity ?? 0), price: formatPrice(item.listPrice!, locale) })),
                        locale,
                      ),
                    })
                  : undefined
              }
            />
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
              {t('common.cancel')}
            </Button>
            <Button type="submit" gradient disabled={busy || (!there && !fits)}>
              {busy ? t('common.saving') : t(there ? 'product.new.open' : 'product.new.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
