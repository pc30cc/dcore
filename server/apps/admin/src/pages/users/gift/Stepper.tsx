import { Minus, Plus } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { asciiDigits, formatPlain } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * A number between a minus and a plus, large enough for a thumb; it is
 * typed over when it is tapped, and a number past a bound is brought back
 * to it. Under it, the numbers one usually wants, each a press away.
 */
export function Stepper({ label, value, min = 1, max, quick = [], quickText = String, onChange }: { label: string; value: number; min?: number; max: number; quick?: readonly number[]; quickText?: (n: number) => string; onChange: (value: number) => void }) {
  const { t, locale } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  const fit = (n: number) => Math.min(max, Math.max(min, Math.round(n)));

  /** The number in what was typed, in any digits; null when there is none. */
  const numberIn = (text: string) => {
    const digits = asciiDigits(text).replace(/\D/g, '');
    return digits === '' ? null : Number(digits);
  };

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[event.key];
    if (by !== undefined) {
      event.preventDefault();
      setTyped(null);
      onChange(fit(value + by));
    } else if (event.key === 'Escape' && typed !== null) {
      event.stopPropagation();
      setTyped(null);
    }
  }

  const end = 'grid h-full w-16 shrink-0 place-items-center text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent [&_svg]:size-5';
  return (
    <div className="grid gap-2.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex h-14 items-center overflow-hidden rounded-2xl border border-border-strong bg-card dark:bg-muted">
        <button type="button" className={end} disabled={value <= min} onClick={() => onChange(fit(value - 1))} aria-label={t('controls.number.less')}>
          <Minus aria-hidden="true" />
        </button>
        <input
          role="spinbutton"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          aria-label={label}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          value={typed ?? formatPlain(value, locale)}
          onFocus={(event) => {
            const field = event.currentTarget;
            window.requestAnimationFrame(() => field.select());
          }}
          onChange={(event) => {
            const text = event.target.value;
            setTyped(text);
            // What is typed counts at once: the words under it and the button follow.
            const n = numberIn(text);
            if (n !== null && n >= min) onChange(fit(n));
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-center text-[1.625rem] leading-none font-bold outline-none"
        />
        <button type="button" className={end} disabled={value >= max} onClick={() => onChange(fit(value + 1))} aria-label={t('controls.number.more')}>
          <Plus aria-hidden="true" />
        </button>
      </div>
      {quick.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {quick.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === value}
              onClick={() => {
                setTyped(null);
                onChange(n);
              }}
              className={cn(
                'inline-flex h-9 min-w-12 items-center justify-center rounded-full border px-3.5 text-[0.8125rem] font-medium transition-colors duration-160 ease-standard max-sm:h-10.5',
                n === value ? 'border-primary-line bg-primary-soft text-primary' : 'bg-card text-secondary-foreground hover:bg-accent dark:bg-muted',
              )}
            >
              {quickText(n)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
