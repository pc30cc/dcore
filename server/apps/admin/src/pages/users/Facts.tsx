import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

/** The facts of a card: a name at the start and its value at the end, a hairline between them. */
export function Facts({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn('grid px-4 py-1.5 text-sm sm:px-5', className)}>{children}</dl>;
}

/** One of them. A value too long for its line goes on in the next one; it is never cut. */
export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="shrink-0 text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium break-words">{children}</dd>
    </div>
  );
}

/** Facts side by side, each name over its value: for a wide place, where a line would be too long to read across. */
export function FactGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn('grid grid-cols-2 gap-x-4 gap-y-4 sm:gap-x-8', className)}>{children}</dl>;
}

/** One of them. `dir="auto"` for what somebody wrote: it keeps its own direction and lines, and stands where the others stand. */
export function FactCell({ label, dir, children }: { label: ReactNode; dir?: 'auto'; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-0.5">
      <dt className="flex flex-wrap items-center gap-2 text-[0.8125rem] leading-6 text-muted-foreground">{label}</dt>
      <dd dir={dir} className={cn('min-w-0 text-sm leading-6 font-medium break-words', dir && 'w-fit max-w-full whitespace-pre-wrap')}>
        {children}
      </dd>
    </div>
  );
}

/** A choice somebody made in the app, to be read: on, or off in a quieter ink. */
export function OnOff({ on }: { on: boolean }) {
  const { t } = useI18n();
  return <span className={on ? undefined : 'font-normal text-muted-foreground'}>{on ? t('details.on') : t('details.off')}</span>;
}
