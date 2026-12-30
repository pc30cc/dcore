import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { cn } from '@/lib/utils';

/**
 * The foot of an editor page: whether something waits to be saved, or what
 * keeps it from being saved, and the page's own buttons beside it. It stays
 * in sight while the page scrolls. On a phone it is a card over the bar of
 * places, and the red line on it, where a thumb reaches it
 * (`--shell-foot`), and only while there is something to do with it; while
 * somebody types it comes down to the keyboard, and a press on it leaves the
 * field its focus until the press is over: losing it at once would bring the
 * bar of places back and lift the button from under the finger.
 */
export function SaveBar({ notice, dirty, children }: { notice: Wording | null; dirty: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div
      data-slot="save-bar"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        const typing = document.activeElement;
        if (typing instanceof HTMLElement && !event.currentTarget.contains(typing)) typing.blur();
      }}
      className={cn(
        'sticky bottom-[calc(var(--shell-foot,0px)+0.5rem+env(safe-area-inset-bottom))] z-20 -mx-1.5 rounded-3xl border bg-background/90 px-3 py-2.5 shadow-[0_14px_34px_-18px_rgb(40_22_84/0.45)] backdrop-blur lg:bottom-0 lg:-mx-8 lg:rounded-none lg:border-x-0 lg:border-b-0 lg:px-8 lg:py-3 lg:shadow-[0_-10px_24px_-18px_rgb(17_17_20/0.25)]',
        !dirty && !notice && 'max-lg:hidden',
      )}
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 max-sm:[&>button]:flex-1">
        <div className={cn('min-w-0 flex-1 text-sm', notice ? 'px-1.5 max-sm:basis-full lg:px-0' : 'max-sm:sr-only')} aria-live="polite">
          {notice ? (
            <span className="flex items-center gap-2 text-destructive">
              <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
              <Worded text={notice} />
            </span>
          ) : (
            <span className="text-muted-foreground">{dirty ? t('form.unsaved') : t('form.noChanges')}</span>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}
