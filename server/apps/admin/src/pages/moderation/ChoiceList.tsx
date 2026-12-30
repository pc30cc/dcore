import { useId } from 'react';
import { cn } from '@/lib/utils';

/** One of a few answers, each a row a finger meets, with a line of what it means under it. */
export function ChoiceList<V extends string>({
  label,
  value,
  options,
  error,
  onChange,
}: {
  label: string;
  value: V | null;
  options: readonly { value: V; label: string; hint?: string | undefined }[];
  error?: string | undefined;
  onChange: (value: V) => void;
}) {
  const id = useId();
  return (
    <fieldset aria-describedby={error ? `${id}-error` : undefined} className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border-strong px-3.5 py-2.5 text-sm transition-colors duration-160 ease-standard hover:bg-muted has-checked:border-primary has-checked:bg-primary-soft',
            error && 'border-destructive',
          )}
        >
          <input type="radio" name={id} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-1 size-4 shrink-0 accent-primary" />
          <span className="grid min-w-0 gap-0.5">
            <span className="leading-6 font-medium">{option.label}</span>
            {option.hint && <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{option.hint}</span>}
          </span>
        </label>
      ))}
      {error && (
        <p id={`${id}-error`} className="text-[0.8125rem] leading-6 text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
