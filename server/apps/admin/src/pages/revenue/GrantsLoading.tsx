import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';

/** The rows of a list of gifts while they are read: as tall as they will be, so nothing jumps. */
export function GrantsLoading({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-17 items-center gap-3.5 px-4 sm:px-5">
          <Skeleton className="size-11 rounded-full" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-48" />
          </span>
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** A list's foot: the next page, while there is one. */
export function More({ show, busy, onMore }: { show: boolean; busy: boolean; onMore: () => void }) {
  const { t } = useI18n();
  if (!show) return null;
  return (
    <div className="flex justify-center border-t px-4 py-3">
      <Button variant="ghost" onClick={onMore} disabled={busy}>
        <ChevronDown aria-hidden="true" />
        {t('common.loadMore')}
      </Button>
    </div>
  );
}
