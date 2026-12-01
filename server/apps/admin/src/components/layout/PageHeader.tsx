import type { LucideIcon } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { setPageCrumb } from './pageCrumb';

/**
 * A page's head: an eyebrow (a way back, a section), the large title, what
 * the page is for, a line of facts under the title (`meta`, before the
 * actions on a phone), and its main actions at the end. `crumb` (a short
 * name: "Request", a person's name) ends the top bar's trail on a page
 * deeper than its section. `icon` is accepted for the callers' sake; the calm design draws no icon
 * by the title.
 */
export function PageHeader({
  title,
  description,
  meta,
  actions,
  eyebrow,
  crumb,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  /** The page's short name in the top bar's trail, after its section (a detail page). */
  crumb?: string | undefined;
}) {
  useEffect(() => {
    setPageCrumb(crumb ?? null);
    return () => setPageCrumb(null);
  }, [crumb]);
  return (
    <div data-slot="page-header" className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      {/* One shrinkable track: a long title truncates (or wraps, when the page asks) instead of widening the page. */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        {eyebrow && <div className="mb-0.5 text-[0.8125rem] font-medium text-muted-foreground">{eyebrow}</div>}
        <h1 className="text-page-title flex items-center gap-3 text-foreground">
          <span className="min-w-0 truncate">{title}</span>
        </h1>
        {description && <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>}
        {meta && <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-2 text-[0.8125rem] text-muted-foreground">{meta}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
