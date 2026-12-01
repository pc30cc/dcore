import { describe, expect, it } from 'vitest';
import { STORAGE_FTP_FOLDER, storageFtpFolderSchema, storageLocationSchemas } from '../../../src/index.js';
import {
  StorageLocationError,
  canonicalStorageHost,
  checkStorageEndpoint,
  envMemberPlaces,
  ftpFoldersNested,
  ftpPlaceOf,
  ftpPlacesNested,
  normalizeFtpFolder,
  parsePwdReply,
  pwdNamesFolder,
  s3PlaceOf,
  storageMemberPlaces,
  storagePlaceHash,
} from '../../../src/server/index.js';

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof StorageLocationError) return error.code;
    throw error;
  }
  return undefined;
}

describe('canonical places', () => {
  it('spell a host one way: case, trailing dot, IDNA, IP literal forms, default port', () => {
    expect(canonicalStorageHost('S3.Example.COM.')).toBe('s3.example.com');
    expect(canonicalStorageHost('bücher.example')).toBe('xn--bcher-kva.example');
    expect(canonicalStorageHost('2130706433')).toBe('127.0.0.1');
    expect(canonicalStorageHost('0x7f.1')).toBe('127.0.0.1');
    expect(canonicalStorageHost('fd00::1')).toBe('[fd00::1]');
    expect(() => canonicalStorageHost('')).toThrow(TypeError);
    const a = s3PlaceOf('https://S3.Example.com:443/', 'media-bucket');
    const b = s3PlaceOf('https://s3.example.com./', 'media-bucket');
    expect(a).toBe('s3|s3.example.com|||media-bucket');
    expect(b).toBe(a);
    expect(s3PlaceOf('https://s3.example.com:9443/tenant/', 'media-bucket')).toBe('s3|s3.example.com|9443|/tenant|media-bucket');
    expect(s3PlaceOf('http://s3.example.com:80', 'b-1')).toBe('s3|s3.example.com|||b-1');
    expect(storagePlaceHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('give each bucket of a member its own place, the private one included', () => {
    const location = storageLocationSchemas.minio.parse({ endpoint: 'https://s3.example.com/tenant', privateBucket: 'priv-one', mediaBucket: 'media-one' });
    const places = storageMemberPlaces('minio', location, { allowInsecure: false });
    expect(places.map((p) => [p.role, p.place])).toEqual([
      ['private', 's3|s3.example.com||/tenant|priv-one'],
      ['media', 's3|s3.example.com||/tenant|media-one'],
    ]);
    const r2 = storageLocationSchemas.r2.parse({ accountId: 'a'.repeat(32), jurisdiction: 'eu', privateBucket: 'priv-two', mediaBucket: 'media-two' });
    expect(storageMemberPlaces('r2', r2 as never, { allowInsecure: false })[1]!.place).toBe(`s3|${'a'.repeat(32)}.eu.r2.cloudflarestorage.com|||media-two`);
    const ftp = storageLocationSchemas.ftp.parse({ host: 'Backup.Example.com', folder: '/srv/photos' });
    expect(storageMemberPlaces('ftp', ftp as never, { allowInsecure: false })).toEqual([{ role: 'folder', place: 'ftp|backup.example.com|21|/srv/photos/', hash: storagePlaceHash('ftp|backup.example.com|21|/srv/photos/') }]);
  });

  it('name the deployment store under both of its endpoints', () => {
    const places = envMemberPlaces({ endpoint: 'https://storage.example.com', internalEndpoint: 'http://minio:9000', privateBucket: 'uploads', mediaBucket: 'media' });
    expect(places.map((p) => p.place).sort()).toEqual(['s3|minio|9000||media', 's3|minio|9000||uploads', 's3|storage.example.com|||media', 's3|storage.example.com|||uploads']);
    expect(envMemberPlaces({ endpoint: 'https://storage.example.com', privateBucket: 'uploads', mediaBucket: 'media' })).toHaveLength(2);
  });
});

describe('endpoint rules', () => {
  it('take https with a path prefix, and refuse user info, queries, fragments and other schemes', () => {
    expect(checkStorageEndpoint('https://s3.example.com/prefix', { allowInsecure: false }).pathname).toBe('/prefix');
    expect(code(() => checkStorageEndpoint('http://s3.example.com', { allowInsecure: false }))).toBe('insecure_transport');
    expect(checkStorageEndpoint('http://s3.example.com', { allowInsecure: true }).protocol).toBe('http:');
    expect(code(() => checkStorageEndpoint('https://user:pass@s3.example.com', { allowInsecure: false }))).toBe('endpoint_refused');
    expect(code(() => checkStorageEndpoint('https://s3.example.com/?x=1', { allowInsecure: false }))).toBe('endpoint_refused');
    expect(code(() => checkStorageEndpoint('https://s3.example.com/#f', { allowInsecure: false }))).toBe('endpoint_refused');
    expect(code(() => checkStorageEndpoint('ftp://s3.example.com', { allowInsecure: true }))).toBe('endpoint_refused');
    expect(code(() => checkStorageEndpoint('not a url', { allowInsecure: false }))).toBe('endpoint_refused');
    expect(code(() => checkStorageEndpoint('https://s3.example.com/a%20b', { allowInsecure: false }))).toBe('endpoint_refused');
  });
});

describe('FTP folders', () => {
  it.each(['/', '/photos', '/photos/', '/srv/backup/photos', '/a.b/c_d/e-f', `/${'a'.repeat(198)}`])('accept %s', (folder) => {
    expect(storageFtpFolderSchema.safeParse(folder).success).toBe(true);
    expect(normalizeFtpFolder(folder).endsWith('/')).toBe(true);
  });

  it.each(['photos', 'photos/', '//photos', '/photos//x', '/a/../b', '/a/./b', '/..', '/.', '/a b', '/a\\b', '/ä', `/${'a'.repeat(200)}`, '/a/\n'])('refuse %j', (folder) => {
    expect(storageFtpFolderSchema.safeParse(folder).success).toBe(false);
    expect(code(() => normalizeFtpFolder(folder))).toBe('folder_invalid');
  });

  it('match in linear time on long input', () => {
    const long = `/${'a/'.repeat(5_000)}!`;
    const started = performance.now();
    expect(STORAGE_FTP_FOLDER.test(long)).toBe(false);
    expect(STORAGE_FTP_FOLDER.test(`/${'a'.repeat(9_998)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('nest on / boundaries only, on the same host and port', () => {
    expect(ftpFoldersNested('/srv/photos/', '/srv/')).toBe(true);
    expect(ftpFoldersNested('/srv/', '/srv/photos/')).toBe(true);
    expect(ftpFoldersNested('/srv/photos/', '/srv/photos/')).toBe(true);
    expect(ftpFoldersNested('/srv/photos/', '/srv/photos2/')).toBe(false);
    const a = ftpPlaceOf('backup.example.com', 21, '/srv/photos');
    expect(ftpPlacesNested(a, ftpPlaceOf('BACKUP.example.com.', 21, '/srv'))).toBe(true);
    expect(ftpPlacesNested(a, ftpPlaceOf('backup.example.com', 2121, '/srv'))).toBe(false);
    expect(ftpPlacesNested(a, ftpPlaceOf('other.example.com', 21, '/srv'))).toBe(false);
    expect(ftpPlacesNested(a, ftpPlaceOf('backup.example.com', 21, '/srv/photos2'))).toBe(false);
  });

  it('check the folder against PWD (a relative folder would land in another user home)', () => {
    expect(parsePwdReply('257 "/srv/photos" is the current directory')).toBe('/srv/photos');
    expect(parsePwdReply('257 "/a ""quoted"" b" created')).toBe('/a "quoted" b');
    expect(parsePwdReply('550 no')).toBeNull();
    expect(pwdNamesFolder('257 "/srv/photos/" is current', '/srv/photos')).toBe(true);
    expect(pwdNamesFolder('257 "/home/user/srv/photos"', '/srv/photos')).toBe(false);
    expect(pwdNamesFolder('257 "srv/photos"', '/srv/photos')).toBe(false);
  });
});
