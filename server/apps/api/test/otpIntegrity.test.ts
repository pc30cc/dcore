import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import type { PlayStoreConfig } from '@app/config';
import type { StatsCounterName } from '@app/shared';
import { otpStartRequestHash, utcDay, type IntegrityDecoder, type IntegrityPayload } from '@app/shared/server';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BAZAAR,
  GOOGLE_CLIENT,
  authApp,
  device,
  migratedDatabase,
  phone,
  post,
  row,
  settingsWith,
  signInWithPhone,
  statements,
  type AuthHarness,
  type TempDatabase,
} from './authSupport.js';
import { IntegrityGate, type IntegrityDecoderFactory } from '../src/auth/integrity.js';
import { normalizePhone } from '../src/auth/otp.js';
import { HttpProblem } from '../src/lib/problem.js';
import { hasInfrastructure, testConfig } from './support.js';

/**
 * The integrity check of `POST /v1/auth/otp/start`, with the decoder faked
 * (Google is never called): the gate on its own, then the route end to end
 * through verify to `sessions.integrity`.
 */

const PACKAGE = 'app.example.play';
const CERT = createHash('sha256').update('release certificate').digest('base64url');
const OTHER_CERT = createHash('sha256').update('another certificate').digest('base64url');

function serviceAccountJson(email = 'integrity@demo-project.iam.gserviceaccount.com'): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return JSON.stringify({
    type: 'service_account',
    project_id: 'demo-project',
    client_email: email,
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    private_key_id: 'k1',
  });
}

const PLAY_CONFIGURED = { PLAY_PACKAGE_NAME: PACKAGE, PLAY_SERVICE_ACCOUNT_JSON: serviceAccountJson() };
const ON_ENV = { ...PLAY_CONFIGURED, PLAY_INTEGRITY_ENABLED: 'true', PLAY_CERT_SHA256: `${CERT}=` };

type Verdict = IntegrityPayload | null | 'hang' | 'throw';

/** Verdicts by token; an unknown token decodes to null (no verdict). */
class FakeVerdicts implements IntegrityDecoder {
  readonly verdicts = new Map<string, Verdict>();
  readonly decoded: string[] = [];

  async decode(token: string): Promise<IntegrityPayload | null> {
    this.decoded.push(token);
    const verdict = this.verdicts.get(token) ?? null;
    if (verdict === 'hang') return new Promise<never>(() => undefined);
    if (verdict === 'throw') throw new Error('decoder broke');
    return verdict;
  }

  /** A new token that decodes to `verdict`. */
  token(verdict: Verdict): string {
    const token = `itk.${randomBytes(24).toString('base64url')}`;
    this.verdicts.set(token, verdict);
    return token;
  }

  reset(): void {
    this.verdicts.clear();
    this.decoded.length = 0;
  }
}

/** A verdict of the configured package for `e164`, strong unless changed. */
function verdict(
  e164: string,
  change: {
    requestPackageName?: string;
    appPackageName?: string;
    requestHash?: string;
    timestampMillis?: string;
    app?: string;
    device?: string[];
    certs?: string[];
  } = {},
): IntegrityPayload {
  return {
    requestDetails: {
      requestPackageName: change.requestPackageName ?? PACKAGE,
      requestHash: change.requestHash ?? otpStartRequestHash(e164),
      timestampMillis: change.timestampMillis ?? String(Date.now() - 2_000),
    },
    appIntegrity: {
      appRecognitionVerdict: change.app ?? 'PLAY_RECOGNIZED',
      packageName: change.appPackageName ?? PACKAGE,
      certificateSha256Digest: change.certs ?? [CERT],
      versionCode: '42',
    },
    deviceIntegrity: { deviceRecognitionVerdict: change.device ?? ['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY'] },
    accountDetails: { appLicensingVerdict: 'LICENSED' },
  };
}

const silent = pino({ level: 'silent' });
const playConfig = (packageName = PACKAGE, clientEmail = 'integrity@demo-project.iam.gserviceaccount.com'): PlayStoreConfig => ({
  packageName,
  serviceAccount: { clientEmail, privateKey: 'unused', privateKeyId: undefined, tokenUri: 'https://oauth2.googleapis.com/token' },
  rtdn: undefined,
});

describe('the integrity gate', () => {
  const e164 = '+989121234567';
  let fake: FakeVerdicts;
  let built: PlayStoreConfig[];
  let counted: StatsCounterName[];
  let play: PlayStoreConfig | undefined;
  const gate = (options: { on?: boolean; certs?: string[]; timeoutMs?: number; count?: (c: StatsCounterName) => void } = {}) =>
    new IntegrityGate({
      config: options.on === false ? undefined : { certDigests: options.certs ?? [CERT] },
      play: () => play,
      decoderOf: (config) => {
        built.push(config);
        return fake;
      },
      timeoutMs: options.timeoutMs ?? 200,
      count: options.count ?? ((counter) => counted.push(counter)),
      log: silent,
    });

  beforeEach(() => {
    fake = new FakeVerdicts();
    built = [];
    counted = [];
    play = playConfig();
  });

  it('judges a play build\'s token, and counts each request\'s tier', async () => {
    const g = gate();
    expect(g.enabled).toBe(true);
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 })).toBe('strong');
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict(e164, { app: 'UNRECOGNIZED_VERSION' })), e164 })).toBe('basic');
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict(e164, { device: ['MEETS_BASIC_INTEGRITY'] })), e164 })).toBe('basic');
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict('+989121234568')), e164 })).toBe('failed');
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict(e164, { certs: [OTHER_CERT] })), e164 })).toBe('failed');
    expect(await g.tierOf({ store: 'play', token: fake.token(null), e164 })).toBe('none');
    expect(counted).toEqual(['integrity_strong', 'integrity_basic', 'integrity_basic', 'integrity_failed', 'integrity_failed', 'integrity_none']);
    // One decoder for the configuration in use.
    expect(built).toHaveLength(1);
    expect(fake.decoded).toHaveLength(6);
  });

  it('gives none without decoding when off, for another build, without a token, or with Play turned off', async () => {
    const token = fake.token(verdict(e164));
    expect(gate({ on: false }).enabled).toBe(false);
    expect(await gate({ on: false }).tierOf({ store: 'play', token, e164 })).toBe('none');
    expect(await gate().tierOf({ store: 'bazaar', token, e164 })).toBe('none');
    expect(await gate().tierOf({ store: undefined, token, e164 })).toBe('none');
    expect(await gate().tierOf({ store: 'play', token: undefined, e164 })).toBe('none');
    expect(await gate().tierOf({ store: 'play', token: '', e164 })).toBe('none');
    play = undefined;
    expect(await gate().tierOf({ store: 'play', token, e164 })).toBe('none');
    expect(fake.decoded).toEqual([]);
    expect(built).toEqual([]);
    expect(counted).toEqual(Array(6).fill('integrity_none'));
  });

  it('gives none for a decode that fails or outlasts its time', async () => {
    const g = gate({ timeoutMs: 100 });
    expect(await g.tierOf({ store: 'play', token: fake.token('throw'), e164 })).toBe('none');
    const started = Date.now();
    expect(await g.tierOf({ store: 'play', token: fake.token('hang'), e164 })).toBe('none');
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(90);
    expect(took).toBeLessThan(2_000);
    expect(counted).toEqual(['integrity_none', 'integrity_none']);
  });

  it('refuses a verdict of another package with 403 store_not_supported, and counts nothing', async () => {
    for (const change of [{ requestPackageName: 'app.example.other' }, { appPackageName: 'app.example.other' }]) {
      const refused = gate().tierOf({ store: 'play', token: fake.token(verdict(e164, change)), e164 });
      await expect(refused).rejects.toBeInstanceOf(HttpProblem);
      await expect(refused).rejects.toMatchObject({ code: 'store_not_supported', statusCode: 403, message: 'This build is not the one the server serves.' });
    }
    expect(counted).toEqual([]);
  });

  it('builds the decoder again when the package or the service account changes', async () => {
    const g = gate();
    await g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 });
    await g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 });
    play = playConfig(PACKAGE, 'rotated@demo-project.iam.gserviceaccount.com');
    await g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 });
    play = playConfig('app.example.next');
    // The verdict names the old package: refused under the new one.
    await expect(g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 })).rejects.toMatchObject({ code: 'store_not_supported' });
    expect(built.map((p) => [p.packageName, p.serviceAccount.clientEmail])).toEqual([
      [PACKAGE, 'integrity@demo-project.iam.gserviceaccount.com'],
      [PACKAGE, 'rotated@demo-project.iam.gserviceaccount.com'],
      ['app.example.next', 'integrity@demo-project.iam.gserviceaccount.com'],
    ]);
  });

  it('answers even when counting throws', async () => {
    const g = gate({
      count: () => {
        throw new Error('no counter');
      },
    });
    expect(await g.tierOf({ store: 'play', token: fake.token(verdict(e164)), e164 })).toBe('strong');
  });
});

describe('integrity configuration of the API', () => {
  it('needs the Play package and service account with the switch on, and keeps the certificate list', () => {
    expect(() => testConfig({ PLAY_INTEGRITY_ENABLED: 'true' })).toThrow(/PLAY_INTEGRITY_ENABLED/);
    expect(() => testConfig({ ...PLAY_CONFIGURED, PLAY_CERT_SHA256: 'not-a-digest' })).toThrow(/PLAY_CERT_SHA256/);
    expect(testConfig(PLAY_CONFIGURED).store.playIntegrity).toBeUndefined();
    expect(testConfig({ ...PLAY_CONFIGURED, PLAY_INTEGRITY_ENABLED: 'false', PLAY_CERT_SHA256: CERT }).store.playIntegrity).toBeUndefined();
    expect(testConfig(ON_ENV).store.playIntegrity).toEqual({ certDigests: [CERT] });
    expect(testConfig({ ...ON_ENV, PLAY_CERT_SHA256: '' }).store.playIntegrity).toEqual({ certDigests: [] });
  });
});

describe.skipIf(!hasInfrastructure)('the integrity check of a sign-in code request (PostgreSQL and Valkey)', () => {
  let db: TempDatabase;
  let h: AuthHarness;
  const fake = new FakeVerdicts();
  const builtFor: string[] = [];
  const factory: IntegrityDecoderFactory = (play) => {
    builtFor.push(play.packageName);
    return fake;
  };
  const tokens: string[] = [];
  const tokenOf = (v: Verdict): string => {
    const token = fake.token(v);
    tokens.push(token);
    return token;
  };

  const start = (h: AuthHarness, number: string, integrityToken: string | undefined, headers: Record<string, string> = {}) =>
    post(h, '/v1/auth/otp/start', { phone: number, locale: 'fa', ...(integrityToken === undefined ? {} : { integrityToken }) }, headers);

  /** Starts with `integrityToken`, signs in with the code sent, and reads the new session's integrity. */
  async function signIn(h: AuthHarness, number: string, integrityToken: string | undefined, headers: Record<string, string> = {}) {
    const started = await start(h, number, integrityToken, headers);
    expect(started.statusCode, started.body).toBe(200);
    expect(statements(started)).toBe(0);
    const e164 = normalizePhone(number) ?? '';
    const code = h.sms.kavenegar.codeFor(e164) ?? h.sms.telnyx.codeFor(e164);
    expect(code).toBeDefined();
    const verified = await post(h, '/v1/auth/otp/verify', { challengeId: started.json<{ challengeId: string }>().challengeId, code, ...device() }, headers);
    expect(verified.statusCode, verified.body).toBe(200);
    const { accessToken } = verified.json<{ accessToken: string }>();
    const { sessionId } = await h.app.tokens.verify(accessToken);
    const session = await row<{ integrity: number | null }>(db, 'SELECT integrity FROM sessions WHERE id = $1', [sessionId]);
    return { verified, integrity: session.integrity };
  }

  const counter = async (h: AuthHarness, name: StatsCounterName): Promise<number> => Number((await h.app.redis.get(h.app.keys.statsCounter(name, utcDay(Date.now())))) ?? 0);

  // Every request of the suite comes from one address.
  const settings = settingsWith({ caps: { ip_hourly: 1_000, verify_ip_hourly: 1_000 } });

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await authApp(db, { env: ON_ENV, settings, integrityDecoder: factory });
  }, 60_000);
  afterAll(async () => {
    // Never a token in any line the app wrote.
    const written = h.logs.join('\n');
    for (const token of tokens) expect(written).not.toContain(token);
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => {
    fake.reset();
  });

  it('keeps a strong verdict on the challenge and writes it to the session at verify, with no extra statement', async () => {
    const before = await counter(h, 'integrity_strong');
    const number = phone('ir');
    const token = tokenOf(verdict(number));
    const { verified, integrity } = await signIn(h, number, token);
    expect(integrity).toBe(3);
    expect(fake.decoded).toEqual([token]);
    expect(builtFor).toEqual([PACKAGE]);
    // A new account: the same 6 statements as a sign-in without a token.
    expect(statements(verified)).toBe(6);
    await vi.waitFor(async () => expect(await counter(h, 'integrity_strong')).toBe(before + 1));
    // And again on the same account (4 statements, as ever).
    await h.app.redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(number)));
    const again = await signInWithPhone(h, number);
    expect(statements(again)).toBe(4);
  });

  it('stores basic, failed and none as the verdict earns, and sends the code each time', async () => {
    const cases: [string, (n: string) => Verdict, number][] = [
      ['basic: an app version Play does not know', (n) => verdict(n, { app: 'UNRECOGNIZED_VERSION' }), 2],
      ['basic: basic integrity only', (n) => verdict(n, { device: ['MEETS_BASIC_INTEGRITY'] }), 2],
      ['failed: another number\'s hash', () => verdict(phone('ir')), 1],
      ['failed: an old verdict', (n) => verdict(n, { timestampMillis: String(Date.now() - 11 * 60_000) }), 1],
      ['failed: no device label', (n) => verdict(n, { device: [] }), 1],
      ['failed: an app Play does not recognise', (n) => verdict(n, { app: 'UNRECOGNIZED' }), 1],
      ['failed: a certificate not on the list', (n) => verdict(n, { certs: [OTHER_CERT] }), 1],
      ['none: no verdict', () => null, 0],
      ['none: a decoder that fails', () => 'throw', 0],
    ];
    const before = { basic: await counter(h, 'integrity_basic'), failed: await counter(h, 'integrity_failed'), none: await counter(h, 'integrity_none') };
    for (const [label, make, code] of cases) {
      const number = phone(label.startsWith('failed: another') ? 'us' : 'ir');
      const { integrity } = await signIn(h, number, tokenOf(make(number)));
      expect(integrity, label).toBe(code);
    }
    expect(fake.decoded).toHaveLength(cases.length);
    await vi.waitFor(async () => {
      expect(await counter(h, 'integrity_basic')).toBe(before.basic + 2);
      expect(await counter(h, 'integrity_failed')).toBe(before.failed + 5);
      expect(await counter(h, 'integrity_none')).toBe(before.none + 2);
    });
  });

  it('stores none for a play build without a token, and for a Bazaar build whatever it sends', async () => {
    expect((await signIn(h, phone('ir'), undefined)).integrity).toBe(0);
    const number = phone('ir');
    const bazaar = await signIn(h, number, tokenOf(verdict(number)), { 'x-client': BAZAAR });
    expect(bazaar.integrity).toBe(0);
    expect(fake.decoded).toEqual([]);
  });

  it('checks the hash against the number as the server settles it', async () => {
    const number = phone('ir');
    const typed = `${number.slice(0, 3)} ${number.slice(3, 6)} ${number.slice(6, 9)} ${number.slice(9)}`;
    expect(typed).not.toBe(number);
    expect((await signIn(h, typed, tokenOf(verdict(number)))).integrity).toBe(3);
    const other = phone('ir');
    expect((await signIn(h, other, tokenOf(verdict(other, { requestHash: otpStartRequestHash(`${other.slice(0, 3)} ${other.slice(3)}`) })))).integrity).toBe(1);
  });

  it('refuses a verdict of another package with 403 store_not_supported: no code is sent, and the number\'s counts are given back', async () => {
    for (const change of [{ requestPackageName: 'app.example.other' }, { appPackageName: 'app.example.other' }]) {
      const number = phone('ir');
      const sent = h.sms.kavenegar.sent.length;
      const refused = await start(h, number, tokenOf(verdict(number, change)));
      expect(refused.statusCode).toBe(403);
      expect(statements(refused)).toBe(0);
      expect(refused.json()).toMatchObject({ code: 'store_not_supported', detail: 'This build is not the one the server serves.' });
      expect(h.sms.kavenegar.sent.length).toBe(sent);
      expect(h.sms.kavenegar.codeFor(number)).toBeUndefined();
      // The resend wait was given back: a request without a token goes through at once.
      expect((await signIn(h, number, undefined)).integrity).toBe(0);
    }
  });

  it('gives none for a decode that takes longer than 3 s, and sends the code', async () => {
    const number = phone('ir');
    const started = Date.now();
    const { integrity } = await signIn(h, number, tokenOf('hang'));
    const took = Date.now() - started;
    expect(integrity).toBe(0);
    expect(took).toBeGreaterThanOrEqual(2_900);
    expect(took).toBeLessThan(8_000);
  }, 15_000);

  it('leaves a Google sign-in\'s session without a tier', async () => {
    const { nonceId, nonce } = (await post(h, '/v1/auth/google/nonce', {})).json<{ nonceId: string; nonce: string }>();
    const google = await post(h, '/v1/auth/google', { idToken: h.google.mint({ sub: '9191', audience: GOOGLE_CLIENT, nonce }), nonceId, ...device() });
    expect(google.statusCode, google.body).toBe(200);
    const { sessionId } = await h.app.tokens.verify(google.json<{ accessToken: string }>().accessToken);
    expect((await row<{ integrity: number | null }>(db, 'SELECT integrity FROM sessions WHERE id = $1', [sessionId])).integrity).toBeNull();
  });

  describe('with the switch off', () => {
    let off: AuthHarness;
    beforeAll(async () => {
      off = await authApp(db, { env: PLAY_CONFIGURED, settings, integrityDecoder: factory });
    }, 60_000);
    afterAll(async () => {
      const written = off.logs.join('\n');
      for (const token of tokens) expect(written).not.toContain(token);
      await off?.close();
    });

    it('ignores the token: nothing is decoded and the session reads none', async () => {
      const built = builtFor.length;
      const number = phone('ir');
      expect((await signIn(off, number, tokenOf(verdict(number)))).integrity).toBe(0);
      const other = phone('ir');
      expect((await signIn(off, other, tokenOf(verdict(other, { requestPackageName: 'app.example.other' })))).integrity).toBe(0);
      expect(fake.decoded).toEqual([]);
      expect(builtFor.length).toBe(built);
    });
  });
});
