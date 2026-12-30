import { CircleX, Undo2 } from 'lucide-react';
import { useI18n } from '@/i18n/useI18n';
import { undo } from '@/lib/decisions';
import { cn } from '@/lib/utils';

/**
 * What was pressed on a thing, where the thing stands: it stays in its
 * place until its card or its page is left, with its own way back while
 * there is one (`back`: its `kind:id`).
 */

/** Under words, a clip of a face, a new profile. */
export function DecidedLine({ label, refused, back }: { label: string; refused: boolean; back: string | null }) {
  return (
    <div className={cn('flex min-h-11 items-center justify-between gap-2 rounded-xl border bg-card ps-3.5 pe-1 text-[0.8125rem] leading-6 font-semibold', refused ? 'text-destructive' : 'text-success')}>
      <span className="min-w-0 py-1.5">{label}</span>
      {back !== null && <Back of={back} />}
    </div>
  );
}

/** Over a photo or a clip. */
export function DecidedOver({ label, back }: { label: string; back: string | null }) {
  return (
    <div className="absolute inset-0 grid animate-in place-content-center justify-items-center gap-1.5 rounded-xl bg-card/80 p-3 text-center duration-240 ease-enter fade-in-0">
      <CircleX className="size-6 text-destructive" strokeWidth={1.75} aria-hidden="true" />
      <span className="text-[0.8125rem] leading-6 font-semibold text-destructive">{label}</span>
      {back !== null && <Back of={back} className="bg-card shadow-card" />}
    </div>
  );
}

function Back({ of, className }: { of: string; className?: string }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => undo(of)}
      className={cn('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-bold text-primary transition-colors duration-160 ease-standard hover:bg-primary-soft max-sm:h-10', className)}
    >
      <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
      {t('queue.undo')}
    </button>
  );
}
