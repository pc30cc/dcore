import type { ComponentProps } from 'react';
import { DialogFooter } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** A form in a dialog, over its {@link SheetFooter}: a field gone to on a phone stops above the buttons, not behind them. */
export function SheetForm({ className, ...props }: ComponentProps<'form'>) {
  return <form className={cn('flex min-w-0 flex-col gap-5 max-sm:[&_:is(input,textarea,select,button)]:scroll-mb-28', className)} noValidate {...props} />;
}

/**
 * The buttons of a dialog. On a phone, where a dialog is a sheet, they stay
 * at its foot, at the thumb, however long the sheet is and while it is
 * typed in; what stands over them passes under their edge.
 */
export function SheetFooter({ className, ...props }: ComponentProps<typeof DialogFooter>) {
  return (
    <DialogFooter
      className={cn(
        // As wide as the sheet, and over the room it leaves at its foot: what is sticky stops at that room by itself.
        'max-sm:sticky max-sm:-bottom-(--room) max-sm:z-10 max-sm:-mx-6 max-sm:-mb-(--room) max-sm:bg-popover max-sm:px-6 max-sm:pb-(--room) max-sm:[--room:calc(1.25rem+env(safe-area-inset-bottom))]',
        // One row: the last button, which does it, takes what the way back leaves.
        'max-sm:flex-row max-sm:[&>button]:h-12 max-sm:[&>button:last-child]:flex-1',
        'max-sm:before:pointer-events-none max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:bottom-full max-sm:before:h-5 max-sm:before:bg-linear-to-t max-sm:before:from-popover max-sm:before:to-transparent',
        className,
      )}
      {...props}
    />
  );
}
