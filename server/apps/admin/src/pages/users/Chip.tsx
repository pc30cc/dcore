import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** A chip that narrows a list: pressed, it wears the page's ink, as an open place of the control centre does. */
export function Chip({ on, icon: Icon, opens = false, className, children, ...props }: ComponentProps<'button'> & { on: boolean; icon?: LucideIcon; opens?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-9.5 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[0.84375rem] font-medium whitespace-nowrap transition-colors duration-160 ease-standard disabled:opacity-50 max-sm:h-10.5',
        on ? 'border-transparent bg-foreground text-background' : 'bg-card text-secondary-foreground hover:border-border-strong hover:text-foreground',
        className,
      )}
      {...props}
    >
      {Icon && <Icon className="size-4" strokeWidth={1.9} aria-hidden="true" />}
      {children}
      {opens && <ChevronDown className="-me-1 size-3.5 opacity-70" aria-hidden="true" />}
    </button>
  );
}
