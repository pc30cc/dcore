import type { UseQueryResult } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Card, CardHead } from '@/components/ui/card';
import type { ShownName } from '@/lib/system';
import { cn } from '@/lib/utils';

/**
 * A card of the jobs page: a subtle head (its chip, its title, an action at
 * the end) over its body, flush tables or a padded `CardBody`. A `section`,
 * so the page reads as one region per card.
 */
export function SystemCard({ title, icon, action, children, className }: { title: string; icon: LucideIcon; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('min-w-0', className)}>
      <Card className="gap-0 overflow-hidden py-0">
        <CardHead icon={icon} title={title} actions={action} />
        {children}
      </Card>
    </section>
  );
}

/**
 * A card's own read: grey rows while it loads, the error with a retry when
 * it has nothing to show, else its body (a failed poll keeps the last
 * answer, the page's header says so).
 */
export function CardQuery<T>({ query, rows = 3, children }: { query: UseQueryResult<T>; rows?: number; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isError)
    return (
      <div className="p-5">
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  return <TableSkeleton rows={rows} />;
}

/** A name as shown: words, or a code in mono read left to right. */
export function Shown({ value, className }: { value: ShownName; className?: string }) {
  if (!value.mono) return <span className={className}>{value.name}</span>;
  return (
    <span dir="ltr" className={cn('font-mono text-xs', className)}>
      {value.name}
    </span>
  );
}

/** A process's or a code's name, read left to right, cut with its whole value on hover. */
export function Code({ children, className }: { children: string; className?: string }) {
  return (
    <span dir="ltr" title={children} className={cn('min-w-0 truncate font-mono text-xs', className)}>
      {children}
    </span>
  );
}

/** A label and its value, in a definition list. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm font-medium">{children}</dd>
    </div>
  );
}

/** A table figure that needs a look: a soft pill in its tone (the figure itself is the information); any other one plain. */
export function Figure({ tone, children, className }: { tone: 'green' | 'amber' | 'red'; children: ReactNode; className?: string }) {
  if (tone === 'green') return <span className={className}>{children}</span>;
  return (
    <Badge variant={tone === 'red' ? 'destructive' : 'warning'} className={cn('min-w-7 font-semibold tabular-nums', className)}>
      {children}
    </Badge>
  );
}

/** A tone's ink for words beside a figure (amber or red; none for green). */
// eslint-disable-next-line react-refresh/only-export-components
export const TONE_TEXT = { green: '', amber: 'font-medium text-warning', red: 'font-medium text-destructive' } as const;
