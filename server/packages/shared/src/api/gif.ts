import { z } from 'zod';
import { cursorSchema } from '../pagination.js';

/**
 * GIF search (`GET /v1/gifs`). The API asks the provider and serves the files
 * from the media host (`/gif/<id>/<still|anim>`), so the app never reaches
 * the provider. A GIF message sends the id (`kind: "gif"`, `body`).
 */

/** Two letters for the adapter, a colon, the provider's own id. */
export const GIF_ID_PATTERN = /^[a-z]{2}:[A-Za-z0-9_-]{1,64}$/;
export const gifIdSchema = z.string().regex(GIF_ID_PATTERN, 'must be a GIF id');

export const GIF_QUERY_MAX = 50;
export const GIF_PAGE_DEFAULT = 24;
export const GIF_PAGE_MAX = 30;

/** No `q`: trending. */
export const gifQuerySchema = z.object({
  q: z.string().trim().min(1).max(GIF_QUERY_MAX).optional(),
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(GIF_PAGE_MAX).default(GIF_PAGE_DEFAULT),
});
export type GifQuery = z.infer<typeof gifQuerySchema>;

export const gifItemSchema = z.object({
  id: gifIdSchema,
  w: z.number().int().min(1).max(4096),
  h: z.number().int().min(1).max(4096),
  /** A still webp. */
  still: z.url({ protocol: /^https$/ }),
  /** An animated webp, at most 1 MB. */
  anim: z.url({ protocol: /^https$/ }),
});
export type GifItem = z.infer<typeof gifItemSchema>;

export const gifPageSchema = z.object({
  items: z.array(gifItemSchema).max(GIF_PAGE_MAX),
  nextCursor: cursorSchema.optional(),
});
export type GifPage = z.infer<typeof gifPageSchema>;

/** `GET /v1/config`'s `gif`: on only while the switch is on and an adapter is in use. */
export const gifConfigSchema = z.object({
  enabled: z.boolean(),
  /** The provider's required credit line, plain text. */
  attribution: z.string().min(1).max(100).optional(),
});
export type GifConfig = z.infer<typeof gifConfigSchema>;
