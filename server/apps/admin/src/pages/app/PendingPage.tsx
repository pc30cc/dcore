import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * A settings page before its form can show: the page's head stays where the
 * loaded page has it, and under it the skeleton rows in a card while the read
 * is on its way, or the error with its retry.
 */
export function PendingPage({
  title,
  description,
  width,
  query,
  rows = 6,
}: {
  title: string;
  description: string;
  /** The loaded page's own column width (`max-w-6xl`, every page's). */
  width: string;
  query: { isError: boolean; error: unknown; refetch: () => unknown };
  rows?: number;
}) {
  return (
    <div className={cn('mx-auto grid grid-cols-1 gap-6', width)}>
      <PageHeader title={title} description={description} />
      {query.isError ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Card className="gap-0 py-0" aria-busy="true">
          <TableSkeleton rows={rows} />
        </Card>
      )}
    </div>
  );
}
