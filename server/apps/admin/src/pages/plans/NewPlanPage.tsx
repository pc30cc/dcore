import { PLAN_NAME_MAX, type AdminPlan } from '@app/shared';
import { TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { asApiError } from '@/lib/http';
import { newPlanKey, planCreateBody, planName, plansSideBySide } from '@/lib/plans';
import { refreshShop } from '@/lib/products';
import { problemText } from '@/lib/problemText';
import { storePlan, usePlans } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { PlanMark } from './PlanMark';
import { BackToPlans } from './PlanPage';
import { planLook } from './planText';

/**
 * `/revenue/plans/new`: a name, and the plan it starts as. Everything else
 * is its page's, where each thing says what it means; nobody sees it before
 * it has a price that is on.
 */
export function NewPlanPage() {
  const { t } = useI18n();
  const plans = usePlans();
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader crumb={t('plans.new')} eyebrow={<BackToPlans />} title={t('plans.new')} description={t('plan.new.intro')} />
      {plans.data ? (
        <NewPlan plans={plans.data.items} />
      ) : plans.isError ? (
        <LoadError error={plans.error} onRetry={() => void plans.refetch()} />
      ) : (
        <div aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          <Skeleton className="h-96 max-w-2xl rounded-2xl" />
        </div>
      )}
    </div>
  );
}

function NewPlan({ plans }: { plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const id = useId();
  const beside = plansSideBySide(plans);
  const [name, setName] = useState('');
  const [from, setFrom] = useState(beside.at(-1)?.key ?? '');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [notice, setNotice] = useWording();
  const said = name.trim();

  async function create(event: FormEvent) {
    event.preventDefault();
    const base = beside.find((plan) => plan.key === from);
    setWrong(said === '');
    if (said === '' || !base) return;
    setBusy(true);
    setNotice(null);
    try {
      const made = await apiRequest<AdminPlan>('/v1/admin/plans', { method: 'POST', body: planCreateBody(locale === 'fa' ? { fa: said } : { en: said, [locale]: said }, newPlanKey(said, plans), base) });
      storePlan(made);
      await refreshShop();
      void navigate(`/revenue/plans/${made.key}`, { replace: true });
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void create(event)} noValidate className="grid max-w-2xl gap-6 rounded-2xl border bg-card p-4 shadow-card sm:p-6">
      <Field id={`${id}-name`} label={t('plan.new.name')} hint={t('plan.new.name.hint')} error={wrong && said === '' ? t('plan.error.nameRequired') : undefined}>
        {(control) => <Input {...control} value={name} maxLength={PLAN_NAME_MAX} onChange={(event) => setName(event.target.value)} className="h-12 text-lg font-semibold max-sm:h-12 md:text-lg" />}
      </Field>
      <div className="grid gap-2">
        <Label id={`${id}-from`}>{t('plan.new.from')}</Label>
        <div role="radiogroup" aria-labelledby={`${id}-from`} className="grid gap-2 sm:grid-cols-3">
          {beside.map((plan) => (
            <label key={plan.key} className={cn('flex min-h-15 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 transition-colors duration-160 ease-standard hover:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring', from === plan.key && 'border-primary bg-primary-soft hover:bg-primary-soft')}>
              <input type="radio" name={`${id}-from`} value={plan.key} checked={from === plan.key} onChange={() => setFrom(plan.key)} className="sr-only" />
              <PlanMark look={planLook(plan, beside)} className="size-9 [&_svg]:size-4" />
              <span className="min-w-0 truncate text-[0.9375rem] font-semibold">{planName(plan, locale)}</span>
            </label>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('plan.new.from.hint')}</p>
      </div>
      {notice && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <Worded text={notice} />
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button asChild variant="outline" className="max-sm:h-11">
          <Link to="/revenue/plans">{t('common.cancel')}</Link>
        </Button>
        <Button type="submit" gradient disabled={busy} className="max-sm:h-11">
          {busy ? t('common.saving') : t('plan.new.create')}
        </Button>
      </div>
    </form>
  );
}
