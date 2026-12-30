import { useId } from 'react';

/** One of a few short answers, side by side: for how long, until when. */
export function ChoiceChips<V extends string>({ label, value, options, text, onChange }: { label: string; value: V | ''; options: readonly V[]; text: (option: V) => string; onChange: (value: V) => void }) {
  const id = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option}
            className="inline-flex h-10 cursor-pointer items-center rounded-full border border-border-strong bg-card px-3.5 text-sm font-medium transition-colors duration-160 ease-standard hover:bg-accent has-checked:border-primary has-checked:bg-primary-soft has-checked:font-semibold has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
          >
            <input type="radio" name={id} value={option} checked={value === option} onChange={() => onChange(option)} className="sr-only" />
            {text(option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
