import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';

/** A list that is loading: a few grey rows (a round face and two lines each), and "Loading…" for a screen reader. */
export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-1 px-5 py-3" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex items-center gap-3 py-2.5">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="hidden h-3.5 w-24 sm:block" />
        </div>
      ))}
    </div>
  );
}

/**
 * A read that failed: why, and a retry. A read refused for want of the second
 * factor says so of the page; the write paths keep "This change needs…".
 */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const failure = asApiError(error);
  const secondFactor = failure.code === 'forbidden' && failure.reason === 'mfa_required';
  return (
    <Alert variant="destructive">
      <TriangleAlert aria-hidden="true" />
      <AlertTitle>{t('common.error.load')}</AlertTitle>
      <AlertDescription>
        <Worded text={(t, lang) => (secondFactor ? t('access.mfaRequiredRead') : problemText(failure, t, lang))} />
        <Button variant="outline" size="sm" className="mt-2 text-foreground" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          {t('common.retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
