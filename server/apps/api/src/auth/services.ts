import {
  countEvents,
  FailClosedLimits,
  FakeSmsSender,
  JoseGoogleIdTokenVerifier,
  KavenegarSender,
  LoggingSmsSender,
  OtpStore,
  providerOutcome,
  RefreshGrace,
  SmsIrSender,
  SmsRouter,
  TelnyxSender,
  type GoogleIdTokenVerifier,
  type SmsSender,
} from '@app/shared/server';
import fp from 'fastify-plugin';
import { IntegrityGate, type IntegrityDecoderFactory } from './integrity.js';
import { AuthSettingsHolder } from './settings.js';

/**
 * The sign-in services, built once per process from the configuration and
 * shared by every route that sends or checks a code (sign-in, adding a
 * phone, the public deletion page):
 *
 * - `app.sms`: the SMS providers configured here, routed per number by
 *   app_config `auth.sms_routing`;
 * - `app.otp`: OTP challenges in Valkey; `app.limits`: fail-closed limits;
 * - `app.refreshGrace`: the refresh grace (30 s from the new pair's first use);
 * - `app.google`: the Google ID-token verifier, null when
 *   GOOGLE_WEB_CLIENT_ID is unset;
 * - `app.authSettings`: the auth settings in memory (the config loader
 *   updates them);
 * - `app.integrity`: the Play Integrity check of a sign-in code request
 *   (with the Play store's configuration in use when it runs).
 */

declare module 'fastify' {
  interface FastifyInstance {
    authSettings: AuthSettingsHolder;
    sms: SmsRouter;
    otp: OtpStore;
    limits: FailClosedLimits;
    refreshGrace: RefreshGrace;
    google: GoogleIdTokenVerifier | null;
    integrity: IntegrityGate;
  }
}

export interface AuthServicesOptions {
  /** Senders to use instead of the configured providers (tests). */
  smsSenders?: readonly SmsSender[] | undefined;
  /** A verifier to use instead of Google's keys (tests). */
  google?: GoogleIdTokenVerifier | undefined;
  authSettings?: AuthSettingsHolder | undefined;
  /** The refresh grace (30 s); tests shorten it. */
  refreshGraceMs?: number | undefined;
  /** Builds the Play Integrity decoder (tests); otherwise Google's decode endpoint. */
  integrityDecoder?: IntegrityDecoderFactory | undefined;
}

export const authServicesPlugin = fp<AuthServicesOptions>(
  async (app, options) => {
    const { sms, google } = app.config;
    let senders: SmsSender[];
    let fallback: SmsSender | undefined;
    if (options.smsSenders) {
      senders = [...options.smsSenders];
    } else {
      senders = [];
      if (sms.kavenegar) senders.push(new KavenegarSender({ ...sms.kavenegar, timeoutMs: sms.timeoutMs }));
      if (sms.smsir) senders.push(new SmsIrSender({ ...sms.smsir, timeoutMs: sms.timeoutMs }));
      if (sms.telnyx) senders.push(new TelnyxSender({ ...sms.telnyx, timeoutMs: sms.timeoutMs }));
      // Never in production (the configuration refuses it): routed to as `fake`, and the stand-in for unconfigured providers.
      if (sms.fake === 'memory') fallback = new FakeSmsSender('fake');
      if (sms.fake === 'log') fallback = new LoggingSmsSender((line) => app.log.info(line));
      if (fallback) senders.push(fallback);
    }
    app.log.info({ providers: senders.map((s) => s.name) }, 'sms providers');

    app.decorate('authSettings', options.authSettings ?? new AuthSettingsHolder());
    const smsOutcome = providerOutcome(app.redis, app.keys, 'sms', (error) => app.log.debug({ err: error }, 'sms outcome not counted'));
    app.decorate('sms', new SmsRouter(senders, { fallback, onAttempt: (ok) => smsOutcome(ok) }));
    app.decorate('otp', new OtpStore({ redis: app.redis, keys: app.keys, hasher: app.secrets.hasher, sealer: app.secrets.sealer }));
    app.decorate('limits', new FailClosedLimits(app.redis));
    app.decorate('refreshGrace', new RefreshGrace({ redis: app.redis, keys: app.keys, graceMs: options.refreshGraceMs }));
    app.decorate('google', options.google ?? (google.webClientId ? new JoseGoogleIdTokenVerifier() : null));
    const integrityLog = app.log.child({ component: 'integrity' });
    app.decorate(
      'integrity',
      new IntegrityGate({
        config: app.config.store.playIntegrity,
        // Read per request: the providers runtime (registered later) holds the Play entry in use.
        play: () => (app.hasDecorator('providers') ? app.providers.current().configs.play : app.config.store.play),
        decoderOf: options.integrityDecoder,
        count: (counter) => {
          countEvents(app.redis, app.keys, { [counter]: 1 }).catch((error: unknown) => integrityLog.debug({ err: error }, 'integrity: not counted'));
        },
        log: integrityLog,
      }),
    );
    if (app.config.store.playIntegrity) integrityLog.info({ certificates: app.config.store.playIntegrity.certDigests.length }, 'integrity: on');
  },
  { name: 'auth-services', fastify: '5.x' },
);
