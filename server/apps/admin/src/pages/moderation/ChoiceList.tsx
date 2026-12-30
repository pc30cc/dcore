import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface Option<V extends string> {
  value: V;
  label: string;
  hint?: string | undefined;
}

/** One of a few answers, each a row a finger meets, with a line of what it means under it. */
export function ChoiceList<V extends string>({ label, value, options, error, onChange }: { label: string; value: V | null; options: readonly Option<V>[]; error?: string | undefined; onChange: (value: V) => void }) {
  const id = useId();
  return (
    <Answers id={id} label={label} error={error}>
      {options.map((option) => (
        <Answer key={option.value} option={option} wrong={error !== undefined}>
          <input type="radio" name={id} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-1 size-4 shrink-0 accent-primary" />
        </Answer>
      ))}
    </Answers>
  );
}

/** The same rows, any number of them. */
export function TickList<V extends string>({ label, values, options, error, onChange }: { label: string; values: readonly V[]; options: readonly Option<V>[]; error?: string | undefined; onChange: (values: V[]) => void }) {
  const id = useId();
  return (
    <Answers id={id} label={label} error={error}>
      {options.map((option) => (
        <Answer key={option.value} option={option} wrong={error !== undefined}>
          <input
            type="checkbox"
            checked={values.includes(option.value)}
            onChange={(event) => onChange(options.map((it) => it.value).filter((it) => (it === option.value ? event.target.checked : values.includes(it))))}
            className="mt-1 size-4 shrink-0 accent-primary"
          />
        </Answer>
      ))}
    </Answers>
  );
}

function Answers({ id, label, error, children }: { id: string; label: string; error: string | undefined; children: ReactNode }) {
  return (
    <fieldset aria-describedby={error ? `${id}-error` : undefined} className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-[0.8125rem] leading-6 text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function Answer<V extends string>({ option, wrong, children }: { option: Option<V>; wrong: boolean; children: ReactNode }) {
  return (
    <label
      className={cn(
        'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border-strong px-3.5 py-2.5 text-sm transition-colors duration-160 ease-standard hover:bg-muted has-checked:border-primary has-checked:bg-primary-soft',
        wrong && 'border-destructive',
      )}
    >
      {children}
      <span className="grid min-w-0 gap-0.5">
        <span className="leading-6 font-medium">{option.label}</span>
        {option.hint && <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{option.hint}</span>}
      </span>
    </label>
  );
}
