import type { ControlId } from '@app/shared';
import { useContext, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { glyphs, type GlyphName, type GlyphShape } from './glyphs';
import { glyphStops, type LookName } from './look';
import { BadgesContext, isLooked, LookedContext, type Looked } from './looked';

/** One of the app's icons, in the ink of the words round it or a gradient of the look. */
export function Glyph({ name, size = 24, paint, className, style }: { name: GlyphName; size?: number; paint?: { look: LookName; token: 'tabactiveicon' | 'verified' }; className?: string; style?: CSSProperties }) {
  const id = useId();
  const shape: GlyphShape = glyphs[name];
  const ink = paint ? `url(#${id})` : 'currentColor';
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={cn('shrink-0', shape.mirror && '-scale-x-100', className)} style={style}>
      {paint && (
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          {glyphStops(paint.look, paint.token).map(({ at, colour }) => (
            <stop key={at} offset={at} stopColor={colour} />
          ))}
        </linearGradient>
      )}
      {shape.fill?.map((d) => (
        <path key={d} d={d} fill={ink} fillRule="evenodd" />
      ))}
      {shape.line?.map((d) => (
        <path key={d} d={d} fill="none" stroke={ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

export type TypeRole = 'display' | 'h1' | 'h2' | 'h3' | 'quote' | 'bodylg' | 'body' | 'bodystrong' | 'bodysm' | 'label' | 'labelsm' | 'section' | 'caption' | 'captionstrong' | 'chipstrong' | 'number' | 'namephoto' | 'namephotoage';

/** Words in one of the app's type roles. */
export function Words({ role = 'body', ink = 'text', className, style, children }: { role?: TypeRole; ink?: 'text' | 'text2' | 'text3' | 'onphoto' | 'onphoto2' | 'primary' | 'inherit'; className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <span className={cn('block', className)} style={{ font: `var(--l-${role}) var(--font-ui)`, color: ink === 'inherit' ? 'inherit' : `var(--l-${ink})`, ...style }}>
      {children}
    </span>
  );
}

/** A photo of the app's own, filling its box. */
export function Shot({ src, className, style, at = '50% 24%' }: { src: string; className?: string; style?: CSSProperties; at?: string }) {
  return <img src={src} alt="" decoding="async" draggable={false} className={cn('block size-full object-cover select-none', className)} style={{ objectPosition: at, ...style }} />;
}

/** A round button of the app with one icon in it. */
export function Disc({ glyph, size = 44, icon = 22, className, style }: { glyph: GlyphName; size?: number; icon?: number; className?: string; style?: CSSProperties }) {
  return (
    <span className={cn('grid shrink-0 place-items-center rounded-full', className)} style={{ width: size, height: size, ...style }}>
      <Glyph name={glyph} size={icon} />
    </span>
  );
}

const SEAL = 'M12 1.8l2.7 2 3.4-.1 1 3.2 2.8 1.9-1.1 3.2 1.1 3.2-2.8 1.9-1 3.2-3.4-.1-2.7 2-2.7-2-3.4.1-1-3.2-2.8-1.9 1.1-3.2-1.1-3.2 2.8-1.9 1-3.2 3.4.1z';

/** The verified mark behind a name; with a white `edge` it lies on a photo. Nothing while the face check is off, as in the app. */
export function Verified({ look, size = 20, edge = false }: { look: LookName; size?: number; edge?: boolean }) {
  const shown = useContext(BadgesContext);
  if (!shown) return null;
  const [first, last] = [glyphStops(look, 'verified')[0]!.colour, glyphStops(look, 'verified').at(-1)!.colour];
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className="shrink-0">
      <path d={SEAL} fill={`color-mix(in oklab, ${first}, ${last})`} {...(edge && { stroke: '#fff', strokeWidth: 2.4, strokeLinejoin: 'round', paintOrder: 'stroke' })} />
      <path d="M7.8 12.2l2.9 2.9 5.6-6" fill="none" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * A place on the phone that a control owns: a press on it leads to the
 * control's row, and while that row is being looked at the place wears the
 * accent's ring.
 */
export function Spot({
  id,
  part,
  also,
  round = 14,
  reach = 5,
  className,
  style,
  children,
}: {
  id: ControlId;
  part?: string;
  /** Another control that shows here too (a part of Home with a switch of its own). */
  also?: Looked;
  round?: number;
  reach?: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const looked = useContext(LookedContext);
  const on = isLooked(looked, id, part) || (also !== undefined && isLooked(looked, also.id, also.part));
  return (
    <div data-control={id} data-part={part} data-looked={on ? '' : undefined} className={cn('relative cursor-pointer', className)} style={style}>
      {children}
      {on && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute z-20 animate-in border-[3px] duration-240 ease-enter fade-in-0 zoom-in-[1.04]"
          style={{ inset: -reach, borderRadius: round + reach, borderColor: 'var(--primary)', boxShadow: '0 0 0 3px color-mix(in oklab, var(--primary) 22%, transparent)' }}
        />
      )}
    </div>
  );
}

/**
 * A row or column whose children (each with `data-flow`) glide to their new
 * places when their order changes, and come in softly when they are new.
 */
export function Flow({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const places = useRef<Map<string, { x: number; y: number }> | null>(null);
  useLayoutEffect(() => {
    const was = places.current;
    const now = new Map<string, { x: number; y: number }>();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || Boolean(box.current?.closest('[data-effects="still"]'));
    for (const child of box.current?.querySelectorAll<HTMLElement>(':scope > [data-flow]') ?? []) {
      const key = child.dataset['flow'] ?? '';
      const at = { x: child.offsetLeft, y: child.offsetTop };
      now.set(key, at);
      if (was === null || still || typeof child.animate !== 'function') continue;
      const before = was.get(key);
      if (!before) child.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE_ENTER });
      else if (before.x !== at.x || before.y !== at.y) child.animate([{ transform: `translate(${before.x - at.x}px, ${before.y - at.y}px)` }, { transform: 'none' }], { duration: 320, easing: EASE });
    }
    places.current = now;
  });
  return (
    <div ref={box} className={className} style={style}>
      {children}
    </div>
  );
}

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const EASE_ENTER = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
