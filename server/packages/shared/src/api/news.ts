import { z } from 'zod';
import { NEWS_LIST_MAX } from '../news.js';
import { idSchema, timeSchema } from './common.js';

/**
 * `GET /v1/devices/current/news`: what waits for this phone.
 *
 *     after   the last item the phone got; it and everything handed out before it is let go of
 */
export const newsQuerySchema = z.object({ after: idSchema.optional() });

/**
 * One push as the phone gets it: `data` is what FCM carries to a phone that
 * asks for its news (`pushDataSchema`: the type and its keys, and what the
 * app draws it from), `id` its id on both ways, `expiresAt` when it is of no
 * use any more. A phone ignores a `type` it does not know.
 */
export const newsItemSchema = z.object({
  id: idSchema,
  sentAt: timeSchema,
  expiresAt: timeSchema,
  data: z.record(z.string(), z.string()),
});
export type NewsItem = z.infer<typeof newsItemSchema>;

export const newsSchema = z.object({
  /** The server's clock, to measure `expiresAt` by when the phone's is wrong. */
  now: timeSchema,
  /** The seconds until the phone should ask again. */
  nextCheckSeconds: z.number().int().positive(),
  /** Oldest first. */
  items: z.array(newsItemSchema).max(NEWS_LIST_MAX),
});
export type News = z.infer<typeof newsSchema>;

/**
 * `POST /v1/devices/current/news/token`: a connection token for the phone's
 * quiet connection and its one channel. No other channel lets it in.
 */
export const newsTokenSchema = z.object({
  wsUrl: z.url({ protocol: /^wss?$/ }),
  token: z.string().min(1),
  expiresAt: timeSchema,
  channel: z.string().regex(/^news:#[a-z2-7]{13}$/),
});
export type NewsToken = z.infer<typeof newsTokenSchema>;
