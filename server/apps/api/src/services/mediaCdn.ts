import { createHash, randomBytes } from 'node:crypto';
import { mediaCdnSettingsSchema, type MediaCdnCheckResult, type MediaCdnProblem, type MediaCdnProvider, type MediaCdnSettings } from '@app/shared';
import { OutboundError, purgeFromCdn, type CdnPurge, type CdnUrlSigner, type Fetch, type MediaStore } from '@app/shared/server';
import type { FastifyBaseLogger } from 'fastify';

/** Nothing saved, or a value this build cannot read: the media host itself. */
const OFF: MediaCdnSettings = { provider: 'off', origin: null, purge: null };

/** The stored settings. */
export function mediaCdnOf(value: unknown): MediaCdnSettings {
  const read = mediaCdnSettingsSchema.safeParse(value);
  return read.success ? read.data : OFF;
}

/**
 * The links the apps are given. The panel keeps the media host's own
 * (`app.media`): its pages may load pictures from there only.
 */
export class MediaCdn {
  /** As `app.media`, its links through the CDN while one is on. */
  media: Pick<MediaStore, 'urls'> | null;
  /** The CDN's origin; null while links name the media host. */
  origin: string | null = null;

  constructor(private readonly own: Pick<MediaStore, 'urls'> | null) {
    this.media = own;
  }

  /** The media host's signer, where a CDN can stand in front of it. */
  get source(): CdnUrlSigner | null {
    const urls = this.own?.urls ?? null;
    return urls?.scheme === 'hmac' ? urls : null;
  }

  /** `direct`: the main store's own CDN, which comes before the one in front of the media host. */
  set(settings: MediaCdnSettings, direct: CdnUrlSigner | null = null): void {
    if (direct) {
      this.media = { urls: direct };
      this.origin = direct.origin;
      return;
    }
    const origin = settings.provider === 'off' ? null : settings.origin;
    if (origin === null || this.source === null) {
      this.origin = null;
      this.media = this.own;
    } else {
      this.media = { urls: this.source.at(origin) };
      this.origin = origin;
    }
  }
}

const TEST_FETCH_MS = 8_000;
const TEST_BYTES = 2_048;
type Seen = Exclude<MediaCdnProvider, 'off'>;

/** The provider an answer names itself. */
export function cdnSeenIn(headers: Headers): Seen | null {
  const server = headers.get('server')?.toLowerCase() ?? '';
  if (server.startsWith('bunnycdn') || headers.has('cdn-pullzone')) return 'bunny';
  if (server.includes('arvan') || headers.has('ar-sid') || headers.has('ar-atime')) return 'arvan';
  if (server === 'cloudflare' || headers.has('cf-ray')) return 'cloudflare';
  return null;
}

class Refused extends Error {
  constructor(readonly problem: MediaCdnProblem) {
    super(problem);
  }
}

/**
 * Tries a CDN with a file of its own: put in the media store, fetched twice
 * through the CDN by its signed link (so the second may come from its
 * cache), then asked for with a wrong signature and with none, which must
 * both be refused. The file is deleted whatever happens.
 */
export async function checkMediaCdn(input: { store: MediaStore; source: CdnUrlSigner; origin: string; purge?: Omit<CdnPurge, 'urls'> | null; fetch: typeof fetch; log: FastifyBaseLogger }): Promise<MediaCdnCheckResult> {
  const { store, log } = input;
  const key = `cdn-test/${randomBytes(16).toString('hex')}.webp`;
  const body = randomBytes(TEST_BYTES);
  const digest = createHash('sha256').update(body).digest('hex');
  const link = input.source.at(input.origin).url(key);
  let seen: Seen | null = null;
  let ms: number | null = null;

  const get = async (url: string): Promise<Response> => {
    try {
      return await input.fetch(url, { signal: AbortSignal.timeout(TEST_FETCH_MS) });
    } catch (error) {
      log.info({ err: error, origin: input.origin }, 'cdn test: no answer');
      throw new Refused(error instanceof OutboundError && error.outboundCode === 'redirect_refused' ? 'redirect' : 'unreachable');
    }
  };
  const drop = (response: Response) => response.body?.cancel().catch(() => undefined);

  try {
    await store.storage.putObject(store.mediaBucket, key, body, { contentType: 'image/webp' }).catch((error: unknown) => {
      log.warn({ err: error }, 'cdn test: the test file was not stored');
      throw new Refused('storage');
    });
    for (let round = 0; round < 2; round += 1) {
      const started = performance.now();
      const response = await get(link);
      seen ??= cdnSeenIn(response.headers);
      if (response.status !== 200) {
        await drop(response);
        log.info({ status: response.status, origin: input.origin }, 'cdn test: a signed link was refused');
        throw new Refused('refused');
      }
      const got = await response.arrayBuffer().catch(() => null);
      if (got === null) throw new Refused('unreachable');
      if (createHash('sha256').update(new Uint8Array(got)).digest('hex') !== digest) throw new Refused('changed');
      ms = Math.round(performance.now() - started);
    }
    const forged = new URL(link);
    forged.searchParams.set('sig', randomBytes(32).toString('base64url'));
    const bare = new URL(link);
    bare.search = '';
    for (const url of [forged, bare]) {
      const response = await get(url.toString());
      await drop(response);
      if (response.status < 400) throw new Refused('open');
    }
    if (input.purge) {
      await purgeFromCdn({ ...input.purge, urls: input.source.at(input.origin) }, key, input.fetch as Fetch).catch((error: unknown) => {
        log.info({ err: error, origin: input.origin }, 'cdn test: the cache was not emptied');
        throw new Refused('purge');
      });
    }
    return { problem: null, seen, ms };
  } catch (error) {
    if (error instanceof Refused) return { problem: error.problem, seen, ms };
    throw error;
  } finally {
    await store.storage.deleteObject(store.mediaBucket, key).catch((error: unknown) => log.warn({ err: error, key }, 'cdn test: the test file was not deleted'));
  }
}
