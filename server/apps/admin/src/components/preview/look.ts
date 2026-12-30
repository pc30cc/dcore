import neon from '@app/shared/look/neon.json';
import white from '@app/shared/look/white.json';
import type { CSSProperties } from 'react';

/**
 * The app's two looks as CSS: every colour, fill, shadow, radius and type
 * role of a template under its own name (`--l-text`, `--l-moneyfill`,
 * `--l-rcard`, `--l-h1`), from the numbers the app itself reports. The phone
 * of the preview wears one of them, so it is drawn in the app's own hand and
 * follows the app when its look changes.
 */

export type LookName = 'white' | 'neon';

type Rgba = readonly [number, number, number, number];
type Stop = readonly [number, Rgba];
interface Shadow {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: Rgba;
  inset: boolean;
}

const looks: Readonly<Record<LookName, Readonly<Record<string, unknown>>>> = { white, neon };

const colour = (c: Rgba) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${Math.round(c[3] * 1000) / 1000})`;
const isColour = (v: unknown): v is Rgba => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number');
const stops = (list: readonly Stop[]) => list.map(([at, c]) => `${colour(c)} ${Math.round(at * 1000) / 10}%`).join(', ');

/** One value of a look as CSS; null for what CSS has no use for (names, switches, icon gradients). */
function css(name: string, value: unknown): string | null {
  if (isColour(value)) return colour(value);
  if (typeof value === 'number') return `${value}px`;
  if (Array.isArray(value)) {
    const shadows = value as readonly Shadow[];
    return shadows.length === 0 ? 'none' : shadows.map((s) => `${s.inset ? 'inset ' : ''}${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${colour(s.color)}`).join(', ');
  }
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { solid?: Rgba; linear?: number; stops?: readonly Stop[]; weight?: number; size?: number; lineHeight?: number };
  if (v.solid) return colour(v.solid);
  if (v.linear !== undefined && v.stops) return `linear-gradient(${v.linear}deg, ${stops(v.stops)})`;
  if (name.startsWith('type') && v.size !== undefined) return `${v.weight ?? 400} ${v.size}px/${v.lineHeight ?? v.size * 1.6}px`;
  return null;
}

function variables(look: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(look)) {
    if (name.startsWith('tint')) {
      const tint = value as { fill: Rgba; ink: Rgba };
      out[`--l-${name}`] = colour(tint.fill);
      out[`--l-${name}-ink`] = colour(tint.ink);
      continue;
    }
    const written = css(name, value);
    if (written !== null) out[`--l-${name.replace(/^type/, '')}`] = written;
  }
  return out;
}

const styles: Partial<Record<LookName, CSSProperties>> = {};

/** The look as inline custom properties, for the phone's root. */
export function lookStyle(name: LookName): CSSProperties {
  return (styles[name] ??= variables(looks[name]) as CSSProperties);
}

/** The stops of a gradient the app paints a glyph with (the chosen tab, the verified mark), start to end. */
export function glyphStops(name: LookName, token: 'tabactiveicon' | 'verified'): readonly { at: number; colour: string }[] {
  const value = looks[name][token] as { icon?: readonly Stop[]; solid?: Rgba };
  if (value.icon) return value.icon.map(([at, c]) => ({ at, colour: colour(c) }));
  const solid = colour(value.solid ?? [91, 47, 217, 1]);
  return [
    { at: 0, colour: solid },
    { at: 1, colour: solid },
  ];
}

/** The festive ground behind what is paid for and the day's poem: four soft lights over a deep violet, as the app draws them. */
export function auroraStyle(name: LookName, lights?: readonly [string, string]): CSSProperties {
  const dark = name === 'neon';
  const [start, mid, end] = lights ? [lights[0], `color-mix(in oklab, ${lights[0]}, ${lights[1]})`, lights[1]] : (dark ? ['#7b2bff', '#c21fd0', '#e0157a'] : ['#5b2fd9', '#9a2ec4', '#d12e8c']);
  const ground = `color-mix(in oklab, ${start} ${dark ? 36 : 82}%, #000)`;
  const light = (c: string, x: number, y: number, reach: number, strength: number) => `radial-gradient(circle at ${x}% ${y}%, color-mix(in srgb, ${c} ${strength}%, transparent), color-mix(in srgb, ${c} ${Math.round(strength * 0.34)}%, transparent) ${Math.round(reach * 60)}%, transparent ${Math.round(reach * 100)}%)`;
  return {
    backgroundColor: ground,
    backgroundImage: [
      light(end, 4, 102, 0.86, dark ? 66 : 88),
      light(mid, 2, 0, 0.78, dark ? 62 : 92),
      light(start, 94, 12, 0.72, dark ? 72 : 100),
      light(start, 100, 98, 0.62, dark ? 60 : 70),
    ].join(', '),
  };
}
