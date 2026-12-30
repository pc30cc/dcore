import type { NumberControl } from '@app/shared';
import * as Slider from '@radix-ui/react-slider';
import { Minus, Plus } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { asciiDigits, formatPlain } from '@/lib/format';
import { cn } from '@/lib/utils';
import { amount, type NumberControlId } from './words';

/** A number this wide apart is easier dragged than tapped. */
const WIDE_SPAN = 50;

/**
 * A number with its unit between a minus and a plus, typed over when it is
 * tapped; its bounds stand under it, and a slider too when they are far
 * apart. A number past a bound is brought back to it.
 */
export function NumberPart({
  id,
  control,
  value,
  onChange,
  disabled,
  labelledBy,
}: {
  id: NumberControlId;
  control: NumberControl;
  value: number;
  onChange: (value: number) => void;
  disabled: boolean;
  labelledBy: string;
}) {
  const { t, locale, dir } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  const { min, max, step = 1 } = control;
  const fit = (n: number) => Math.min(max, Math.max(min, min + Math.round((n - min) / step) * step));
  const move = (by: number) => onChange(fit(value + by * step));

  function settle() {
    if (typed === null) return;
    const n = Number(asciiDigits(typed).replace(/[^\d.-]/g, ''));
    if (typed.trim() !== '' && Number.isFinite(n)) onChange(fit(n));
    setTyped(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[event.key];
    if (by !== undefined) {
      event.preventDefault();
      setTyped(null);
      move(by);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      settle();
    } else if (event.key === 'Escape' && typed !== null) {
      event.stopPropagation();
      setTyped(null);
    }
  }

  const end = 'grid h-full w-10 shrink-0 place-items-center text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent max-sm:w-14 [&_svg]:size-4';
  return (
    <div className="grid gap-2 max-sm:w-full sm:w-[196px]">
      <div className={cn('flex h-10 items-center overflow-hidden rounded-lg border border-border-strong bg-card max-sm:h-12 dark:bg-muted', disabled && 'opacity-60')}>
        <button type="button" className={end} disabled={disabled || value <= min} onClick={() => move(-1)} aria-label={t('controls.number.less')}>
          <Minus aria-hidden="true" />
        </button>
        <input
          role="spinbutton"
          inputMode="numeric"
          autoComplete="off"
          aria-labelledby={labelledBy}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={amount(t, id, value)}
          disabled={disabled}
          value={typed ?? amount(t, id, value)}
          onFocus={(event) => {
            setTyped(formatPlain(value, locale));
            const field = event.currentTarget;
            window.requestAnimationFrame(() => field.select());
          }}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={settle}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-center text-[0.9375rem] font-bold outline-none"
        />
        <button type="button" className={end} disabled={disabled || value >= max} onClick={() => move(1)} aria-label={t('controls.number.more')}>
          <Plus aria-hidden="true" />
        </button>
      </div>
      {max - min > WIDE_SPAN && (
        <Slider.Root
          dir={dir}
          min={min}
          max={max}
          step={step}
          value={[value]}
          disabled={disabled}
          onValueChange={([n]) => n !== undefined && onChange(n)}
          className="relative flex h-6 touch-none items-center select-none data-disabled:opacity-60"
        >
          <Slider.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-border-strong">
            <Slider.Range className="absolute h-full rounded-full bg-primary" />
          </Slider.Track>
          <Slider.Thumb aria-labelledby={labelledBy} aria-valuetext={amount(t, id, value)} className="block size-5 rounded-full border-2 border-primary bg-card shadow-raised" />
        </Slider.Root>
      )}
      <p className="text-center text-xs text-muted-foreground">{t('controls.number.range', { min, max })}</p>
    </div>
  );
}
