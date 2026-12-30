import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** One part of a complaint's story: its heading (with what belongs beside it at the end) and what it tells. */
export function Part({ title, end, className, children }: { title: string; end?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 rounded-2xl border bg-card px-4 pt-3.5 pb-5 text-card-foreground shadow-card sm:px-5', className)}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <h2 className="text-base leading-7 font-bold">{title}</h2>
        {end}
      </div>
      {children}
    </section>
  );
}

/** A quiet heading inside a part. */
export function Small({ children }: { children: ReactNode }) {
  return <h3 className="text-[0.8125rem] leading-6 font-medium text-muted-foreground">{children}</h3>;
}
