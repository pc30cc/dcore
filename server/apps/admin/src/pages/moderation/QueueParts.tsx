import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useSingleKeys } from '@/lib/singleKeys';
import { cn } from '@/lib/utils';

/** The pieces the review pages share: the keys' hint, the refresh button, an empty list's line, the position read aloud. */

/** The keys no button of the page wears: J and K move, Z takes the last press back (`undo`: who decides). The full sentence is for a screen reader. */
export function QueueKeysHint({ undo, className }: { undo: boolean; className?: string }) {
  const { t } = useI18n();
  if (!useSingleKeys()) return null;
  return (
    <p className={cn('items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground', className)}>
      <span className="sr-only">{t('queue.keys.hint')}</span>
      <span aria-hidden="true" className="inline-flex items-center gap-1.5">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd>
        {t('palette.keys.move')}
      </span>
      {undo && (
        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
          <Kbd>Z</Kbd>
          {t('queue.undo')}
        </span>
      )}
    </p>
  );
}

export function RefreshButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  const { t } = useI18n();
  return (
    <Button variant="outline" size="icon" onClick={onClick} disabled={busy} aria-label={t('queue.refresh')} title={t('queue.refresh')}>
      <RotateCw className={cn(busy && 'animate-spin')} aria-hidden="true" />
    </Button>
  );
}

/** Nothing to list: one muted line (another area's list that keeps its own look). */
export function EmptyLine({ text }: { text: string }) {
  return <p className="px-4 py-10 text-center text-sm text-muted-foreground">{text}</p>;
}

/** The position for the eye, in the page header (the live region below says it to a screen reader). */
export function QueueProgress({ text }: { text: string }) {
  return (
    <span className="text-[0.8125rem] font-medium text-secondary-foreground tabular-nums" aria-hidden="true">
      {text}
    </span>
  );
}

/** The position, read when the focus moves (a polite live region); after a decision, what was done comes first. */
export function QueuePosition({ text, done }: { text: string; done?: string | null | undefined }) {
  return (
    <p className="sr-only" aria-live="polite" aria-atomic="true">
      {done ? `${done} ${text}` : text}
    </p>
  );
}
