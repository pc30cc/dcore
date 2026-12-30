import { useId } from 'react';
import { cn } from '@/lib/utils';

const WIDTH = 120;
const HEIGHT = 36;
/** Room for the line's own width and the last day's dot. */
const PAD = 4;

/**
 * A line of two weeks beside a figure: which way it goes, nothing more. It
 * runs from the older days on the left to the newest on the right, as every
 * chart of the panel does in every language; a day without a figure is
 * stepped over. Decorative: the words under the figure say the change.
 */
export function Spark({ values, className }: { values: readonly (number | null)[]; className?: string }) {
  const id = useId();
  const known = values.flatMap((value, index) => (value === null ? [] : [{ value, index }]));
  if (known.length < 2) return null;
  const top = Math.max(...known.map(({ value }) => value));
  const low = Math.min(...known.map(({ value }) => value));
  const points = known.map(({ value, index }) => {
    const x = PAD + (index * (WIDTH - 2 * PAD)) / (values.length - 1);
    const y = top === low ? HEIGHT / 2 : PAD + (HEIGHT - 2 * PAD) * (1 - (value - low) / (top - low));
    return [x, y] as const;
  });
  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return (
    <svg aria-hidden="true" data-slot="spark" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={cn('h-9 w-24 shrink-0 overflow-visible text-primary', className)}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.2" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line}L${last[0].toFixed(1)} ${HEIGHT}L${first[0].toFixed(1)} ${HEIGHT}Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="2.75" fill="currentColor" />
    </svg>
  );
}
