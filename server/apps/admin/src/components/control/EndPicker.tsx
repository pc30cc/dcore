import { zonedDate, zonedDayStart, type ControlId } from '@app/shared';
import { useId } from 'react';
import { DayField } from '@/components/form/DayField';
import { NativeSelect } from '@/components/ui/select';
import { useI18n } from '@/i18n/useI18n';
import { clockText } from '@/lib/moments';
import { endingOf, endings, endOf, halfHours, type Ending } from './ending';
import { controlTitle } from './words';

/** «تا کی؟» of a switch in the review: always, until midnight, or until a day and a time. */
export function EndPicker({ id, value, nowMs, onChange, disabled }: { id: ControlId; value: Ending; nowMs: number; onChange: (value: Ending) => void; disabled: boolean }) {
  const { t, locale } = useI18n();
  const baseId = useId();
  const end = endOf(value, nowMs);
  const wrong = end === 'missing' || end === 'past' ? end : null;
  const name = controlTitle(t, id);
  return (
    <div className="mt-1 grid gap-2">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <label htmlFor={`${baseId}-end`} className="text-[0.8125rem] leading-6 text-secondary-foreground">
          {t('controls.review.until')}
        </label>
        <NativeSelect id={`${baseId}-end`} value={value.mode} disabled={disabled} aria-label={t('controls.review.until.for', { name })} onChange={(event) => onChange(endingOf(event.target.value as Ending['mode'], nowMs))} className="h-8 w-44">
          {endings.map((mode) => (
            <option key={mode} value={mode}>
              {t(`controls.review.until.${mode}`)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {value.mode === 'at' && (
        <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-start gap-2">
          <div className="grid gap-1">
            <label htmlFor={`${baseId}-day`} className="text-xs leading-5 text-muted-foreground">
              {t('controls.review.until.day')}
            </label>
            <DayField id={`${baseId}-day`} value={value.day} min={zonedDate(nowMs)} disabled={disabled} onChange={(day) => onChange({ ...value, day })} />
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${baseId}-time`} className="text-xs leading-5 text-muted-foreground">
              {t('controls.review.until.time')}
            </label>
            <NativeSelect id={`${baseId}-time`} value={value.time} disabled={disabled} onChange={(event) => onChange({ ...value, time: event.target.value })}>
              {halfHours.map((time, i) => (
                <option key={time} value={time}>
                  {clockText(zonedDayStart('2024-01-01') + i * 30 * 60_000, locale)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      )}
      {value.mode !== 'always' && (
        <p className={wrong ? 'text-xs leading-5 font-medium text-destructive' : 'text-xs leading-5 text-muted-foreground'} role={wrong ? 'status' : undefined}>
          {t(wrong ? `controls.review.until.${wrong}` : 'controls.review.until.back')}
        </p>
      )}
    </div>
  );
}
