import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { useSingleKeys } from '@/lib/singleKeys';
import type { ReasonOption } from './ReasonPicker';

/**
 * Why something is refused: one press on a reason refuses it, since the
 * press can be taken back for ten seconds. The keys 1 to 9 press the first
 * nine (by the key's place, so any keyboard layout works). `children` stand
 * over the reasons: what is refused, or the choice of its parts; while that
 * is not made (`ready` false) no reason can be pressed.
 */
export function ReasonSheet({
  title,
  description,
  reasons,
  ready = true,
  onChoose,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  reasons: readonly ReasonOption[];
  ready?: boolean;
  onChoose: (reason: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t, locale, dir } = useI18n();
  const keys = useSingleKeys();
  const latest = useRef(onChoose);
  const Go = dir === 'rtl' ? ChevronLeft : ChevronRight;
  useEffect(() => {
    latest.current = onChoose;
  });
  useEffect(() => {
    if (!ready || !keys) return;
    function onKey(event: KeyboardEvent) {
      if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const digit = /^Digit([1-9])$/.exec(event.code);
      const reason = digit && reasons[Number(digit[1]) - 1];
      if (!reason) return;
      event.preventDefault();
      latest.current(reason.value);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reasons, ready, keys]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="gap-4 sm:max-w-md"
        // No reason is pressed by an Enter meant for the page: the focus starts on the sheet itself.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? t('queue.refuse.hint')}</DialogDescription>
        </DialogHeader>
        {children}
        <ul className="-mx-2 grid" aria-label={t('queue.refuse.reasons')}>
          {reasons.map((reason, index) => (
            <li key={reason.value} className="border-t first:border-t-0">
              <button
                type="button"
                disabled={!ready}
                onClick={() => onChoose(reason.value)}
                className="group flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-start text-[0.9375rem] leading-6 font-medium transition-[color,background-color,opacity] duration-160 ease-standard hover:bg-destructive-soft hover:text-destructive disabled:pointer-events-none disabled:opacity-45"
              >
                <span className="min-w-0 flex-1">{reason.label}</span>
                {keys && index < 9 && <Kbd className="hidden lg:inline-grid">{formatNumber(index + 1, locale)}</Kbd>}
                <Go className="size-4 shrink-0 text-muted-foreground lg:hidden" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
