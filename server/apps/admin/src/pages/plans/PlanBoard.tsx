import { FREE_PLAN_KEY, type AdminPlan, type AdminProductItem, type PlanFlag } from '@app/shared';
import { Check, ChevronLeft, ChevronRight, Infinity as InfinityIcon, Minus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import { nameBeforeNumber, planName, planValue, quotaRaised, UNLIMITED } from '@/lib/plans';
import { cn } from '@/lib/utils';
import { Holders, Prices } from './PlanFacts';
import { PlanMark } from './PlanMark';
import { giveGroups, giveText, planLook, valueWords, type PlanGive } from './planText';

interface BoardProps {
  /** Everybody's plan first, the best one last. */
  plans: readonly AdminPlan[];
  products: readonly AdminProductItem[];
  /** The switches the whole app has turned off now, whatever a plan says. */
  off: ReadonlySet<PlanFlag>;
  mayChange: boolean;
}

/** Whether a plan gives more of a thing than the one before it. */
function givesMore(plan: AdminPlan, before: AdminPlan | undefined, give: PlanGive): boolean {
  if (!before) return false;
  const [now, was] = [planValue(plan, give), planValue(before, give)];
  return typeof now === 'number' ? quotaRaised(was as number, now) : now === true && was === false;
}

const offInApp = (give: PlanGive, off: ReadonlySet<PlanFlag>) => give.startsWith('flag.') && off.has(give.slice('flag.'.length) as PlanFlag);

/**
 * The plans side by side, as somebody who buys one compares them: how many
 * have each and what it costs at the head of its column, and under it what
 * it gives, with everything it gives more of than the plan before it marked.
 */
export function PlanBoard({ plans, products, off, mayChange }: BoardProps) {
  const { t, locale } = useI18n();
  const cell = 'border-s px-4 text-start xl:px-5';
  return (
    <section aria-label={t('plans.board')} className="overflow-clip rounded-2xl border bg-card shadow-card">
      <div className={cn(plans.length > 4 && 'overflow-x-auto')}>
        <table className="w-full table-fixed border-separate border-spacing-0">
          <colgroup>
            <col className="w-[210px] xl:w-[280px]" />
            {plans.map((plan) => (
              <col key={plan.key} className={cn(plans.length > 4 && 'w-[190px]')} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <td className="px-5" />
              {plans.map((plan) => (
                <th key={plan.key} scope="col" className={cn(cell, 'pt-6 font-normal')}>
                  <PlanTitle plan={plan} plans={plans} />
                </th>
              ))}
            </tr>
            <tr>
              <th scope="row" className="px-5 pt-5 text-start align-top text-sm leading-9 font-medium text-secondary-foreground">
                {t('plans.who')}
              </th>
              {plans.map((plan) => (
                <td key={plan.key} className={cn(cell, 'pt-5 align-top')}>
                  <Holders plan={plan} />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className="px-5 pt-5 text-start align-top text-sm leading-6 font-medium text-secondary-foreground">
                {t('plans.prices')}
              </th>
              {plans.map((plan) => (
                <td key={plan.key} className={cn(cell, 'pt-5 align-top')}>
                  <Prices plan={plan} products={products} />
                </td>
              ))}
            </tr>
            <tr>
              <td className="px-5 pt-5 pb-5 align-middle">
                <span className="flex items-center gap-2 text-[0.8125rem] leading-[1.7] text-muted-foreground">
                  <span aria-hidden="true" className="size-4 shrink-0 rounded-full bg-primary-soft ring-1 ring-primary-line ring-inset" />
                  {t('plans.more')}
                </span>
              </td>
              {plans.map((plan) => (
                <td key={plan.key} className={cn(cell, 'pt-5 pb-5')}>
                  <OpenPlan plan={plan} mayChange={mayChange} />
                </td>
              ))}
            </tr>
          </thead>
          {giveGroups.map((group) => (
            <tbody key={group.title}>
              <tr>
                <th scope="rowgroup" className="border-t bg-muted/60 px-5 py-2.5 text-start text-[0.8125rem] font-semibold text-secondary-foreground">
                  {t(group.title)}
                </th>
                {plans.map((plan) => (
                  <td key={plan.key} aria-hidden="true" className={cn(cell, 'border-t bg-muted/60 py-2.5 text-xs font-medium text-muted-foreground')}>
                    {planName(plan, locale)}
                  </td>
                ))}
              </tr>
              {group.gives.map((give) => {
                const { title, icon: Icon } = giveText(give);
                return (
                  <tr key={give} className="transition-colors duration-160 ease-standard hover:bg-muted/40">
                    <th scope="row" className="border-t px-5 py-2.5 text-start font-normal">
                      <span className="flex min-h-7 items-center gap-3">
                        <Icon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                        <span className="grid">
                          <span className="text-sm leading-6 font-medium">{t(title)}</span>
                          {offInApp(give, off) && <span className="text-xs leading-5 text-warning">{t('plan.offInApp')}</span>}
                        </span>
                      </span>
                    </th>
                    {plans.map((plan, index) => (
                      <td key={plan.key} className={cn(cell, 'border-t py-2.5')}>
                        <Value plan={plan} give={give} more={givesMore(plan, plans[index - 1], give)} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

/** The same on a phone: one plan at a time, the others one tap away, and under each thing it gives more of what the one before it gives. */
export function PlanCards({ plans, products, off, mayChange, shown, onShow }: BoardProps & { shown: string; onShow: (key: string) => void }) {
  const { t, locale } = useI18n();
  const at = Math.max(0, plans.findIndex((plan) => plan.key === shown));
  const plan = plans[at]!;
  const before = plans[at - 1];
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="sticky top-(--shell-head) z-20 -mx-4 bg-background/92 px-4 py-2 backdrop-blur-md">
        <Segmented
          label={t('plans.title')}
          value={plan.key}
          options={plans.map((item) => item.key)}
          text={(key) => planName(plans.find((item) => item.key === key)!, locale)}
          onChange={onShow}
          className="[&>button]:min-h-11 [&>button]:px-1.5 [&>button]:text-sm"
        />
      </div>
      <section aria-label={planName(plan, locale)} className="grid gap-4 rounded-2xl border bg-card p-4 shadow-card">
        <div className="flex items-start justify-between gap-3">
          <PlanTitle plan={plan} plans={plans} />
          <Holders plan={plan} end />
        </div>
        <Prices plan={plan} products={products} />
        <OpenPlan plan={plan} mayChange={mayChange} />
      </section>
      {giveGroups.map((group) => (
        <section key={group.title} aria-label={t(group.title)} className="overflow-hidden rounded-2xl border bg-card shadow-card">
          <h2 className="px-4 pt-3.5 pb-2 text-[0.9375rem] leading-6 font-bold">{t(group.title)}</h2>
          <dl className="divide-y border-t">
            {group.gives.map((give) => {
              const { title, icon: Icon } = giveText(give);
              const more = givesMore(plan, before, give);
              return (
                <div key={give} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
                  <Icon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <dt className="grid min-w-0 flex-1">
                    <span className="text-sm leading-6 font-medium">{t(title)}</span>
                    {more && before && <span className="text-xs leading-5 text-muted-foreground">{t('plans.before', { plan: nameBeforeNumber(planName(before, locale), locale), value: valueWords(t, locale, give, planValue(before, give)) })}</span>}
                    {offInApp(give, off) && <span className="text-xs leading-5 text-warning">{t('plan.offInApp')}</span>}
                  </dt>
                  <dd>
                    <Value plan={plan} give={give} more={more} />
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      ))}
    </div>
  );
}

/** What a plan gives of one thing: a number, no end, a tick, or nothing; more than the plan before is in the accent. */
function Value({ plan, give, more }: { plan: AdminPlan; give: PlanGive; more: boolean }) {
  const { t, locale } = useI18n();
  const value = planValue(plan, give);
  const words = valueWords(t, locale, give, value);
  if (value === false || value === 0) {
    return (
      <span className="inline-flex h-7 items-center text-muted-foreground/70">
        <Minus className="size-4" aria-hidden="true" />
        <span className="sr-only">{words}</span>
      </span>
    );
  }
  if (value === true) {
    return (
      <span className={cn('inline-grid size-7 place-items-center rounded-full', more ? 'bg-primary-soft text-primary' : 'text-secondary-foreground')}>
        <Check className="size-4" strokeWidth={2.5} aria-hidden="true" />
        <span className="sr-only">{words}</span>
      </span>
    );
  }
  return (
    <span className={cn('inline-flex h-7 items-center gap-1.5 text-[0.9375rem] font-bold whitespace-nowrap', more && 'rounded-full bg-primary-soft px-2.5 text-primary')}>
      {value === UNLIMITED && <InfinityIcon className="size-4" strokeWidth={2.25} aria-hidden="true" />}
      {words}
    </span>
  );
}

/** A plan's mark and name, and what is not as usual about it. */
function PlanTitle({ plan, plans }: { plan: AdminPlan; plans: readonly AdminPlan[] }) {
  const { locale } = useI18n();
  return (
    <span className="flex min-w-0 items-center gap-3">
      <PlanMark look={planLook(plan, plans)} />
      <span className="grid min-w-0 justify-items-start">
        <span className="max-w-full truncate text-lg leading-7 font-bold">{planName(plan, locale)}</span>
        <PlanState plan={plan} />
      </span>
    </span>
  );
}

function PlanState({ plan }: { plan: AdminPlan }): ReactNode {
  const { t } = useI18n();
  if (plan.key === FREE_PLAN_KEY) return null;
  if (!plan.active) return <Badge variant="warning">{t('plans.state.off')}</Badge>;
  return plan.badge === 'popular' ? <span className="text-xs leading-5 text-muted-foreground">{t('plans.state.first')}</span> : null;
}

function OpenPlan({ plan, mayChange }: { plan: AdminPlan; mayChange: boolean }) {
  const { t, locale, dir } = useI18n();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Button asChild variant="outline" className="w-full max-sm:h-11">
      <Link to={`/revenue/plans/${plan.key}`}>
        {t(mayChange ? 'plans.change' : 'plans.look', { name: planName(plan, locale) })}
        <Chevron className="text-muted-foreground" aria-hidden="true" />
      </Link>
    </Button>
  );
}
