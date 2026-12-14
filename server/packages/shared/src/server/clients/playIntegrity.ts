import { z } from 'zod';
import { defaultFetch, discardBody, networkErrorCode, readCapped, type Fetch } from './http.js';
import { GoogleServiceAccountTokens, type GoogleServiceAccountKey } from './playDeveloper.js';

/**
 * The Play Integrity API's server-side decode of a standard request's token
 * (`v1.decodeIntegrityToken`): `POST /v1/<package>:decodeIntegrityToken`
 * with `{"integrity_token": ...}` and a service-account access token (scope
 * `playintegrity`, minted and cached by {@link GoogleServiceAccountTokens},
 * one exchange at a time).
 *
 * `decode` never throws: it answers the verdict (`tokenPayloadExternal`) or
 * null when anything failed (no access token, the network, the deadline, a
 * non-2xx answer, an answer that is not a verdict). One deadline covers the
 * whole call, the token exchange included. A 401 drops the cached access
 * token and is tried once more within it. The integrity token is sent in the
 * body only and never appears in a failure report.
 */

export const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
export const PLAY_INTEGRITY_API_BASE = 'https://playintegrity.googleapis.com';

/** A decode answer longer than this is not a verdict. */
const MAX_ANSWER_BYTES = 64 * 1_024;

const text = (max: number) => z.string().max(max).optional().catch(undefined);

/**
 * The verdict fields the server reads. A field that is missing or of another
 * type reads as absent (the tier then treats it as such); every other field
 * is kept as Google sent it.
 */
export const integrityPayloadSchema = z
  .object({
    requestDetails: z
      .object({
        requestPackageName: text(255),
        requestHash: text(500),
        /** Epoch milliseconds (an int64, so a decimal string in JSON). */
        timestampMillis: z
          .union([z.string().regex(/^\d{1,16}$/), z.number().int().nonnegative()])
          .optional()
          .catch(undefined),
      })
      .loose()
      .optional()
      .catch(undefined),
    appIntegrity: z
      .object({
        appRecognitionVerdict: text(64),
        packageName: text(255),
        certificateSha256Digest: z.array(z.string().max(128)).max(16).optional().catch(undefined),
      })
      .loose()
      .optional()
      .catch(undefined),
    deviceIntegrity: z
      .object({ deviceRecognitionVerdict: z.array(z.string().max(64)).max(16).optional().catch(undefined) })
      .loose()
      .optional()
      .catch(undefined),
  })
  .loose();
export type IntegrityPayload = z.infer<typeof integrityPayloadSchema>;

/** Why a decode gave no verdict (for logs: never the token). */
export interface IntegrityDecodeFailure {
  reason: 'timeout' | 'auth' | 'network' | 'status' | 'answer';
  /** The HTTP status of a `status` failure. */
  status?: number | undefined;
  /** The network error's short code of a `network` failure. */
  code?: string | undefined;
}

/** What turns an integrity token into its verdict; null when it cannot. */
export interface IntegrityDecoder {
  decode(integrityToken: string): Promise<IntegrityPayload | null>;
}

export interface PlayIntegrityClientOptions {
  packageName: string;
  account: GoogleServiceAccountKey;
  fetch?: Fetch | undefined;
  /** `https://playintegrity.googleapis.com` unless a test points it elsewhere. */
  apiBase?: string | undefined;
  /** Overrides the service account's `token_uri` (tests). */
  tokenUrl?: string | undefined;
  /** The whole decode's deadline, the access token's exchange included (3 s). */
  timeoutMs?: number | undefined;
  now?: (() => number) | undefined;
  /** Told why a decode gave no verdict. */
  onFailure?: ((failure: IntegrityDecodeFailure) => void) | undefined;
}

export class PlayIntegrityClient implements IntegrityDecoder {
  readonly packageName: string;
  private readonly tokens: GoogleServiceAccountTokens;
  private readonly fetch: Fetch;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly onFailure: ((failure: IntegrityDecodeFailure) => void) | undefined;
  /** Decode requests sent (tests). */
  requests = 0;

  constructor(options: PlayIntegrityClientOptions) {
    this.packageName = options.packageName;
    this.fetch = options.fetch ?? defaultFetch;
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.onFailure = options.onFailure;
    const base = (options.apiBase ?? PLAY_INTEGRITY_API_BASE).replace(/\/+$/, '');
    this.url = `${base}/v1/${encodeURIComponent(options.packageName)}:decodeIntegrityToken`;
    this.tokens = new GoogleServiceAccountTokens({
      account: options.account,
      scope: PLAY_INTEGRITY_SCOPE,
      fetch: this.fetch,
      tokenUrl: options.tokenUrl,
      timeoutMs: this.timeoutMs,
      now: options.now,
    });
  }

  /** Token exchanges so far (tests). */
  get tokenExchanges(): number {
    return this.tokens.exchanges;
  }

  async decode(integrityToken: string): Promise<IntegrityPayload | null> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve('expired');
      }, this.timeoutMs);
    });
    try {
      const result = await Promise.race([this.attempt(integrityToken, controller.signal), expired]);
      if (result !== 'expired') return result;
      this.fail({ reason: 'timeout' });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private fail(failure: IntegrityDecodeFailure): void {
    try {
      this.onFailure?.(failure);
    } catch {
      // Reporting never changes a decode.
    }
  }

  private async attempt(integrityToken: string, signal: AbortSignal): Promise<IntegrityPayload | null> {
    for (let attempt = 0; ; attempt += 1) {
      let access: string;
      try {
        access = await this.tokens.token();
      } catch {
        if (!signal.aborted) this.fail({ reason: 'auth' });
        return null;
      }
      if (signal.aborted) return null;
      let response: Response;
      try {
        this.requests += 1;
        response = await this.fetch(this.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ integrity_token: integrityToken }),
          signal,
        });
      } catch (error) {
        if (!signal.aborted) this.fail({ reason: 'network', code: networkErrorCode(error) });
        return null;
      }
      if (response.status === 401 && attempt === 0) {
        await discardBody(response);
        this.tokens.invalidate(access);
        continue;
      }
      if (!response.ok) {
        await discardBody(response);
        if (!signal.aborted) this.fail({ reason: 'status', status: response.status });
        return null;
      }
      let answer: unknown;
      try {
        answer = JSON.parse(new TextDecoder().decode(await readCapped(response, MAX_ANSWER_BYTES)));
      } catch {
        if (!signal.aborted) this.fail({ reason: 'answer' });
        return null;
      }
      const payload = answer !== null && typeof answer === 'object' ? (answer as { tokenPayloadExternal?: unknown }).tokenPayloadExternal : undefined;
      const parsed = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? integrityPayloadSchema.safeParse(payload) : null;
      if (!parsed?.success) {
        this.fail({ reason: 'answer' });
        return null;
      }
      return parsed.data;
    }
  }
}
