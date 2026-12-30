import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

/** What a form seldom needs: its words alone, and the rest after a press. */
export function Fold({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group -my-2">
      <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm font-medium text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
        {label}
      </summary>
      <div className="pt-1 pb-2">{children}</div>
    </details>
  );
}
