import { createHash } from 'node:crypto';
import type { SessionIntegrity } from '../../codes.js';
import type { IntegrityPayload } from '../clients/playIntegrity.js';

/**
 * Judging a decoded Play Integrity verdict (standard request) of a sign-in
 * code request. Pure: the caller decodes, checks {@link namesOtherPackage}
 * first (a verdict of another package is refused), and maps "no verdict"
 * to `none`.
 *
 * - `failed`: the request hash is not the one expected, the verdict is older
 *   than {@link INTEGRITY_MAX_AGE_MS} or more than
 *   {@link INTEGRITY_MAX_AHEAD_MS} ahead, `requestPackageName` is not the
 *   package, the device has no label, the app is `UNRECOGNIZED`, or a
 *   certificate list is configured and no digest of the verdict is in it;
 * - `strong`: the app `PLAY_RECOGNIZED` on a device that meets device (or
 *   strong) integrity;
 * - `basic`: otherwise, a device that meets at least basic integrity with the
 *   app `PLAY_RECOGNIZED`, `UNRECOGNIZED_VERSION` or `UNEVALUATED`;
 * - `failed`: anything else.
 */

/** The tiers a verdict can earn (`none` is the absence of one). */
export type IntegrityVerdictTier = Exclude<SessionIntegrity, 'none'>;

export const INTEGRITY_MAX_AGE_MS = 10 * 60_000;
export const INTEGRITY_MAX_AHEAD_MS = 60_000;

/** What a token for `POST /v1/auth/otp/start` is bound to: base64url (no padding) SHA-256 of `otp.start:<E.164>`. */
export function otpStartRequestHash(e164: string): string {
  return createHash('sha256').update(`otp.start:${e164}`, 'utf8').digest('base64url');
}

/** A base64url certificate digest without its padding, as the configured list holds it. */
export function certificateDigestKey(digest: string): string {
  return digest.replace(/=+$/, '');
}

const named = (value: string | undefined): value is string => value !== undefined && value !== '';

/** The verdict names a package (the request's or the app's) other than `packageName`. */
export function namesOtherPackage(payload: IntegrityPayload, packageName: string): boolean {
  return [payload.requestDetails?.requestPackageName, payload.appIntegrity?.packageName].some((name) => named(name) && name !== packageName);
}

export interface IntegrityExpectation {
  packageName: string;
  /** {@link otpStartRequestHash} of the number the code goes to. */
  requestHash: string;
  nowMs: number;
  /** Accepted certificate digests (base64url, no padding); empty: any. */
  certs: readonly string[];
}

const DEVICE_LABELS = new Set(['MEETS_DEVICE_INTEGRITY', 'MEETS_STRONG_INTEGRITY']);

function timestampOf(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const ms = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(ms) ? ms : null;
}

export function integrityTier(payload: IntegrityPayload, expected: IntegrityExpectation): IntegrityVerdictTier {
  const request = payload.requestDetails;
  if (request?.requestHash !== expected.requestHash) return 'failed';
  if (request.requestPackageName !== expected.packageName) return 'failed';
  const at = timestampOf(request.timestampMillis);
  if (at === null || at < expected.nowMs - INTEGRITY_MAX_AGE_MS || at > expected.nowMs + INTEGRITY_MAX_AHEAD_MS) return 'failed';
  const labels = payload.deviceIntegrity?.deviceRecognitionVerdict ?? [];
  if (labels.length === 0) return 'failed';
  const app = payload.appIntegrity?.appRecognitionVerdict;
  if (app === 'UNRECOGNIZED') return 'failed';
  if (expected.certs.length > 0) {
    const digests = (payload.appIntegrity?.certificateSha256Digest ?? []).map(certificateDigestKey);
    if (!digests.some((digest) => expected.certs.includes(digest))) return 'failed';
  }
  const device = labels.some((label) => DEVICE_LABELS.has(label));
  if (device && app === 'PLAY_RECOGNIZED') return 'strong';
  const basic = device || labels.includes('MEETS_BASIC_INTEGRITY');
  if (basic && (app === 'PLAY_RECOGNIZED' || app === 'UNRECOGNIZED_VERSION' || app === 'UNEVALUATED')) return 'basic';
  return 'failed';
}
