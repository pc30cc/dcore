import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { fieldClasses } from './input';

/** The platform's own select, styled like the inputs (keyboard, screen readers and mobile pickers for free). */
export function NativeSelect({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <div className="relative w-full min-w-0">
      <select
        data-slot="select"
        className={cn('h-9 appearance-none ps-3 pe-9 max-sm:h-10 [&>option]:bg-popover [&>option]:text-popover-foreground', fieldClasses, className)}
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
    </div>
  );
}
