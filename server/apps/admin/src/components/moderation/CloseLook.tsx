import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useI18n } from '@/i18n/useI18n';
import { OVERLAY } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { RefuseButton } from './Words';

/** One photo over the whole screen, as large as it goes; «Reject» is at the thumb here too. */
export function CloseLook({ url, title, onRefuse, onClose }: { url: string; title: string; onRefuse?: (() => void) | undefined; onClose: () => void }) {
  const { t, dir } = useI18n();
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY} />
        <DialogPrimitive.Content dir={dir} aria-describedby={undefined} className="fixed inset-0 z-50 grid animate-in grid-rows-[minmax(0,1fr)_auto] bg-black duration-200 fade-in-0">
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="min-h-0 cursor-zoom-out">
            <img src={url} alt={title} className="mx-auto size-full object-contain" />
          </button>
          <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {onRefuse ? <RefuseButton onPress={onRefuse} label={t('photos.reject.this')} className="h-11 bg-card px-5 text-foreground max-sm:h-11" /> : <span />}
            <Button type="button" variant="secondary" className="h-11 rounded-full px-5 max-sm:h-11" onClick={onClose}>
              <X aria-hidden="true" />
              {t('common.close')}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
