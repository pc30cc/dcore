import { useI18n } from '@/i18n/useI18n';
import { waitingNumber, type Waiting } from '@/lib/waiting';
import { cn } from '@/lib/utils';

/**
 * How many things wait behind a name of the menu: the number for the eye,
 * the words for a screen reader. Red when something among them does not
 * wait for its turn.
 */
export function WaitingPill({ waiting, className }: { waiting: Waiting; className?: string }) {
  const { t, locale } = useI18n();
  const number = waitingNumber(waiting, locale);
  return (
    <span
      data-slot="waiting"
      className={cn(
        'inline-flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-bold',
        waiting.urgent ? 'bg-destructive-soft text-destructive' : 'bg-primary-soft text-primary',
        className,
      )}
    >
      <span aria-hidden="true">{number}</span>
      <span className="sr-only">{t(waiting.urgent ? 'frame.waiting.urgent' : 'frame.waiting', { n: number })}</span>
    </span>
  );
}
