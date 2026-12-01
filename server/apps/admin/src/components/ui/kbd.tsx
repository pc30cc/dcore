import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A key cap (a shortcut's key), always left to right. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      dir="ltr"
      className={cn(
        'inline-grid h-5 min-w-5 place-items-center rounded-[5px] bg-card px-1 font-sans text-[0.6875rem] leading-none font-semibold text-secondary-foreground shadow-[inset_0_0_0_1px_var(--border),0_1px_0_var(--border-strong)]',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
