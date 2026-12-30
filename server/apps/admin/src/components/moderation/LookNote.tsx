import { CircleCheck, Eye, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** Over the yes of a card: what still has to be looked at (`onPress` leads there), or, once it was, that it was. */
export function LookNote({ seen, icon: Icon = Eye, onPress, children }: { seen: boolean; icon?: LucideIcon; onPress?: (() => void) | undefined; children: ReactNode }) {
  if (seen)
    return (
      <span className="flex items-center gap-2 text-success">
        <CircleCheck className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
        {children}
      </span>
    );
  const inside = (
    <>
      <Icon className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
      {children}
    </>
  );
  if (!onPress) return <span className="flex items-center gap-2 text-warning">{inside}</span>;
  return (
    <button type="button" onClick={onPress} className="flex min-h-9 items-center gap-2 rounded-full px-3 text-warning transition-colors duration-160 ease-standard hover:bg-warning-soft max-sm:-my-2 max-sm:min-h-10 lg:-ms-3">
      {inside}
    </button>
  );
}
