import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** The look every text field shares (inputs, selects, text areas): its edge 3:1 against the card, the accent when focused. */
export const fieldClasses =
  'w-full min-w-0 rounded-lg border border-input bg-card text-base shadow-xs transition-[color,border-color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-background/40';

export function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return <input type={type} data-slot="input" className={cn('flex h-9 px-3 py-1 max-sm:h-10', fieldClasses, className)} {...props} />;
}
