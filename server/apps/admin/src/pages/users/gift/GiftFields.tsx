import { GIFT_NOTE_MAX, giftMax, type AdminPlan, type GiftKind, type GiftScope } from '@app/shared';
import { Gem, MailPlus, Sparkles, Star, Zap, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Field } from '@/components/form/Field';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatPlain } from '@/lib/format';
import { firstAmount, giftChoices, quickAmounts, sameChoice, type GiftChoice, type GiftDraft } from '@/lib/gifts';
import { planName } from '@/lib/people';
import { cn } from '@/lib/utils';
import { Stepper } from './Stepper';

const ICONS: Readonly<Record<GiftKind, LucideIcon>> = { superlike: Star, boost: Zap, spotlight: Sparkles, dm: MailPlus, plan_days: Gem };

export interface GiftFieldsProps {
  to: GiftScope;
  plans: readonly AdminPlan[];
  draft: GiftDraft;
  onChange: (draft: GiftDraft) => void;
  amountError?: string | undefined;
  noteError?: string | undefined;
  /** This gift says why; every other may. */
  noteNeeded?: boolean;
  /** What only some gifts ask, between the number and the reason. */
  children?: ReactNode;
}

/** A gift being made: which thing, as a tile each, how many of it, and why. */
export function GiftFields({ to, plans, draft, onChange, amountError, noteError, noteNeeded = false, children }: GiftFieldsProps) {
  const { t, locale } = useI18n();
  const id = useId();
  const choices = giftChoices(to, plans);
  const nameOf = (choice: GiftChoice) => {
    const plan = choice.plan === undefined ? undefined : plans.find((it) => it.key === choice.plan);
    return plan ? t('gift.plan', { plan: planName(plan, locale) }) : t(`walletItem.${choice.what}` as MessageKey);
  };
  const days = draft.what === 'plan_days';
  const max = giftMax(to, draft.what) ?? 1;
  return (
    <>
      <div role="group" aria-label={t('gift.what')} className={cn('grid gap-2.5', choices.length === 4 ? 'grid-cols-4 max-sm:gap-2' : 'grid-cols-3')}>
        {choices.map((choice) => {
          const Icon = ICONS[choice.what];
          const on = sameChoice(choice, draft);
          return (
            <button
              key={`${choice.what}-${choice.plan ?? ''}`}
              type="button"
              aria-pressed={on}
              onClick={() => !on && onChange({ note: draft.note, ...choice, amount: firstAmount(to, choice.what) })}
              className={cn(
                'grid min-h-21 content-center justify-items-center gap-2 rounded-2xl border bg-card px-1.5 py-3 text-center text-[0.8125rem] leading-5 font-semibold text-secondary-foreground transition-[background-color,border-color,scale] duration-160 ease-standard hover:bg-accent active:scale-[0.98] dark:bg-muted',
                on && 'border-primary-line bg-primary-soft text-primary hover:bg-primary-soft dark:bg-primary-soft',
              )}
            >
              <Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />
              <span>{nameOf(choice)}</span>
            </button>
          );
        })}
      </div>
      <div className="grid gap-2">
        <Stepper
          key={`${draft.what}-${draft.plan ?? ''}`}
          label={t(days ? 'gift.days' : 'gift.many')}
          {...(to === 'person' ? {} : { most: t(days ? 'gift.most.days' : 'gift.most', { n: max }) })}
          value={draft.amount}
          max={max}
          quick={quickAmounts(to, draft.what)}
          quickText={(n) => (days ? t('grantDialog.daysQuick', { count: n }) : formatPlain(n, locale))}
          onChange={(amount) => onChange({ ...draft, amount })}
        />
        {amountError && <p className="text-sm text-destructive">{amountError}</p>}
      </div>
      {children}
      <Field id={`${id}-note`} label={t('gift.why')} error={noteError} hint={t('gift.why.hint')} {...(noteNeeded ? {} : { optional: t('form.optional') })}>
        {(control) => <Input {...control} dir="auto" autoComplete="off" maxLength={GIFT_NOTE_MAX} value={draft.note} onChange={(event) => onChange({ ...draft, note: event.target.value })} className="h-10 max-sm:h-12" />}
      </Field>
    </>
  );
}
