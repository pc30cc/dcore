import { FREE_PLAN_KEY, type AdminPlan, type Locale } from '@app/shared';
import { ArrowRight, Check, Languages, ShieldCheck, ShoppingBag, Star, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { dropPlanDraft, planChanges, planName, planPatchBody, planProblems, planSuccessorBody, waitsFor, type PlanChange, type PlanDraft, type PlanField } from '@/lib/plans';
import { refreshShop } from '@/lib/products';
import { problemText } from '@/lib/problemText';
import { storePlan } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { fieldTitle, giveText, valueWords, type PlanGive } from './planText';

const isGive = (field: PlanField): field is PlanGive => field.startsWith('flag.') || field.startsWith('quota.');

function iconOf(field: PlanField): LucideIcon {
  if (isGive(field)) return giveText(field).icon;
  return field === 'first' ? Star : field === 'sale' ? ShoppingBag : Languages;
}

const patchPlan = (key: string, body: object) => apiRequest<AdminPlan>(`/v1/admin/plans/${key}`, { method: 'PATCH', body });

/**
 * The look at a plan's changes before they are saved, and for whom: a raise
 * reaches everybody who has the plan at once. What takes something away from
 * people who paid is not saved, by this page or by the API: the dialog says
 * how many they are and until when, and offers the same from now on, as a new
 * plan sold in this one's place while they keep theirs. One no longer sold
 * has nobody to come, so there is nothing to offer in it.
 */
export function PlanReview({ open, onOpenChange, plan, plans, draft }: { open: boolean; onOpenChange: (open: boolean) => void; plan: AdminPlan; plans: readonly AdminPlan[]; draft: PlanDraft }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  /** What the API counted when it refused: somebody may have paid since the page was read, or paid for another plan and have this one too (`paidFor`). */
  const [counted, setCounted] = useState<{ paid: number; lastEndsAt: string | null; paidFor: string | undefined } | null>(null);

  const changes = planChanges(plan, draft);
  const problems = planProblems(plan, draft);
  const less = changes.filter((change) => change.less);
  const holders = counted ?? plan.holders;
  const kept = less.length > 0 && plan.key !== FREE_PLAN_KEY && holders.paid > 0;
  const name = planName(plan, locale);
  const offer = kept && plan.archivedAt === null;
  const waiting = plan.replacedBy === null ? null : (plans.find((other) => other.key === plan.replacedBy && waitsFor(other, plans) !== null) ?? null);

  function close() {
    onOpenChange(false);
    setNotice(null);
    setCounted(null);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.reason === 'paid_holders' && failure.holders !== undefined) {
        setCounted({ paid: failure.holders, lastEndsAt: failure.lastEndsAt ?? null, paidFor: failure.paidFor });
        void refreshShop();
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      const body = planPatchBody(plan, draft);
      if (body !== null) {
        const saved = await patchPlan(plan.key, body);
        dropPlanDraft(plan.key);
        storePlan(saved);
      }
      void refreshShop();
      showToast((t) => t('controls.published', { n: changes.length }));
      close();
    });

  const fromNowOn = () =>
    run(async () => {
      const texts = planPatchBody(plan, draft, 'texts');
      if (texts !== null) storePlan(await patchPlan(plan.key, texts));
      const next = await apiRequest<AdminPlan>(`/v1/admin/plans/${plan.key}/successor`, { method: 'POST', body: planSuccessorBody(plan, draft) });
      dropPlanDraft(plan.key);
      await refreshShop();
      close();
      void navigate(`/revenue/plans/${next.key}`);
    });

  return (
    <Dialog open={open && changes.length > 0} onOpenChange={(next) => (next ? onOpenChange(true) : !busy && close())}>
      <DialogContent className="gap-4">
        <DialogHeader>
          <DialogTitle>{t(kept ? 'plan.keep.title' : 'controls.review.title')}</DialogTitle>
          <DialogDescription>
            {kept ? whoPaid(t, locale, name, holders, plans.find((other) => other.key === counted?.paidFor)) : forWhom(t, locale, plan, changes)}
          </DialogDescription>
        </DialogHeader>

        <ul className="-mx-6 grid max-h-[min(20rem,40dvh)] divide-y overflow-y-auto border-y">
          {changes.map((change) => (
            <Change key={change.field} icon={iconOf(change.field)} change={change} problem={problems[change.field] === undefined ? null : t(problems[change.field]!)} refused={kept && change.less} disabled={busy} onTake={() => dropPlanDraft(plan.key, [change.field])} />
          ))}
        </ul>

        {kept && !offer && <p className="text-[0.8125rem] leading-[1.8] text-secondary-foreground">{t('plan.keep.ended')}</p>}
        {offer && (
          <div className="grid gap-2.5 rounded-xl bg-primary-soft px-4 py-3.5">
            <p className="flex items-center gap-2 text-sm font-bold text-primary">
              <ShieldCheck className="size-4.5" aria-hidden="true" />
              {t('plan.keep.offer')}
            </p>
            <ul className="grid gap-1.5 text-[0.8125rem] leading-[1.8] text-secondary-foreground">
              <Point>{t('plan.keep.they', { name })}</Point>
              <Point>{t(waiting === null ? 'plan.keep.new' : 'plan.keep.waiting', { name })}</Point>
              <Point>{t('plan.keep.then', { name })}</Point>
            </ul>
          </div>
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
          {kept ? (
            <>
              <Button type="button" variant={offer ? 'outline' : 'default'} disabled={busy} onClick={() => dropPlanDraft(plan.key, less.map((change) => change.field))}>
                {t('plan.keep.no')}
              </Button>
              {offer && (
                <Button type="button" gradient disabled={busy || Object.keys(problems).length > 0} onClick={() => void fromNowOn()}>
                  {busy ? t('common.saving') : t('plan.keep.yes')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                {t('controls.review.close')}
              </Button>
              <Button type="button" gradient disabled={busy || Object.keys(problems).length > 0} onClick={() => void save()}>
                {t(busy ? 'controls.review.busy' : 'controls.review.publish')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Point({ children }: { children: string }) {
  return (
    <li className="flex items-start gap-2">
      <Check className="mt-1 size-3.5 shrink-0 text-primary" strokeWidth={2.5} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

/** One change: from what to what, and the way to take it out again. */
function Change({ icon: Icon, change, problem, refused, disabled, onTake }: { icon: LucideIcon; change: PlanChange; problem: string | null; refused: boolean; disabled: boolean; onTake: () => void }) {
  const { t, locale } = useI18n();
  const title = t(fieldTitle(change.field));
  return (
    <li className="flex items-start gap-3 px-6 py-3" data-refused={refused || problem !== null ? '' : undefined}>
      <span aria-hidden="true" className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-secondary-foreground [&_svg]:size-4">
        <Icon strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="text-sm font-semibold">{title}</p>
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.8125rem] leading-[1.7]">
          <span className="text-muted-foreground">{valueWords(t, locale, change.field, change.from)}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-label={t('controls.becomes')} />
          <span className={cn('font-semibold', refused ? 'text-warning' : 'text-primary')}>{valueWords(t, locale, change.field, change.to)}</span>
        </p>
        {problem !== null && <p className="text-[0.8125rem] leading-[1.7] font-medium text-destructive">{problem}</p>}
      </div>
      <Button type="button" variant="ghost" size="icon" disabled={disabled} onClick={onTake} aria-label={t('controls.review.take', { name: title })} title={t('controls.review.takeShort')}>
        <Undo2 className="rtl:-scale-x-100" aria-hidden="true" />
      </Button>
    </li>
  );
}

/** Who paid, and until when: for this plan, or for another one (`paid`) of which this one gives them more now. */
function whoPaid(t: Translate, locale: Locale, name: string, holders: { paid: number; lastEndsAt: string | null }, paid: AdminPlan | undefined): string {
  const count = formatNumber(holders.paid, locale);
  if (holders.lastEndsAt === null) return t('plan.keep.whoOpen', { name, count });
  const date = formatDate(holders.lastEndsAt, locale);
  return paid === undefined ? t('plan.keep.who', { name, count, date }) : t('plan.keep.whoOther', { name, count, date, paid: planName(paid, locale) });
}

/** Whom the changes reach, and when. */
function forWhom(t: Translate, locale: Locale, plan: AdminPlan, changes: readonly PlanChange[]): string {
  const name = planName(plan, locale);
  const { people } = plan.holders;
  const said: string[] = [];
  if (changes.some((change) => isGive(change.field))) {
    if (plan.key === FREE_PLAN_KEY) said.push(t('plan.review.free'));
    else if (people === 0) said.push(t('plan.review.nobody', { name }));
    else said.push(t(changes.some((change) => change.less) ? 'plan.review.gifts' : 'plan.review.people', { name, count: formatNumber(people, locale) }));
  }
  if (changes.some((change) => change.field === 'sale')) said.push(t(changes.some((change) => change.field === 'sale' && change.to === true) ? 'plan.review.onSale' : 'plan.review.offSale'));
  if (changes.some((change) => change.field.startsWith('name.')) && plan.key !== FREE_PLAN_KEY) said.push(t('plan.review.renamed'));
  return said.length > 0 ? said.join(' ') : t('plan.review.texts');
}
