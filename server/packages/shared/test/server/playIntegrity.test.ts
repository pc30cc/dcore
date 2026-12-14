import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { importSPKI, jwtVerify } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  INTEGRITY_MAX_AGE_MS,
  INTEGRITY_MAX_AHEAD_MS,
  PLAY_INTEGRITY_SCOPE,
  PlayIntegrityClient,
  certificateDigestKey,
  integrityTier,
  namesOtherPackage,
  otpStartRequestHash,
  type IntegrityDecodeFailure,
  type IntegrityPayload,
} from '../../src/server/index.js';

/**
 * Play Integrity on the sign-in code request: the decode client against a
 * local fake of Google (its token endpoint checks the service account's
 * assertion and the scope; no real Google), and the tier of a verdict, branch
 * by branch.
 */

const PACKAGE = 'app.example.play';
const PHONE = '+989121234567';
const HASH = otpStartRequestHash(PHONE);
const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const digest = (seed: string) => createHash('sha256').update(seed).digest('base64url');
const CERT = digest('cert-a');

/** A verdict as Google decodes a standard request's token, for a genuine app on a genuine device. */
function verdict(patch: { request?: Record<string, unknown>; app?: Record<string, unknown> | null; device?: Record<string, unknown> | null } = {}): IntegrityPayload {
  return {
    requestDetails: { requestPackageName: PACKAGE, requestHash: HASH, timestampMillis: String(NOW - 5_000), ...patch.request },
    ...(patch.app === null ? {} : { appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: PACKAGE, certificateSha256Digest: [CERT], versionCode: '120', ...patch.app } }),
    ...(patch.device === null ? {} : { deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY'], ...patch.device } }),
    accountDetails: { appLicensingVerdict: 'LICENSED' },
  };
}

const expected = (certs: readonly string[] = []) => ({ packageName: PACKAGE, requestHash: HASH, nowMs: NOW, certs });

describe('the request hash a code request\'s token is bound to', () => {
  it('is base64url (no padding) of SHA-256 of otp.start:<E.164>', () => {
    expect(otpStartRequestHash(PHONE)).toBe('jtz8W7wTSRA5XHm7Moyc2UzSJrgb5Swp7yQ3KBN0Y58');
    expect(otpStartRequestHash('+14155550123')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(otpStartRequestHash('+14155550123')).not.toBe(HASH);
  });
});

describe('the tier of a verdict', () => {
  it('is strong for a Play-recognized app on a device that meets device or strong integrity', () => {
    expect(integrityTier(verdict(), expected())).toBe('strong');
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] } }), expected())).toBe('strong');
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY', 'MEETS_STRONG_INTEGRITY'] } }), expected())).toBe('strong');
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: ['MEETS_STRONG_INTEGRITY'] } }), expected())).toBe('strong');
    // The time as a number, and a certificate in the configured list.
    expect(integrityTier(verdict({ request: { timestampMillis: NOW } }), expected([CERT]))).toBe('strong');
  });

  it('is basic with basic integrity only, or an app that is a version Play does not know, or not evaluated', () => {
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } }), expected())).toBe('basic');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' } }), expected())).toBe('basic');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' }, device: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } }), expected())).toBe('basic');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNEVALUATED', packageName: undefined, certificateSha256Digest: undefined } }), expected())).toBe('basic');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNEVALUATED' }, device: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } }), expected())).toBe('basic');
  });

  it('fails a verdict bound to another request, of another package, or of no package', () => {
    expect(integrityTier(verdict({ request: { requestHash: otpStartRequestHash('+989121234568') } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ request: { requestHash: undefined } }), expected())).toBe('failed');
    expect(integrityTier({ ...verdict(), requestDetails: undefined }, expected())).toBe('failed');
    expect(integrityTier(verdict({ request: { requestPackageName: undefined } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ request: { requestPackageName: 'app.example.other' } }), expected())).toBe('failed');
  });

  it('fails a verdict older than 10 minutes or more than a minute ahead, or without a time', () => {
    expect(integrityTier(verdict({ request: { timestampMillis: String(NOW - INTEGRITY_MAX_AGE_MS) } }), expected())).toBe('strong');
    expect(integrityTier(verdict({ request: { timestampMillis: String(NOW - INTEGRITY_MAX_AGE_MS - 1) } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ request: { timestampMillis: String(NOW + INTEGRITY_MAX_AHEAD_MS) } }), expected())).toBe('strong');
    expect(integrityTier(verdict({ request: { timestampMillis: String(NOW + INTEGRITY_MAX_AHEAD_MS + 1) } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ request: { timestampMillis: undefined } }), expected())).toBe('failed');
  });

  it('fails a device with no label, or with none that meets basic integrity', () => {
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: [] } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: undefined } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ device: null }), expected())).toBe('failed');
    expect(integrityTier(verdict({ device: { deviceRecognitionVerdict: ['MEETS_VIRTUAL_INTEGRITY'] } }), expected())).toBe('failed');
  });

  it('fails an app Play does not recognize, or with no recognition verdict', () => {
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNRECOGNIZED' } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNRECOGNIZED' }, device: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } }), expected())).toBe('failed');
    expect(integrityTier(verdict({ app: null }), expected())).toBe('failed');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'SOMETHING_NEW' } }), expected())).toBe('failed');
  });

  it('fails a certificate outside the configured list, and takes any certificate without one', () => {
    const other = digest('cert-b');
    expect(integrityTier(verdict(), expected([other]))).toBe('failed');
    expect(integrityTier(verdict({ app: { certificateSha256Digest: [] } }), expected([CERT]))).toBe('failed');
    expect(integrityTier(verdict({ app: { appRecognitionVerdict: 'UNEVALUATED', certificateSha256Digest: undefined } }), expected([CERT]))).toBe('failed');
    expect(integrityTier(verdict({ app: { certificateSha256Digest: [other, CERT] } }), expected([CERT]))).toBe('strong');
    expect(integrityTier(verdict({ app: { certificateSha256Digest: [`${CERT}=`] } }), expected([CERT]))).toBe('strong');
    expect(integrityTier(verdict({ app: { certificateSha256Digest: [other] } }), expected([]))).toBe('strong');
    expect(certificateDigestKey(`${CERT}=`)).toBe(CERT);
  });
});

describe('a verdict that names another package', () => {
  it('is told by the request\'s package or the app\'s, never by their absence', () => {
    expect(namesOtherPackage(verdict(), PACKAGE)).toBe(false);
    expect(namesOtherPackage(verdict({ request: { requestPackageName: 'app.example.bazaar' } }), PACKAGE)).toBe(true);
    expect(namesOtherPackage(verdict({ app: { packageName: 'app.example.bazaar' } }), PACKAGE)).toBe(true);
    expect(namesOtherPackage(verdict({ request: { requestPackageName: undefined }, app: { packageName: undefined } }), PACKAGE)).toBe(false);
    expect(namesOtherPackage(verdict({ request: { requestPackageName: '' }, app: null }), PACKAGE)).toBe(false);
    expect(namesOtherPackage({}, PACKAGE)).toBe(false);
  });
});

// ─── The decode client against a fake Google ──────────────────────────────

type Mode = 'ok' | 'status' | 'slow' | 'not-json' | 'no-payload' | 'refuse-once' | 'drop';

class FakeIntegrityGoogle {
  readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly account = {
    clientEmail: 'integrity@project.iam.gserviceaccount.com',
    privateKey: this.keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    privateKeyId: 'k1',
  };
  private server: Server | null = null;
  base = '';
  mode: Mode = 'ok';
  status = 400;
  tokenFails = false;
  payload: unknown = verdict();
  exchanges = 0;
  decodes: { path: string; authorization: string | undefined; body: unknown }[] = [];
  private issued = new Set<string>();

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  reset(): void {
    this.mode = 'ok';
    this.status = 400;
    this.tokenFails = false;
    this.payload = verdict();
    this.exchanges = 0;
    this.decodes = [];
  }

  client(options: { timeoutMs?: number; failures?: IntegrityDecodeFailure[] } = {}): PlayIntegrityClient {
    return new PlayIntegrityClient({
      packageName: PACKAGE,
      account: this.account,
      apiBase: this.base,
      tokenUrl: `${this.base}/token`,
      timeoutMs: options.timeoutMs ?? 3_000,
      onFailure: (failure) => options.failures?.push(failure),
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.method === 'POST' && req.url === '/token') {
      this.exchanges += 1;
      if (this.tokenFails) return json(503, { error: 'unavailable' });
      const form = new URLSearchParams(text);
      try {
        const key = await importSPKI(this.keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), 'RS256');
        const { payload } = await jwtVerify(form.get('assertion') ?? '', key, { issuer: this.account.clientEmail, audience: `${this.base}/token` });
        if (payload['scope'] !== PLAY_INTEGRITY_SCOPE) return json(400, { error: 'invalid_scope' });
      } catch {
        return json(400, { error: 'invalid_grant' });
      }
      const token = `at-${this.exchanges}`;
      this.issued.add(token);
      return json(200, { access_token: token, expires_in: 3_600, token_type: 'Bearer' });
    }
    if (req.method === 'POST' && req.url?.endsWith(':decodeIntegrityToken')) {
      const authorization = req.headers.authorization;
      this.decodes.push({ path: req.url, authorization, body: JSON.parse(text) as unknown });
      if (this.mode === 'refuse-once') {
        this.mode = 'ok';
        this.issued.clear();
      }
      if (!this.issued.has((authorization ?? '').replace(/^Bearer /, ''))) return json(401, { error: { code: 401, status: 'UNAUTHENTICATED' } });
      switch (this.mode) {
        case 'status':
          return json(this.status, { error: { code: this.status, status: 'INVALID_ARGUMENT' } });
        case 'slow':
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          return json(200, { tokenPayloadExternal: this.payload });
        case 'not-json':
          res.writeHead(200, { 'content-type': 'application/json' }).end('{"tokenPayloadExternal": ');
          return;
        case 'no-payload':
          return json(200, { tokenPayloadExternal: 'not a verdict' });
        case 'drop':
          req.socket.destroy();
          return;
        default:
          return json(200, { tokenPayloadExternal: this.payload });
      }
    }
    json(404, { error: 'not found' });
  }
}

describe('the Play Integrity decode client (fake Google)', () => {
  const google = new FakeIntegrityGoogle();
  const TOKEN = 'integrity-token-0123456789-secret';

  beforeAll(async () => {
    await google.start();
  });
  afterAll(async () => {
    await google.stop();
  });
  beforeEach(() => google.reset());

  it('decodes with the package in the path, the token in the body and a bearer token of the playintegrity scope, exchanged once', async () => {
    const client = google.client();
    for (let i = 0; i < 3; i += 1) expect(await client.decode(TOKEN)).toEqual(verdict());
    expect(google.exchanges).toBe(1);
    expect(client.tokenExchanges).toBe(1);
    expect(client.requests).toBe(3);
    expect(google.decodes).toHaveLength(3);
    expect(google.decodes[0]).toEqual({ path: `/v1/${PACKAGE}:decodeIntegrityToken`, authorization: 'Bearer at-1', body: { integrity_token: TOKEN } });
  });

  it('reads a field of another type as absent, and keeps the fields it does not read', async () => {
    google.payload = { ...verdict(), deviceIntegrity: { deviceRecognitionVerdict: 'MEETS_DEVICE_INTEGRITY' }, environmentDetails: { playProtectVerdict: 'NO_ISSUES' } };
    const decoded = await google.client().decode(TOKEN);
    expect(decoded?.deviceIntegrity?.deviceRecognitionVerdict).toBeUndefined();
    expect(decoded?.['environmentDetails']).toEqual({ playProtectVerdict: 'NO_ISSUES' });
    expect(integrityTier(decoded!, expected())).toBe('failed');
  });

  it('answers null for a non-2xx answer, with its status and never the token', async () => {
    const failures: IntegrityDecodeFailure[] = [];
    const client = google.client({ failures });
    google.mode = 'status';
    for (const status of [400, 403, 500, 503]) {
      google.status = status;
      expect(await client.decode(TOKEN)).toBeNull();
    }
    expect(failures).toEqual([400, 403, 500, 503].map((status) => ({ reason: 'status', status })));
    expect(JSON.stringify(failures)).not.toContain(TOKEN);
  });

  it('answers null once its deadline passed, without waiting for Google', async () => {
    const failures: IntegrityDecodeFailure[] = [];
    const client = google.client({ timeoutMs: 150, failures });
    google.mode = 'slow';
    const started = Date.now();
    expect(await client.decode(TOKEN)).toBeNull();
    expect(Date.now() - started).toBeLessThan(900);
    expect(failures).toEqual([{ reason: 'timeout' }]);
  });

  it('answers null for an answer that is not JSON, or not a verdict', async () => {
    const failures: IntegrityDecodeFailure[] = [];
    const client = google.client({ failures });
    google.mode = 'not-json';
    expect(await client.decode(TOKEN)).toBeNull();
    google.mode = 'no-payload';
    expect(await client.decode(TOKEN)).toBeNull();
    expect(failures).toEqual([{ reason: 'answer' }, { reason: 'answer' }]);
  });

  it('answers null when the connection drops or no access token can be had', async () => {
    const failures: IntegrityDecodeFailure[] = [];
    google.mode = 'drop';
    expect(await google.client({ failures }).decode(TOKEN)).toBeNull();
    google.mode = 'ok';
    google.tokenFails = true;
    expect(await google.client({ failures }).decode(TOKEN)).toBeNull();
    expect(failures.map((f) => f.reason)).toEqual(['network', 'auth']);
  });

  it('exchanges a new access token after a 401 and tries once more', async () => {
    const client = google.client();
    expect(await client.decode(TOKEN)).not.toBeNull();
    google.mode = 'refuse-once';
    expect(await client.decode(TOKEN)).toEqual(verdict());
    expect(google.exchanges).toBe(2);
    expect(google.decodes.map((d) => d.authorization)).toEqual(['Bearer at-1', 'Bearer at-1', 'Bearer at-2']);
  });

  it('refuses a key that is not the service account\'s at the token endpoint', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const failures: IntegrityDecodeFailure[] = [];
    const client = new PlayIntegrityClient({
      packageName: PACKAGE,
      account: { ...google.account, privateKey: other },
      apiBase: google.base,
      tokenUrl: `${google.base}/token`,
      onFailure: (failure) => failures.push(failure),
    });
    expect(await client.decode(TOKEN)).toBeNull();
    expect(failures).toEqual([{ reason: 'auth' }]);
    expect(google.decodes).toHaveLength(0);
  });
});
