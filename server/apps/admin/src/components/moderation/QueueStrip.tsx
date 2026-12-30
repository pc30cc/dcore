import { EyeOff, ImageOff } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { inlineScrollDelta, motionBehavior } from '@/lib/useSelectedInView';
import { cn } from '@/lib/utils';

export interface StripItem {
  id: string;
  /** Whose it is, its place and what the checks say of it, for a screen reader. */
  label: string;
  url: string | undefined;
  veiled: boolean;
  /** The checks flagged it for its content: a red point says it before it is opened. */
  flagged: boolean;
  /** A few characters over its foot (a clip's length). */
  foot?: string | undefined;
}

/**
 * The pictures of a queue: a strip of film under the one in question on a
 * phone, a grid beside it on a wide screen. One tab stop: the arrow keys
 * (Home and End too) move the focus and the choice together, so the item
 * with the keyboard focus is the one A and R decide; when that one leaves,
 * the focus goes on to the next. The chosen one is kept in sight. `tall`:
 * posters of clips; `side`: a small column beside a wide card.
 */
export function QueueStrip({ label, items, index, onSelect, tall = false, side = false }: { label: string; items: readonly StripItem[]; index: number; onSelect: (to: number) => void; tall?: boolean | undefined; side?: boolean | undefined }) {
  const { dir } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);
  /** The keyboard focus is in here, also while the item it was on leaves. */
  const inside = useRef(false);
  const chosen = items[index]?.id;

  useEffect(() => {
    const strip = list.current;
    const thumb = thumbs.current[index];
    if (!strip || !thumb) return;
    if (inside.current && !strip.contains(document.activeElement)) thumb.focus({ preventScroll: true });
    if (getComputedStyle(strip).display === 'grid') {
      thumb.scrollIntoView?.({ block: 'nearest', behavior: motionBehavior() });
      return;
    }
    const left = inlineScrollDelta(strip.getBoundingClientRect(), thumb.getBoundingClientRect());
    if (left !== 0) strip.scrollBy?.({ left, behavior: motionBehavior() });
  }, [chosen, index]);

  function select(to: number) {
    const next = Math.max(0, Math.min(to, items.length - 1));
    onSelect(next);
    thumbs.current[next]?.focus({ preventScroll: true });
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const columns = Math.max(1, getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').filter(Boolean).length);
    const moves: Record<string, number> = {
      [dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight']: index + 1,
      [dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft']: index - 1,
      ArrowDown: index + columns,
      ArrowUp: index - columns,
      Home: 0,
      End: items.length - 1,
    };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(to);
  }

  return (
    <ul
      ref={list}
      aria-label={label}
      onKeyDown={onKeyDown}
      onFocus={() => (inside.current = true)}
      onBlur={() => (inside.current = false)}
      className={cn('-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:mx-0 lg:grid lg:gap-3 lg:overflow-visible lg:p-0', side ? 'lg:grid-cols-3' : 'lg:grid-cols-4')}
    >
      {items.map((item, i) => (
        <li key={item.id} className="shrink-0">
          <button
            ref={(node) => {
              thumbs.current[i] = node;
            }}
            type="button"
            tabIndex={i === index ? 0 : -1}
            onClick={() => select(i)}
            onFocus={() => i !== index && onSelect(i)}
            aria-current={i === index ? 'true' : undefined}
            aria-label={item.label}
            className={cn(
              'relative block h-20 scroll-mt-20 scroll-mb-6 overflow-hidden rounded-lg bg-stage transition-[box-shadow,opacity] duration-160 ease-standard lg:h-auto lg:w-full lg:rounded-xl',
              tall ? 'w-12 lg:aspect-[9/16]' : 'w-16 lg:aspect-[4/5]',
              i === index ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : 'hover:opacity-85',
            )}
          >
            {item.url ? (
              <img src={item.url} alt="" loading="lazy" className={cn('size-full object-cover', item.veiled && 'scale-110 blur-xl')} />
            ) : (
              <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                <ImageOff className="size-5" strokeWidth={1.75} />
              </span>
            )}
            {item.url && item.veiled && (
              <span className="absolute inset-0 m-auto grid size-7 place-items-center rounded-full bg-black/40 text-white lg:size-9" aria-hidden="true">
                <EyeOff className="size-3.5 lg:size-4" strokeWidth={1.75} />
              </span>
            )}
            {item.foot && (
              <span className="absolute start-1.5 bottom-1.5 rounded-md bg-black/60 px-1.5 text-[0.6875rem] leading-5 font-medium text-white tabular-nums max-lg:start-0 max-lg:bottom-0 max-lg:w-full max-lg:rounded-none max-lg:px-0 max-lg:text-center" aria-hidden="true">
                {item.foot}
              </span>
            )}
            {item.flagged && <span className="absolute end-1.5 top-1.5 size-2.5 rounded-full bg-destructive-dot ring-2 ring-card lg:end-2 lg:top-2" aria-hidden="true" />}
          </button>
        </li>
      ))}
    </ul>
  );
}
