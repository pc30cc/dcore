import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { IconChip, type Tone } from './icon-chip';

/** A white (ink in dark) surface on the canvas: a hairline, a breath of shadow, 14 px corners. */
export function Card({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn('flex min-w-0 flex-col gap-5 rounded-xl border bg-card py-5 text-card-foreground shadow-card', className)}
      {...props}
    />
  );
}

/** A card's heading block; with `border-b` it becomes a divided header. */
export function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-header" className={cn('grid auto-rows-min items-start gap-1 px-5 [.border-b]:pb-4', className)} {...props} />;
}

export function CardTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-title" className={cn('text-card-title font-semibold', className)} {...props} />;
}

export function CardDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-description" className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

export function CardContent({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-5', className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-footer" className={cn('flex items-center px-5 [.border-t]:pt-4', className)} {...props} />;
}

/**
 * The subtle header of a card that holds a list, a table or a chart (put it
 * in a `Card` with `gap-0 py-0`): an optional icon chip, the title (an h2),
 * a muted hint after it, and the card's own controls at the end, over a
 * hairline. The body follows in `CardBody` (or a flush list or table).
 */
export function CardHead({
  icon,
  tone = 'neutral',
  title,
  hint,
  actions,
  className,
}: {
  icon?: LucideIcon | undefined;
  tone?: Tone;
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div data-slot="card-head" className={cn('flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-5 py-3', className)}>
      {icon && <IconChip icon={icon} tone={tone} size="sm" />}
      <h2 data-slot="card-title" className="text-card-title min-w-0 font-semibold">
        {title}
      </h2>
      {hint && <span className="text-[0.8125rem] text-muted-foreground">{hint}</span>}
      {actions && <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A card's padded body under a `CardHead`. */
export function CardBody({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-body" className={cn('px-5 pt-4 pb-5', className)} {...props} />;
}
