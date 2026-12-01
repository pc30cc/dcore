import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The colours an icon chip, a tile's wash and a bar take: a category
 * (violet people, pink likes and matches, red reports and failures) or a
 * state (green, amber, blue), and neutral (a hairline chip, no wash).
 */
export type Tone = 'neutral' | 'violet' | 'pink' | 'red' | 'green' | 'amber' | 'blue';

/** A tone's chip: its soft fill and its ink (AA in both themes). */
// eslint-disable-next-line react-refresh/only-export-components
export const toneChip: Readonly<Record<Tone, string>> = {
  neutral: 'bg-muted text-secondary-foreground ring-1 ring-inset ring-border',
  violet: 'bg-tint-violet-soft text-tint-violet',
  pink: 'bg-tint-pink-soft text-tint-pink',
  red: 'bg-destructive-soft text-destructive',
  green: 'bg-success-soft text-success',
  amber: 'bg-warning-soft text-warning',
  blue: 'bg-info-soft text-info',
};

/** A tone's wash: the soft fill a tile fades from at its top start corner (none for neutral). */
// eslint-disable-next-line react-refresh/only-export-components
export const toneWash: Readonly<Record<Tone, string | null>> = {
  neutral: null,
  violet: 'var(--tint-violet-soft)',
  pink: 'var(--tint-pink-soft)',
  red: 'var(--destructive-soft)',
  green: 'var(--success-soft)',
  amber: 'var(--warning-soft)',
  blue: 'var(--info-soft)',
};

const sizes = {
  sm: 'size-7 rounded-md [&>svg]:size-[15px]',
  md: 'size-8 rounded-[9px] [&>svg]:size-4',
  lg: 'size-10 rounded-xl [&>svg]:size-5',
} as const;

/**
 * An icon in a small rounded square of its tone: a card's heading, a tile,
 * a row of a list. Decorative: the words beside it say what it is. `mirror`
 * turns a direction-bearing glyph (undo, sign out) in a right-to-left page.
 */
export function IconChip({
  icon: Icon,
  tone = 'neutral',
  size = 'md',
  mirror = false,
  className,
}: {
  icon: LucideIcon;
  tone?: Tone;
  size?: keyof typeof sizes;
  mirror?: boolean;
  className?: string;
}) {
  return (
    <span data-slot="icon-chip" aria-hidden="true" className={cn('grid shrink-0 place-items-center', sizes[size], toneChip[tone], mirror && 'rtl:[&>svg]:-scale-x-100', className)}>
      <Icon strokeWidth={1.75} />
    </span>
  );
}
