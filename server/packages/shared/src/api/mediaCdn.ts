import { z } from 'zod';

/**
 * The CDN the apps fetch pictures, voices and videos through
 * (app_config `providers.cdn`). Every provider pulls from the deployment's
 * own media host: a link keeps its path and signature, only its host changes.
 */

export const mediaCdnProviders = ['off', 'bunny', 'cloudflare', 'arvan'] as const;
export type MediaCdnProvider = (typeof mediaCdnProviders)[number];

export const MEDIA_CDN_KEY = 'providers.cdn';

export const mediaCdnSettingsSchema = z.object({
  provider: z.enum(mediaCdnProviders),
  /** `https://host`; kept while the CDN is off. */
  origin: z.string().max(300).nullable(),
});
export type MediaCdnSettings = z.infer<typeof mediaCdnSettingsSchema>;

/** Why a CDN is not taken into use. */
export const mediaCdnProblems = [
  /** No answer: the name, the certificate or the connection. */
  'unreachable',
  /** The CDN sends elsewhere instead of answering. */
  'redirect',
  /** A signed link is refused: another origin, another `Host`, or the query string is dropped. */
  'refused',
  /** It answers with other bytes. */
  'changed',
  /** It answers without a valid signature: its cache ignores the query string. */
  'open',
  /** The test file could not be put in the media store. */
  'storage',
] as const;
export type MediaCdnProblem = (typeof mediaCdnProblems)[number];

const version = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const host = z.string().max(300).nullable();

export const mediaCdnViewSchema = mediaCdnSettingsSchema.extend({
  /** The media host every provider pulls from; null where the deployment has none a CDN can stand in front of. */
  source: z.string().nullable(),
  version,
});
export type MediaCdnView = z.infer<typeof mediaCdnViewSchema>;

export const mediaCdnPutSchema = z.strictObject({ baseVersion: version, provider: z.enum(mediaCdnProviders), origin: host });
export type MediaCdnPut = z.infer<typeof mediaCdnPutSchema>;

export const mediaCdnCheckSchema = z.strictObject({ provider: z.enum(mediaCdnProviders).exclude(['off']), origin: z.string().max(300) });

export const mediaCdnCheckResultSchema = z.object({
  problem: z.enum(mediaCdnProblems).nullable(),
  /** The provider whose marks the answer carried; null: none known. */
  seen: z.enum(mediaCdnProviders).exclude(['off']).nullable(),
  /** The second answer's time (the first fills the cache). */
  ms: z.number().int().nonnegative().nullable(),
});
export type MediaCdnCheckResult = z.infer<typeof mediaCdnCheckResultSchema>;
