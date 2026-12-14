import { z } from 'zod';
import { GIF_ID_PATTERN } from '../../api/gif.js';

/**
 * GIF messages and the GIF media route.
 *
 * A GIF message (kind 4) stores `<id> <w>x<h>` as its body; the wire's
 * `body` is the id and its `media` (`{ url, mime: "image/webp", w, h }`) is
 * built on read from the media origin, so a change of that host reaches
 * every message already sent. The files are served at
 * `<media origin>/gif/<id>/<still|anim>`.
 *
 * `gifm:<id>` (kv-cache) holds what an answer listed: the size and the
 * provider's still and animation URLs; a send and the media route read it.
 */

/** How long a listed GIF's meta is kept (30 days; a send refreshes it). */
export const GIF_META_TTL_SECONDS = 30 * 86_400;

export const gifVariants = ['still', 'anim'] as const;
export type GifVariant = (typeof gifVariants)[number];

const GIF_SIDE_MAX = 4096;
const side = z.number().int().min(1).max(GIF_SIDE_MAX);

/** `gifm:<id>`: width, height, the still's and the animation's source URLs. */
export const gifMetaSchema = z.object({ w: side, h: side, s: z.url({ protocol: /^https$/ }), a: z.url({ protocol: /^https$/ }) });
export type GifMeta = z.infer<typeof gifMetaSchema>;

/** A stored meta, or null when it is absent or does not parse. */
export function parseGifMeta(raw: string | null | undefined): GifMeta | null {
  if (!raw) return null;
  try {
    const parsed = gifMetaSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function encodeGifBody(id: string, w: number, h: number): string {
  return `${id} ${w}x${h}`;
}

const BODY = /^(\S+)(?: ([1-9][0-9]{0,3})x([1-9][0-9]{0,3}))?$/;

/** A stored GIF body: the id and, when it carries one, the size; null for anything else. */
export function decodeGifBody(body: string | null): { id: string; w?: number; h?: number } | null {
  if (body === null) return null;
  const match = BODY.exec(body);
  if (!match || !GIF_ID_PATTERN.test(match[1]!)) return null;
  if (match[2] === undefined) return { id: match[1]! };
  const w = Number(match[2]);
  const h = Number(match[3]);
  if (w > GIF_SIDE_MAX || h > GIF_SIDE_MAX) return { id: match[1]! };
  return { id: match[1]!, w, h };
}

/** The path of a GIF file on the media host. */
export function gifMediaPath(id: string, variant: GifVariant): string {
  return `/gif/${id}/${variant}`;
}

/** The URL of a GIF file: `<origin>/gif/<id>/<variant>` (`origin` without a trailing slash). */
export function gifMediaUrl(origin: string, id: string, variant: GifVariant): string {
  return `${origin}${gifMediaPath(id, variant)}`;
}
