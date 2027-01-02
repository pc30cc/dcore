import type { MediaCdnProvider } from '../../api/mediaCdn.js';
import { discardBody, fetchWithTimeout, isRetryableStatus, networkErrorCode, ProviderError, readPrefix, type Fetch } from '../clients/http.js';
import type { CdnUrlSigner } from './cdn.js';

/** A CDN whose cache is emptied of the files that are deleted. */
export interface CdnPurge {
  provider: Exclude<MediaCdnProvider, 'off'>;
  key: string;
  /** Cloudflare's zone. */
  zoneId: string | null;
  /** The links it hands the files out by. */
  urls: CdnUrlSigner;
}

const PURGE_TIMEOUT_MS = 10_000;
const ANSWER_BYTES = 2_048;

/** The requests that take one file out of the cache. */
function requestOf(purge: CdnPurge, objectKey: string): { url: string; headers: Record<string, string>; body: string | null } {
  const links = purge.urls.linksOf(objectKey);
  const json = { 'content-type': 'application/json' };
  if (purge.provider === 'bunny') {
    // The star takes every query string, so every signed link of the file.
    return { url: `https://api.bunny.net/purge?${new URLSearchParams({ url: `${links.at(-1)}*`, async: 'false' }).toString()}`, headers: { AccessKey: purge.key }, body: null };
  }
  if (purge.provider === 'cloudflare') {
    return { url: `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(purge.zoneId ?? '')}/purge_cache`, headers: { ...json, authorization: `Bearer ${purge.key}` }, body: JSON.stringify({ files: links }) };
  }
  const domain = new URL(links[0]!).hostname.split('.').slice(-2).join('.');
  return {
    url: `https://napi.arvancloud.ir/cdn/4.0/domains/${domain}/caching?purge=individual&${links.map((link) => `purge_urls[]=${encodeURIComponent(link)}`).join('&')}`,
    headers: { authorization: /^apikey /i.test(purge.key) ? purge.key : `Apikey ${purge.key}` },
    body: null,
  };
}

/** Takes a file out of the CDN's cache; throws a ProviderError when the service did not do it. */
export async function purgeFromCdn(purge: CdnPurge, objectKey: string, fetch: Fetch, signal?: AbortSignal): Promise<void> {
  const { url, headers, body } = requestOf(purge, objectKey);
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetch,
      url,
      { method: purge.provider === 'arvan' ? 'DELETE' : 'POST', headers, redirect: 'manual', ...(body === null ? {} : { body }), ...(signal ? { signal } : {}) },
      PURGE_TIMEOUT_MS,
    );
  } catch (error) {
    const code = networkErrorCode(error, signal);
    throw new ProviderError(purge.provider, `PURGE unreachable ${code}`, { retryable: true, code });
  }
  if (!response.ok) {
    await discardBody(response, ANSWER_BYTES);
    throw new ProviderError(purge.provider, `PURGE ${response.status}`, { status: response.status, retryable: isRetryableStatus(response.status) });
  }
  // Cloudflare can answer 200 with `success: false`.
  if (purge.provider === 'cloudflare' && /"success"\s*:\s*false/.test(await readPrefix(response, ANSWER_BYTES))) {
    throw new ProviderError('cloudflare', 'PURGE refused', { status: response.status, retryable: false });
  }
  if (!response.bodyUsed) await discardBody(response, ANSWER_BYTES);
}
