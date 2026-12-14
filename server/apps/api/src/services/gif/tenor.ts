import { z } from 'zod';
import {
  allowedUrl,
  bytesOf,
  contentFilterOf,
  envelope,
  firstWithin,
  getJson,
  GIF_ANIM_MAX_BYTES,
  prefixedId,
  sideOf,
  type GifAdapterImpl,
  type GifSource,
  type Rendition,
} from './adapters.js';

/**
 * Tenor (`https://tenor.googleapis.com/v2/{search,featured}`): `pos`
 * pages (`next`, empty at the end). Each result's `media_formats` maps a
 * format name to `{ url, dims: [w, h], size }`. The animation is the first
 * of `tinywebp`, `webp`, `nanowebp` within 1 MB, else `tinygif`; the still
 * is the first-frame preview (`tinygifpreview`, `gifpreview`,
 * `nanogifpreview`, `preview`).
 */

const API = 'https://tenor.googleapis.com/v2';
const HOSTS = ['media.tenor.com', 'media1.tenor.com', 'c.tenor.com'] as const;
const ANIMATED = ['tinywebp', 'webp', 'nanowebp', 'tinygif'] as const;
const STILLS = ['tinygifpreview', 'gifpreview', 'nanogifpreview', 'preview'] as const;
const MEDIA_FILTER = [...ANIMATED, ...STILLS].join(',');

const formatSchema = z.looseObject({ url: z.unknown().optional(), dims: z.array(z.unknown()).optional(), size: z.unknown().optional() });
const itemSchema = z.looseObject({ id: z.unknown().optional(), media_formats: z.record(z.string(), z.unknown()) });
const answerSchema = z.looseObject({ results: z.array(z.unknown()), next: z.string().optional() });

function format(formats: Record<string, unknown>, name: string): Rendition | null {
  const parsed = formatSchema.safeParse(formats[name]);
  if (!parsed.success) return null;
  const url = allowedUrl(parsed.data.url, HOSTS);
  const w = sideOf(parsed.data.dims?.[0]);
  const h = sideOf(parsed.data.dims?.[1]);
  return url && w && h ? { url, w, h, bytes: bytesOf(parsed.data.size) } : null;
}

export function tenorItem(raw: unknown): GifSource | null {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  const id = prefixedId('tn', item.id);
  if (!id) return null;
  const anim = firstWithin(ANIMATED.map((name) => format(item.media_formats, name)), GIF_ANIM_MAX_BYTES);
  const still = firstWithin(STILLS.map((name) => format(item.media_formats, name)), GIF_ANIM_MAX_BYTES);
  if (!anim || !still) return null;
  return { id, w: anim.w, h: anim.h, still: still.url, anim: anim.url };
}

/** Tenor's locale form: `xx` or `xx_YY`. */
function localeOf(locale: string | null): string | null {
  return locale ? locale.replace('-', '_') : null;
}

export const tenorAdapter: GifAdapterImpl = {
  name: 'tenor',
  prefix: 'tn',
  attribution: 'Via Tenor',
  hosts: HOSTS,
  async search(request, http) {
    const url = new URL(`${API}/${request.q === null ? 'featured' : 'search'}`);
    url.searchParams.set('key', request.apiKey);
    if (request.q !== null) url.searchParams.set('q', request.q);
    url.searchParams.set('limit', String(request.limit));
    if (request.cursor !== null) url.searchParams.set('pos', request.cursor);
    url.searchParams.set('contentfilter', contentFilterOf(request.rating));
    url.searchParams.set('media_filter', MEDIA_FILTER);
    const locale = localeOf(request.locale);
    if (locale) url.searchParams.set('locale', locale);
    const answer = envelope(answerSchema, await getJson(url, http));
    const items = answer.results.map(tenorItem).filter((item): item is GifSource => item !== null);
    const next = answer.next && answer.next !== '0' && answer.results.length > 0 ? answer.next : null;
    return { items, next };
  },
};
