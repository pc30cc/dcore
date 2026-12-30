import { Minus, Plus } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { asciiDigits, formatPlain } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The number in what was typed, in any digits; null when there is none. */
function numberIn(text: string): number | null {
  const digits = asciiDigits(text).replace(/\D/g, '');
  return digits === '' ? null : Number(digits);
}

interface NumberBoxProps {
  label: string;
  /** Null: no number of its own, which `text` says; the first press starts from `start`. */
  value: number | null;
  /** The value in words («۲۴ ساعت»), until it is typed over. */
  text?: string;
  min: number;
  max: number;
  start?: number;
  disabled?: boolean;
  /** The id of the sentence that says why this number was refused. */
  problem?: string | undefined;
  /** For a thumb, on its own; else for a row of settings. */
  large?: boolean;
  onChange: (value: number) => void;
  className?: string;
}

/** A number between a minus and a plus; tapped it is typed over, and one past a bound is brought back to it. */
function NumberBox({ label, value, text, min, max, start = min, disabled = false, problem, large = false, onChange, className }: NumberBoxProps) {
  const { t, locale } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  const fit = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const plain = value === null ? '' : formatPlain(value, locale);
  const move = (by: number) => onChange(fit((value ?? start) + by));

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[event.key];
    if (by !== undefined) {
      event.preventDefault();
      setTyped(null);
      move(by);
    } else if (event.key === 'Escape' && typed !== null) {
      event.stopPropagation();
      setTyped(null);
    }
  }

  const end = cn(
    'grid h-full shrink-0 place-items-center text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent',
    large ? 'w-16 [&_svg]:size-5' : 'w-10 max-sm:w-13 [&_svg]:size-4',
  );
  return (
    <div
      className={cn(
        'flex items-center overflow-hidden border border-border-strong bg-card dark:bg-muted',
        large ? 'h-14 rounded-2xl' : 'h-10 rounded-lg max-sm:h-12',
        disabled && 'opacity-60',
        problem && 'border-destructive',
        className,
      )}
    >
      <button type="button" className={end} disabled={disabled || (value !== null && value <= min)} onClick={() => move(-1)} aria-label={t('controls.number.less')}>
        <Minus aria-hidden="true" />
      </button>
      <input
        role="spinbutton"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="done"
        aria-label={label}
        {...(value === null ? {} : { 'aria-valuenow': value })}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={text}
        aria-invalid={problem !== undefined}
        aria-describedby={problem}
        disabled={disabled}
        value={typed ?? text ?? plain}
        onFocus={(event) => {
          if (text !== undefined) setTyped(plain);
          const field = event.currentTarget;
          window.requestAnimationFrame(() => field.select());
        }}
        onChange={(event) => {
          setTyped(event.target.value);
          // What is typed counts at once: the words under it and the button follow.
          const n = numberIn(event.target.value);
          if (n !== null && n >= min) onChange(fit(n));
        }}
        onBlur={() => setTyped(null)}
        onKeyDown={onKeyDown}
        className={cn('h-full min-w-0 flex-1 bg-transparent text-center font-bold outline-none', large ? 'text-[1.625rem] leading-none' : 'text-[0.9375rem]', value === null && typed === null && 'text-sm font-normal text-muted-foreground')}
      />
      <button type="button" className={end} disabled={disabled || (value !== null && value >= max)} onClick={() => move(1)} aria-label={t('controls.number.more')}>
        <Plus aria-hidden="true" />
      </button>
    </div>
  );
}

/** A number on its own, large enough for a thumb. Under it, the numbers one usually wants, each a press away. */
export function Stepper({ label, most, value, min = 1, max, quick = [], quickText = String, onChange }: { label: string; /** The bound in words, where one soon meets it. */ most?: string; value: number; min?: number; max: number; quick?: readonly number[]; quickText?: (n: number) => string; onChange: (value: number) => void }) {
  return (
    <div className="grid gap-2.5">
      <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
        {label}
        {most && <span className="text-[0.8125rem] font-normal text-muted-foreground">{most}</span>}
      </span>
      <NumberBox large label={label} value={value} min={min} max={max} onChange={onChange} />
      {quick.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {quick.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === value}
              onClick={() => onChange(n)}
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

/** A number of a row of settings: its unit stands with it until it is typed over. */
export function RowStepper(props: Omit<NumberBoxProps, 'large'> & { text: string }) {
  return <NumberBox {...props} />;
}
