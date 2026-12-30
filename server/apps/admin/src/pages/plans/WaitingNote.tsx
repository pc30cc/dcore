import type { AdminPlan } from '@app/shared';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { planName } from '@/lib/plans';
import { PlanMark } from './PlanMark';
import { planLook } from './planText';

/** A plan that waits to be sold in another's place: said beside that one, with the way to what is left to do. */
export function WaitingNote({ plan, old, beside, mayChange }: { plan: AdminPlan; old: AdminPlan; beside: readonly AdminPlan[]; mayChange: boolean }) {
  const { t, locale } = useI18n();
  const name = planName(plan, locale);
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-2xl border border-primary-line bg-primary-soft px-4 py-3.5 sm:px-5">
      <PlanMark look={planLook(old, beside)} className="size-10" />
      <p className="grid min-w-0 flex-1 basis-60 gap-0.5">
        <span className="text-[0.9375rem] leading-6 font-semibold">{t('plans.waiting', { name })}</span>
        <span className="text-[0.8125rem] leading-[1.7] text-secondary-foreground">{t('plans.waiting.about', { name: planName(old, locale) })}</span>
      </p>
      <Button asChild variant="outline" className="max-sm:h-11 max-sm:w-full">
        <Link to={`/revenue/plans/${plan.key}`}>{t(mayChange ? 'plans.waiting.go' : 'plans.look', { name })}</Link>
      </Button>
    </div>
  );
}
