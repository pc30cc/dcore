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
 * KLIPY (`https://api.klipy.com/api/v1/<key>/gifs/{search,trending}`):
 * pages are numbered (`page`, `per_page` 8-50, `has_next`). Each item's
 * `file` holds sizes `hd`, `md`, `sm`, `xs`, each with `gif`, `webp`, `jpg`,
 * `mp4`, `webm` renditions `{ url, width, height, size }`. The animation is
 * the smallest-but-one WebP (`sm`, else `xs`, else `md`) within 1 MB, else a
 * GIF of those sizes; the still is the matching first-frame JPEG. Items that
 * are not GIFs (`type` other than `gif`, such as ads) are skipped.
 */

const API = 'https://api.klipy.com/api/v1';
const HOSTS = ['static.klipy.com'] as const;
const PER_PAGE_MIN = 8;

const renditionSchema = z.looseObject({ url: z.unknown().optional(), width: z.unknown().optional(), height: z.unknown().optional(), size: z.unknown().optional() }).optional();
const sizeSchema = z.looseObject({ gif: renditionSchema, webp: renditionSchema, jpg: renditionSchema }).optional();
const itemSchema = z.looseObject({
  id: z.unknown().optional(),
  slug: z.unknown().optional(),
  type: z.unknown().optional(),
  file: z.looseObject({ hd: sizeSchema, md: sizeSchema, sm: sizeSchema, xs: sizeSchema }).optional(),
});
const answerSchema = z.looseObject({
  result: z.literal(true),
  data: z.looseObject({
    data: z.array(z.unknown()),
    current_page: z.number().int().min(1).optional(),
    has_next: z.boolean().optional(),
  }),
});

type Size = z.infer<typeof sizeSchema>;

function rendition(value: z.infer<typeof renditionSchema>): Rendition | null {
  if (!value) return null;
  const url = allowedUrl(value['url'], HOSTS);
  const w = sideOf(value['width']);
  const h = sideOf(value['height']);
  return url && w && h ? { url, w, h, bytes: bytesOf(value['size']) } : null;
}

export function klipyItem(raw: unknown): GifSource | null {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  if (item.type !== undefined && item.type !== 'gif') return null;
  const id = prefixedId('kl', item.id) ?? prefixedId('kl', item.slug);
  if (!id || !item.file) return null;
  const sizes: Size[] = [item.file.sm, item.file.xs, item.file.md];
  const anim = firstWithin([...sizes.map((s) => rendition(s?.webp)), ...sizes.map((s) => rendition(s?.gif))], GIF_ANIM_MAX_BYTES);
  const still = firstWithin(sizes.map((s) => rendition(s?.jpg)), GIF_ANIM_MAX_BYTES);
  if (!anim || !still) return null;
  return { id, w: anim.w, h: anim.h, still: still.url, anim: anim.url };
}

export const klipyAdapter: GifAdapterImpl = {
  name: 'klipy',
  prefix: 'kl',
  attribution: 'Powered by KLIPY',
  hosts: HOSTS,
  async search(request, http) {
    const page = request.cursor !== null && /^[1-9][0-9]{0,5}$/.test(request.cursor) ? Number(request.cursor) : 1;
    const url = new URL(`${API}/${encodeURIComponent(request.apiKey)}/gifs/${request.q === null ? 'trending' : 'search'}`);
    if (request.q !== null) url.searchParams.set('q', request.q);
    url.searchParams.set('page', String(page));
    // The provider's smallest page is 8: a smaller limit is cut here (the rest of that page is not shown).
    url.searchParams.set('per_page', String(Math.max(PER_PAGE_MIN, request.limit)));
    url.searchParams.set('customer_id', request.client);
    url.searchParams.set('content_filter', contentFilterOf(request.rating));
    url.searchParams.set('format_filter', 'webp,gif,jpg');
    if (request.locale) url.searchParams.set('locale', request.locale);
    const answer = envelope(answerSchema, await getJson(url, http));
    const items = answer.data.data.map(klipyItem).filter((item): item is GifSource => item !== null).slice(0, request.limit);
    const current = answer.data.current_page ?? page;
    return { items, next: answer.data.has_next === true ? String(current + 1) : null };
  },
};
