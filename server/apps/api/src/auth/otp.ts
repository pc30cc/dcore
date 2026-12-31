import { onlyCountryOf, otpPrefixCap, sessionIntegrity, smsProvidersFor, type OtpChallenge, type SessionIntegrity, type SmsProviderName } from '@app/shared';
import { LimitUnavailableError, SmsRoutingError, hashDomains, ipRateKey, type Limit, type OtpPurpose } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpProblem } from '../lib/problem.js';

/**
 * Starting and checking one-time codes, for signing in and for adding a
 * phone to an account. No PostgreSQL on either path: the challenge, the
 * code's HMAC and every limit live in Valkey, and every limit fails closed
 * (Valkey down: no code is sent and none is accepted).
 *
 * Limits on a start, all counted together or not at all (app_config
 * `auth.otp_caps`): the resend wait and a daily count per number, an hourly
 * count per IP (IPv6 per /56), a daily count per install (when the app
 * names it), and an hourly count per country prefix (the longest listed
 * one; unlisted prefixes share `default`). When nothing could be sent they
 * are given back, except the IP's.
 *
 * A number that asks again while its last code is still good has not got that
 * message: the next one goes through another of its services first, when
 * the routing names more than one. A service that took the message and never
 * delivered it answers like one that did, so only the person can tell.
 *
 * A sign-in start also judges the play build's Play Integrity token
 * (auth/integrity.ts) once the limits passed, so a token costs a decode only
 * within them: its tier rides on the challenge to the session; a verdict of
 * another package refuses the start like an unsent code (no challenge, the
 * counts but the IP's given back).
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DIGITS = new Map<string, string>([...'۰۱۲۳۴۵۶۷۸۹', ...'٠١٢٣٤٥٦٧٨٩'].map((d, i): [string, string] => [d, String(i % 10)]));

/** A mobile number as it is written inside Iran: 0912…, 912…, 98912…, and with both the country's code and the zero. */
const IN_IRAN = /^(?:(?:\+|00)?98)?0?(9[0-9]{9})$/;

/**
 * The number as E.164, or null. Spaces, dashes, dots and brackets are
 * dropped and Persian or Arabic digits read as digits; +98 numbers must be
 * mobile numbers (the only ones that take an SMS there). In an app for Iran
 * alone (`only`, the brand's one country) a number is also taken as people
 * write it there, without the country's code.
 */
export function normalizePhone(input: string, only: string | null = null): string | null {
  if (input.length > 40) return null;
  const compact = input.replace(/[\s\u200c\u200e\u200f().-]/g, '').replace(/[۰-۹٠-٩]/g, (d) => DIGITS.get(d) ?? d);
  const inIran = only === 'IR' ? IN_IRAN.exec(compact)?.[1] : undefined;
  if (inIran !== undefined) return `+98${inIran}`;
  const e164 = compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
  if (!/^\+[1-9][0-9]{7,14}$/.test(e164)) return null;
  if (e164.startsWith('+98') && !/^\+989[0-9]{9}$/.test(e164)) return null;
  return e164;
}

/** The address limits count by: the client's IP (an IPv6 /56), as a key segment. */
export function ipSegment(request: FastifyRequest): string {
  return ipRateKey(request.clientIp ?? request.ip).replaceAll('/', '_');
}

function utcHour(now: number): string {
  return new Date(now).toISOString().slice(0, 13).replace(/[-T]/g, '');
}

function rateLimited(retryAfterMs: number, detail?: string): HttpProblem {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1_000));
  return new HttpProblem('rate_limited', { detail, retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
}

/** The services in the routing's order, the one that sent the last code at the end. */
export function othersFirst(providers: readonly SmsProviderName[], last: string | null): SmsProviderName[] {
  return [...providers.filter((name) => name !== last), ...providers.filter((name) => name === last)];
}

export interface StartInput {
  phone: string;
  channel?: 'sms' | 'call' | undefined;
  locale: string;
  smsAppHash?: string | undefined;
  installId?: string | undefined;
  /** The play build's Play Integrity token (sign-in only). */
  integrityToken?: string | undefined;
  purpose: OtpPurpose;
}

/** Sends a code (or, for a review account, makes a challenge with none to send). */
export async function startOtp(app: FastifyInstance, request: FastifyRequest, input: StartInput): Promise<OtpChallenge> {
  const e164 = normalizePhone(input.phone, onlyCountryOf(app.brand));
  if (e164 === null) throw new HttpProblem('phone_invalid');
  const settings = app.authSettings.get();
  const phoneHash = app.otp.phoneKeyHash(e164);
  // Store reviewers' accounts sign in whatever the routing says: nothing is sent to them.
  const review = input.purpose === 'signin' ? settings.reviewAccounts.find((a) => a.phone_hash === phoneHash) : undefined;
  const providers = smsProvidersFor(settings.routing, e164);
  if (providers.length === 0 && !review) throw new HttpProblem('phone_not_allowed');
  const { caps, otp } = settings;
  const now = Date.now();
  const prefix = otpPrefixCap(caps, e164);
  const limits: Limit[] = [
    { name: 'resend_wait', key: app.keys.otpResendWait(phoneHash), cap: 1, windowMs: caps.resend_seconds * 1_000 },
    { name: 'ip_hourly', key: app.keys.otpIpLimit(ipSegment(request)), cap: caps.ip_hourly, windowMs: HOUR_MS },
  ];
  if (!review) {
    limits.push({ name: 'phone_daily', key: app.keys.otpPhoneLimit(phoneHash), cap: caps.phone_daily, windowMs: DAY_MS });
    limits.push({ name: 'prefix_hourly', key: app.keys.otpPrefixLimit(prefix.prefix, utcHour(now)), cap: prefix.cap, windowMs: HOUR_MS + 60_000 });
  }
  if (input.installId) {
    limits.push({ name: 'install_daily', key: app.keys.otpInstallLimit(input.installId), cap: caps.install_daily, windowMs: DAY_MS });
  }

  let challenge;
  let sentVia: string | null;
  let integrity: SessionIntegrity | undefined;
  try {
    // A refused number (age or a ban) is answered like any other here: a
    // different answer would tell anyone which numbers are refused. Its code
    // is sent, and otp/verify refuses it from device_bans, to its holder only.
    const verdict = await app.limits.take(limits);
    if (!verdict.ok) {
      request.log.info({ limit: verdict.limit.name }, 'otp start refused by a limit');
      throw rateLimited(verdict.retryAfterMs);
    }
    integrity = input.purpose === 'signin' ? await signInIntegrity(app, request, input.integrityToken, e164, limits) : undefined;
    [challenge, sentVia] = await Promise.all([
      app.otp.issue({
        e164,
        purpose: input.purpose,
        length: otp.length,
        ttlSeconds: otp.ttl_seconds,
        reviewHash: review?.otp_hash,
        integrity: integrity === undefined ? undefined : sessionIntegrity.code(integrity),
      }),
      app.redis.get(app.keys.otpSentVia(phoneHash)),
    ]);
  } catch (error) {
    if (error instanceof HttpProblem || error instanceof TypeError || error instanceof RangeError) throw error;
    // LimitUnavailableError (Valkey): fail closed.
    request.log.error({ err: error, limitsDown: error instanceof LimitUnavailableError }, 'otp start: Valkey unavailable, refused');
    throw new HttpProblem('sms_unavailable', { detail: 'Codes cannot be sent right now.', headers: { 'retry-after': '30' }, cause: error });
  }

  let channel: 'sms' | 'call' = input.channel ?? 'sms';
  if (challenge.code !== null) {
    try {
      const sent = await app.sms.send(othersFirst(providers, sentVia), {
        phone: e164,
        code: challenge.code,
        appName: '',
        locale: input.locale,
        channel,
        appHash: input.smsAppHash,
      });
      channel = sent.channel;
      request.log.info({ provider: sent.provider, channel, failedOver: sent.failedOver, again: sentVia !== null, integrity }, 'otp sent');
      await app.redis
        .multi()
        .set(app.keys.otpSentVia(phoneHash), sent.provider, 'EX', otp.ttl_seconds)
        .del(app.keys.opsCodesFailed())
        .exec()
        .catch((error: unknown) => request.log.warn({ err: error }, 'otp sent: its service not noted'));
    } catch (error) {
      await app.otp.discard(e164, input.purpose, challenge);
      // Nothing went out: give the number's and the prefix's counts back (not the IP's).
      await app.limits.refund(limits.filter((l) => l.name !== 'ip_hourly').map((l) => l.key));
      if (error instanceof SmsRoutingError) {
        request.log.warn({ attempts: error.attempts }, `otp not sent: ${error.kind}`);
        if (error.kind === 'unavailable') await noteCodeNotSent(app, request, phoneHash);
        throw error.kind === 'rejected' ? new HttpProblem('phone_invalid') : new HttpProblem('sms_unavailable', { headers: { 'retry-after': '30' } });
      }
      throw error;
    }
  } else {
    request.log.info('otp challenge for a review account (nothing sent)');
  }
  return {
    challengeId: challenge.challengeId,
    codeLength: otp.length,
    ttlSeconds: otp.ttl_seconds,
    resendAfterSeconds: caps.resend_seconds,
    channel,
  };
}

/** Remembers the number (its keyed hash) that got no code, for the alert `codes_not_sent`. */
async function noteCodeNotSent(app: FastifyInstance, request: FastifyRequest, phoneHash: string): Promise<void> {
  await app.redis
    .multi()
    .zadd(app.keys.opsCodesFailed(), Date.now(), phoneHash)
    .zremrangebyrank(app.keys.opsCodesFailed(), 0, -1_001)
    .expire(app.keys.opsCodesFailed(), DAY_MS / 1_000)
    .exec()
    .catch((error: unknown) => request.log.warn({ err: error }, 'otp not sent: not noted for the alert'));
}

/**
 * The integrity tier of a sign-in start. A verdict of another package
 * refuses it: the counts just taken are given back (not the IP's), as for a
 * code that could not be sent.
 */
async function signInIntegrity(app: FastifyInstance, request: FastifyRequest, token: string | undefined, e164: string, limits: readonly Limit[]): Promise<SessionIntegrity> {
  try {
    return await app.integrity.tierOf({ store: request.client?.store, token, e164 }, request.log);
  } catch (error) {
    await app.limits
      .refund(limits.filter((l) => l.name !== 'ip_hourly').map((l) => l.key))
      .catch((refundError: unknown) => request.log.warn({ err: refundError }, 'otp start: counts not given back'));
    throw error;
  }
}

/**
 * Checks a code; returns the number it was sent to, and the integrity tier
 * of a sign-in challenge (a sessions.integrity code; undefined when the
 * challenge carries none). 5 wrong codes (app_config `auth.otp.max_attempts`)
 * end the challenge; every attempt counts against the IP's hourly verify
 * limit. A right one gives the IP its two counts back: hundreds of phones
 * share one address behind a mobile carrier or a VPN, so what an address may
 * use up is codes nobody entered and wrong ones, not people signing in.
 */
export async function verifyOtp(
  app: FastifyInstance,
  request: FastifyRequest,
  input: { challengeId: string; code: string; purpose: OtpPurpose },
): Promise<{ e164: string; review: boolean; integrity: number | undefined }> {
  const settings = app.authSettings.get();
  const ipLimit: Limit = { name: 'verify_ip_hourly', key: app.keys.otpVerifyIpLimit(ipSegment(request)), cap: settings.caps.verify_ip_hourly, windowMs: HOUR_MS };
  let check;
  let phoneHash: string | null;
  try {
    phoneHash = await app.otp.phoneHashOf(input.challengeId);
    if (phoneHash === null) {
      const verdict = await app.limits.take([ipLimit]);
      if (!verdict.ok) throw rateLimited(verdict.retryAfterMs);
      throw new HttpProblem('otp_expired');
    }
    check = await app.otp.verify({
      challengeId: input.challengeId,
      phoneHash,
      purpose: input.purpose,
      code: input.code,
      maxAttempts: settings.otp.max_attempts,
      ipKey: ipLimit.key,
      ipCap: ipLimit.cap,
      ipWindowMs: ipLimit.windowMs,
    });
  } catch (error) {
    if (error instanceof HttpProblem) throw error;
    request.log.error({ err: error }, 'otp verify: Valkey unavailable, refused');
    throw new HttpProblem('service_unavailable', { detail: 'Codes cannot be checked right now.', headers: { 'retry-after': '30' }, cause: error });
  }
  switch (check.outcome) {
    case 'ok':
      // Its message came: the next code may go the same way.
      await Promise.all([app.limits.refund([ipLimit.key, app.keys.otpIpLimit(ipSegment(request))]), app.redis.del(app.keys.otpSentVia(phoneHash)).catch(() => undefined)]);
      return { e164: check.phone, review: check.review, integrity: check.integrity };
    case 'wrong':
      throw new HttpProblem('otp_invalid', { extensions: { attemptsLeft: check.attemptsLeft } });
    case 'locked':
      throw new HttpProblem('otp_locked');
    case 'ip_limited':
      throw rateLimited(check.retryAfterMs);
    default:
      throw new HttpProblem('otp_expired');
  }
}

/** The keyed hashes of a number under every pepper (current first), for lookups and bans. */
export function phoneHashes(app: FastifyInstance, e164: string) {
  return app.secrets.hasher.hashAll(hashDomains.phone, e164);
}
