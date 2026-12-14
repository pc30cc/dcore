import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, PLAY_ENV, parseEnv, playIntegrityEnvShape, storeConfigOf, storeEnvShape } from '../src/index.js';

/**
 * Store credentials: every store is optional, a half-set store stops the
 * process with the variable's name, and no message carries a value.
 */

const serviceAccount = JSON.stringify({
  type: 'service_account',
  client_email: 'billing@project.iam.gserviceaccount.com',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  private_key_id: 'k1',
});
const rsaKey = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function issues(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.issues.map((i) => `${i.variable}: ${i.message}`);
    throw error;
  }
  return [];
}

describe('store credentials', () => {
  it('leaves both stores unconfigured when nothing is set', () => {
    expect(storeConfigOf({})).toEqual({ play: undefined, bazaar: undefined });
  });

  it('reads Google Play (raw or base64 JSON) with and without RTDN', () => {
    const play = storeConfigOf({ PLAY_PACKAGE_NAME: 'app.example.play', PLAY_SERVICE_ACCOUNT_JSON: Buffer.from(serviceAccount).toString('base64') }).play;
    expect(play).toMatchObject({ packageName: 'app.example.play', serviceAccount: { clientEmail: 'billing@project.iam.gserviceaccount.com', tokenUri: 'https://oauth2.googleapis.com/token' }, rtdn: undefined });
    const withRtdn = storeConfigOf({
      PLAY_PACKAGE_NAME: 'app.example.play',
      PLAY_SERVICE_ACCOUNT_JSON: serviceAccount,
      PLAY_RTDN_AUDIENCE: 'https://api.example.com/v1/webhooks/play/rtdn',
      PLAY_RTDN_PUSH_SA_EMAIL: 'push@project.iam.gserviceaccount.com',
    }).play;
    expect(withRtdn?.rtdn).toEqual({ audience: 'https://api.example.com/v1/webhooks/play/rtdn', pushServiceAccountEmail: 'push@project.iam.gserviceaccount.com' });
  });

  it('reads Cafe Bazaar with the Pishkhan token, or the older OAuth client', () => {
    const token = storeConfigOf({ BAZAAR_PACKAGE_NAME: 'app.example.bazaar', BAZAAR_RSA_PUBLIC_KEY: rsaKey, BAZAAR_PISHKHAN_API_TOKEN: 'pishkhan-token-value' }).bazaar;
    expect(token?.auth).toEqual({ kind: 'pishkhan', token: 'pishkhan-token-value' });
    const oauth = storeConfigOf({
      BAZAAR_PACKAGE_NAME: 'app.example.bazaar',
      BAZAAR_RSA_PUBLIC_KEY: rsaKey,
      BAZAAR_CLIENT_ID: 'client-id',
      BAZAAR_CLIENT_SECRET: 'client-secret-value',
      BAZAAR_REFRESH_TOKEN: 'refresh-token-value',
    }).bazaar;
    expect(oauth?.auth.kind).toBe('oauth');
  });

  it('refuses a half-set store, naming the variables and never a value', () => {
    const found = [
      ...issues(() => storeConfigOf({ PLAY_PACKAGE_NAME: 'app.example.play' })),
      ...issues(() => storeConfigOf({ PLAY_PACKAGE_NAME: 'app.example.play', PLAY_SERVICE_ACCOUNT_JSON: '{"client_email":"secret-looking-value"}' })),
      ...issues(() => storeConfigOf({ PLAY_RTDN_AUDIENCE: 'https://api.example.com/rtdn' })),
      ...issues(() => storeConfigOf({ BAZAAR_PISHKHAN_API_TOKEN: 'pishkhan-token-value' })),
      ...issues(() => storeConfigOf({ BAZAAR_PACKAGE_NAME: 'app.example.bazaar', BAZAAR_RSA_PUBLIC_KEY: rsaKey, BAZAAR_CLIENT_ID: 'client-id' })),
    ];
    expect(found.some((i) => i.startsWith('PLAY_SERVICE_ACCOUNT_JSON'))).toBe(true);
    expect(found.some((i) => i.startsWith('PLAY_RTDN_PUSH_SA_EMAIL'))).toBe(true);
    expect(found.some((i) => i.startsWith('BAZAAR_RSA_PUBLIC_KEY'))).toBe(true);
    expect(found.some((i) => i.startsWith('BAZAAR_CLIENT_ID'))).toBe(true);
    for (const issue of found) {
      expect(issue).not.toContain('secret-looking-value');
      expect(issue).not.toContain('pishkhan-token-value');
    }
  });
});

describe('Play Integrity on the code request', () => {
  const schema = z.object({ ...storeEnvShape, ...playIntegrityEnvShape });
  const load = (env: Record<string, string>) => storeConfigOf(parseEnv(schema, env));
  const play = { PLAY_PACKAGE_NAME: 'app.example.play', PLAY_SERVICE_ACCOUNT_JSON: serviceAccount };
  const digest = (seed: string) => createHash('sha256').update(seed).digest('base64url');

  it('is off by default, and off while the switch is, whatever else is set', () => {
    expect(load({}).playIntegrity).toBeUndefined();
    expect(load(play).playIntegrity).toBeUndefined();
    expect(load({ ...play, PLAY_INTEGRITY_ENABLED: 'false', PLAY_CERT_SHA256: digest('a') }).playIntegrity).toBeUndefined();
  });

  it('turns on with the Play package and service account, with the certificate list it is given', () => {
    expect(load({ ...play, PLAY_INTEGRITY_ENABLED: 'true' }).playIntegrity).toEqual({ certDigests: [] });
    const padded = Buffer.from(createHash('sha256').update('b').digest()).toString('base64url') + '=';
    expect(load({ ...play, PLAY_INTEGRITY_ENABLED: '1', PLAY_CERT_SHA256: ` ${digest('a')}, ${padded},${digest('a')} ` }).playIntegrity).toEqual({
      certDigests: [digest('a'), digest('b')],
    });
  });

  it('refuses the switch without the Play package and service account, naming the variable', () => {
    for (const env of [{}, { PLAY_PACKAGE_NAME: 'app.example.play' }, { PLAY_SERVICE_ACCOUNT_JSON: serviceAccount }]) {
      expect(issues(() => load({ ...env, PLAY_INTEGRITY_ENABLED: 'true' }))).toContain('PLAY_INTEGRITY_ENABLED: requires PLAY_PACKAGE_NAME and PLAY_SERVICE_ACCOUNT_JSON');
    }
  });

  it('refuses a switch that is not a boolean and a certificate that is not a base64url SHA-256 digest, never quoting it', () => {
    expect(issues(() => load({ ...play, PLAY_INTEGRITY_ENABLED: 'maybe' }))).toEqual(['PLAY_INTEGRITY_ENABLED: must be true or false']);
    const hex = createHash('sha256').update('a').digest('hex').toUpperCase().match(/../g)!.join(':');
    for (const value of [hex, digest('a').slice(0, 40), `${digest('a')}+`, createHash('sha256').update('a').digest('base64').replaceAll('=', '').replace(/[A-Za-z0-9]/, '+')]) {
      const found = issues(() => load({ ...play, PLAY_INTEGRITY_ENABLED: 'true', PLAY_CERT_SHA256: value }));
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/^PLAY_CERT_SHA256\.0: must be base64url SHA-256 certificate digests/);
      expect(found[0]).not.toContain(value);
    }
    const many = Array.from({ length: 11 }, (_, i) => digest(String(i))).join(',');
    expect(issues(() => load({ ...play, PLAY_CERT_SHA256: many }))).toEqual(['PLAY_CERT_SHA256: lists at most 10 digests']);
  });

  it('lists both variables with the Play ones', () => {
    expect(PLAY_ENV).toContain('PLAY_INTEGRITY_ENABLED');
    expect(PLAY_ENV).toContain('PLAY_CERT_SHA256');
    expect(Object.keys(playIntegrityEnvShape).sort()).toEqual(['PLAY_CERT_SHA256', 'PLAY_INTEGRITY_ENABLED']);
  });
});
