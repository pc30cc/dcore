import { Readable, Transform, pipeline } from 'node:stream';
import { openStoredProvider, providerConfigKey, providerConfigOf, type GifProviderConfig, type ProviderSealer } from '@app/config';
import { decodeCursor, encodeCursor, gifIdSchema, type GifAdapter, type GifPage, type GifQuery } from '@app/shared';
import { GIF_META_TTL_SECONDS, gifMediaUrl, hashDomains, parseGifMeta, type GifMeta, type GifVariant } from '@app/shared/server';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpProblem } from '../../lib/problem.js';
import { allowedUrl, GifProviderError, type Fetch, type GifAdapterImpl, type GifSource, type GifSourcePage } from './adapters.js';
import { giphyAdapter } from './giphy.js';
import { klipyAdapter } from './klipy.js';
import { tenorAdapter } from './tenor.js';

/**
 * GIF search and its files.
 *
 * - Search (`GET /v1/gifs`): the panel's GIF provider (Providers → GIF,
 *   applied without a restart) answers through its adapter; answers are kept
 *   in kv-cache under a keyed hash of (adapter, rating, locale, query
 *   lower-cased, cursor, limit), 1 h for a search and 10 min for trending, so
 *   no key name holds the query. Every GIF an answer lists is remembered
 *   (`gifm:<id>`, 30 days): a send and the media route need it. The day's
 *   provider calls are counted in kv-core (`gif:calls:<YYYY-MM-DD>`); past
 *   `chat.gif.dailySearchCap` only cached answers are served. The query is
 *   sent to the provider and nowhere else: never logged, never stored.
 * - Files (`GET /gif/:id/:variant`): the remembered source URL, fetched
 *   from the adapter's own hosts only (https, no redirect elsewhere, at most
 *   8 MB, 5 s) and streamed; the CDN keeps it (immutable).
 *
 * Off (503 `gif_unavailable`) while `chat.gif.enabled` is off, no provider
 * is applied, or the media host is unknown.
 */

export const gifAdapterImpls: Readonly<Record<GifAdapter, GifAdapterImpl>> = { klipy: klipyAdapter, giphy: giphyAdapter, tenor: tenorAdapter };
const BY_PREFIX = new Map(Object.values(gifAdapterImpls).map((adapter) => [adapter.prefix, adapter]));

/** The adapter an id names by its prefix (null: none). */
export function gifAdapterOfId(id: string): GifAdapterImpl | null {
  return BY_PREFIX.get(id.slice(0, 2)) ?? null;
}

/** The line each provider requires under the results. */
export const GIF_ATTRIBUTION: Readonly<Record<GifAdapter, string>> = {
  klipy: klipyAdapter.attribution,
  giphy: giphyAdapter.attribution,
  tenor: tenorAdapter.attribution,
};

/** The media origin GIF files are served from: the CDN's (`CDN_BASE_URL`), else the brand's `cdn` host; https only. */
export function gifOriginOf(app: Pick<FastifyInstance, 'config' | 'brand'>): string | null {
  const base = app.config.storage?.cdn?.baseUrl ?? (app.brand.domains.cdn ? `https://${app.brand.domains.cdn}` : undefined);
  if (!base) return null;
  try {
    const url = new URL(base);
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The origin the apps fetch GIF files from: the panel's CDN when one is on, else {@link gifOriginOf}. */
export function shownGifOriginOf(app: Pick<FastifyInstance, 'config' | 'brand' | 'mediaCdn'>): string | null {
  const own = gifOriginOf(app);
  return own === null ? null : (app.mediaCdn.origin ?? own);
}

/** The panel's GIF provider in stored entries, opened and checked; null when there is none, it is off or it does not open. */
export function gifProviderOf(providers: Readonly<Record<string, unknown>>, sealer: ProviderSealer | null): GifProviderConfig | null {
  const opened = openStoredProvider('gif', providers[providerConfigKey('gif')], sealer);
  if (opened === null || opened === 'unreadable' || !opened.enabled) return null;
  try {
    return providerConfigOf('gif', opened.settings, opened.secrets);
  } catch {
    return null;
  }
}

export interface GifOptions {
  /** The provider and file fetch (tests); otherwise the global fetch. */
  fetch?: Fetch | undefined;
  /** A provider search's limit (3 s). */
  searchTimeoutMs?: number | undefined;
  /** A file's whole transfer (5 s). */
  mediaTimeoutMs?: number | undefined;
  /** The largest file served (8 MB). */
  mediaMaxBytes?: number | undefined;
  /** The clock of the day counter (tests). */
  now?: (() => number) | undefined;
}

const SEARCH_TIMEOUT_MS = 3_000;
const MEDIA_TIMEOUT_MS = 5_000;
const MEDIA_MAX_BYTES = 8 * 1_048_576;
const SEARCH_TTL_SECONDS = 3_600;
const TRENDING_TTL_SECONDS = 600;
const CALLS_TTL_SECONDS = 3 * 86_400;
const MAX_REDIRECTS = 3;
const FILE_TYPES = new Set(['image/webp', 'image/gif', 'image/png', 'image/jpeg']);

/** A cursor: the adapter's prefix and the provider's own position. */
const cursorKeySchema = z.tuple([z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(300)]);

const cachedPageSchema = z.object({
  items: z.array(z.object({ id: gifIdSchema, w: z.number().int().min(1).max(4096), h: z.number().int().min(1).max(4096), still: z.string(), anim: z.string() })),
  next: z.string().max(300).nullable(),
});

/** Headers that keep an error out of the CDN. */
const NO_STORE = { 'cache-control': 'no-store' };

function unavailable(detail: string, headers?: Record<string, string>): HttpProblem {
  // Answered on purpose (off, over the day's cap, the provider down): the reason is logged where it is known.
  return new HttpProblem('gif_unavailable', { detail, expected: true, ...(headers ? { headers } : {}) });
}

/** The UTC day of a time, `YYYY-MM-DD`. */
export function gifDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The provider calls of a day (`gif:calls:<YYYY-MM-DD>`); 0 when unread. */
export async function gifCallsOf(app: Pick<FastifyInstance, 'redis' | 'keys'>, day: string): Promise<number> {
  const value = await app.redis.get(app.keys.gifCalls(day));
  const n = value === null ? 0 : Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

export interface GifFile {
  type: string;
  /** The upstream's declared length, when it gave one. */
  length: number | null;
  body: Readable;
}

export class GifService {
  private readonly fetch: Fetch;
  private readonly searchTimeoutMs: number;
  private readonly mediaTimeoutMs: number;
  private readonly mediaMaxBytes: number;
  private readonly now: () => number;

  constructor(
    private readonly app: FastifyInstance,
    options: GifOptions = {},
  ) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.searchTimeoutMs = options.searchTimeoutMs ?? SEARCH_TIMEOUT_MS;
    this.mediaTimeoutMs = options.mediaTimeoutMs ?? MEDIA_TIMEOUT_MS;
    this.mediaMaxBytes = options.mediaMaxBytes ?? MEDIA_MAX_BYTES;
    this.now = options.now ?? Date.now;
  }

  /** The provider in use, the media host and the day's cap; 503 while GIFs are off. */
  private active(): { adapter: GifAdapterImpl; config: GifProviderConfig; origin: string; cap: number } {
    const setting = this.app.cfg.get().app['chat.gif'];
    if (!setting.enabled) throw unavailable('GIFs are off.');
    const providers = this.app.providers.current();
    const config = providers.sources.gif === 'panel' ? providers.configs.gif : undefined;
    if (!config) throw unavailable('No GIF provider is set.');
    const origin = shownGifOriginOf(this.app);
    if (!origin) throw unavailable('No media host is set.');
    return { adapter: gifAdapterImpls[config.adapter], config, origin, cap: setting.dailySearchCap };
  }

  /** `gate`: the caller's own check, run once GIFs are on and before any answer is read or the provider is called. */
  async search(query: GifQuery, log: FastifyBaseLogger, gate?: () => Promise<void>): Promise<GifPage> {
    const { app } = this;
    const { adapter, config, origin, cap } = this.active();
    await gate?.();
    let cursor: string | null = null;
    if (query.cursor !== undefined) {
      const decoded = decodeCursor(cursorKeySchema, query.cursor);
      if (!decoded) {
        throw new HttpProblem('validation_failed', { detail: 'The cursor is not valid.', errors: [{ in: 'query', pointer: '/cursor', code: 'invalid', message: 'not a cursor of this list' }] });
      }
      // A page of a provider used before: that list has ended.
      if (decoded[0] !== adapter.prefix) return { items: [] };
      cursor = decoded[1];
    }
    const q = query.q === undefined ? null : query.q.toLowerCase();
    const hash = app.secrets.hasher.hex(hashDomains.gifQuery, JSON.stringify([adapter.name, config.rating, config.locale, q, cursor, query.limit]));
    const key = app.keys.gifAnswer(hash);
    let page = await this.cached(key, log);
    if (!page) {
      await this.spend(cap, log);
      page = await this.call(adapter, config, { q, cursor, limit: query.limit }, log);
      await app.cache.set(key, JSON.stringify(page), 'EX', q === null ? TRENDING_TTL_SECONDS : SEARCH_TTL_SECONDS).catch((error: unknown) => {
        log.warn({ err: error }, 'gif: answer not cached');
      });
    }
    await this.remember(page.items, log);
    return this.wire(page, adapter, origin);
  }

  private async cached(key: string, log: FastifyBaseLogger): Promise<GifSourcePage | null> {
    let raw: string | null;
    try {
      raw = await this.app.cache.get(key);
    } catch (error) {
      log.warn({ err: error }, 'gif: answer cache unreadable');
      return null;
    }
    if (raw === null) return null;
    try {
      const parsed = cachedPageSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Counts one provider call of the day; 503 once the day's cap is reached (or when the count cannot be kept). */
  private async spend(cap: number, log: FastifyBaseLogger): Promise<void> {
    const { app } = this;
    const day = gifDay(this.now());
    let used: number;
    try {
      used = await gifCallsOf(app, day);
    } catch (error) {
      log.warn({ err: error }, 'gif: the day count is unreadable');
      throw unavailable('GIFs are not available right now.');
    }
    if (used >= cap) throw unavailable('GIF search has reached its daily limit; only recent searches are answered.');
    const key = app.keys.gifCalls(day);
    try {
      await app.redis.multi().incr(key).expire(key, CALLS_TTL_SECONDS).exec();
    } catch (error) {
      log.warn({ err: error }, 'gif: the day count was not kept');
      throw unavailable('GIFs are not available right now.');
    }
  }

  private async call(adapter: GifAdapterImpl, config: GifProviderConfig, request: { q: string | null; cursor: string | null; limit: number }, log: FastifyBaseLogger): Promise<GifSourcePage> {
    try {
      return await adapter.search(
        {
          ...request,
          rating: config.rating,
          locale: config.locale,
          apiKey: config.apiKey,
          client: this.app.secrets.hasher.hex(hashDomains.gifQuery, 'client').slice(0, 32),
        },
        { fetch: this.fetch, timeoutMs: this.searchTimeoutMs },
      );
    } catch (error) {
      // The reason and status only: the error never carries the URL (key and query), and nothing else is logged.
      const reason = error instanceof GifProviderError ? error.reason : 'error';
      log.warn({ adapter: adapter.name, reason, status: error instanceof GifProviderError ? error.status : undefined }, 'gif: the provider did not answer');
      throw unavailable('The GIF provider did not answer.');
    }
  }

  /** Every listed GIF's meta, for a send and the media route (kv-cache, 30 days). */
  private async remember(items: readonly GifSource[], log: FastifyBaseLogger): Promise<void> {
    if (items.length === 0) return;
    const pipeline = this.app.cache.pipeline();
    for (const item of items) {
      const meta: GifMeta = { w: item.w, h: item.h, s: item.still, a: item.anim };
      pipeline.set(this.app.keys.gifMeta(item.id), JSON.stringify(meta), 'EX', GIF_META_TTL_SECONDS);
    }
    await pipeline.exec().catch((error: unknown) => log.warn({ err: error }, 'gif: metas not kept'));
  }

  private wire(page: GifSourcePage, adapter: GifAdapterImpl, origin: string): GifPage {
    const out: GifPage = {
      items: page.items.map((item) => ({ id: item.id, w: item.w, h: item.h, still: gifMediaUrl(origin, item.id, 'still'), anim: gifMediaUrl(origin, item.id, 'anim') })),
    };
    if (page.next !== null) {
      try {
        out.nextCursor = encodeCursor([adapter.prefix, page.next]);
      } catch {
        // A position too long for a cursor: the list ends here.
      }
    }
    return out;
  }

  /** A listed GIF's file, from its adapter's hosts only. */
  async media(id: string, variant: GifVariant, log: FastifyBaseLogger): Promise<GifFile> {
    const adapter = gifAdapterOfId(id);
    if (!adapter) throw new HttpProblem('not_found', { headers: NO_STORE });
    let raw: string | null;
    try {
      // Read and kept another 30 days: a GIF still looked at stays servable.
      raw = await this.app.cache.getex(this.app.keys.gifMeta(id), 'EX', GIF_META_TTL_SECONDS);
    } catch (error) {
      log.warn({ err: error }, 'gif: meta unreadable');
      throw unavailable('GIFs are not available right now.', NO_STORE);
    }
    const meta = parseGifMeta(raw);
    if (!meta) throw new HttpProblem('not_found', { headers: NO_STORE });
    const source = allowedUrl(variant === 'still' ? meta.s : meta.a, adapter.hosts);
    if (!source) {
      log.warn({ adapter: adapter.name }, 'gif: a remembered file is not on the adapter\'s hosts; refused');
      throw new HttpProblem('not_found', { headers: NO_STORE });
    }
    return this.fetchFile(source, adapter, log);
  }

  private async fetchFile(source: string, adapter: GifAdapterImpl, log: FastifyBaseLogger): Promise<GifFile> {
    const signal = AbortSignal.timeout(this.mediaTimeoutMs);
    const refuse = (reason: string, response?: Response): never => {
      void response?.body?.cancel().catch(() => undefined);
      log.warn({ adapter: adapter.name, reason, status: response?.status }, 'gif: file not served');
      throw unavailable('The GIF could not be loaded.', NO_STORE);
    };
    let url = source;
    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      try {
        response = await this.fetch(url, { method: 'GET', headers: { accept: 'image/webp,image/*;q=0.8' }, redirect: 'manual', signal });
      } catch {
        return refuse(signal.aborted ? 'timeout' : 'network');
      }
      if (response.status < 300 || response.status >= 400) break;
      // A redirect is followed only to the adapter's own hosts.
      const location = response.headers.get('location');
      let next: string | null;
      try {
        next = location ? allowedUrl(new URL(location, url).toString(), adapter.hosts) : null;
      } catch {
        next = null;
      }
      if (!next || hop === MAX_REDIRECTS) return refuse('redirect', response);
      void response.body?.cancel().catch(() => undefined);
      url = next;
      response = null;
    }
    if (!response?.ok || !response.body) return refuse('status', response ?? undefined);
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!FILE_TYPES.has(type)) return refuse('type', response);
    const declared = response.headers.get('content-length');
    const length = declared !== null && /^[0-9]{1,12}$/.test(declared) ? Number(declared) : null;
    if (length !== null && length > this.mediaMaxBytes) return refuse('size', response);
    return { type, length, body: this.capped(response.body, log, adapter) };
  }

  /** The upstream body, cut off (an error, so the response is never complete) past the byte cap. */
  private capped(body: NonNullable<Response['body']>, log: FastifyBaseLogger, adapter: GifAdapterImpl): Readable {
    const max = this.mediaMaxBytes;
    let seen = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        seen += chunk.length;
        if (seen > max) done(new Error('gif file over the size cap'));
        else done(null, chunk);
      },
    });
    return pipeline(Readable.fromWeb(body), limit, (error) => {
      if (error) log.warn({ adapter: adapter.name, reason: seen > max ? 'size' : 'stream' }, 'gif: file cut off');
    });
  }
}
