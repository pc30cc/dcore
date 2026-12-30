import type { AdminPlan } from '@app/shared';
import { ArrowDown, ArrowUp, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { moveInOrder, planName, plansSideBySide, rankOrder } from '@/lib/plans';
import { refreshShop } from '@/lib/products';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, type PlanList } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { PlanMark } from './PlanMark';
import { planLook } from './planText';

/**
 * Which plan is better than which, the best on top; the app shows them in
 * the same order, the smallest first. The ones no longer sold, and one that
 * waits for its turn, keep their place beside the plan above them.
 */
export function PlanOrderDialog({ open, onOpenChange, plans }: { open: boolean; onOpenChange: (open: boolean) => void; plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const beside = plansSideBySide(plans);
  const shown = new Set(beside.map((plan) => plan.key));
  const initial = rankOrder(plans).map((plan) => plan.key);
  const [order, setOrder] = useState(() => initial.filter((key) => shown.has(key)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();
  const byKey = new Map(plans.map((plan) => [plan.key, plan]));
  const changed = order.join() !== initial.filter((key) => shown.has(key)).join();

  /** The whole order the API asks for: each plan that is not shown here stays right under the one it was under. */
  function whole(): string[] {
    const out = initial.filter((key) => !shown.has(key) && !initial.slice(initial.indexOf(key)).some((next) => shown.has(next)));
    const below = new Map<string, string[]>();
    let waiting: string[] = [];
    for (const key of initial) {
      if (!shown.has(key)) waiting.push(key);
      else {
        below.set(key, waiting);
        waiting = [];
      }
    }
    return [...order.flatMap((key) => [...(below.get(key) ?? []), key]), ...out];
  }

  async function save() {
    setBusy(true);
    setProblem(null);
    try {
      const list = await apiRequest<PlanList>('/v1/admin/plan-ranks', { method: 'PUT', body: { order: whole() } });
      queryClient.setQueryData(queryKeys.plans, list);
      void refreshShop();
      showToast((t) => t('plans.order.saved'));
      onOpenChange(false);
    } catch (error) {
      const failure = asApiError(error);
      setProblem((t, lang) =>
        failure.reason === 'paid_holders' && failure.holders !== undefined ? t('plans.order.kept', { count: formatNumber(failure.holders, lang) }) : problemText(failure, t, lang),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="gap-4">
        <DialogHeader>
          <DialogTitle>{t('plans.order')}</DialogTitle>
          <DialogDescription>{t('plans.order.about')}</DialogDescription>
        </DialogHeader>
        <ol className="grid gap-2" aria-label={t('plans.order')}>
          {[...order].reverse().map((key, position) => {
            const index = order.length - 1 - position;
            const plan = byKey.get(key)!;
            const name = planName(plan, locale);
            return (
              <li key={key} className="flex min-h-15 items-center gap-3 rounded-xl border bg-card px-3 py-2 shadow-xs">
                <PlanMark look={planLook(plan, beside)} className="size-9 [&_svg]:size-4" />
                <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">{name}</span>
                <Button variant="ghost" size="icon" disabled={position === 0 || busy} onClick={() => setOrder(moveInOrder(order, index, 1))} aria-label={t('plans.order.up', { name })}>
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="icon" disabled={position === order.length - 1 || busy} onClick={() => setOrder(moveInOrder(order, index, -1))} aria-label={t('plans.order.down', { name })}>
                  <ArrowDown aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ol>
        {problem && (
          <Alert variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              <Worded text={problem} />
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button gradient onClick={() => void save()} disabled={busy || !changed}>
            {busy ? t('common.saving') : t('plans.order.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
