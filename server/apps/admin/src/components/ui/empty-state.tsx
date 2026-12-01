import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { IconChip, type Tone } from './icon-chip';

/**
 * Nothing to show: a quiet icon, one line that says so (`title`), an
 * optional sentence under it and an optional action. Centred in its card
 * or list; `compact` for a short list inside a card.
 */
export function EmptyState({
  icon,
  tone = 'neutral',
  title,
  body,
  action,
  compact = false,
  className,
}: {
  icon?: LucideIcon | undefined;
  tone?: Tone;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div data-slot="empty-state" className={cn('grid justify-items-center gap-2 text-center', compact ? 'px-4 py-6' : 'px-6 py-12', className)}>
      {icon && <IconChip icon={icon} tone={tone} size={compact ? 'md' : 'lg'} className="mb-1" />}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {body && <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{body}</p>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
