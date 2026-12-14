import { z } from 'zod';
import {
  allowedUrl,
  bytesOf,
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
 * GIPHY (`https://api.giphy.com/v1/gifs/{search,trending}`): offset pages
 * (`pagination { offset, count, total_count }`; the API takes offsets up to
 * 4999). Each item's `images` holds named renditions with sizes as strings;
 * the 200-pixel ones carry a WebP (`webp`, `webp_size`) beside the GIF
 * (`url`, `size`). The animation is the first WebP within 1 MB of
 * `fixed_width`, `fixed_width_small`, `fixed_height`, `fixed_height_small`,
 * else a GIF of those; the still is the matching `_still` rendition (a
 * one-frame GIF).
 */

const API = 'https://api.giphy.com/v1/gifs';
const HOSTS = ['media.giphy.com', 'media0.giphy.com', 'media1.giphy.com', 'media2.giphy.com', 'media3.giphy.com', 'media4.giphy.com', 'i.giphy.com'] as const;
const OFFSET_MAX = 4_999;
const ANIMATED = ['fixed_width', 'fixed_width_small', 'fixed_height', 'fixed_height_small'] as const;
const STILLS = ['fixed_width_still', 'fixed_width_small_still', 'fixed_height_still', 'fixed_height_small_still', 'downsized_still', 'original_still'] as const;

const imageSchema = z.looseObject({ url: z.unknown().optional(), width: z.unknown().optional(), height: z.unknown().optional(), size: z.unknown().optional(), webp: z.unknown().optional(), webp_size: z.unknown().optional() });
const itemSchema = z.looseObject({ id: z.unknown().optional(), type: z.unknown().optional(), images: z.record(z.string(), z.unknown()) });
const answerSchema = z.looseObject({
  data: z.array(z.unknown()),
  pagination: z.looseObject({ offset: z.number().int().min(0), count: z.number().int().min(0), total_count: z.number().int().min(0).optional() }).optional(),
});

function image(images: Record<string, unknown>, name: string): z.infer<typeof imageSchema> | null {
  const parsed = imageSchema.safeParse(images[name]);
  return parsed.success ? parsed.data : null;
}

function sized(url: unknown, w: unknown, h: unknown, bytes: unknown): Rendition | null {
  const checked = allowedUrl(url, HOSTS);
  const width = sideOf(w);
  const height = sideOf(h);
  return checked && width && height ? { url: checked, w: width, h: height, bytes: bytesOf(bytes) } : null;
}

export function giphyItem(raw: unknown): GifSource | null {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  if (item.type !== undefined && item.type !== 'gif') return null;
  const id = prefixedId('gp', item.id);
  if (!id) return null;
  const animated = ANIMATED.map((name) => image(item.images, name));
  const webp = animated.map((r) => (r ? sized(r.webp, r.width, r.height, r.webp_size) : null));
  const gif = animated.map((r) => (r ? sized(r.url, r.width, r.height, r.size) : null));
  const anim = firstWithin([...webp, ...gif], GIF_ANIM_MAX_BYTES);
  const still = firstWithin(
    STILLS.map((name) => {
      const r = image(item.images, name);
      return r ? sized(r.url, r.width, r.height, r.size) : null;
    }),
    GIF_ANIM_MAX_BYTES,
  );
  if (!anim || !still) return null;
  return { id, w: anim.w, h: anim.h, still: still.url, anim: anim.url };
}

/** The language GIPHY takes (`lang`): the tag's language part. */
function langOf(locale: string | null): string | null {
  return locale ? locale.slice(0, 2) : null;
}

export const giphyAdapter: GifAdapterImpl = {
  name: 'giphy',
  prefix: 'gp',
  attribution: 'Powered by GIPHY',
  hosts: HOSTS,
  async search(request, http) {
    const offset = request.cursor !== null && /^[0-9]{1,4}$/.test(request.cursor) ? Math.min(Number(request.cursor), OFFSET_MAX) : 0;
    const url = new URL(`${API}/${request.q === null ? 'trending' : 'search'}`);
    url.searchParams.set('api_key', request.apiKey);
    if (request.q !== null) url.searchParams.set('q', request.q);
    url.searchParams.set('limit', String(request.limit));
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('rating', request.rating);
    const lang = langOf(request.locale);
    if (lang && request.q !== null) url.searchParams.set('lang', lang);
    const answer = envelope(answerSchema, await getJson(url, http));
    const items = answer.data.map(giphyItem).filter((item): item is GifSource => item !== null);
    const page = answer.pagination;
    const after = page ? page.offset + page.count : offset + answer.data.length;
    const more = page?.total_count === undefined ? answer.data.length >= request.limit : after < page.total_count;
    return { items, next: more && answer.data.length > 0 && after <= OFFSET_MAX ? String(after) : null };
  },
};
