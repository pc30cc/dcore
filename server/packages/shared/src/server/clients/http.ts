/**
 * The one HTTP seam of the provider clients: each takes a `fetch` (the
 * global one by default), so tests point them at a local fake server or a
 * stub and no test ever reaches a real provider.
 */
export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const defaultFetch: Fetch = (input, init) => fetch(input, init);

/** Reads at most `limit` characters of a body for an error message; never throws. */
export async function bodySnippet(response: Response, limit = 300): Promise<string> {
  try {
    return (await response.text()).slice(0, limit);
  } catch {
    return '';
  }
}

/** A provider call that failed: `retryable` says whether trying again later may succeed. */
export class ProviderError extends Error {
  readonly provider: string;
  readonly status: number;
  readonly retryable: boolean;
  /**
   * A short machine code: the provider's own error code (S3's `<Code>`), or one of ours for a call that got no answer
   * (`timeout`, `aborted`, `dns`, `refused`, `reset`, `tls`, `connection`, `address_refused`, `insecure_transport`,
   * `redirect_refused`, `too_large`, `bad_response`); null when there is none.
   */
  readonly code: string | null;

  constructor(provider: string, message: string, options: { status?: number; retryable: boolean; code?: string | null | undefined; cause?: unknown }) {
    super(`${provider}: ${message}`, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = options.status ?? 0;
    this.retryable = options.retryable;
    this.code = options.code ?? null;
  }
}

/** 408, 429 and 5xx are worth another try; other statuses are not. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * fetch with a deadline. A caller's own `init.signal` (a job's run deadline) is kept and combined with the timeout,
 * so either one ends the request, its body included.
 */
export async function fetchWithTimeout(fetchFn: Fetch, url: string | URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetchFn(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
}

/** A body longer than the reader's cap (announced by `content-length` or found while reading). */
export class BodyLimitError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`the body is longer than ${limit} bytes`);
    this.name = 'BodyLimitError';
    this.limit = limit;
  }
}

/**
 * Reads a body with a hard cap: a `content-length` over the cap is refused before a byte is read, and a body that
 * grows past it is cancelled as soon as it does, so a long answer never fills memory.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const announced = response.headers.get('content-length');
  if (announced !== null && /^\d+$/.test(announced) && Number(announced) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new BodyLimitError(maxBytes);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyLimitError(maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Reads at most `maxBytes` of a body as text (what is past the cap is dropped, never read); never throws. */
export async function readPrefix(response: Response, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readPrefixBytes(response, maxBytes));
}

/** At most the first `maxBytes` of a body, the rest cancelled; a body that breaks off is read as far as it went. */
export async function readPrefixBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - total;
      chunks.push(value.byteLength > room ? value.subarray(0, room) : value);
      total += Math.min(value.byteLength, room);
    }
  } catch {
    // A body that breaks off is read as far as it went.
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Reads and drops up to `maxBytes` of a body we do not use (so the connection can be reused), cancelling the rest. */
export async function discardBody(response: Response, maxBytes = 2_048): Promise<void> {
  await readPrefix(response, maxBytes);
}

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ESOCKETTIMEDOUT']);
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_NODATA', 'EAI_FAIL']);
const RESET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN']);

/**
 * What a call that got no answer ran into, as a short code (never a host, address or URL, which the underlying
 * errors carry): `aborted` when the caller's own signal ended it, `timeout`, `dns`, `refused`, `reset`, `tls`,
 * a code an outbound guard put on its error, else `connection`.
 */
export function networkErrorCode(error: unknown, callerSignal?: AbortSignal | null): string {
  if (callerSignal?.aborted) return 'aborted';
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    const value = current as { name?: unknown; code?: unknown; outboundCode?: unknown; cause?: unknown; errors?: unknown };
    if (typeof value.outboundCode === 'string') return value.outboundCode;
    if (value.name === 'TimeoutError' || value.name === 'AbortError') return 'timeout';
    if (typeof value.code === 'string') {
      const code = value.code;
      if (TIMEOUT_CODES.has(code)) return 'timeout';
      if (DNS_CODES.has(code)) return 'dns';
      if (code === 'ECONNREFUSED') return 'refused';
      if (RESET_CODES.has(code)) return 'reset';
      if (/^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|ERR_OSSL_)/.test(code)) return 'tls';
    }
    if (Array.isArray(value.errors) && value.errors.length > 0) {
      current = value.errors[0];
      continue;
    }
    current = value.cause;
  }
  return 'connection';
}

/** An address without the slashes at its end, so that a path can follow. */
export function withoutEndSlashes(address: string): string {
  let end = address.length;
  while (end > 0 && address[end - 1] === '/') end -= 1;
  return address.slice(0, end);
}
