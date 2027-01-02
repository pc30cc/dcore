import { createHash, createHmac } from 'node:crypto';

/**
 * Signed CDN links of media (photo variants). A link is valid until the end
 * of the next UTC day: at least 24 hours, and the same string for every
 * request of a day, so the phone's image cache and the CDN keep working.
 *
 * Two schemes, because the CDN is not chosen yet:
 *
 * - `hmac`: `?exp=<unix seconds>&sig=<base64url HMAC-SHA256(key, "<path>\n<exp>")>`,
 *   checked by an edge function in front of the media bucket (it must
 *   refuse a missing, wrong or expired signature and compare in constant
 *   time);
 * - `bunny`: the CDN's own token authentication,
 *   `?token=<base64url SHA-256(key + path + exp)>&expires=<exp>`.
 *
 * `path` is the URL's path as sent, including any path of the base URL.
 */

export type CdnSigningScheme = 'hmac' | 'bunny';

export interface CdnOptions {
  /** `https://cdn.example.com` (a path prefix is allowed; no query, no trailing slash needed). */
  baseUrl: string;
  signingKey: string;
  scheme: CdnSigningScheme;
  now?: (() => Date) | undefined;
}

const DAY_MS = 86_400_000;

/** Unix seconds of the end of the next UTC day after `now`. */
export function mediaUrlExpiry(now: Date | number): number {
  const ms = typeof now === 'number' ? now : now.getTime();
  return ((Math.floor(ms / DAY_MS) + 2) * DAY_MS) / 1_000;
}

const KEY = /^[A-Za-z0-9._/-]{1,512}$/;

export class CdnUrlSigner {
  private readonly base: URL;
  /** The base URL's path without its trailing slash ('' for a bare origin). */
  private readonly basePath: string;
  private readonly key: string;
  readonly scheme: CdnSigningScheme;
  private readonly now: () => Date;

  constructor(options: CdnOptions) {
    const base = new URL(options.baseUrl);
    if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new TypeError('the CDN base URL must be http(s)');
    if (base.search || base.hash) throw new TypeError('the CDN base URL takes no query or fragment');
    if (options.signingKey.length < 16) throw new RangeError('the CDN signing key is too short');
    this.basePath = base.pathname.replace(/\/+$/, '');
    this.base = base;
    this.key = options.signingKey;
    this.scheme = options.scheme;
    this.now = options.now ?? (() => new Date());
  }

  /** The origin the links name. */
  get origin(): string {
    return this.base.origin;
  }

  /**
   * The same links under another host (a CDN that pulls from this one): path, key and signature stay. Only the
   * `hmac` scheme, whose signature is checked at the host pulled from.
   */
  at(origin: string): CdnUrlSigner {
    if (this.scheme !== 'hmac') throw new TypeError('only hmac links move to another host');
    return new CdnUrlSigner({ baseUrl: `${new URL(origin).origin}${this.basePath}`, signingKey: this.key, scheme: 'hmac', now: this.now });
  }

  /** The signed link of an object key of the media bucket. */
  url(objectKey: string, at: Date = this.now()): string {
    if (!KEY.test(objectKey) || objectKey.startsWith('/') || objectKey.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new TypeError('not a media object key');
    }
    const url = new URL(this.base.toString());
    url.pathname = `${this.basePath}/${objectKey}`;
    const path = url.pathname;
    const expires = mediaUrlExpiry(at);
    if (this.scheme === 'bunny') {
      const token = createHash('sha256').update(`${this.key}${path}${expires}`).digest('base64url');
      url.search = `token=${token}&expires=${expires}`;
    } else {
      const sig = createHmac('sha256', this.key).update(`${path}\n${expires}`).digest('base64url');
      url.search = `exp=${expires}&sig=${sig}`;
    }
    return url.toString();
  }

  /**
   * The link of a file of the private place, good until `expiresAt`: `/private/<key>` at the media host, never at a
   * CDN. Only the `hmac` scheme, which the server that hands the file out checks itself.
   */
  privateUrl(objectKey: string, expiresAt: Date): string {
    if (this.scheme !== 'hmac') throw new TypeError('only hmac links reach the private files');
    const url = new URL(this.url(`private/${objectKey}`));
    const exp = Math.floor(expiresAt.getTime() / 1_000);
    url.search = `exp=${exp}&sig=${createHmac('sha256', this.key).update(`${url.pathname}\n${exp}`).digest('base64url')}`;
    return url.toString();
  }

  /** Every link of a key that may still be in a cache: the one of today and yesterday's, and the bare address. */
  linksOf(objectKey: string): string[] {
    const now = this.now();
    const today = this.url(objectKey, now);
    return [today, this.url(objectKey, new Date(now.getTime() - DAY_MS)), today.slice(0, today.indexOf('?'))];
  }

  /** The object key a signed path names (`/p/1/1/320.webp`), or null for a path, a signature or a time that is not ours. */
  keyOf(path: string, query: { exp?: string | undefined; sig?: string | undefined }, now: Date = this.now()): string | null {
    if (this.scheme !== 'hmac' || !path.startsWith(`${this.basePath}/`) || !KEY.test(path.slice(1)) || path.split('/').some((s, i) => i > 0 && (s === '' || s === '.' || s === '..'))) return null;
    const link = new URL(this.base.origin);
    link.pathname = path;
    link.searchParams.set('exp', query.exp ?? '');
    link.searchParams.set('sig', query.sig ?? '');
    return /^\d{1,12}$/.test(query.exp ?? '') && CdnUrlSigner.verifyHmac(link.toString(), this.key, now) ? path.slice(this.basePath.length + 1) : null;
  }

  /** What an edge function does with an `hmac` link (also the tests' check). */
  static verifyHmac(link: string, signingKey: string, now: Date | number = Date.now()): boolean {
    const url = new URL(link);
    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig') ?? '';
    if (!Number.isSafeInteger(exp) || exp * 1_000 <= (typeof now === 'number' ? now : now.getTime())) return false;
    const expected = createHmac('sha256', signingKey).update(`${url.pathname}\n${exp}`).digest('base64url');
    return expected.length === sig.length && createHash('sha256').update(expected).digest().equals(createHash('sha256').update(sig).digest());
  }
}
