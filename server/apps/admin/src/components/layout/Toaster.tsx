import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { dismissToast, holdToast, subscribeToasts, toastList } from '@/lib/toast';
import { cn } from '@/lib/utils';

const icons = { success: CircleCheck, error: CircleAlert, info: Info } as const;

/**
 * The notices, worded on each render in the panel's language: their text
 * takes the panel's direction, and the values in it (a name, an API
 * detail) are isolated in <bdi>s so that one in the other script keeps its
 * own. One that can be acted on (take it back) stays while somebody is at it.
 * They stand at the foot of the screen; on a phone at its head over a
 * talk and over a sheet, for what is written and pressed is at the foot. A
 * press on one is for it alone: a dialog under it, with what is typed in it,
 * does not take it for a press outside and close.
 */
export function Toaster() {
  const { t } = useI18n();
  const toasts = useSyncExternalStore(subscribeToasts, toastList, toastList);
  return (
    <div
      aria-live="polite"
      role="status"
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        'pointer-events-none fixed inset-x-0 bottom-[calc(var(--shell-foot,0px)+1rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 sm:items-end sm:pe-6',
        'max-lg:[:root:has([data-slot=talk]):not(:has([role=dialog]))_&]:top-[calc(var(--shell-head)+5.25rem)] max-lg:[:root:has([data-slot=talk]):not(:has([role=dialog]))_&]:bottom-auto',
        'max-sm:[:root:has([data-slot=dialog-content][data-state=open])_&]:top-[calc(0.75rem+env(safe-area-inset-top))] max-sm:[:root:has([data-slot=dialog-content][data-state=open])_&]:bottom-auto',
      )}
    >
      {toasts.map((toast) => {
        const Icon = icons[toast.tone];
        const { action } = toast;
        return (
          <div
            key={toast.id}
            // Under a finger, the pointer or the keyboard it stays, until all of them have left it.
            onPointerEnter={() => holdToast(toast.id, true)}
            onPointerLeave={({ currentTarget }) => !currentTarget.contains(document.activeElement) && holdToast(toast.id, false)}
            onFocus={() => holdToast(toast.id, true)}
            onBlur={({ currentTarget, relatedTarget }) => !currentTarget.contains(relatedTarget) && holdToast(toast.id, false)}
            className={cn(
              'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-float animate-in fade-in-0 slide-in-from-bottom-2',
              action && 'items-center',
            )}
          >
            <Icon className={cn('size-4 shrink-0', !action && 'mt-0.5', toast.tone === 'success' && 'text-success-dot', toast.tone === 'error' && 'text-destructive')} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <Worded text={toast.text} />
            </span>
            {action && (
              <button
                type="button"
                onClick={() => {
                  dismissToast(toast.id);
                  action.run();
                }}
                className="-my-1 min-h-8 shrink-0 rounded-md px-2 font-semibold text-primary transition-colors duration-160 ease-standard hover:bg-primary-soft max-sm:min-h-10"
              >
                <Worded text={action.text} />
              </button>
            )}
            <button type="button" onClick={() => dismissToast(toast.id)} className="-m-1 grid shrink-0 place-items-center rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-10 max-sm:-my-2 max-sm:-me-2" aria-label={t('common.close')}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
