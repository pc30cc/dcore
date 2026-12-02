import { useRef, type ComponentType, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

/**
 * The chosen segment: the accent's ink on its soft fill, lifted by a faint
 * shadow in the light theme; in the dark one, where a shadow does not show
 * and the fill is a small step from the track, by a hairline of the accent's
 * line tint (test/contrast.test.ts).
 */
export const SEGMENT_CHOSEN =
  'bg-primary-soft font-semibold text-primary shadow-[0_1px_2px_rgb(17_17_20/0.06)] hover:text-primary dark:shadow-none dark:ring-1 dark:ring-primary-line';

/**
 * A choice of a few words as a segmented control: one radio group, one tab
 * stop (the chosen option), the arrow keys move the choice (left and right
 * follow the page's direction), Home and End go to the first and the last.
 * The chosen option is marked as a chosen tab is (the accent's ink on its
 * soft fill), so it stands apart from the track in both themes. With
 * `icon`, each option shows its icon and keeps its words for a screen
 * reader and as its tooltip.
 */
export function Segmented<V extends string>({
  label,
  value,
  options,
  text,
  onChange,
  icon,
  className,
}: {
  label: string;
  value: V;
  options: readonly V[];
  text: (option: V) => string;
  onChange: (value: V) => void;
  icon?: (option: V) => ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>;
  className?: string;
}) {
  const { dir } = useI18n();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const current = Math.max(0, options.indexOf(value));

  function choose(index: number) {
    const option = options[index];
    if (option === undefined) return;
    onChange(option);
    buttons.current[index]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const last = options.length - 1;
    const forward = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    let next: number | null = null;
    if (event.key === forward || event.key === 'ArrowDown') next = current === last ? 0 : current + 1;
    else if (event.key === back || event.key === 'ArrowUp') next = current === 0 ? last : current - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    choose(next);
  }

  return (
    <div role="radiogroup" aria-label={label} className={cn('grid auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-muted p-[3px] ring-1 ring-border ring-inset', className)}>
      {options.map((option, index) => {
        const Icon = icon?.(option);
        return (
          <button
            key={option}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={value === option}
            tabIndex={index === current ? 0 : -1}
            title={Icon ? text(option) : undefined}
            onClick={() => onChange(option)}
            onKeyDown={onKeyDown}
            className={cn(
              'inline-flex min-h-8 items-center justify-center rounded-md px-3 py-1 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-foreground max-sm:min-h-10',
              Icon && 'px-2',
              value === option && SEGMENT_CHOSEN,
            )}
          >
            {Icon ? (
              <>
                <Icon className="size-3.5" aria-hidden="true" />
                <span className="sr-only">{text(option)}</span>
              </>
            ) : (
              text(option)
            )}
          </button>
        );
      })}
    </div>
  );
}
