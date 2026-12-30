import { PLAN_QUOTA_MAX } from '@app/shared';
import { Infinity as InfinityIcon } from 'lucide-react';
import { Stepper } from '@/components/form/Stepper';
import { SEGMENT_CHOSEN } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import { UNLIMITED, type PlanField } from '@/lib/plans';
import { cn } from '@/lib/utils';
import { valueWords } from './planText';

/** How much of a thing a plan gives: a number, or no end to it. */
export function QuotaPart({
  field,
  value,
  onChange,
  start,
  labelledBy,
}: {
  field: PlanField;
  value: number;
  onChange: (value: number) => void;
  /** Where a number begins once there is an end again: what the plan beside it gives. */
  start: number;
  labelledBy: string;
}) {
  const { t, locale } = useI18n();
  const endless = value === UNLIMITED;
  return (
    <div className="grid gap-1.5 max-sm:w-full max-sm:grid-cols-[minmax(0,1fr)_auto] sm:w-[196px]">
      <Stepper value={endless ? null : value} onChange={onChange} text={valueWords(t, locale, field, value)} min={0} max={PLAN_QUOTA_MAX} step={field === 'quota.daily_likes' ? 5 : 1} start={start} labelledBy={labelledBy} />
      <button
        type="button"
        aria-pressed={endless}
        onClick={() => onChange(endless ? start : UNLIMITED)}
        className={cn(
          'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors duration-160 ease-standard hover:bg-accent hover:text-foreground max-sm:min-h-12 max-sm:rounded-xl max-sm:border max-sm:border-transparent',
          endless && SEGMENT_CHOSEN,
        )}
      >
        <InfinityIcon className="size-4" aria-hidden="true" />
        {t('plan.unlimited')}
      </button>
    </div>
  );
}
