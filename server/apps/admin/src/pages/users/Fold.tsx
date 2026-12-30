import { ChevronDown, type LucideIcon } from 'lucide-react';
import { useId, useState, type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/utils';

/**
 * A part of a card that opens on a press: its icon, its name and a line of
 * what is in it, the rest under it. What it holds is made (and asked of the
 * server) when it is first opened, and stays from then on.
 */
export function Fold({
  icon: Icon,
  title,
  hint,
  aside,
  open,
  onToggle,
  ref,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  hint?: ReactNode;
  /** At the end of its line, before the arrow (a count). */
  aside?: ReactNode;
  open: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const panelId = useId();
  const [made, setMade] = useState(open);
  if (open && !made) setMade(true);
  return (
    <section ref={ref} className="scroll-mt-32">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={made ? panelId : undefined}
          onClick={onToggle}
          className="flex min-h-16 w-full items-center gap-3.5 px-4 py-3 text-start transition-colors duration-160 ease-standard hover:bg-accent sm:px-5"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-secondary text-secondary-foreground [&_svg]:size-[18px]">
            <Icon aria-hidden="true" />
          </span>
          <span className="grid min-w-0 flex-1">
            <span className="text-[0.9375rem] leading-6 font-semibold">{title}</span>
            {hint && <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{hint}</span>}
          </span>
          {aside}
          <ChevronDown className={cn('size-5 shrink-0 text-muted-foreground transition-transform duration-240 ease-standard', open && 'rotate-180')} aria-hidden="true" />
        </button>
      </h2>
      {made && (
        <div id={panelId} hidden={!open} className="animate-in border-t duration-240 ease-enter fade-in-0">
          {children}
        </div>
      )}
    </section>
  );
}

/** A card of such parts, a hairline between them. */
export function Folds({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('divide-y overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card', className)}>{children}</div>;
}
