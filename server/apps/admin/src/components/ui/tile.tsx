import type { CSSProperties, ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { toneWash, type Tone } from './icon-chip';

/** How strong a tile's wash is at its corner (the text over it stays AA: test/contrast.test.ts). */
export const WASH_STRENGTH = 0.75;

/**
 * A very light wash of a tone in a tile's top start corner (right in
 * Persian, left in English). Put it first inside a `relative isolate
 * overflow-hidden` surface; decorative.
 */
export function Wash({ tone }: { tone: Tone }) {
  const colour = toneWash[tone];
  if (!colour) return null;
  const style: CSSProperties = { backgroundImage: `radial-gradient(closest-side, color-mix(in oklab, ${colour} ${WASH_STRENGTH * 100}%, transparent), transparent)` };
  return <span aria-hidden="true" data-slot="wash" className="pointer-events-none absolute -start-20 -top-24 -z-10 size-64 rounded-full" style={style} />;
}

/**
 * The one hero tile of a screen (the dashboard's people online now): the
 * brand's gradient with white text. Everything on it stays fully white
 * (sizes and weights make the hierarchy, never a lighter white); a pill on
 * it takes `bg-black/15`, a divider `border-white/30`. Its two rings are
 * the mark, drawn faintly in the end corner in a dark veil: where they pass
 * behind a label they deepen the gradient, so white text only gains
 * contrast (a light veil there took small labels under 4.5:1).
 */
/** One of the hero's rings (test/contrast.test.ts reads its veil). */
export const HERO_RING = 'pointer-events-none absolute -bottom-28 -z-10 size-72 rounded-full border-[28px] border-black/[0.07]';

export function HeroTile({ className, children, ...props }: ComponentProps<'section'>) {
  return (
    <section
      data-slot="hero-tile"
      className={cn(
        'relative isolate grid min-w-0 content-between gap-4 overflow-hidden rounded-2xl bg-brand-gradient p-5 shadow-[0_14px_34px_-16px_var(--gradient-mid)] sm:p-6',
        className,
      )}
      {...props}
    >
      <span aria-hidden="true" className={cn(HERO_RING, '-end-16')} />
      <span aria-hidden="true" className={cn(HERO_RING, '-end-36')} />
      {children}
    </section>
  );
}

const BAR: Readonly<Record<Tone, string>> = {
  neutral: 'bg-muted-foreground/50',
  violet: 'bg-tint-violet',
  pink: 'bg-tint-pink',
  red: 'bg-destructive-dot',
  green: 'bg-success-dot',
  amber: 'bg-warning-dot',
  blue: 'bg-info-dot',
};

/**
 * Parts of a whole as one thin bar (a provider's successes and failures):
 * each part its tone's colour, in order, on a quiet track. Decorative: the
 * figures beside it are the information.
 */
export function SplitBar({ parts, className }: { parts: readonly { value: number; tone: Tone }[]; className?: string }) {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  return (
    <div aria-hidden="true" data-slot="split-bar" className={cn('flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-accent', className)}>
      {total > 0 &&
        parts
          .filter((part) => part.value > 0)
          .map((part, index) => <span key={index} className={cn('h-full min-w-1 rounded-full', BAR[part.tone])} style={{ flexGrow: part.value, flexBasis: 0 }} />)}
    </div>
  );
}

/**
 * A tile's figure row: the value (headline digits) and something small at
 * its end (a sparkline, a pill). The figure is never cut: a size smaller on
 * a phone's narrow tile, and a line break before an ellipsis.
 */
export function TileValue({ value, aside, muted = false }: { value: ReactNode; aside?: ReactNode; muted?: boolean }) {
  return (
    <div className="flex min-w-0 items-end justify-between gap-3">
      <div data-slot="tile-value" className={cn('text-kpi min-w-0 break-words max-sm:text-2xl', muted && 'text-muted-foreground')}>
        {value}
      </div>
      {aside}
    </div>
  );
}
