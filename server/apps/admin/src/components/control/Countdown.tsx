import { useI18n } from '@/i18n/useI18n';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';

/** What is left of a time («۲:۴۱:۰۹»). A screen reader is told the moment it ends instead, beside it. */
export function Countdown({ leftMs, className }: { leftMs: number; className?: string }) {
  const { locale } = useI18n();
  return (
    <span aria-hidden="true" dir="ltr" className={cn('tabular-nums', className)}>
      {formatDuration(Math.floor(leftMs / 1_000), locale)}
    </span>
  );
}
