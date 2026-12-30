import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { LoadError } from '@/components/QueryState';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { More } from '@/pages/revenue/GrantsLoading';
import { PageError } from '../chats/parts';

/** A row of a part of the record: tall enough for a thumb, its words at the start and its state at the end. */
export const ROW = 'flex min-h-16 items-center gap-3.5 px-4 py-3 sm:px-5';

/** What a read of a list says of itself. */
interface Read {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}
interface Pages extends Read {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
}

/** A part of the record as a list: while it is read, when that failed, when there is nothing in it, else its rows and the next page (or that it did not come). */
export function RecordList({ read, icon, empty, count, children }: { read: Read | Pages; icon: LucideIcon; empty: string; count: number; children: ReactNode }) {
  const { t } = useI18n();
  if (read.isPending)
    return (
      <div className="divide-y" aria-busy="true">
        <span className="sr-only">{t('common.loading')}</span>
        {[0, 1].map((i) => (
          <div key={i} aria-hidden="true" className={ROW}>
            <span className="grid flex-1 gap-2">
              <Skeleton className="h-3.5 w-40 max-w-full" />
              <Skeleton className="h-3 w-56 max-w-full" />
            </span>
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
        ))}
      </div>
    );
  if (read.isError && count === 0)
    return (
      <div className="p-4">
        <LoadError error={read.error} onRetry={() => void read.refetch()} />
      </div>
    );
  if (count === 0) return <EmptyState compact icon={icon} title={empty} />;
  return (
    <>
      <ul className="divide-y">{children}</ul>
      {read.isError && <PageError error={read.error} />}
      {'hasNextPage' in read && <More show={read.hasNextPage} busy={read.isFetchingNextPage} onMore={() => void read.fetchNextPage()} />}
    </>
  );
}
