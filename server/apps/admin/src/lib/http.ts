import type { FieldIssue } from '@app/shared';
import { runtimeConfig } from './runtimeConfig';

/**
 * One request to the API at the origin `/config.js` names. Errors come back
 * as {@link ApiError}, read from the API's problem documents (RFC 9457): the
 * panel branches on `code`, never on the English `detail`.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: readonly FieldIssue[];
  /** `otp_invalid`, `passkey_invalid`: failed attempts left before the account locks. */
  readonly attemptsLeft: number | undefined;
  /** `rate_limited`: seconds until a retry may succeed. */
  readonly retryAfterSeconds: number | undefined;
  /** The id the API logged the request under (support quotes it). */
  readonly requestId: string | undefined;
  /** `conflict`, `forbidden`: the machine word of the refusal (shared `adminProblems.ts`). */
  readonly reason: string | undefined;
  /** `forbidden` (`beyond_grants`): the permissions a refused role change would give. */
  readonly permissions: readonly string[];
  /** `conflict` (`changed_since`): who changed it after all, and when; null: not known. */
  readonly changed: { admin: string | null; at: string | null } | undefined;
  /** `conflict` (`paid_holders`): what the change would take away, from how many who paid for it, when the last of them ends, and the plan they paid for when it is another one. */
  readonly holders: number | undefined;
  readonly lastEndsAt: string | undefined;
  readonly takesAway: readonly string[];
  readonly paidFor: string | undefined;
  /** `conflict` (`cdn_failed`): what the CDN's test found. */
  readonly problem: string | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    errors: readonly FieldIssue[] = [],
    extra: {
      attemptsLeft?: number | undefined;
      retryAfterSeconds?: number | undefined;
      requestId?: string | undefined;
      reason?: string | undefined;
      permissions?: readonly string[] | undefined;
      changed?: { admin: string | null; at: string | null } | undefined;
      holders?: number | undefined;
      lastEndsAt?: string | undefined;
      takesAway?: readonly string[] | undefined;
      paidFor?: string | undefined;
      problem?: string | undefined;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.attemptsLeft = extra.attemptsLeft;
    this.retryAfterSeconds = extra.retryAfterSeconds;
    this.requestId = extra.requestId;
    this.reason = extra.reason;
    this.permissions = extra.permissions ?? [];
    this.changed = extra.changed;
    this.holders = extra.holders;
    this.lastEndsAt = extra.lastEndsAt;
    this.takesAway = extra.takesAway ?? [];
    this.paidFor = extra.paidFor;
    this.problem = extra.problem;
  }
}

const WORD = /^[a-z][a-z0-9_.]{0,63}$/;

function word(value: unknown): string | undefined {
  return typeof value === 'string' && WORD.test(value) ? value : undefined;
}

function words(value: unknown): string[] {
  return Array.isArray(value) ? value.map(word).filter((it): it is string => it !== undefined) : [];
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** An error from a problem document's text (or a status alone when the body is not one). */
export function problemError(status: number, text: string, retryAfterHeader?: string | null): ApiError {
  const headerSeconds = retryAfterHeader && /^\d+$/.test(retryAfterHeader) ? Number(retryAfterHeader) : undefined;
  try {
    const body = JSON.parse(text) as {
      code?: unknown;
      detail?: unknown;
      title?: unknown;
      errors?: unknown;
      attemptsLeft?: unknown;
      retryAfterSeconds?: unknown;
      requestId?: unknown;
      reason?: unknown;
      permissions?: unknown;
      changed?: { admin?: unknown; at?: unknown } | null;
      holders?: unknown;
      lastEndsAt?: unknown;
      takesAway?: unknown;
      paidFor?: unknown;
      problem?: unknown;
    };
    const code = typeof body.code === 'string' ? body.code : `http_${status}`;
    const message = typeof body.detail === 'string' ? body.detail : typeof body.title === 'string' ? body.title : `HTTP ${status}`;
    const errors = Array.isArray(body.errors)
      ? body.errors.filter((e): e is FieldIssue => typeof e === 'object' && e !== null && typeof (e as FieldIssue).pointer === 'string' && typeof (e as FieldIssue).message === 'string')
      : [];
    return new ApiError(status, code, message, errors, {
      attemptsLeft: count(body.attemptsLeft),
      retryAfterSeconds: count(body.retryAfterSeconds) ?? headerSeconds,
      requestId: typeof body.requestId === 'string' && body.requestId.length <= 100 ? body.requestId : undefined,
      reason: word(body.reason),
      permissions: words(body.permissions),
      changed: body.changed ? { admin: typeof body.changed.admin === 'string' ? body.changed.admin : null, at: typeof body.changed.at === 'string' ? body.changed.at : null } : undefined,
      holders: count(body.holders),
      lastEndsAt: typeof body.lastEndsAt === 'string' && !Number.isNaN(Date.parse(body.lastEndsAt)) ? body.lastEndsAt : undefined,
      takesAway: words(body.takesAway),
      paidFor: word(body.paidFor),
      problem: word(body.problem),
    });
  } catch {
    return new ApiError(status, `http_${status}`, `HTTP ${status}`, [], { retryAfterSeconds: headerSeconds });
  }
}

/** Anything thrown, as an ApiError (aborts excepted: callers check {@link isAbort} first). */
export function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError(0, 'unexpected', error instanceof Error ? error.message : String(error));
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export type HttpMethod = 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';

export interface SendOptions {
  method?: HttpMethod;
  /** Sent as JSON; a `Blob` (a picture's file) as it is, under its own type. */
  body?: unknown;
  /** The admin access token, when the route needs one. */
  token?: string | null | undefined;
  /** The refresh cookie travels only to the sign-in routes (its Path is /v1/admin/auth). */
  withCookie?: boolean;
  signal?: AbortSignal | undefined;
  /** The panel's language, for an answer that names things in it (`accept-language`). */
  language?: string | undefined;
  /** Goes on when the page it was sent from is closed (a decision pressed just before leaving). */
  keepalive?: boolean;
  /** Tests pass their own. */
  fetchFn?: typeof fetch;
}

let defaultFetch: typeof fetch | null = null;

/** Tests route every request of the panel through their own fetch. */
export function setFetchForTests(fn: typeof fetch | null): void {
  defaultFetch = fn;
}

async function request(path: string, options: SendOptions, accept: string): Promise<Response> {
  const config = runtimeConfig();
  if (!config.ok) throw new ApiError(0, 'not_configured', config.reason);
  const headers: Record<string, string> = { accept };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const file = options.body instanceof Blob ? options.body : null;
  if (options.body !== undefined) headers['content-type'] = file ? file.type : 'application/json';
  if (options.language) headers['accept-language'] = options.language;
  const fetchFn = options.fetchFn ?? defaultFetch ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(`${config.config.apiOrigin}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body === undefined ? {} : { body: file ?? JSON.stringify(options.body) }),
      credentials: options.withCookie ? 'include' : 'omit',
      cache: 'no-store',
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError(0, 'unreachable', 'The API could not be reached.');
  }
  if (!response.ok) throw problemError(response.status, await response.text(), response.headers.get('retry-after'));
  return response;
}

export async function send<T>(path: string, options: SendOptions = {}): Promise<T> {
  const text = await (await request(path, options, 'application/json')).text();
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

/** As {@link send}, the answer read as a file (an export, or `accept` another type); a refusal is still a problem document. */
export async function sendBlob(path: string, options: SendOptions = {}, accept = 'text/csv'): Promise<Blob> {
  return (await request(path, options, `${accept}, application/problem+json`)).blob();
}
