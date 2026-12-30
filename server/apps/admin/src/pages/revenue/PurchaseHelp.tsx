import type { AdminPlan, AdminPurchaseDetail, AppStore } from '@app/shared';
import { Banknote, Copy, LifeBuoy, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, regionName } from '@/lib/format';
import { onlyCountry } from '@/lib/market';
import { givenName, isHad, nothingArrived, refundsHere, type PurchaseButton } from '@/lib/purchases';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { CopyLine, Fold } from './parts';
import { plainText, storeName } from './purchaseText';

/** What to do, step by step, each step under its number; a single step needs none. */
function Steps({ steps }: { steps: readonly { key: string; body: ReactNode }[] }) {
  const { locale } = useI18n();
  return (
    <ol className="grid gap-5 px-4 py-5 sm:px-5">
      {steps.map(({ key, body }, index) => (
        <li key={key} className="flex gap-3">
          {steps.length > 1 && (
            <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground">
              {formatNumber(index + 1, locale)}
            </span>
          )}
          <div className="grid min-w-0 flex-1 justify-items-start gap-2.5 text-sm leading-6">{body}</div>
        </li>
      ))}
    </ol>
  );
}

/** What to write to somebody whose purchase did not arrive: the app finds it again by itself. */
function Message() {
  const { t } = useI18n();
  const text = t('purchase.help.message');
  return (
    <div className="grid w-full justify-items-start gap-3 rounded-xl bg-muted/70 px-4 py-3.5">
      <p className="leading-7">{text}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void navigator.clipboard?.writeText(plainText(text)).then(() => showToast((t) => t('common.copied')))}
      >
        <Copy aria-hidden="true" />
        {t('purchase.help.copy')}
      </Button>
    </div>
  );
}

/** Under the list: somebody says they paid, and nothing came. */
export function HelpFold({ store }: { store: AppStore }) {
  const { t } = useI18n();
  const name = t(`store.${store}` as MessageKey);
  const steps = [
    { key: 'ask', body: <p>{t('purchase.help.ask', { store: name })}</p> },
    { key: 'found', body: <p>{t('purchase.help.found')}</p> },
    {
      key: 'lost',
      body: (
        <>
          <p>{t('purchase.help.lost')}</p>
          <Message />
        </>
      ),
    },
  ];
  return (
    <Fold icon={LifeBuoy} tone="violet" title={t('purchase.help.title')} about={t('purchase.help.about')}>
      <Steps steps={steps} />
    </Fold>
  );
}

/** On a purchase's page: the same, for this purchase; open from the start where nothing arrived. */
export function PurchaseHelpFold({ purchase, plans }: { purchase: AdminPurchaseDetail; plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const name = givenName(t, locale, purchase, plans);
  const steps: { key: string; body: ReactNode }[] = [];
  if (purchase.available.includes('recheck')) steps.push({ key: 'check', body: <p>{t('purchase.help.check')}</p> });
  if (isHad(purchase)) steps.push({ key: 'account', body: <p>{t('purchase.help.account', { name })}</p> });
  steps.push({
    key: 'send',
    body: (
      <>
        <p>{t(purchase.user === null ? 'purchase.help.whose' : 'purchase.help.send')}</p>
        <Message />
      </>
    ),
  });
  if (purchase.user !== null && purchase.user.status !== 'purged' && can(me, 'billing.grant')) {
    steps.push({
      key: 'gift',
      body: (
        <>
          <p>{t('purchase.help.gift')}</p>
          <TheirPage id={purchase.user.id} />
        </>
      ),
    });
  }
  return (
    <Fold icon={LifeBuoy} tone={nothingArrived(purchase) ? 'red' : 'violet'} title={t('purchase.help.title')} about={t('purchase.help.about')} start={nothingArrived(purchase)}>
      <Steps steps={steps} />
    </Fold>
  );
}

function TheirPage({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <Button asChild variant="outline" size="sm">
      <Link to={`/users/${id}`}>{t('purchases.of.page')}</Link>
    </Button>
  );
}

/**
 * They want their money back: only the store can give it, so the number it
 * knows the purchase by comes first, then what closes here once it did.
 * Where the store lets this panel give money back, that button comes first.
 */
export function MoneyBackFold({ purchase, plans, onAct }: { purchase: AdminPurchaseDetail; plans: readonly AdminPlan[]; onAct: (action: Exclude<PurchaseButton, 'recheck'>) => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  // Nothing was paid yet, or it went back already.
  if (purchase.state === 'pending' || purchase.state === 'revoked') return null;
  const pack = purchase.kind === 'consumable';
  const [store, name] = [storeName(t, purchase), givenName(t, locale, purchase, plans)];
  const here = refundsHere(purchase.available);
  const steps: { key: string; body: ReactNode }[] = [];
  if (here) {
    steps.push({
      key: 'here',
      body: (
        <Button type="button" variant="destructive" onClick={() => onAct('refund')}>
          {t('purchase.refund')}
        </Button>
      ),
    });
  } else {
    steps.push(
      {
        key: 'number',
        body:
          purchase.orderId === null ? (
            <p>{t('purchase.back.noNumber')}</p>
          ) : (
            <>
              <p>{t('purchase.back.number')}</p>
              <div className="w-full">
                <CopyLine label={t('purchases.col.order')} value={purchase.orderId} code />
              </div>
            </>
          ),
      },
      { key: 'store', body: <p>{t('purchase.back.store', { store })}</p> },
    );
  }
  const mayClose = purchase.available.includes('revoke');
  steps.push({
    key: 'close',
    body: mayClose ? (
      <>
        <p>{t(pack ? 'purchase.back.closePack' : 'purchase.back.close', { name })}</p>
        <Button type="button" variant="outline" className="h-auto min-h-10 border-destructive/40 py-1.5 text-start leading-6 whitespace-normal text-destructive hover:bg-destructive-soft hover:text-destructive max-sm:h-auto" onClick={() => onAct('revoke')}>
          {t(pack ? 'purchase.revoke.pack' : 'purchase.revoke')}
        </Button>
      </>
    ) : (
      <p>{t(closable(purchase) ? 'purchase.back.role' : 'purchase.back.nothing', { right: t('permission.billing.refund') })}</p>
    ),
  });
  const person = purchase.user !== null && purchase.user.status !== 'purged' && can(me, 'billing.grant') ? purchase.user : null;
  return (
    <Fold icon={Banknote} tone="amber" title={t('purchase.back.title')} about={t(here ? 'purchase.back.here' : 'purchase.back.about', { store })}>
      <Steps steps={steps} />
      {(person !== null || purchase.available.includes('cancel')) && (
        <div className="grid justify-items-start gap-2.5 border-t px-4 py-4 text-sm leading-6 sm:px-5">
          {person !== null && (
            <>
              <p className="text-secondary-foreground">{t('purchase.back.instead')}</p>
              <TheirPage id={person.id} />
            </>
          )}
          {purchase.available.includes('cancel') && (
            <Button type="button" variant="outline" size="sm" onClick={() => onAct('cancel')}>
              {t('purchase.cancel')}
            </Button>
          )}
        </div>
      )}
    </Fold>
  );
}

/** Something this purchase gave is still there to be closed. */
const closable = (purchase: AdminPurchaseDetail): boolean => isHad(purchase) || purchase.state === 'on_hold' || purchase.state === 'paused';

/** What a technician asks for: the ids the store and the server know the purchase by, and their own times. */
export function TechnicalFold({ purchase }: { purchase: AdminPurchaseDetail }) {
  const { t, locale } = useI18n();
  const store = storeName(t, purchase);
  const times = [
    ['purchase.field.credited', purchase.creditedAt],
    ['purchase.field.acknowledged', purchase.acknowledgedAt],
    ['purchase.field.consumed', purchase.consumedAt],
    ['purchase.field.nextCheck', purchase.nextCheckAt],
    ['purchase.field.updated', purchase.updatedAt],
  ] as const;
  return (
    <Fold icon={Wrench} title={t('tech.title')}>
      <div className="grid gap-2 px-4 py-4 sm:px-5">
        <CopyLine label={t('product.id', { store })} value={purchase.productId} code />
        {purchase.basePlanId !== null && <CopyLine label={t('product.basePlan')} value={purchase.basePlanId} code />}
        {purchase.orderId !== null && <CopyLine label={t('purchases.col.order')} value={purchase.orderId} code />}
        <CopyLine label={t('purchase.field.id')} value={purchase.id} code />
        <dl className="mt-2 grid gap-1.5 text-[0.8125rem] leading-6">
          {times.map(([label, at]) => at !== null && <Fact key={label} label={t(label)} value={formatDateTime(at, locale)} />)}
          {onlyCountry === null && purchase.region !== null && <Fact label={t('purchase.field.region')} value={regionName(purchase.region, locale)} />}
        </dl>
      </div>
    </Fold>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
