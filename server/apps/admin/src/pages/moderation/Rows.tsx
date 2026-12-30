import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

/** The pieces of the review place's lists: one card, a row a thing. */

export function RowsBox({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <section className={cn('min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card', className)}>{children}</section>;
}

/** The list's own shape while it is read (a fast answer shows none of it). */
export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className="min-w-0 animate-in divide-y overflow-hidden rounded-2xl border bg-card shadow-card fill-mode-both delay-150 duration-240 fade-in-0">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex min-h-[4.5rem] items-center gap-3.5 px-4 py-3 sm:px-5">
          <Skeleton className="size-10 rounded-full" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-3/5 rounded-md" />
            <Skeleton className="h-3 w-2/5 rounded-md" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** The way to the older ones, under the list. */
export function LoadMore({ list }: { list: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => Promise<unknown> } }) {
  const { t } = useI18n();
  if (!list.hasNextPage) return null;
  return (
    <Button variant="outline" className="mx-auto" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
      <ChevronDown aria-hidden="true" />
      {t('common.loadMore')}
    </Button>
  );
}

/**
 * A thing that is read and dealt with where it stands: the face or the
 * picture of what it is about, a sentence, what else is known of it, and
 * what can be done at the end of the row (on a phone under it, as wide as
 * the row, where a thumb is).
 */
export function PlainRow({ face, sentence, children, actions, over = false }: { face: ReactNode; sentence: ReactNode; children?: ReactNode; actions?: ReactNode; over?: boolean }) {
  return (
    <li className="grid gap-3 px-4 py-4 sm:flex sm:items-center sm:gap-5 sm:px-5">
      <div className="flex min-w-0 flex-1 gap-3.5">
        <span className={cn('shrink-0', over && 'opacity-60')}>{face}</span>
        <div className="grid min-w-0 flex-1 content-center gap-0.5">
          <p className={cn('text-[0.9375rem] leading-6 font-semibold text-pretty', over && 'text-muted-foreground')}>{sentence}</p>
          {children}
        </div>
      </div>
      {actions && <div className="flex shrink-0 gap-2 max-sm:*:h-11 max-sm:*:flex-1">{actions}</div>}
    </li>
  );
}
