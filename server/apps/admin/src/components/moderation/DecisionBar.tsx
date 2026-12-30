import { Check, X, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useSingleKeys } from '@/lib/singleKeys';
import { cn } from '@/lib/utils';

export interface BarAction {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  icon?: LucideIcon;
}

/** A shortcut on a button of a wide screen; a phone has no keys, and an admin may have turned them off. */
function Shortcut({ children, inline = false }: { children: string; inline?: boolean }) {
  const { t } = useI18n();
  if (!useSingleKeys()) return null;
  return (
    <span aria-hidden="true" title={t('queue.keys.hint')} className="hidden lg:inline-flex">
      <Kbd className={cn(inline && 'bg-transparent text-current shadow-[inset_0_0_0_1px_currentColor]')}>{children}</Kbd>
    </span>
  );
}

const PRESS = 'h-[52px] min-w-0 rounded-xl px-3 text-base font-bold max-sm:h-[52px] lg:h-11 lg:rounded-lg lg:text-sm';

/**
 * The one place a review queue is decided from: no at the start, yes at the
 * end. On a phone it stands at the thumb, in the place of the bar of places
 * (index.css), however tall the photo over it is; on a wide screen it is
 * the foot of what it decides, and stays in sight there when that is long
 * (`sticky`). `note` is a line over the buttons: what still has to be
 * looked at. `other` is a third way out, between the two.
 */
export function DecisionBar({
  approve,
  reject,
  other,
  note,
  sticky = false,
}: {
  approve?: BarAction | undefined;
  reject?: BarAction | undefined;
  other?: BarAction | undefined;
  note?: ReactNode;
  sticky?: boolean;
}) {
  const { t } = useI18n();
  const Yes = approve?.icon ?? Check;
  const No = reject?.icon ?? X;
  const Other = other?.icon;
  /** Between a no and a yes the third way out is its icon alone: the two words that matter stand whole. */
  const small = other?.icon !== undefined && approve !== undefined && reject !== undefined;
  return (
    <div
      role="group"
      aria-label={t('queue.bar')}
      data-slot="decision-bar"
      data-noted={note === undefined ? undefined : ''}
      data-sticky={sticky ? '' : undefined}
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 border-t bg-card px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] text-card-foreground shadow-[0_-10px_28px_-20px_rgb(40_22_84/0.35)] lg:static lg:z-auto lg:px-5 lg:py-4 lg:shadow-none',
        sticky && 'lg:sticky lg:bottom-0 lg:z-10',
      )}
    >
      <div className={cn('mx-auto grid max-w-xl gap-2', sticky && 'lg:mx-0 lg:flex lg:max-w-none lg:items-center lg:justify-between lg:gap-6')}>
        {note !== undefined && <div className="flex min-h-6 items-center justify-center text-[0.8125rem] font-medium lg:justify-start">{note}</div>}
        <div className={cn('grid gap-2.5', small ? 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : 'auto-cols-fr grid-flow-col', sticky && 'lg:ms-auto lg:w-[26rem]')}>
          {reject && (
            <Button
              type="button"
              variant="outline"
              onClick={reject.onPress}
              disabled={reject.disabled}
              aria-keyshortcuts="R"
              className={cn(PRESS, 'border-destructive/45 text-destructive hover:bg-destructive-soft hover:text-destructive dark:bg-card dark:hover:bg-destructive-soft')}
            >
              <No aria-hidden="true" />
              <span className="truncate">{reject.label}</span>
              <Shortcut>R</Shortcut>
            </Button>
          )}
          {other && (
            <Button type="button" variant="outline" onClick={other.onPress} disabled={other.disabled} title={small ? other.label : undefined} className={cn(PRESS, small && 'w-14 px-0 lg:w-12')}>
              {Other && <Other aria-hidden="true" />}
              <span className={small ? 'sr-only' : 'truncate'}>{other.label}</span>
            </Button>
          )}
          {approve && (
            <Button type="button" gradient onClick={approve.onPress} disabled={approve.disabled} aria-keyshortcuts="A" className={PRESS}>
              <Yes aria-hidden="true" />
              <span className="truncate">{approve.label}</span>
              <Shortcut inline>A</Shortcut>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
