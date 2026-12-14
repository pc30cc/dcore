import { GIF_ID_PATTERN, type GifAdapter, type GifRating } from '@app/shared';
import type { z } from 'zod';

/**
 * What every GIF adapter shares: the search it is asked, the page it
 * answers (the provider's own file URLs, checked against the adapter's
 * fixed host list), and the provider call (an injected fetch, a timeout, no
 * redirect). An adapter never logs: its errors carry a reason and an HTTP
 * status, never a URL (which holds the key and the query).
 */

export type Fetch = typeof fetch;

/** One GIF as an adapter maps it: the prefixed id, the animation's size, the provider's still and animation URLs. */
export interface GifSource {
  id: string;
  w: number;
  h: number;
  still: string;
  anim: string;
}

export interface GifSourcePage {
  items: GifSource[];
  /** The provider's position of the next page (opaque); null: the last page. */
  next: string | null;
}

export interface GifSearch {
  /** Null: trending. */
  q: string | null;
  /** The provider's position (a `next` it gave); null: the first page. */
  cursor: string | null;
  limit: number;
  rating: GifRating;
  /** The provider setting's language tag; null: the provider's default. */
  locale: string | null;
  apiKey: string;
  /** An opaque value naming this deployment, never a person (a provider that asks for a customer id gets it). */
  client: string;
}

export interface GifHttp {
  fetch: Fetch;
  timeoutMs: number;
}

export interface GifAdapterImpl {
  readonly name: GifAdapter;
  /** The id prefix (`kl`, `gp`, `tn`). */
  readonly prefix: string;
  /** The line the provider requires under the results, plain text. */
  readonly attribution: string;
  /** The only hosts its files are fetched from (https). */
  readonly hosts: readonly string[];
  search(request: GifSearch, http: GifHttp): Promise<GifSourcePage>;
}

/** A failed provider call: why, and the provider's status when it answered. */
export class GifProviderError extends Error {
  readonly reason: 'timeout' | 'network' | 'status' | 'shape';
  readonly status: number | undefined;

  constructor(reason: 'timeout' | 'network' | 'status' | 'shape', status?: number) {
    super(status === undefined ? `gif provider: ${reason}` : `gif provider: ${reason} ${status}`);
    this.name = 'GifProviderError';
    this.reason = reason;
    this.status = status;
  }
}

/** The largest animation an adapter picks (the provider's small rendition). */
export const GIF_ANIM_MAX_BYTES = 1_048_576;
const SIDE_MAX = 4096;

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** GET a provider's JSON answer within the timeout; never follows a redirect. */
export async function getJson(url: URL, http: GifHttp): Promise<unknown> {
  const signal = AbortSignal.timeout(http.timeoutMs);
  let response: Response;
  try {
    response = await http.fetch(url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal });
  } catch (error) {
    throw new GifProviderError(isTimeout(error) || signal.aborted ? 'timeout' : 'network');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new GifProviderError('status', response.status);
  }
  try {
    return await response.json();
  } catch (error) {
    throw new GifProviderError(isTimeout(error) || signal.aborted ? 'timeout' : 'shape');
  }
}

/** Parses an answer's envelope; one that does not match is a `shape` error. */
export function envelope<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new GifProviderError('shape');
  return parsed.data;
}

/** An https URL on one of `hosts`, as a string; null for anything else. */
export function allowedUrl(value: unknown, hosts: readonly string[]): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null;
    return hosts.includes(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A side length the providers give as a number or a numeric string; null outside 1-4096. */
export function sideOf(value: unknown): number | null {
  const n = typeof value === 'string' && /^[0-9]{1,5}$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= SIDE_MAX ? n : null;
}

/** A byte size given as a number or numeric string; null when absent or not one. */
export function bytesOf(value: unknown): number | null {
  const n = typeof value === 'string' && /^[0-9]{1,12}$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
}

/** The prefixed id of a provider's id; null when it is not one an id may carry. */
export function prefixedId(prefix: string, value: unknown): string | null {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof raw !== 'string') return null;
  const id = `${prefix}:${raw}`;
  return GIF_ID_PATTERN.test(id) ? id : null;
}

/** A rendition a mapper picks from: its URL, size and bytes (null: not given). */
export interface Rendition {
  url: string;
  w: number;
  h: number;
  bytes: number | null;
}

/** The first rendition at most `maxBytes` (one whose size is not given counts as small enough). */
export function firstWithin(renditions: readonly (Rendition | null)[], maxBytes: number): Rendition | null {
  for (const r of renditions) {
    if (r && (r.bytes === null || r.bytes <= maxBytes)) return r;
  }
  return null;
}

/** The content filter both KLIPY and Tenor take for a rating. */
export function contentFilterOf(rating: GifRating): 'high' | 'medium' {
  return rating === 'g' ? 'high' : 'medium';
}
