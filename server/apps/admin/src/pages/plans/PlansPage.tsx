import type { AdminPlan } from '@app/shared';
import { ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Hourglass, Layers, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber } from '@/lib/format';
import { mayChangeCatalogue, planName, plansBefore, plansSideBySide, waitsFor } from '@/lib/plans';
import { useShop } from '@/lib/products';
import { usePlans } from '@/lib/queries';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { ShopNotice } from '../products/ShopNotice';
import { PlanBoard, PlanCards } from './PlanBoard';
import { PlanOrderDialog } from './PlanOrderDialog';
import { WaitingNote } from './WaitingNote';

/**
 * The plans as the app shows them, side by side: what each gives, what it
 * costs and how many have it. A new one that waits to take another's place
 * is said above them; the ones no longer sold are under them.
 */
export function PlansPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const wide = useWide('xl');
  const plans = usePlans();
  const shop = useShop();
  const [params, setParams] = useSearchParams();
  const [ordering, setOrdering] = useState(false);
  const mayChange = mayChangeCatalogue(me);

  const items = plans.data?.items ?? [];
  const beside = plansSideBySide(items);
  const failed = plans.isError ? plans : shop.isError ? shop : null;
  const ready = plans.data !== undefined && shop.data !== undefined;
  const board = {
    plans: beside,
    products: shop.data?.items ?? [],
    off: new Set(plans.data?.catalog.flags.filter((flag) => flag.off).map((flag) => flag.key)),
    mayChange,
  };

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Layers}
        title={t('plans.title')}
        description={t('plans.intro')}
        actions={
          mayChange && (
            <>
              <Button variant="outline" onClick={() => setOrdering(true)} disabled={!ready || beside.length < 3}>
                <ArrowUpDown aria-hidden="true" />
                {t('plans.order')}
              </Button>
              <Button asChild variant="outline">
                <Link to="/revenue/plans/new">
                  <Plus aria-hidden="true" />
                  {t('plans.new')}
                </Link>
              </Button>
            </>
          )
        }
      />

      {failed && !ready ? (
        <LoadError error={failed.error} onRetry={() => void failed.refetch()} />
      ) : !ready ? (
        <BoardSkeleton />
      ) : (
        <>
          <ShopNotice list={shop.data} prices />
          {items.map((plan) => {
            const old = waitsFor(plan, items);
            return old && <WaitingNote key={plan.key} plan={plan} old={old} beside={beside} mayChange={mayChange} />;
          })}
          {wide ? (
            <PlanBoard {...board} />
          ) : (
            <PlanCards {...board} shown={params.get('plan') ?? beside[1]?.key ?? ''} onShow={(key) => setParams({ plan: key }, { replace: true, preventScrollReset: true })} />
          )}
          <Before plans={plansBefore(items)} />
        </>
      )}

      {ordering && plans.data && <PlanOrderDialog open onOpenChange={setOrdering} plans={plans.data.items} />}
    </div>
  );
}

/** The plans no longer sold: who still has one, until when; those nobody has stay folded. */
function Before({ plans }: { plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  if (plans.length === 0) return null;
  const held = plans.filter((plan) => plan.holders.people > 0);
  const empty = plans.filter((plan) => plan.holders.people === 0);
  return (
    <section aria-label={t('plans.before.title')} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div className="flex min-h-18 items-center gap-3.5 px-4 py-3 sm:px-5">
        <IconChip icon={Hourglass} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base leading-7 font-bold">{t('plans.before.title')}</h2>
          <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plans.before.about')}</p>
        </div>
      </div>
      <ul className="divide-y border-t">
        {[...held, ...(open || held.length === 0 ? empty : [])].map((plan) => (
          <li key={plan.key}>
            <PlanLine plan={plan} />
          </li>
        ))}
      </ul>
      {empty.length > 0 && held.length > 0 && !open && (
        <button type="button" onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center justify-center gap-1.5 border-t text-sm font-medium text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent">
          {t('plans.before.more', { count: formatNumber(empty.length, locale) })}
          <ChevronDown className="size-4" aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function PlanLine({ plan }: { plan: AdminPlan }) {
  const { t, locale, dir } = useI18n();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const { people, lastEndsAt } = plan.holders;
  const facts = people === 0 ? t('plans.before.nobody') : lastEndsAt === null ? t('plans.before.held', { count: formatNumber(people, locale) }) : t('plans.before.heldUntil', { count: formatNumber(people, locale), date: formatDate(lastEndsAt, locale) });
  return (
    <Link to={`/revenue/plans/${plan.key}`} className="flex min-h-17 items-center gap-3.5 px-4 py-3 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5">
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-[0.9375rem] leading-6 font-semibold">{planName(plan, locale)}</span>
        <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{facts}</span>
      </span>
      <Chevron className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

/** As tall as what comes, so nothing jumps. */
function BoardSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-6" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton className="h-[74px] rounded-2xl" />
      <Skeleton className="h-[1180px] rounded-2xl" />
    </div>
  );
}
