import { cn } from '@/lib/utils';
import type { PlanLook } from './planText';

/** The round mark a plan wears in the app. */
export function PlanMark({ look, className }: { look: PlanLook; className?: string }) {
  const { icon: Icon, fill, ink } = look;
  return (
    <span
      aria-hidden="true"
      style={fill ? { background: fill, color: ink } : undefined}
      className={cn('grid size-11 shrink-0 place-items-center rounded-full [&_svg]:size-5', fill ? 'shadow-[0_6px_14px_-8px_rgb(17_17_20/0.5)]' : 'bg-secondary text-secondary-foreground', className)}
    >
      <Icon strokeWidth={2} />
    </span>
  );
}
