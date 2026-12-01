import { createHash, createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DataSealer,
  STORAGE_FINGERPRINT_LABEL,
  canonicalJson,
  keyedStorageFingerprint,
  locationStorageFingerprint,
  plainStorageFingerprint,
  secretStorageFingerprints,
} from '../../../src/server/index.js';

const sha12 = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);

describe('storage fingerprints', () => {
  const sealer = new DataSealer(new Map([[3, randomBytes(32)], [4, randomBytes(32)]]), 4);
  const key = sealer.derivedKey(STORAGE_FINGERPRINT_LABEL);

  it('fingerprint the access key id plain, so the owner can compare it with sha256sum', () => {
    expect(plainStorageFingerprint('AKIAEXAMPLEKEY')).toBe(sha12('AKIAEXAMPLEKEY'));
    const fps = secretStorageFingerprints(key, 's3', { accessKeyId: 'AKIAEXAMPLEKEY', secretAccessKey: 'chosen-by-a-person' });
    expect(fps['accessKeyId']).toEqual({ fp: sha12('AKIAEXAMPLEKEY') });
  });

  it('key every secret (every preset, the FTP user and password) and the location, with the key id', () => {
    for (const [kind, secrets] of [
      ['s3', { accessKeyId: 'id', secretAccessKey: 'minio-root-password' }],
      ['ftp', { username: 'backup', password: 'hunter2hunter2' }],
    ] as const) {
      const fps = secretStorageFingerprints(key, kind, secrets);
      for (const [field, value] of Object.entries(secrets)) {
        if (field === 'accessKeyId') continue;
        expect(fps[field]!.kid).toBe(4);
        expect(fps[field]!.fp).toMatch(/^[0-9a-f]{12}$/);
        expect(fps[field]!.fp).not.toBe(sha12(value));
        expect(fps[field]!.fp).toBe(createHmac('sha256', key.key).update(`${field}\n${value}`).digest('hex').slice(0, 12));
      }
    }
    const location = locationStorageFingerprint(key, { host: 'backup.example.com', folder: '/srv', port: 21 });
    expect(location.kid).toBe(4);
    expect(locationStorageFingerprint(key, { port: 21, folder: '/srv', host: 'backup.example.com' })).toEqual(location);
  });

  it('give the same value in two fields two fingerprints, and change with the key', () => {
    expect(keyedStorageFingerprint(key, 'username', 'same').fp).not.toBe(keyedStorageFingerprint(key, 'password', 'same').fp);
    const older = sealer.derivedKey(STORAGE_FINGERPRINT_LABEL, 3);
    expect(older.kid).toBe(3);
    expect(keyedStorageFingerprint(older, 'password', 'x').fp).not.toBe(keyedStorageFingerprint(key, 'password', 'x').fp);
    const other = new DataSealer(new Map([[4, randomBytes(32)]]), 4).derivedKey(STORAGE_FINGERPRINT_LABEL);
    expect(keyedStorageFingerprint(other, 'password', 'x').fp).not.toBe(keyedStorageFingerprint(key, 'password', 'x').fp);
  });

  it('derive keys that are never sealing keys', () => {
    expect(() => sealer.derivedKey('seal:providers.fcm.secrets')).toThrow(TypeError);
    expect(() => sealer.derivedKey('')).toThrow(TypeError);
    expect(() => sealer.derivedKey('x', 9)).toThrow();
    expect(sealer.derivedKey('a').key.equals(sealer.derivedKey('b').key)).toBe(false);
  });

  it('write canonical JSON with sorted keys at every level', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null }, e: undefined })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
  });
});
