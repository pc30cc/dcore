import { FREE_PLAN_KEY, PLAN_DESCRIPTION_MAX, PLAN_NAME_MAX, type AdminPlan, type AdminProductList } from '@app/shared';
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Hourglass, Languages, Lock, ShoppingBag, Star, Store, Wrench } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { SaveCapsule } from '@/components/control/SaveCapsule';
import { Field } from '@/components/form/Field';
import { RowSwitch } from '@/components/form/RowSwitch';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { formatDate, formatDateTime, formatNumber, languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import {
  changePlan,
  dropPlanDraft,
  mayChangeCatalogue,
  planChanges,
  planLocales,
  planName,
  planProblems,
  plansSideBySide,
  planValue,
  usePlanDraft,
  waitsFor,
  type PlanDraft,
  type PlanField,
} from '@/lib/plans';
import { mainStore, periodName, productsOfPlan, refreshShop, useShop } from '@/lib/products';
import { problemText } from '@/lib/problemText';
import { storePlan, usePlans, type PlanList } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { SwitchDialog } from '../products/SwitchDialog';
import { CopyLine, Fold } from '../revenue/parts';
import { Holders, Prices } from './PlanFacts';
import { PlanMark } from './PlanMark';
import { PlanReview } from './PlanReview';
import { FromTo, GiveRow, Locked, PlanRow } from './PlanRow';
import { fieldTitle, giveGroups, planLook, valueWords } from './planText';
import { WaitingNote } from './WaitingNote';

/**
 * `/revenue/plans/:key`: one plan, everything it gives with what each thing
 * means, who has it and what it costs beside it. A change waits in the
 * capsule until it was looked at; one that waits to take another plan's
 * place says what is left to do, one no longer sold who still has it.
 */
export function PlanPage() {
  const { t } = useI18n();
  const { key } = useParams();
  const plans = usePlans();
  const shop = useShop();
  const failed = plans.isError ? plans : shop.isError ? shop : null;
  const plan = plans.data?.items.find((item) => item.key === key);
  if (plan && plans.data && shop.data) return <Plan key={plan.key} plan={plan} list={plans.data} shop={shop.data} />;
  const missing = plans.data !== undefined && !plan;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader eyebrow={<BackToPlans />} title={missing ? t('plan.notFound') : failed ? t('plans.title') : <Skeleton className="h-9 w-40" aria-hidden="true" />} />
      {missing ? null : failed ? <LoadError error={failed.error} onRetry={() => void failed.refetch()} /> : <PlanSkeleton />}
    </div>
  );
}

/** The way back to all plans, over a plan's name. */
export function BackToPlans() {
  const { t } = useI18n();
  return (
    <Link to="/revenue/plans" className="hover:text-foreground hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
      {t('plans.title')}
    </Link>
  );
}

function Plan({ plan, list, shop }: { plan: AdminPlan; list: PlanList; shop: AdminProductList }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const wide = useWide();
  const draft = usePlanDraft(plan.key);
  const [reviewing, setReviewing] = useState(false);

  const mayChange = mayChangeCatalogue(me);
  const plans = list.items;
  const beside = plansSideBySide(plans);
  const old = waitsFor(plan, plans);
  const next = plan.replacedBy === null ? null : (plans.find((item) => item.key === plan.replacedBy && item.archivedAt === null) ?? null);
  const free = plan.key === FREE_PLAN_KEY;
  const archived = plan.archivedAt !== null;
  const name = planName(plan, locale);
  const off = new Set(list.catalog.flags.filter((flag) => flag.off).map((flag) => flag.key));
  const changes = planChanges(plan, draft);
  const others = beside.filter((item) => item.key !== plan.key);
  const problems = planProblems(plan, draft);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 pb-28">
      <PageHeader
        crumb={name}
        eyebrow={<BackToPlans />}
        title={
          <span className="flex min-w-0 items-center gap-3">
            <PlanMark look={planLook(plan, plans)} className="shadow-none" />
            <span className="truncate">{name}</span>
          </span>
        }
        description={t(free ? 'plan.intro.free' : archived ? 'plan.intro.archived' : old !== null ? 'plan.intro.waiting' : 'plan.intro', { name })}
        {...(mayChange
          ? {}
          : {
              meta: (
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="size-3.5" aria-hidden="true" />
                  {t('plan.readOnly')}
                </span>
              ),
            })}
      />

      {old !== null && <ToSell plan={plan} old={old} shop={shop} plans={plans} mayChange={mayChange} />}
      {archived && <Kept plan={plan} next={next} />}
      {!archived && next !== null && <WaitingNote plan={next} old={plan} beside={beside} mayChange={mayChange} />}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid content-start gap-6">
          {giveGroups.map((group, index) => {
            const numbers = group.gives.every((give) => give.startsWith('quota.'));
            const has = group.gives.filter((give) => (draft.get(give) ?? planValue(plan, give)) === true).length;
            return (
              <Fold
                key={group.title}
                icon={group.icon}
                tone="violet"
                title={t(group.title)}
                about={numbers ? t('plan.group.amounts.about') : t('plan.group.has', { n: has, total: group.gives.length })}
                start={index === 0}
                open={wide || group.gives.some((give) => draft.has(give))}
              >
                <div className="divide-y">
                  {group.gives.map((give) => (
                    <GiveRow key={give} plan={plan} give={give} draft={draft} others={others} off={off} locked={!mayChange} />
                  ))}
                </div>
              </Fold>
            );
          })}

          {!free && !archived && old === null && (
            <section aria-label={t('plan.group.paywall')} className="overflow-hidden rounded-2xl border bg-card shadow-card">
              <div className="flex min-h-18 items-center gap-3.5 px-4 py-3 sm:px-5">
                <IconChip icon={ShoppingBag} tone="violet" size="lg" />
                <h2 className="text-base leading-7 font-bold">{t('plan.group.paywall')}</h2>
              </div>
              <div className="divide-y border-t">
                <SwitchRow plan={plan} field="first" draft={draft} help={t('plan.first.help')} icon={Star} locked={!mayChange} />
                <SwitchRow plan={plan} field="sale" draft={draft} help={t('plan.sale.help')} icon={ShoppingBag} locked={!mayChange} />
              </div>
            </section>
          )}

          <Names plan={plan} draft={draft} problems={problems} locked={!mayChange} />

          {mayChange && !free && old === null && <PutAway plan={plan} name={name} next={next} />}

          <Fold icon={Wrench} title={t('tech.title')}>
            <div className="grid gap-3 p-4 sm:p-5">
              <CopyLine label={t('plan.key')} value={plan.key} code />
              <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">
                {t('plan.key.about')} {t('tech.changed', { date: formatDateTime(plan.updatedAt, locale) })}
              </p>
            </div>
          </Fold>
        </div>

        <aside className="grid content-start gap-4 max-lg:order-first">
          <Who plan={plan} shop={shop} mayChange={mayChange} />
        </aside>
      </div>

      {mayChange && <SaveCapsule count={changes.length} onDrop={() => dropPlanDraft(plan.key)} onReview={() => setReviewing(true)} note={Object.keys(problems).length > 0 ? t('controls.capsule.wrong') : null} />}
      {mayChange && <PlanReview open={reviewing} onOpenChange={setReviewing} plan={plan} plans={plans} draft={draft} />}
    </div>
  );
}

function SwitchRow({ plan, field, draft, help, icon, locked }: { plan: AdminPlan; field: 'first' | 'sale'; draft: PlanDraft; help: string; icon: typeof Star; locked: boolean }) {
  const { t, locale } = useI18n();
  const id = useId();
  const from = planValue(plan, field);
  const value = draft.get(field) ?? from;
  return (
    <PlanRow icon={icon} title={t(fieldTitle(field))} titleId={`${id}-title`} handId={locked ? undefined : `${id}-hand`} help={help} change={value !== from && <FromTo change={{ field, from, to: value }} />}>
      {locked ? <Locked>{valueWords(t, locale, field, value)}</Locked> : <RowSwitch id={`${id}-hand`} checked={value === true} onCheckedChange={(on) => changePlan(plan, field, on)} />}
    </PlanRow>
  );
}

/** Its names, and the sentence the app shows for a plan that gives nothing yet; the store writes its own name for it. */
function Names({ plan, draft, problems, locked }: { plan: AdminPlan; draft: PlanDraft; problems: ReturnType<typeof planProblems>; locked: boolean }) {
  const { t, locale } = useI18n();
  const id = useId();
  const wrong = planLocales.some((lang) => problems[`name.${lang}`] !== undefined || problems[`about.${lang}`] !== undefined);
  const field = (kind: 'name' | 'about', lang: (typeof planLocales)[number], max: number) => {
    const at: PlanField = `${kind}.${lang}`;
    const problem = problems[at];
    return (
      <Field key={at} id={`${id}-${kind}-${lang}`} label={languageName(lang, locale)} error={problem === undefined ? undefined : t(problem)}>
        {(control) => (
          <Input
            {...control}
            dir={lang === 'fa' ? 'rtl' : 'ltr'}
            lang={lang}
            maxLength={max}
            readOnly={locked}
            value={String(draft.get(at) ?? planValue(plan, at))}
            onChange={(event) => changePlan(plan, at, event.target.value)}
            className="max-sm:h-12"
          />
        )}
      </Field>
    );
  };
  return (
    <Fold icon={Languages} title={t('plan.names')} about={t('plan.names.now', { name: planName(plan, locale) })} open={wrong || [...draft.keys()].some((at) => at.startsWith('name.') || at.startsWith('about.'))}>
      <div className="grid gap-5 p-4 sm:p-5">
        <div role="group" aria-label={t('plan.names')} className="grid gap-4 sm:grid-cols-3">
          {planLocales.map((lang) => field('name', lang, PLAN_NAME_MAX))}
        </div>
        <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(plan.key === FREE_PLAN_KEY ? 'plan.names.free' : 'plan.names.store')}</p>
        <div role="group" aria-labelledby={`${id}-about`} className="grid gap-3 border-t pt-4">
          <p className="grid gap-0.5">
            <span id={`${id}-about`} className="text-sm leading-6 font-semibold">
              {t('plan.about.title')}
            </span>
            <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plan.about.when')}</span>
          </p>
          <div className="grid gap-4 sm:grid-cols-3">{planLocales.map((lang) => field('about', lang, PLAN_DESCRIPTION_MAX))}</div>
        </div>
      </div>
    </Fold>
  );
}

/** Who has it, until when, and what it costs; for one no longer sold only the price its renewals had (who has it is said above). */
function Who({ plan, shop, mayChange }: { plan: AdminPlan; shop: AdminProductList; mayChange: boolean }) {
  const { t, locale, dir } = useI18n();
  const free = plan.key === FREE_PLAN_KEY;
  const archived = plan.archivedAt !== null;
  const gifts = plan.holders.people - plan.holders.paid;
  const priced = productsOfPlan(plan, shop.items).length > 0;
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <section aria-label={t(archived ? 'plans.prices' : 'plans.who')} className="grid gap-4 rounded-2xl border bg-card p-4 shadow-card max-lg:sm:grid-cols-2 sm:p-5">
      {!archived && (
        <div className="grid content-start gap-1">
          <h2 className="text-[0.8125rem] leading-6 font-medium text-secondary-foreground">{t('plans.who')}</h2>
          <Holders plan={plan} />
          {!free && gifts > 0 && <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plan.gifts', { count: formatNumber(gifts, locale) })}</p>}
          {plan.holders.lastEndsAt !== null && <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plan.lastEnds', { date: formatDate(plan.holders.lastEndsAt, locale) })}</p>}
        </div>
      )}
      <div className={cn('grid content-start gap-1.5', !archived && 'border-t pt-4 max-lg:sm:border-t-0 max-lg:sm:pt-0')}>
        <h2 className="text-[0.8125rem] leading-6 font-medium text-secondary-foreground">{t('plans.prices')}</h2>
        <Prices plan={plan} products={shop.items} />
        {!free && (
          <Link to={priced || !mayChange || archived ? '/revenue/products' : `/revenue/products?new=${plan.key}`} className="mt-1 inline-flex min-h-10 w-fit items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline">
            {t(priced || !mayChange || archived ? 'nav.products' : 'plan.price.new')}
            <Chevron className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
    </section>
  );
}

/** What is left to do before a plan is sold in another's place: each price made in the store's console, then turned on here. */
function ToSell({ plan, old, shop, plans, mayChange }: { plan: AdminPlan; old: AdminPlan; shop: AdminProductList; plans: readonly AdminPlan[]; mayChange: boolean }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [turning, setTurning] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const dropButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const products = productsOfPlan(plan, shop.items);
  const product = shop.items.find((item) => item.id === turning);
  const oldName = planName(old, locale);

  async function drop() {
    setBusy(true);
    setNotice(null);
    try {
      storePlan(await apiRequest<AdminPlan>(`/v1/admin/plans/${plan.key}/archive`, { method: 'POST' }));
      await refreshShop();
      showToast((t, lang) => t('plan.waiting.dropped', { name: planName(old, lang) }));
      void navigate(`/revenue/plans/${old.key}`, { replace: true });
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
      setBusy(false);
    }
  }

  return (
    <section aria-label={t('plan.toSell')} className="overflow-hidden rounded-2xl border border-primary-line bg-card shadow-card">
      <div className="flex items-start gap-3.5 bg-primary-soft px-4 py-4 sm:px-5">
        <IconChip icon={Store} tone="violet" size="lg" className="bg-card" />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 className="text-base leading-7 font-bold">{t('plan.toSell')}</h2>
          <p className="text-[0.8125rem] leading-[1.8] text-secondary-foreground">{t('plan.toSell.about', { name: oldName })}</p>
        </div>
      </div>
      {products.length === 0 ? (
        <p className="px-4 py-4 text-sm text-secondary-foreground sm:px-5">{t('plans.noPrice')}</p>
      ) : (
        <ul className="divide-y">
          {products.map((item) => (
            <li key={item.id} className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] sm:items-center sm:px-5">
              <span className="text-[0.9375rem] leading-6 font-semibold">{periodName(t, item.period)}</span>
              <CopyLine label={t('product.id', { store: t(`store.${mainStore}`) })} value={item.productId} code />
              {mayChange && (
                <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => setTurning(item.id)}>
                  {t('plan.toSell.on')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayChange && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 sm:px-5">
          <span className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t('plan.waiting.nobody')}</span>
          <Button ref={dropButton} type="button" variant="ghost" onClick={() => setDropping(true)}>
            {t('plan.waiting.drop')}
          </Button>
        </div>
      )}
      {product && <SwitchDialog product={product} list={shop} plans={plans} onClose={() => setTurning(null)} />}
      <ConfirmDialog
        open={dropping}
        onOpenChange={(open) => !busy && setDropping(open)}
        onCloseAutoFocus={(event) => (event.preventDefault(), dropButton.current?.focus())}
        title={t('plan.waiting.dropTitle')}
        description={t('plan.waiting.dropBody', { name: oldName })}
        confirmLabel={busy ? t('common.saving') : t('plan.waiting.dropYes')}
        busy={busy}
        onConfirm={() => void drop()}
      >
        {notice && (
          <Alert variant="destructive">
            <AlertDescription>
              <Worded text={notice} />
            </AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
    </section>
  );
}

/** A plan no longer sold: who still has it and until when, and that nothing of theirs changes. */
function Kept({ plan, next }: { plan: AdminPlan; next: AdminPlan | null }) {
  const { t, locale, dir } = useI18n();
  const { people, paid, lastEndsAt } = plan.holders;
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <section aria-label={t('plan.kept')} className="flex items-start gap-x-3.5 rounded-2xl border bg-card px-4 py-4 shadow-card sm:px-5">
      <IconChip icon={Hourglass} size="lg" />
      <div className="grid min-w-0 flex-1 gap-1">
        <h2 className="text-base leading-7 font-bold">{people === 0 ? t('plan.kept.nobody') : t('plan.kept.people', { count: formatNumber(people, locale) })}</h2>
        {people > 0 && (
          <p className="text-[0.8125rem] leading-[1.8] text-secondary-foreground">
            {t(paid > 0 ? 'plan.kept.about' : 'plan.kept.gifts')} {lastEndsAt !== null && t('plan.kept.until', { date: formatDate(lastEndsAt, locale) })}
          </p>
        )}
        {next !== null && (
          <Link to={`/revenue/plans/${next.key}`} className="inline-flex min-h-10 w-fit items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline">
            {t('plan.kept.next', { name: planName(next, locale) })}
            <Chevron className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
    </section>
  );
}

/** Taken off sale for good, or brought back; whoever has it keeps it either way. `next`: the plan sold in its place, which goes on being sold beside it. */
function PutAway({ plan, name, next }: { plan: AdminPlan; name: string; next: AdminPlan | null }) {
  const { t, locale } = useI18n();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const archived = plan.archivedAt !== null;

  async function run() {
    setBusy(true);
    setNotice(null);
    try {
      storePlan(await apiRequest<AdminPlan>(`/v1/admin/plans/${plan.key}/${archived ? 'unarchive' : 'archive'}`, { method: 'POST' }));
      void refreshShop();
      showToast((t) => t(archived ? 'plan.back.done' : 'plan.away.done', { name }));
      setAsking(false);
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t(archived ? 'plan.back' : 'plan.away')} className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-2xl border bg-card px-4 py-3.5 shadow-card sm:px-5">
      <IconChip icon={archived ? ArchiveRestore : Archive} size="lg" />
      <div className="grid min-w-0 flex-1 basis-52 gap-0.5">
        <h2 className="text-[0.9375rem] leading-6 font-semibold">{t(archived ? 'plan.back' : 'plan.away')}</h2>
        <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(archived ? 'plan.back.about' : 'plan.away.about')}</p>
      </div>
      <Button ref={button} type="button" variant="outline" className="max-sm:h-11 max-sm:w-full" onClick={() => setAsking(true)}>
        {t(archived ? 'plan.back.do' : 'plan.away.do')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => !busy && setAsking(open)}
        onCloseAutoFocus={(event) => (event.preventDefault(), button.current?.focus())}
        title={t(archived ? 'plan.back.title' : 'plan.away.title', { name })}
        description={archived && next !== null ? `${t('plan.back.body')} ${t('plan.back.beside', { name: planName(next, locale) })}` : t(archived ? 'plan.back.body' : 'plan.away.body')}
        confirmLabel={busy ? t('common.saving') : t(archived ? 'plan.back.do' : 'plan.away.do')}
        busy={busy}
        onConfirm={() => void run()}
      >
        {notice && (
          <Alert variant="destructive">
            <AlertDescription>
              <Worded text={notice} />
            </AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
    </section>
  );
}

/** As tall as what comes, so nothing jumps. */
function PlanSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton className="h-[720px] rounded-2xl" />
      <Skeleton className="h-64 rounded-2xl max-lg:order-first" />
    </div>
  );
}
