import { createHash } from 'node:crypto';
import type { PlayIntegrityConfig, PlayStoreConfig } from '@app/config';
import type { AppStore, SessionIntegrity, StatsCounterName } from '@app/shared';
import { PlayIntegrityClient, integrityTier, namesOtherPackage, otpStartRequestHash, type IntegrityDecoder, type IntegrityPayload } from '@app/shared/server';
import type { FastifyBaseLogger } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import { TimeoutError, withTimeout } from '../lib/timeout.js';

/**
 * The Play Integrity check of a sign-in code request (`POST
 * /v1/auth/otp/start`). With the switch on (`config.store.playIntegrity`),
 * a play build's token is decoded with the Play store's package and service
 * account as they stand (the panel's entry or the environment's) and judged
 * into a tier; the switch off, another build, no token, Play turned off, or
 * a decode that failed or took longer than {@link INTEGRITY_DECODE_TIMEOUT_MS}
 * give `none`. Only a verdict naming another package is refused (403
 * `store_not_supported`); a tier never refuses. Every judged request counts
 * one `integrity_<tier>` day counter. The token is never logged.
 */

export const INTEGRITY_DECODE_TIMEOUT_MS = 3_000;

/** Builds the decoder of a Play store configuration. */
export type IntegrityDecoderFactory = (play: PlayStoreConfig, log: FastifyBaseLogger) => IntegrityDecoder;

/** Google's decode endpoint with the Play service account. */
export const playIntegrityDecoder: IntegrityDecoderFactory = (play, log) =>
  new PlayIntegrityClient({
    packageName: play.packageName,
    account: play.serviceAccount,
    timeoutMs: INTEGRITY_DECODE_TIMEOUT_MS,
    onFailure: (failure) => log.warn({ integrity: failure }, 'integrity: no verdict'),
  });

const TIER_COUNTERS: Readonly<Record<SessionIntegrity, StatsCounterName>> = {
  none: 'integrity_none',
  failed: 'integrity_failed',
  basic: 'integrity_basic',
  strong: 'integrity_strong',
};

export interface IntegrityGateOptions {
  /** Undefined: switched off. */
  config: PlayIntegrityConfig | undefined;
  /** The Play store's configuration in use now; undefined: Play is off. */
  play: () => PlayStoreConfig | undefined;
  decoderOf?: IntegrityDecoderFactory | undefined;
  timeoutMs?: number | undefined;
  now?: (() => number) | undefined;
  /** Counts a judged request (never waits, never fails it). */
  count?: ((counter: StatsCounterName) => void) | undefined;
  log: FastifyBaseLogger;
}

export interface IntegrityRequest {
  /** The build that asks (`X-Client`). */
  store: AppStore | undefined;
  token: string | undefined;
  /** The number the code goes to, as the server settled it (E.164). */
  e164: string;
}

export class IntegrityGate {
  private readonly config: PlayIntegrityConfig | undefined;
  private readonly play: () => PlayStoreConfig | undefined;
  private readonly decoderOf: IntegrityDecoderFactory;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly count: (counter: StatsCounterName) => void;
  private readonly log: FastifyBaseLogger;
  private built: { key: string; decoder: IntegrityDecoder } | null = null;

  constructor(options: IntegrityGateOptions) {
    this.config = options.config;
    this.play = options.play;
    this.decoderOf = options.decoderOf ?? playIntegrityDecoder;
    this.timeoutMs = options.timeoutMs ?? INTEGRITY_DECODE_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.count = options.count ?? (() => undefined);
    this.log = options.log;
  }

  get enabled(): boolean {
    return this.config !== undefined;
  }

  /** The request's tier; throws 403 `store_not_supported` for a verdict of another package. */
  async tierOf(request: IntegrityRequest, log: FastifyBaseLogger = this.log): Promise<SessionIntegrity> {
    const tier = await this.judge(request, log);
    try {
      this.count(TIER_COUNTERS[tier]);
    } catch {
      // Counting never changes an answer.
    }
    return tier;
  }

  private async judge(request: IntegrityRequest, log: FastifyBaseLogger): Promise<SessionIntegrity> {
    const config = this.config;
    if (!config || request.store !== 'play' || !request.token) return 'none';
    const play = this.play();
    if (!play) return 'none';
    let payload: IntegrityPayload | null;
    try {
      payload = await withTimeout(this.decoderFor(play).decode(request.token), this.timeoutMs);
    } catch (error) {
      log.warn({ timeout: error instanceof TimeoutError }, 'integrity: no verdict');
      return 'none';
    }
    if (payload === null) return 'none';
    if (namesOtherPackage(payload, play.packageName)) {
      log.warn('integrity: the verdict names another package; refused');
      throw new HttpProblem('store_not_supported', { detail: 'This build is not the one the server serves.' });
    }
    return integrityTier(payload, {
      packageName: play.packageName,
      requestHash: otpStartRequestHash(request.e164),
      nowMs: this.now(),
      certs: config.certDigests,
    });
  }

  /** The decoder of the Play configuration in use, built again when the package or the service account changes. */
  private decoderFor(play: PlayStoreConfig): IntegrityDecoder {
    const key = createHash('sha256').update(JSON.stringify([play.packageName, play.serviceAccount])).digest('hex');
    if (this.built?.key !== key) this.built = { key, decoder: this.decoderOf(play, this.log) };
    return this.built.decoder;
  }
}
