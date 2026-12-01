import { cn } from '@/lib/utils';

/*
 * The mark's two rings and their overlap, drawn in the brand's gradient
 * stops (the solid primary when the brand has none) with the surface's
 * colour where they meet. Kept out of JSX as constants: they are geometry.
 */
const VIEW = '0 0 40 40';
const LENS = 'M20 10.202A11 11 0 0 1 20 29.798A11 11 0 0 1 20 10.202Z';
const START = 'var(--gradient-start)';
const END = 'var(--gradient-end)';
const SURFACE = 'var(--card)';

/** The brand's mark, decorative (the name beside it is the text). */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox={VIEW} aria-hidden="true" className={cn('size-[30px] shrink-0', className)}>
      <circle cx={15} cy={20} r={11} fill={START} />
      <circle cx={25} cy={20} r={11} fill={END} />
      <path d={LENS} fill={SURFACE} />
    </svg>
  );
}
