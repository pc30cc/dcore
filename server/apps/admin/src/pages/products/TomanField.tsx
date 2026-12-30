import type { ReactNode } from 'react';
import { Field } from '@/components/form/Field';
import { fieldClasses } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { asciiDigits, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

const digitsOf = (text: string): string => asciiDigits(text).replace(/\D/g, '');

/** As many digits as the largest price has. */
const LONGEST = 9;

/**
 * A price in toman: grouped in the panel's own digits while it is typed (in
 * any digits), with its word after it. Nothing else can be typed, so a price
 * is a whole number or none.
 */
export function TomanField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  disabled = false,
}: {
  id: string;
  label: ReactNode;
  value: number | null;
  onChange: (toman: number | null) => void;
  hint?: ReactNode;
  error?: string | undefined;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  const group = (digits: string) => (digits === '' ? '' : formatNumber(Number(digits), locale));

  function type(field: HTMLInputElement) {
    const typed = digitsOf(field.value).replace(/^0+(?=\d)/, '').slice(0, LONGEST);
    // The separators move while it is typed; the cursor stays after the same digit.
    const before = digitsOf(field.value.slice(0, field.selectionStart ?? field.value.length)).length;
    onChange(typed === '' ? null : Number(typed));
    window.requestAnimationFrame(() => {
      let at = 0;
      for (let seen = 0; at < field.value.length && seen < before; at += 1) if (digitsOf(field.value[at]!) !== '') seen += 1;
      if (document.activeElement === field) field.setSelectionRange(at, at);
    });
  }

  return (
    <Field id={id} label={label} hint={hint} error={error}>
      {(control) => (
        <div className="relative">
          <input
            {...control}
            inputMode="numeric"
            autoComplete="off"
            disabled={disabled}
            value={value === null ? '' : group(String(value))}
            onChange={(event) => type(event.currentTarget)}
            className={cn('h-12 ps-4 pe-16', fieldClasses, 'text-xl font-bold md:text-xl')}
          />
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 end-4 grid place-items-center text-sm text-muted-foreground">
            {t('money.toman')}
          </span>
        </div>
      )}
    </Field>
  );
}
