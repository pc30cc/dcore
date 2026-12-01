import { describe, expect, it } from 'vitest';
import { storageCertSha256Schema, storageLocationSchemas, storageSecretSchemas, storageSettingsSchemas, storageStoredSettingsSchemas } from '../../../src/index.js';
import {
  arvanEndpoint,
  copyKeys,
  createStorageView,
  ftpLeafOf,
  r2Endpoint,
  s3EndpointOf,
  storageCanBePrimary,
  storageEncryptForced,
  storagePresetDefaults,
  storedKeys,
  viewMirrorsOn,
  viewPrimary,
  type StorageViewMember,
} from '../../../src/server/index.js';

const id = '1287390234923410099';

describe('presets', () => {
  it('derive endpoints: R2 with its jurisdictions, ArvanCloud regions (old names normalized) or an explicit tier', () => {
    const account = '0123456789abcdef0123456789abcdef';
    expect(r2Endpoint(account, 'none')).toBe(`https://${account}.r2.cloudflarestorage.com`);
    expect(r2Endpoint(account, 'eu')).toBe(`https://${account}.eu.r2.cloudflarestorage.com`);
    expect(() => r2Endpoint('nope', 'none')).toThrow(TypeError);
    const arvan = storageLocationSchemas.arvan.parse({ region: 'ir-thr-at1', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
    expect(arvan.region).toBe('ir-central1');
    expect(storageLocationSchemas.arvan.parse({ region: 'ir-tbz-sh1', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' }).region).toBe('ir-northwest1');
    expect(s3EndpointOf('arvan', arvan as never)).toEqual({ endpoint: 'https://s3.ir-central1.arvanstorage.ir', region: 'ir-central1' });
    expect(s3EndpointOf('arvan', arvan as never, 'us-east-1').region).toBe('us-east-1');
    expect(arvanEndpoint('ir-central1', 'https://tier.storage.example.com')).toBe('https://tier.storage.example.com');
    const minio = storageLocationSchemas.minio.parse({ endpoint: 'https://s3.example.com', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
    expect(s3EndpointOf('minio', minio as never)).toEqual({ endpoint: 'https://s3.example.com', region: 'us-east-1' });
    expect(storageLocationSchemas.generic.parse({ endpoint: 'https://s3.example.com', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' }).region).toBe('auto');
  });

  it('keep ArvanCloud encrypted, FTP encrypted by default, and nothing promotable in this stage', () => {
    expect(storageEncryptForced('arvan')).toBe(true);
    expect(storageEncryptForced('r2')).toBe(false);
    expect(storageLocationSchemas.arvan.safeParse({ region: 'ir-central1', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket', encrypt: false }).success).toBe(false);
    const arvan = storageLocationSchemas.arvan.parse({ region: 'ir-central1', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
    expect([arvan.encrypt, arvan.copies]).toEqual([true, 'largest']);
    const ftp = storageLocationSchemas.ftp.parse({ host: 'backup.example.com', folder: '/srv' });
    expect([ftp.encrypt, ftp.copies, ftp.port]).toEqual([true, 'largest', 21]);
    const plain = storageLocationSchemas.r2.parse({ accountId: '0123456789abcdef0123456789abcdef', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' });
    expect([plain.encrypt, plain.copies]).toEqual([false, 'all']);
    const encrypted = storageLocationSchemas.r2.parse({ accountId: '0123456789abcdef0123456789abcdef', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket', encrypt: true });
    expect(encrypted.copies).toBe('largest');
    for (const type of ['r2', 'arvan', 'minio', 'generic', 'ftp'] as const) expect(storageCanBePrimary({ type, encrypt: false })).toBe(false);
    expect(storagePresetDefaults('r2')).toMatchObject({ kind: 's3', maxRps: 50, concurrency: 2 });
    expect(storagePresetDefaults('arvan').maxRps).toBe(25);
    expect(storagePresetDefaults('ftp')).toMatchObject({ kind: 'ftp', maxRps: 20, timeoutMs: 30_000 });
  });

  it('refuse two equal buckets, a bad bucket, unknown fields, and bounds outside their ranges', () => {
    expect(storageLocationSchemas.minio.safeParse({ endpoint: 'https://s3.example.com', privateBucket: 'same-bucket', mediaBucket: 'same-bucket' }).success).toBe(false);
    expect(storageLocationSchemas.minio.safeParse({ endpoint: 'https://s3.example.com', privateBucket: 'Bad_Bucket', mediaBucket: 'media-bucket' }).success).toBe(false);
    expect(storageLocationSchemas.minio.safeParse({ endpoint: 'https://s3.example.com', privateBucket: 'a..b', mediaBucket: 'media-bucket' }).success).toBe(false);
    expect(storageLocationSchemas.minio.safeParse({ endpoint: 'https://s3.example.com', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket', extra: 1 }).success).toBe(false);
    expect(storageLocationSchemas.minio.safeParse({ endpoint: 'ftp://s3.example.com', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' }).success).toBe(false);
    expect(storageSettingsSchemas.r2.parse({})).toEqual({ pathStyle: true, maxRps: 50, concurrency: 2, timeoutMs: 15_000 });
    expect(storageSettingsSchemas.r2.safeParse({ concurrency: 7 }).success).toBe(false);
    expect(storageSettingsSchemas.ftp.safeParse({ concurrency: 5 }).success).toBe(false);
    expect(storageSettingsSchemas.ftp.safeParse({ maxCps: 4 }).success).toBe(false);
    expect(storageSettingsSchemas.ftp.safeParse({ timeoutMs: 61_000 }).success).toBe(false);
    expect(storageSecretSchemas.ftp.safeParse({ username: 'u', password: 'p\r\nUSER root' }).success).toBe(false);
    expect(storageSecretSchemas.r2.safeParse({ accessKeyId: 'a b', secretAccessKey: 'x' }).success).toBe(false);
    // Stored settings are read leniently: unknown fields dropped, new ones defaulted.
    expect(storageStoredSettingsSchemas.minio.parse({ pathStyle: false, gone: 1 })).toEqual({ pathStyle: false, maxRps: 20, concurrency: 2, timeoutMs: 15_000 });
  });

  it('take a pasted certificate fingerprint as openssl prints it, and require it for a pin', () => {
    const hex = 'ab'.repeat(32);
    const pasted = `SHA256 Fingerprint=${hex.toUpperCase().match(/../g)!.join(':')}`;
    expect(storageCertSha256Schema.parse(pasted)).toBe(hex);
    expect(storageCertSha256Schema.safeParse('ab:cd').success).toBe(false);
    expect(storageSettingsSchemas.ftp.safeParse({ tls: 'pin' }).success).toBe(false);
    expect(storageSettingsSchemas.ftp.parse({ tls: 'pin', certSha256: pasted }).certSha256).toBe(hex);
    expect(storageSettingsSchemas.ftp.parse({})).toMatchObject({ protocol: 'ftps', tls: 'verify', certSha256: null, concurrency: 2, maxCps: 20, listCap: 9_000, timeoutMs: 30_000 });
  });
});

describe('stored keys', () => {
  it('cover every version and the sizes the member keeps', () => {
    expect(storedKeys({ kind: 's3', copies: 'all' }, id, 2).map((k) => k.name)).toEqual([
      `p/${id}/1/320.webp`,
      `p/${id}/1/640.webp`,
      `p/${id}/1/1080.webp`,
      `p/${id}/2/320.webp`,
      `p/${id}/2/640.webp`,
      `p/${id}/2/1080.webp`,
    ]);
    expect(storedKeys({ kind: 's3', copies: 'largest' }, id, 1)).toEqual([{ bucket: 'media', name: `p/${id}/1/1080.webp`, blobVer: 1, size: 1080 }]);
    const leaf = ftpLeafOf(id);
    expect(storedKeys({ kind: 'ftp', copies: 'largest' }, id, 2).map((k) => [k.bucket, k.name])).toEqual([
      ['folder', `${leaf}/${id}.1.1080.webp`],
      ['folder', `${leaf}/${id}.2.1080.webp`],
    ]);
    const primary = storedKeys({ kind: 's3', copies: 'all' }, id, 1, { upload: true });
    expect(primary[primary.length - 1]).toEqual({ bucket: 'private', name: `u/${id}`, blobVer: 1, size: null });
    expect(() => storedKeys({ kind: 'ftp', copies: 'all' }, id, 1, { upload: true })).toThrow(TypeError);
    expect(() => storedKeys({ kind: 's3', copies: 'all' }, id, 0)).toThrow(RangeError);
    expect(copyKeys({ kind: 's3', copies: 'all' }, id, 3).map((k) => k.name)).toEqual([`p/${id}/3/320.webp`, `p/${id}/3/640.webp`, `p/${id}/3/1080.webp`]);
  });
});

describe('the storage view', () => {
  const member = (id: number, status: StorageViewMember['status']): StorageViewMember => ({
    id,
    name: `m${id}`,
    kind: 's3',
    type: 'generic',
    status,
    source: id === 0 ? 'env' : 'panel',
    encrypt: false,
    copies: 'all',
    everOn: status === 'on',
    copiesUntil: null,
    settingsVersion: 'v',
    testedVersion: 'v',
    mark: null,
    concurrency: 2,
    maxRps: 20,
    driver: null,
    dataKey: null,
  });

  it('is frozen, names its primary, and lists the mirrors that are on', () => {
    const view = createStorageView({ rev: 4, deploymentId: 'f'.repeat(32), primaryId: 0, members: [member(0, 'on'), member(2, 'off'), member(3, 'on'), member(1, 'on')] });
    expect(Object.isFrozen(view)).toBe(true);
    expect(Object.isFrozen(view.members.get(3))).toBe(true);
    expect(viewPrimary(view).id).toBe(0);
    expect(viewMirrorsOn(view).map((m) => m.id)).toEqual([1, 3]);
    expect(() => createStorageView({ rev: 1, deploymentId: 'f'.repeat(32), primaryId: 9, members: [member(0, 'on')] })).toThrow(TypeError);
    expect(() => createStorageView({ rev: 1, deploymentId: 'x', primaryId: 0, members: [member(0, 'on')] })).toThrow(TypeError);
    expect(() => createStorageView({ rev: 1, deploymentId: 'f'.repeat(32), primaryId: 0, members: [member(0, 'on'), member(0, 'on')] })).toThrow(TypeError);
  });
});
