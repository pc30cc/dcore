import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { CardHead } from '@/components/ui/card';
import type { Tone } from '@/components/ui/icon-chip';
import { cn } from '@/lib/utils';

/**
 * A titled block of a page: a card with a subtle header (an optional icon
 * chip, the title as an h2, a muted hint, the block's actions at the end)
 * over a hairline, and its body. `flush` puts the body edge to edge (a
 * table, a divided list) instead of in the padded grid.
 */
export function SectionCard({
  title,
  icon,
  tone,
  hint,
  actions,
  flush = false,
  className,
  children,
}: {
  title: ReactNode;
  icon?: LucideIcon | undefined;
  tone?: Tone | undefined;
  hint?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-2xl border bg-card text-card-foreground shadow-card', flush && 'overflow-hidden', className)}>
      <CardHead icon={icon} tone={tone ?? 'neutral'} title={title} hint={hint} actions={actions} />
      {flush ? children : <div className="grid gap-4 px-5 pt-4 pb-5">{children}</div>}
    </section>
  );
}
