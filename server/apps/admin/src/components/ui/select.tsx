import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { fieldClasses } from './input';

/**
 * The platform's own select, styled like the inputs (keyboard, screen readers and mobile pickers for free). A `dir`
 * is set on its wrapper, so the select's padding and the chevron follow the same direction; `className` (a width, a
 * height) sizes the wrapper too, which the select fills, so the chevron stays inside its edge. `icon` stands inside
 * the other edge.
 */
export function NativeSelect({ className, children, dir, icon: Icon, ...props }: ComponentProps<'select'> & { icon?: LucideIcon }) {
  return (
    <div data-slot="select-box" className={cn('relative h-9 w-full min-w-0 max-sm:h-10', className)} dir={dir}>
      {Icon && <Icon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />}
      <select data-slot="select" className={cn('h-full appearance-none pe-9 [&>option]:bg-popover [&>option]:text-popover-foreground', Icon ? 'ps-9' : 'ps-3', fieldClasses)} {...props}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
    </div>
  );
}
