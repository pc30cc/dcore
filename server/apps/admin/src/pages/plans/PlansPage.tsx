import { FREE_PLAN_KEY, planFlagKeys, type AdminPlan } from '@app/shared';
import { ArrowUpDown, ChevronLeft, ChevronRight, Layers, Plus, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, localized } from '@/lib/format';
import { planStatus } from '@/lib/plans';
import { usePlans } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { StatePill } from '../revenue/parts';
import { badgeText, statusText } from './planText';
import { PlanRanksDialog } from './PlanRanksDialog';

/**
 * Every plan: what it is called, where it stands in the upgrade order,
 * whether it is on sale, and whether anyone holds it. New plans are made
 * here; a plan is archived, never deleted.
 */
export function PlansPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const plans = usePlans();
  const [showArchived, setShowArchived] = useState(false);
  const [reorder, setReorder] = useState(false);
  const canWrite = can(me, 'billing.catalog');

  const items = plans.data?.items ?? [];
  const archivedCount = items.filter((plan) => plan.archivedAt !== null).length;
  const shown = items.filter((plan) => showArchived || plan.archivedAt === null);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Layers}
        title={t('plans.title')}
        description={t('plans.intro')}
        actions={
          canWrite && (
            <>
              <Button variant="outline" onClick={() => setReorder(true)} disabled={!plans.data}>
                <ArrowUpDown aria-hidden="true" />
                {t('plans.reorder')}
              </Button>
              <Button asChild gradient>
                <Link to="/revenue/plans/new">
                  <Plus aria-hidden="true" />
                  {t('plans.new')}
                </Link>
              </Button>
            </>
          )
        }
      />

      {plans.isError && <LoadError error={plans.error} onRetry={() => void plans.refetch()} />}

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <p className="flex items-center gap-2.5 text-sm font-medium text-secondary-foreground">
            <IconChip icon={Layers} size="sm" />
            {plans.data ? t('plans.count', { count: formatNumber(items.length - archivedCount, locale), archived: formatNumber(archivedCount, locale) }) : t('common.loading')}
          </p>
          {archivedCount > 0 && (
            <label className="flex items-center gap-2.5 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} aria-label={t('plans.showArchived')} />
              {t('plans.showArchived')}
            </label>
          )}
        </div>
        {plans.isPending ? (
          <TableSkeleton />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('plans.col.plan')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('plans.col.rank')}</TableHead>
                <TableHead>{t('plans.col.status')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('plans.col.features')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('plans.col.holders')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('plans.col.updated')}</TableHead>
                <TableHead className="hidden sm:table-cell">
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((plan) => (
                <PlanRow key={plan.key} plan={plan} />
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {plans.data && reorder && <PlanRanksDialog open={reorder} onOpenChange={setReorder} plans={plans.data.items} />}
    </div>
  );
}

function PlanRow({ plan }: { plan: AdminPlan }) {
  const { t, locale, dir } = useI18n();
  const status = statusText[planStatus(plan)];
  const on = planFlagKeys.filter((key) => plan.features[key]).length;
  const name = localized(plan.names, locale, plan.key);
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const archived = plan.archivedAt !== null;
  return (
    <TableRow className={cn(archived && 'bg-muted/40')}>
      <TableCell className="py-3.5">
        <Link to={`/revenue/plans/${plan.key}`} className="group grid justify-items-start gap-0.5 rounded-sm">
          <span className={cn('flex flex-wrap items-center gap-2 font-semibold group-hover:text-primary group-hover:underline', archived ? 'text-secondary-foreground' : 'text-foreground')}>
            {name}
            {plan.badge && <Badge>{t(badgeText[plan.badge])}</Badge>}
          </span>
          <code className="font-mono text-xs text-muted-foreground" dir="ltr">
            {plan.key}
          </code>
        </Link>
        {/* On a phone the place in the upgrade order sits here (its column is hidden). */}
        <span className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground sm:hidden">
          {t('plans.col.rank')}
          <span className="font-semibold text-secondary-foreground tabular-nums">{plan.key === FREE_PLAN_KEY ? t('plans.baseline') : formatNumber(plan.rank, locale)}</span>
        </span>
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        {plan.key === FREE_PLAN_KEY ? (
          <span className="text-sm text-muted-foreground">{t('plans.baseline')}</span>
        ) : (
          <span className="inline-grid h-7 min-w-7 place-items-center rounded-md bg-muted px-1.5 text-xs font-semibold text-secondary-foreground tabular-nums ring-1 ring-border ring-inset">
            {formatNumber(plan.rank, locale)}
          </span>
        )}
      </TableCell>
      <TableCell>
        <StatePill tone={status.tone}>{t(status.label)}</StatePill>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <span className="grid w-28 gap-1.5">
          <span className="text-sm whitespace-nowrap text-secondary-foreground tabular-nums">{t('plans.featuresOn', { on: formatNumber(on, locale), total: formatNumber(planFlagKeys.length, locale) })}</span>
          {/* The share of features on, at a glance (the words above say it). */}
          <span aria-hidden="true" className="block h-1.5 w-full overflow-hidden rounded-full bg-accent">
            <span className="block h-full rounded-full bg-tint-violet" style={{ width: `${(on / planFlagKeys.length) * 100}%` }} />
          </span>
        </span>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        {plan.hasLiveSubscriptions ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium">
            <Users className="size-4 text-tint-violet" aria-hidden="true" />
            {t('plans.holders.yes')}
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">{t('plans.holders.none')}</span>
        )}
      </TableCell>
      <TableCell className="hidden text-sm whitespace-nowrap text-secondary-foreground lg:table-cell">{formatDateTime(plan.updatedAt, locale)}</TableCell>
      <TableCell className="hidden text-end sm:table-cell">
        <Button asChild variant="ghost" size="sm">
          <Link to={`/revenue/plans/${plan.key}`} aria-label={t('plans.editNamed', { name })}>
            {t('common.edit')}
            <Chevron aria-hidden="true" />
          </Link>
        </Button>
      </TableCell>
    </TableRow>
  );
}
