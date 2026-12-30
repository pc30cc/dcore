import type { ReactNode } from 'react';

/**
 * What somebody wrote, with the words of the banned list marked where they
 * stand (`ranges`: start and end). No padding or weight on a mark: a part
 * of a Persian word keeps its joined letters.
 */
export function MarkedText({ text, ranges = [] }: { text: string; ranges?: readonly (readonly [number, number])[] | undefined }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="rounded-[4px] bg-warning-soft text-warning underline decoration-warning-dot decoration-2 underline-offset-[5px]">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
