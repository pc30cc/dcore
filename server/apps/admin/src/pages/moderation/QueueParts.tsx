import { Inbox, RotateCw, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import type { Tone } from '@/components/ui/icon-chip';
import { Kbd as KeyCap } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useSingleKeys } from '@/lib/singleKeys';
import { cn } from '@/lib/utils';

/** The pieces the moderation pages share: a key's cap, the refresh button, the empty states, the position read aloud. */

/** A queue's item as a card (a person's texts, a new profile); the one A and R decide is marked with the accent. */
export const QUEUE_CARD = 'relative grid min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card transition-shadow';
/** The current item: an accent hairline, a lift and a bar on its starting edge (right in Persian). */
export const QUEUE_CARD_CURRENT = 'border-primary-line shadow-raised ring-1 ring-primary-line before:absolute before:inset-y-0 before:start-0 before:w-[3px] before:bg-primary';

/**
 * A shortcut's key on a button or in a hint. Keys go by position: on a
 * Persian layout A and R type ش and ق, which the tooltip says. `inline`
 * draws it in the ink of the button it sits on (a cap on a filled button).
 */
export function Kbd({ children, className, inline = false }: { children: ReactNode; className?: string; inline?: boolean }) {
  const { t } = useI18n();
  // Turned off in the account menu: the buttons show no key.
  if (!useSingleKeys()) return null;
  return (
    <span aria-hidden="true" title={t('queue.keys.hint')} className="inline-flex">
      <KeyCap className={cn(inline && 'bg-transparent text-current shadow-[inset_0_0_0_1px_currentColor]', className)}>{children}</KeyCap>
    </span>
  );
}

/**
 * A queue's keys as caps (J and K move, A approves, R rejects, each where offered); the full sentence for a screen
 * reader. `keep`: A leaves what is already approved as it is (the photos looked at again).
 */
export function QueueKeysHint({ approve = true, reject = true, keep = false, className }: { approve?: boolean; reject?: boolean; keep?: boolean; className?: string }) {
  const { t } = useI18n();
  if (!useSingleKeys()) return null;
  return (
    <p className={cn('items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground', className)}>
      <span className="sr-only">{t(keep ? 'photos.keys.hint' : 'queue.keys.hint')}</span>
      <span aria-hidden="true" className="inline-flex items-center gap-1.5">
        <KeyCap>J</KeyCap>
        <KeyCap>K</KeyCap>
        {t('palette.keys.move')}
      </span>
      {approve && (
        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
          <KeyCap>A</KeyCap>
          {t(keep ? 'photos.keep' : 'queue.approve')}
        </span>
      )}
      {reject && (
        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
          <KeyCap>R</KeyCap>
          {t('queue.reject')}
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

/** Nothing waiting in a queue: a quiet card with an icon and the line that says so. */
export function EmptyQueue({ text, icon = Inbox, tone = 'neutral' }: { text?: string | undefined; icon?: LucideIcon; tone?: Tone }) {
  const { t } = useI18n();
  return (
    <Card className="py-0">
      <EmptyState icon={icon} tone={tone} title={text ?? t('queue.empty')} />
    </Card>
  );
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
