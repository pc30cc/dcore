import { Minus, Plus } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { asciiDigits, formatPlain } from '@/lib/format';
import { cn } from '@/lib/utils';

const end = 'grid h-full w-10 shrink-0 place-items-center text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent max-sm:w-14 [&_svg]:size-4';

/**
 * A whole number between a minus and a plus, typed over when it is tapped.
 * `null` is no number of its own, said by `text` (no end to it): the minus
 * and a typed number bring one back, starting at `start`.
 */
export function Stepper({
  id,
  value,
  onChange,
  text,
  min,
  max,
  step = 1,
  start = min,
  labelledBy,
  className,
}: {
  id?: string;
  value: number | null;
  onChange: (value: number) => void;
  text: string;
  min: number;
  max: number;
  step?: number;
  start?: number;
  labelledBy: string;
  className?: string;
}) {
  const { t, locale } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  /** Nothing typed yet since it was tapped: the first key replaces what stands there. */
  const untouched = useRef(true);
  const fit = (n: number) => Math.min(max, Math.max(min, n));
  const move = (by: number) => onChange(value === null ? fit(start) : by > 0 ? fit((Math.floor(value / step) + by) * step) : fit((Math.ceil(value / step) + by) * step));

  function settle() {
    if (typed === null) return;
    const digits = asciiDigits(typed).replace(/\D/g, '');
    if (digits !== '') onChange(fit(Number(digits.slice(0, 9))));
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

  return (
    <div className={cn('flex h-10 items-center overflow-hidden rounded-lg border border-border-strong bg-card max-sm:h-12 dark:bg-muted', className)}>
      <button type="button" className={end} disabled={value !== null && value <= min} onClick={() => move(-1)} aria-label={t('controls.number.less')}>
        <Minus aria-hidden="true" />
      </button>
      <input
        {...(id === undefined ? {} : { id })}
        role="spinbutton"
        inputMode="numeric"
        autoComplete="off"
        aria-labelledby={labelledBy}
        {...(value === null ? {} : { 'aria-valuenow': value })}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={text}
        value={typed ?? text}
        onFocus={(event) => {
          setTyped(value === null ? '' : formatPlain(value, locale));
          untouched.current = true;
          const field = event.currentTarget;
          // After the tap has put its cursor somewhere; not when a key came first, or the focus went on.
          window.requestAnimationFrame(() => {
            if (untouched.current && document.activeElement === field) field.select();
          });
        }}
        onChange={(event) => {
          untouched.current = false;
          setTyped(event.target.value);
        }}
        onBlur={settle}
        onKeyDown={onKeyDown}
        className="h-full min-w-0 flex-1 bg-transparent text-center text-[0.9375rem] font-bold outline-none"
      />
      <button type="button" className={end} disabled={value === null || value >= max} onClick={() => move(1)} aria-label={t('controls.number.more')}>
        <Plus aria-hidden="true" />
      </button>
    </div>
  );
}
