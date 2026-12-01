import { createHash, randomBytes } from 'node:crypto';
import { DataSealer, STORAGE_FINGERPRINT_LABEL, locationStorageFingerprint, secretStorageFingerprints } from '@app/shared/server';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  StorageSettingsError,
  envMember,
  memberAuditView,
  mergeMemberUpdate,
  newDataKey,
  openMember,
  prepareMemberCreate,
  settingsVersion,
  storageDataPurpose,
  storagePoolFlagsOf,
  storageMemberCodesOf,
  storageMemberRecordOf,
  storageSecretPurpose,
  type StorageMemberRecord,
} from '../src/index.js';

const sealer = new DataSealer(new Map([[1, randomBytes(32)], [2, randomBytes(32)]]), 2);
const sha12 = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);

const s3Input = {
  type: 'minio' as const,
  name: 'Backup MinIO',
  location: { endpoint: 'https://s3.example.com', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket' },
  settings: {},
  secrets: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'person-chosen-secret' },
};

function record(id: number, prepared: ReturnType<typeof prepareMemberCreate>): StorageMemberRecord {
  return {
    id,
    type: prepared.type,
    status: 'off',
    name: prepared.name,
    location: prepared.location,
    encrypt: prepared.encrypt,
    copies: prepared.copies,
    settings: prepared.settings,
    fingerprints: prepared.fingerprints as unknown as Record<string, unknown>,
    secrets: prepared.secrets,
    dataKey: prepared.dataKey,
  };
}

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof StorageSettingsError) return `${error.code} ${error.pointer}`;
    throw error;
  }
  return undefined;
}

describe('storage pool members', () => {
  it('seal each secret field for its member and field, so a copied blob does not open', () => {
    const prepared = prepareMemberCreate(3, s3Input, sealer);
    const text = prepared.secrets.toString('utf8');
    expect(text).not.toContain('person-chosen-secret');
    expect(text).not.toContain('AKIDEXAMPLE');
    const opened = openMember(record(3, prepared), sealer);
    expect(opened).toMatchObject({ state: 'open', type: 'minio', kind: 's3', secrets: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'person-chosen-secret' }, dataKey: null });
    // The same blob under another member id, or with its fields swapped, does not open.
    expect(openMember(record(4, prepared), sealer)).toEqual({ state: 'unreadable', reason: 'secrets' });
    const fields = JSON.parse(text) as Record<string, string>;
    const swapped = Buffer.from(JSON.stringify({ accessKeyId: fields['secretAccessKey'], secretAccessKey: fields['accessKeyId'] }));
    expect(openMember({ ...record(3, prepared), secrets: swapped }, sealer)).toEqual({ state: 'unreadable', reason: 'secrets' });
    // Another deployment's keys, or none.
    expect(openMember(record(3, prepared), new DataSealer(new Map([[2, randomBytes(32)]]), 2))).toEqual({ state: 'unreadable', reason: 'secrets' });
    expect(openMember(record(3, prepared), null)).toEqual({ state: 'unreadable', reason: 'secrets' });
    expect(storageSecretPurpose(3, 'password')).toBe('storage.3.secrets.password');
  });

  it('give an encrypted member a data key sealed for its own purpose', () => {
    const prepared = prepareMemberCreate(5, { type: 'ftp', name: 'NAS', location: { host: 'backup.example.com', folder: '/srv/photos' }, settings: {}, secrets: { username: 'backup', password: 'hunter2hunter2' } }, sealer, { canon: 'ftp|backup.example.com|21|/srv/photos/' });
    expect(prepared).toMatchObject({ kind: 'ftp', encrypt: true, copies: 'largest', location: { host: 'backup.example.com', port: 21, folder: '/srv/photos', canon: 'ftp|backup.example.com|21|/srv/photos/' } });
    expect(prepared.location).not.toHaveProperty('encrypt');
    const opened = openMember(record(5, prepared), sealer);
    expect(opened.state).toBe('open');
    if (opened.state === 'open') expect(opened.dataKey?.length).toBe(32);
    expect(sealer.open(prepared.dataKey!, storageDataPurpose(5))).toHaveLength(32);
    expect(() => sealer.open(prepared.dataKey!, storageSecretPurpose(5, 'password'))).toThrow();
    expect(openMember({ ...record(5, prepared), dataKey: null }, sealer)).toEqual({ state: 'unreadable', reason: 'data_key' });
    expect(openMember({ ...record(5, prepared), dataKey: newDataKey(sealer, 6).sealed }, sealer)).toEqual({ state: 'unreadable', reason: 'data_key' });
    expect(code(() => prepareMemberCreate(5, { ...s3Input, type: 'ftp', location: { host: 'backup.example.com', folder: '/srv' } }, sealer))).toBe('invalid /location/folder');
  });

  it('fingerprint the access key id plain and every other secret and the location keyed, as the shared core does', () => {
    const prepared = prepareMemberCreate(3, s3Input, sealer);
    const key = sealer.derivedKey(STORAGE_FINGERPRINT_LABEL);
    expect(prepared.fingerprints.secrets['accessKeyId']).toEqual({ fp: sha12('AKIDEXAMPLE') });
    expect(prepared.fingerprints.secrets).toEqual(secretStorageFingerprints(key, 's3', s3Input.secrets));
    expect(prepared.fingerprints.secrets['secretAccessKey']!.fp).not.toBe(sha12('person-chosen-secret'));
    expect(prepared.fingerprints.location).toEqual(locationStorageFingerprint(key, { type: 'minio', ...prepared.location, encrypt: false, copies: 'all' }));
    expect(prepared.fingerprints.location.kid).toBe(2);
  });

  it('keep blank secret fields without opening them, and move the settings version with a key or setting change', () => {
    const stored = record(3, prepareMemberCreate(3, s3Input, sealer));
    const opening = { ...sealer, open: () => { throw new Error('the API never opens a secret'); }, openText: () => { throw new Error('the API never opens a secret'); }, seal: sealer.seal.bind(sealer), derivedKey: sealer.derivedKey.bind(sealer) };
    const renamed = mergeMemberUpdate(stored, { name: 'Renamed', secrets: { accessKeyId: '', secretAccessKey: undefined } }, opening);
    expect(renamed.changed).toEqual(['name']);
    expect(renamed.needsTest).toBe(false);
    expect(renamed.secrets.equals(Buffer.from(stored.secrets!))).toBe(true);
    const newKey = mergeMemberUpdate(stored, { secrets: { secretAccessKey: 'rotated-secret' } }, opening);
    expect(newKey.changed).toEqual(['secrets.secretAccessKey']);
    expect(newKey.needsTest).toBe(true);
    expect(newKey.settingsVersion).not.toBe(settingsVersion(stored));
    expect(openMember({ ...stored, secrets: newKey.secrets, fingerprints: newKey.fingerprints as never }, sealer)).toMatchObject({ secrets: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'rotated-secret' } });
    const newSetting = mergeMemberUpdate(stored, { settings: { pathStyle: false } }, opening);
    expect(newSetting.changed).toEqual(['settings.pathStyle']);
    expect(newSetting.needsTest).toBe(true);
    const same = mergeMemberUpdate(stored, { settings: {}, secrets: { secretAccessKey: 'person-chosen-secret' } }, opening);
    expect(same.changed).toEqual([]);
    expect(same.needsTest).toBe(false);
  });

  it('refuse a change of the location, encrypt or copies, and an edit of the deployment store', () => {
    const stored = record(3, prepareMemberCreate(3, s3Input, sealer));
    expect(code(() => mergeMemberUpdate(stored, { location: { endpoint: 'https://other.example.com' } }, sealer))).toBe('location_locked /location');
    expect(code(() => mergeMemberUpdate(stored, { encrypt: true }, sealer))).toBe('location_locked /encrypt');
    expect(code(() => mergeMemberUpdate(stored, { copies: 'largest' }, sealer))).toBe('location_locked /copies');
    expect(code(() => mergeMemberUpdate({ ...stored, id: 0, location: { source: 'env' } }, { name: 'x' }, sealer))).toBe('invalid ');
    expect(code(() => mergeMemberUpdate({ ...stored, secrets: null }, { name: 'x' }, sealer))).toBe('secret_required /secrets/accessKeyId');
    expect(code(() => mergeMemberUpdate(stored, { settings: { concurrency: 9 } }, sealer))).toBe('invalid /settings/concurrency');
  });

  it('refuse a create without every secret, with a bad name or with unknown fields', () => {
    expect(code(() => prepareMemberCreate(3, { ...s3Input, secrets: { accessKeyId: 'AKIDEXAMPLE' } }, sealer))).toBe('secret_required /secrets/secretAccessKey');
    expect(code(() => prepareMemberCreate(3, { ...s3Input, name: '' }, sealer))).toBe('invalid /name');
    expect(code(() => prepareMemberCreate(3, { ...s3Input, location: { ...s3Input.location, extra: 1 } }, sealer))).toBe('invalid /location');
    expect(code(() => prepareMemberCreate(3, { ...s3Input, type: 'arvan', location: { region: 'ir-central1', privateBucket: 'priv-bucket', mediaBucket: 'media-bucket', encrypt: false } }, sealer))).toBe('invalid /location/encrypt');
  });

  it('show audit rows names, kinds and fingerprints only: never a location value or a secret', () => {
    const prepared = prepareMemberCreate(5, { type: 'ftp', name: 'NAS', location: { host: 'nas.example.com', folder: '/private/photos' }, settings: {}, secrets: { username: 'backup', password: 'hunter2hunter2' } }, sealer, { canon: 'ftp|nas.example.com|21|/private/photos/' });
    const view = memberAuditView(record(5, prepared));
    expect(Object.keys(view).sort()).toEqual(['copies', 'encrypt', 'kind', 'location', 'name', 'secrets', 'type']);
    const text = JSON.stringify([view, prepared.audit, mergeMemberUpdate(record(5, prepared), { secrets: { password: 'another-password' } }, sealer).after]);
    for (const value of ['nas.example.com', '/private/photos', 'hunter2hunter2', 'another-password', 'backup"']) expect(text).not.toContain(value);
    expect(view.location).toMatch(/^[0-9a-f]{12}$/);
    expect(Object.keys(view.secrets)).toEqual(['username', 'password']);
  });

  it('read a retired deployment store as retired, and never open member 0 from a row', () => {
    const retired: StorageMemberRecord = { ...record(3, prepareMemberCreate(3, s3Input, sealer)), id: 9, location: { source: 'env-old' }, secrets: null, status: 'abandoned' };
    expect(openMember(retired, sealer)).toEqual({ state: 'retired' });
    expect(() => openMember({ ...retired, id: 0, location: { source: 'env' } }, sealer)).toThrow(TypeError);
  });

  it('describe member 0 from its environment', () => {
    const member = envMember({
      endpoint: 'https://storage.example.com',
      internalEndpoint: 'http://minio:9000',
      region: 'us-east-1',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      pathStyle: true,
      privateBucket: 'uploads',
      mediaBucket: 'media',
      timeoutMs: 10_000,
      cdn: undefined,
    });
    expect(member).toMatchObject({ id: 0, internalEndpoint: 'http://minio:9000', privateBucket: 'uploads', mediaBucket: 'media' });
    expect(member.settingsVersion).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(member)).not.toContain('secret');
  });
});

describe('storage pool switches', () => {
  const base = { NODE_ENV: 'development' as const, STORAGE_ALLOW_INSECURE: false, STORAGE_CONCURRENCY: 8, STORAGE_CTL_CONCURRENCY: 2, STORAGE_PRIMARY_MAX_RPS: 50, STORAGE_REPAIR_CAP: 50_000 };
  const issues = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      if (error instanceof ConfigError) return error.issues.map((i) => i.variable);
      throw error;
    }
    return [];
  };

  it('refuse insecure transport in production and any private range wider than one address', () => {
    expect(storagePoolFlagsOf(base)).toEqual({ allowInsecure: false, privateAllow: [], concurrency: 8, ctlConcurrency: 2, primaryMaxRps: 50, repairCap: 50_000 });
    expect(storagePoolFlagsOf({ ...base, STORAGE_ALLOW_INSECURE: true }).allowInsecure).toBe(true);
    expect(issues(() => storagePoolFlagsOf({ ...base, NODE_ENV: 'production', STORAGE_ALLOW_INSECURE: true }))).toEqual(['STORAGE_ALLOW_INSECURE']);
    expect(storagePoolFlagsOf({ ...base, STORAGE_PRIVATE_ALLOW: '10.0.0.5, 10.0.0.6/32 fd00::5/128' }).privateAllow).toEqual(['10.0.0.5', '10.0.0.6', 'fd00::5']);
    for (const wide of ['10.0.0.0/24', 'fd00::/64', '10.0.0.5/31', 'nas.example.com', '[10.0.0.5']) {
      expect(issues(() => storagePoolFlagsOf({ ...base, STORAGE_PRIVATE_ALLOW: wide }))).toEqual(['STORAGE_PRIVATE_ALLOW']);
    }
    try {
      storagePoolFlagsOf({ ...base, STORAGE_PRIVATE_ALLOW: '192.168.77.0/24' });
    } catch (error) {
      expect((error as Error).message).not.toContain('192.168.77');
    }
  });
});

describe('member rows and their database codes', () => {
  const row = {
    id: 3,
    kind: 1,
    preset: 3,
    status: 5,
    name: 'Backup',
    location: { region: 'ir-central1', endpoint: null, privateBucket: 'a-bucket', mediaBucket: 'b-bucket' },
    encrypt: true,
    copies: 2,
    settings: {},
    fingerprints: {},
    secrets: Buffer.from('{}'),
    dataKey: null,
  };

  it('decode kind, preset, status and copies into names, an FTP member being ftp whatever its preset', () => {
    const record = storageMemberRecordOf(row);
    expect(record).toMatchObject({ id: 3, type: 'arvan', status: 'abandoned', copies: 'largest', encrypt: true });
    expect(storageMemberRecordOf({ ...row, kind: 2, preset: 1, status: 2, copies: 1 })).toMatchObject({ type: 'ftp', status: 'on', copies: 'all' });
    expect(() => storageMemberRecordOf({ ...row, status: 9 })).toThrow(RangeError);
  });

  it('encode back to the same codes (FTP keeps preset 1)', () => {
    expect(storageMemberCodesOf(storageMemberRecordOf(row))).toEqual({ kind: 1, preset: 3, status: 5, copies: 2 });
    expect(storageMemberCodesOf({ type: 'ftp', status: 'off', copies: 'largest' })).toEqual({ kind: 2, preset: 1, status: 1, copies: 2 });
    expect(storageMemberCodesOf({ type: 'r2', status: 'removed', copies: 'all' })).toEqual({ kind: 1, preset: 2, status: 4, copies: 1 });
  });
});
