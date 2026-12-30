import { Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

/**
 * The one place a page's changes are published from: a glass capsule over
 * the foot of the page that is there only while something waits. It says how
 * many changes there are, drops them, or opens the look at them before they
 * go out. `onPreview` adds the phone that wears them, for a page without room
 * for it beside. The page under it leaves room for it (`pb-28`). While
 * somebody types on a phone it stands where the bar of places was, so a
 * press leaves the field its focus: losing it at once would bring the bar
 * back and lift the capsule from under the finger.
 */
export function SaveCapsule({ count, onDrop, onReview, onPreview, note }: { count: number; onDrop: () => void; onReview: () => void; onPreview?: (() => void) | undefined; note?: string | null }) {
  const { t } = useI18n();
  if (count === 0) return null;
  /** Lets go of the field first: what was typed there counts from then on. */
  const after = (act: () => void) => () => {
    const typing = document.activeElement;
    if (typing instanceof HTMLElement && !typing.closest('[data-slot="save-capsule"]')) typing.blur();
    act();
  };
  return (
    <div className="pointer-events-none fixed inset-x-3.5 bottom-[calc(var(--shell-foot,0px)+0.875rem+env(safe-area-inset-bottom))] z-30 flex justify-center lg:start-[264px] lg:end-0 lg:bottom-5">
      <div
        role="region"
        aria-label={t('controls.capsule.label')}
        data-slot="save-capsule"
        onMouseDown={(event) => event.preventDefault()}
        className="glass pointer-events-auto flex h-[60px] w-full max-w-xl animate-in items-center gap-1 rounded-full ps-5 pe-2 duration-240 ease-enter fade-in-0 slide-in-from-bottom-6 sm:h-16 sm:w-auto sm:gap-3 sm:ps-6 sm:pe-2.5"
      >
        <p aria-live="polite" className="grid min-w-0 leading-tight">
          <span className="truncate text-[0.9375rem] font-bold">{t('controls.capsule.count', { n: count })}</span>
          {note && <span className="truncate text-xs text-destructive">{note}</span>}
        </p>
        {onPreview && (
          <Button type="button" variant="ghost" size="icon" onClick={after(onPreview)} aria-label={t('controls.preview.open')} title={t('controls.preview.open')} className="ms-auto size-11 rounded-full text-secondary-foreground max-sm:size-11 [&_svg]:size-5">
            <Smartphone aria-hidden="true" />
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={after(onDrop)} className={cn('h-11 rounded-full px-3 font-semibold text-secondary-foreground max-sm:h-11 sm:px-4', !onPreview && 'ms-auto')}>
          {t('controls.capsule.drop')}
        </Button>
        <Button type="button" gradient onClick={after(onReview)} className="h-11 rounded-full px-5 font-bold max-sm:h-11 sm:px-6">
          {t('controls.capsule.review')}
        </Button>
      </div>
    </div>
  );
}
