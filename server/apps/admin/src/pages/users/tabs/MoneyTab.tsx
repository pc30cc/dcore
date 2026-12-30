import type { AdminLedgerEntry, AdminUserDetail, AdminUserPurchases, AdminUserWallet, WalletItem } from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Gem, Gift, PencilLine, Receipt, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { formatDate, formatNumber, joinFacts } from '@/lib/format';
import { giftText } from '@/lib/gifts';
import { mayCorrect, useGrants, walletItems } from '@/lib/grants';
import { paidText, planName } from '@/lib/people';
import { queryKeys, usePlans, useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { GrantRows } from '@/pages/revenue/GrantRows';
import { GrantsLoading, More } from '@/pages/revenue/GrantsLoading';
import { PurchaseStateDot, StatePill, WalletItemChip, type StateTone } from '@/pages/revenue/parts';
import { WalletAdjustDialog } from '@/pages/revenue/WalletAdjustDialog';
import { Fold, Folds } from '../Fold';
import { SectionCard } from '../SectionCard';

/** A subscription's state as its pill: renewing green, running out or in its grace period amber, given by the team blue. */
const RUNS: Readonly<Record<AdminUserPurchases['subscriptions'][number]['status'], StateTone>> = {
  renewing: 'green',
  until_expiry: 'amber',
  grace: 'amber',
  granted: 'blue',
};
/** The most purchases the server lists. */
const NEWEST = 50;

const sourceKey = (store: string | null): MessageKey => (store === null ? 'store.admin' : (`store.${store}` as MessageKey));

/**
 * What somebody has and what they paid: their plan and all they have paid
 * so far, what is left in their wallet, then every purchase, the days they
 * were given, and, folded, all that went in and out of the wallet.
 */
export function MoneyTab({ user }: { user: AdminUserDetail }) {
  const { me } = useSession();
  const purchases = useUserTab<AdminUserPurchases>(user.id, 'purchases', `/v1/admin/users/${user.id}/purchases`);
  const wallet = useInfiniteQuery({
    queryKey: queryKeys.userTab(user.id, 'wallet'),
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminUserWallet) => last.ledger.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<AdminUserWallet>(`/v1/admin/users/${user.id}/wallet?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
  const ledger = wallet.data?.pages.flatMap((page) => page.ledger.items) ?? [];
  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="grid items-stretch gap-5 lg:grid-cols-2">
        <PlanCard user={user} read={purchases} />
        <WalletCard user={user} balances={wallet.data?.pages[0]?.balances} error={wallet.isError ? wallet.error : null} onRetry={() => void wallet.refetch()} />
      </div>
      {purchases.data && <Purchases read={purchases.data} />}
      {can(me, 'billing.read') && <GivenDays user={user} />}
      {ledger.length > 0 && <Ledger rows={ledger} more={wallet.hasNextPage} busy={wallet.isFetchingNextPage} onMore={() => void wallet.fetchNextPage()} />}
    </div>
  );
}

/** The plans somebody has now, and all they have paid. */
function PlanCard({ user, read }: { user: AdminUserDetail; read: { data: AdminUserPurchases | undefined; isError: boolean; error: unknown; refetch: () => unknown } }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const plans = usePlans(can(me, 'billing.read')).data?.items ?? [];
  const { data } = read;
  // A plan's names come with the person's own plan and with what they bought; a reader of the plans has them all.
  const nameOf = (key: string) => {
    const bought = data?.items.map((it) => it.gives).find((gives) => gives && 'plan' in gives && gives.plan === key);
    const names = (user.plan?.key === key ? user.plan.names : undefined) ?? (bought && 'plan' in bought ? bought.names : undefined) ?? plans.find((plan) => plan.key === key)?.names;
    return planName({ key, names }, locale);
  };
  const spent = data?.spent?.filter((money) => money.micros !== '0') ?? [];
  return (
    <SectionCard icon={Gem} title={t('purchases.subscriptions')} flush>
      {read.isError ? (
        <div className="p-4">
          <LoadError error={read.error} onRetry={() => void read.refetch()} />
        </div>
      ) : !data ? (
        <div className="flex min-h-17 items-center justify-between gap-4 px-4 sm:px-5" aria-busy="true">
          <span className="grid gap-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-3 w-32" />
          </span>
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
      ) : data.subscriptions.length === 0 ? (
        <p className="px-4 py-5 text-sm text-muted-foreground sm:px-5">{t('purchases.noSubscription')}</p>
      ) : (
        <ul className="divide-y">
          {data.subscriptions.map((s) => (
            <li key={`${s.store ?? 'admin'}-${s.plan}`} className="flex min-h-17 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
              <span className="grid min-w-0">
                <bdi className="text-[0.9375rem] leading-6 font-semibold">{nameOf(s.plan)}</bdi>
                <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
                  {joinFacts([t(s.status === 'renewing' ? 'user.plan.renews' : 'user.plan.until', { date: formatDate(s.expiresAt, locale) }), ...(s.store ? [t(sourceKey(s.store))] : [])], locale)}
                </span>
              </span>
              <StatePill tone={RUNS[s.status]}>{t(`subscriptionStatus.${s.status}` as MessageKey)}</StatePill>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <p className="mt-auto flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t px-4 py-3.5 sm:px-5">
          <span className="text-[0.8125rem] text-muted-foreground">{t('user.money.spent')}</span>
          {spent.length === 0 ? (
            <span className="text-sm text-muted-foreground">{t('user.money.nothing')}</span>
          ) : (
            <span className="grid justify-items-end text-card-title font-bold tabular-nums">
              {spent.map((money) => (
                <span key={money.currency}>{money.estimated ? t('user.money.about', { amount: paidText(money, t, locale) }) : paidText(money, t, locale)}</span>
              ))}
            </span>
          )}
        </p>
      )}
    </SectionCard>
  );
}

/** What is left in somebody's wallet, item by item; put right by a role that may (a gift is given from the head of the page). */
function WalletCard({ user, balances, error, onRetry }: { user: AdminUserDetail; balances: AdminUserWallet['balances'] | undefined; error: unknown; onRetry: () => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [adjusting, setAdjusting] = useState(false);
  const of = (item: WalletItem) => (balances ?? []).filter((it) => it.item === item && it.balance !== 0);
  return (
    <SectionCard
      icon={Wallet}
      title={t('wallet.balances')}
      flush
      actions={
        mayCorrect(me) &&
        user.status !== 'purged' && (
          <Button variant="ghost" size="sm" className="-me-2" onClick={() => setAdjusting(true)}>
            <PencilLine aria-hidden="true" />
            {t('walletAdjust.new')}
          </Button>
        )
      }
    >
      {error !== null ? (
        <div className="p-4">
          <LoadError error={error} onRetry={onRetry} />
        </div>
      ) : (
        <ul className="grid flex-1 grid-cols-2 gap-px bg-border" aria-busy={balances === undefined}>
          {walletItems.map((item) => {
            const parts = of(item);
            const total = parts.reduce((sum, it) => sum + it.balance, 0);
            return (
              <li key={item} className="flex min-h-19 items-center gap-3 bg-card px-4 py-3 sm:px-5">
                <WalletItemChip item={item} className="max-[400px]:hidden" />
                <span className="grid min-w-0">
                  <span className="text-xs leading-5 text-muted-foreground">{t(`walletItem.${item}` as MessageKey)}</span>
                  {balances === undefined ? <Skeleton className="my-1 h-5 w-8" /> : <span className={cn('text-lg leading-7 font-bold tabular-nums', total === 0 && 'font-medium text-muted-foreground')}>{formatNumber(total, locale)}</span>}
                  {/* Bought and given stand apart in the wallet: where some of it was bought, it says how many of which. */}
                  {parts.some((it) => it.store !== null) && (
                    <span className="text-xs leading-5 text-muted-foreground">
                      {joinFacts(
                        parts.map((it) => t('user.money.from', { count: it.balance, where: t(sourceKey(it.store)) })),
                        locale,
                      )}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {adjusting && <WalletAdjustDialog person={user} onClose={() => setAdjusting(false)} />}
    </SectionCard>
  );
}

/** What somebody bought, the newest first, in the words of what it gives; a reader of the money opens one. */
function Purchases({ read }: { read: AdminUserPurchases }) {
  const { t } = useI18n();
  return (
    <SectionCard icon={Receipt} title={t('purchases.items')} flush {...(read.items.length === NEWEST ? { hint: t('user.money.newest', { count: NEWEST }) } : {})}>
      {read.items.length === 0 ? (
        <EmptyState compact icon={Receipt} title={t('user.purchases.empty')} />
      ) : (
        <ul className="divide-y">
          {read.items.map((purchase) => (
            <li key={purchase.id} className="grid">
              <PurchaseRow purchase={purchase} />
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function PurchaseRow({ purchase: p }: { purchase: AdminUserPurchases['items'][number] }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const row = 'flex min-h-17 items-center gap-3.5 px-4 py-3 sm:px-5';
  const { gives } = p;
  const body = (
    <>
      {gives && 'item' in gives ? <WalletItemChip item={gives.item} /> : <IconChip icon={Gem} tone="violet" />}
      <span className="grid min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.9375rem] leading-6 font-semibold">
          <Bought purchase={p} />
          {p.isTest && <Badge variant="secondary">{t('purchases.test')}</Badge>}
        </span>
        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{joinFacts([formatDate(p.purchasedAt, locale), t(sourceKey(p.store))], locale)}</span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        {p.paid && <span className="text-sm font-semibold whitespace-nowrap tabular-nums">{paidText(p.paid, t, locale)}</span>}
        <PurchaseStateDot state={p.state} />
      </span>
    </>
  );
  if (!can(me, 'billing.read')) return <div className={row}>{body}</div>;
  return (
    <Link to={`/revenue/purchases/${p.id}`} className={cn(row, 'transition-colors duration-160 ease-standard hover:bg-accent')}>
      {body}
    </Link>
  );
}

/** What a purchase is, as its buyer would say it («پلاس، یک‌ماهه»، «۱۰ سوپرلایک»); the store's own name for it when nothing else is known. */
function Bought({ purchase: { gives, productId, quantity } }: { purchase: AdminUserPurchases['items'][number] }) {
  const { t, locale } = useI18n();
  if (!gives) return <span dir="ltr">{productId}</span>;
  if ('item' in gives) return <>{giftText(t, { what: gives.item, amount: gives.each * quantity }, [], locale)}</>;
  return <bdi>{joinFacts([planName({ key: gives.plan, names: gives.names }, locale), ...(gives.period ? [t(`period.${gives.period}` as MessageKey)] : [])], locale)}</bdi>;
}

/** The days of a plan the team gave them; not there when they were given none. */
function GivenDays({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const grants = useGrants('all', user.id);
  const rows = grants.data?.pages.flatMap((page) => page.items) ?? [];
  if (grants.isSuccess && rows.length === 0) return null;
  return (
    <SectionCard icon={Gift} title={t('user.purchases.grants')} flush>
      {grants.isPending ? (
        <GrantsLoading rows={1} />
      ) : grants.isError ? (
        <div className="p-4">
          <LoadError error={grants.error} onRetry={() => void grants.refetch()} />
        </div>
      ) : (
        <GrantRows rows={rows} showPerson={false} canEnd={mayCorrect(me)} />
      )}
      <More show={grants.hasNextPage} busy={grants.isFetchingNextPage} onMore={() => void grants.fetchNextPage()} />
    </SectionCard>
  );
}

/** All that went into a wallet and out of it, the newest first. */
function Ledger({ rows, more, busy, onMore }: { rows: readonly AdminLedgerEntry[]; more: boolean; busy: boolean; onMore: () => void }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Folds>
      <Fold icon={ArrowLeftRight} title={t('wallet.ledger')} hint={t('wallet.ledger.hint')} open={open} onToggle={() => setOpen(!open)}>
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row.id} className="flex min-h-16 items-center gap-3.5 px-4 py-3 sm:px-5">
              <WalletItemChip item={row.item} />
              <span className="grid min-w-0 flex-1">
                <span className="text-sm leading-6 font-medium">{joinFacts([t(`walletItem.${row.item}` as MessageKey), t(`ledgerReason.${row.reason}` as MessageKey)], locale)}</span>
                <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{joinFacts([formatDate(row.at, locale), ...(row.admin ? [row.admin.displayName] : [])], locale)}</span>
                {row.note && (
                  <span dir="auto" className="text-[0.8125rem] leading-[1.6] break-words text-secondary-foreground">
                    {row.note}
                  </span>
                )}
              </span>
              <span className="grid shrink-0 justify-items-end">
                <span dir="ltr" className={cn('text-[0.9375rem] leading-6 font-semibold tabular-nums', row.delta > 0 && 'text-success')}>
                  {row.delta > 0 ? `+${formatNumber(row.delta, locale)}` : formatNumber(row.delta, locale)}
                </span>
                <span className="text-xs leading-5 text-muted-foreground">{t('gift.row.after', { n: formatNumber(row.balanceAfter, locale) })}</span>
              </span>
            </li>
          ))}
        </ul>
        <More show={more} busy={busy} onMore={onMore} />
      </Fold>
    </Folds>
  );
}
