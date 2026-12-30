import { type AdminPlan, type Locale, type PlanFlag } from '@app/shared';
import { ArrowRight, ChevronLeft, ChevronRight, Lock, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { RowSwitch } from '@/components/form/RowSwitch';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { factsOf } from '@/lib/format';
import { changePlan, nameBeforeNumber, planName, planValue, UNLIMITED, type PlanChange, type PlanDraft, type PlanValue } from '@/lib/plans';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { giveText, valueWords, type PlanGive } from './planText';
import { QuotaPart } from './QuotaPart';

/** Where a thing is turned off for the whole app, whatever the plans say. */
const appSwitch: Readonly<Partial<Record<PlanFlag, string>>> = {
  audio_calls: '/control/chats#calls.voice',
  video_calls: '/control/chats#calls.video',
  chat_gifs: '/control/chats#chat.gif',
};

/**
 * One thing a plan's page can change: its picture, its name and what it
 * means in a line, and the hand that changes it. A change not saved yet has
 * the accent at its start and says from what to what.
 */
export function PlanRow({
  icon: Icon,
  title,
  titleId,
  handId,
  help,
  change,
  notes,
  tall = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  titleId: string;
  /** The switch this row's name turns too. */
  handId?: string | undefined;
  help: string;
  change?: ReactNode;
  notes?: ReactNode;
  /** The hand takes the row's width on a phone. */
  tall?: boolean;
  children: ReactNode;
}) {
  return (
    <div data-slot="plan-row" data-changed={change ? '' : undefined} className="relative flex flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:min-h-17 sm:px-5">
      {change && <span aria-hidden="true" className="absolute inset-y-3.5 start-0 w-[3px] rounded-e-full bg-primary animate-in fade-in-0" />}
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center self-start rounded-[11px] bg-secondary text-secondary-foreground [&_svg]:size-[18px]">
        <Icon strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 basis-44 gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {handId === undefined ? (
            <h3 id={titleId} className="text-[0.9375rem] leading-6 font-semibold">
              {title}
            </h3>
          ) : (
            <label id={titleId} htmlFor={handId} className="text-[0.9375rem] leading-6 font-semibold">
              {title}
            </label>
          )}
          {change}
        </div>
        <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{help}</p>
        {notes}
      </div>
      <div className={cn(tall && 'max-sm:basis-full')}>{children}</div>
    </div>
  );
}

/** «۵۰ ← ۸۰». */
export function FromTo({ change }: { change: Pick<PlanChange, 'field' | 'from' | 'to'> }) {
  const { t, locale } = useI18n();
  return (
    <span className="inline-flex min-h-5.5 items-center gap-1 rounded-full bg-primary-soft px-2 text-xs font-semibold text-primary animate-in fade-in-0 zoom-in-95">
      {valueWords(t, locale, change.field, change.from)}
      <ArrowRight className="size-3 shrink-0 rtl:-scale-x-100" aria-label={t('controls.becomes')} />
      {valueWords(t, locale, change.field, change.to)}
    </span>
  );
}

/** What somebody who may not change it sees in the hand's place. */
export function Locked({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm font-medium text-secondary-foreground">
      {children}
      <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </span>
  );
}

/** What the other plans give of the same thing: «رایگان ۲۵، پرمیوم نامحدود». */
function othersGive(t: Translate, locale: Locale, give: PlanGive, others: readonly AdminPlan[]): string {
  return factsOf(
    others.map((other) => t('plan.other', { plan: nameBeforeNumber(planName(other, locale), locale), value: valueWords(t, locale, give, planValue(other, give)) })),
    locale,
  );
}

/** A thing the plan gives: a number of it, or whether it has it. */
export function GiveRow({ plan, give, draft, others, off, locked }: { plan: AdminPlan; give: PlanGive; draft: PlanDraft; others: readonly AdminPlan[]; off: ReadonlySet<PlanFlag>; locked: boolean }) {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const id = useId();
  const { title, help, icon } = giveText(give);
  const from = planValue(plan, give);
  const value: PlanValue = draft.get(give) ?? from;
  const quota = typeof value === 'number';
  const flag = quota ? null : (give.slice('flag.'.length) as PlanFlag);
  const less = value !== from && (quota ? value !== UNLIMITED && (from === UNLIMITED || value < (from as number)) : value === false);
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const start = others.map((other) => planValue(other, give)).filter((n): n is number => typeof n === 'number' && n > 0);
  const change = (to: PlanValue) => changePlan(plan, give, to);

  return (
    <PlanRow
      icon={icon}
      title={t(title)}
      titleId={`${id}-title`}
      handId={quota || locked ? undefined : `${id}-hand`}
      help={t(help)}
      tall={quota && !locked}
      change={value !== from && <FromTo change={{ field: give, from, to: value }} />}
      notes={
        <>
          {quota && others.length > 0 && <p className="text-xs leading-[1.7] text-muted-foreground">{othersGive(t, locale, give, others)}</p>}
          {less && plan.holders.paid > 0 && <p className="text-[0.8125rem] leading-[1.7] font-medium text-warning">{t(plan.archivedAt === null ? 'plan.lessForNew' : 'plan.keep.title')}</p>}
          {flag !== null && off.has(flag) && (
            <p className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] leading-[1.7] font-medium text-warning">
              {t('plan.offInApp')}
              {appSwitch[flag] !== undefined && can(me, 'config.read') && (
                <Link to={appSwitch[flag]} className="inline-flex items-center gap-0.5 text-primary underline-offset-4 hover:underline max-sm:min-h-10">
                  {t('plan.offInApp.go')}
                  <Chevron className="size-3.5" aria-hidden="true" />
                </Link>
              )}
            </p>
          )}
        </>
      }
    >
      {locked ? (
        <Locked>{valueWords(t, locale, give, value)}</Locked>
      ) : quota ? (
        <QuotaPart field={give} value={value} onChange={change} start={typeof from === 'number' && from > 0 ? from : (start.at(-1) ?? 1)} labelledBy={`${id}-title`} />
      ) : (
        <RowSwitch id={`${id}-hand`} checked={value === true} onCheckedChange={change} />
      )}
    </PlanRow>
  );
}
