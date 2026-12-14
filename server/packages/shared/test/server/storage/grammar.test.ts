import { describe, expect, it } from 'vitest';
import { composeId, idParts } from '../../../src/index.js';
import {
  StorageGrammarError,
  assertOurs,
  backupFileTime,
  isBackupCopy,
  storageBackupName,
  storageBackupPrefix,
  storageBackupTempName,
  ftpLeafOf,
  ftpTempPath,
  ftpVariantPath,
  isOurs,
  parseMarkKey,
  parseVariantName,
  storageMarkKey,
  STORAGE_GRAMMAR,
  photoVariantKey,
  storageImageProbeKey,
  storageNameTime,
  storageProbeKey,
} from '../../../src/server/index.js';

const dep = 'a'.repeat(32);
const mark = 'b'.repeat(32);
const ownMark = `st-id/${dep}.${mark}`;
const s3 = { kind: 's3' as const, primary: false, ownMark };
const primary = { kind: 's3' as const, primary: true, ownMark };
const ftp = { kind: 'ftp' as const, primary: false, ownMark };
// An id of 2026-11-30T12:34:56Z (18 digits) and one from the epoch's first days (17 digits).
const id18 = composeId({ ms: Date.parse('2026-11-30T12:34:56.000Z'), generator: 3, sequence: 7 }).toString();
const id17 = composeId({ ms: Date.parse('2026-03-15T03:04:05.000Z'), generator: 1, sequence: 0 }).toString();

describe('the key grammar', () => {
  it('lets a member delete only names of ours', () => {
    expect(id18).toHaveLength(18);
    expect(id17).toHaveLength(17);
    for (const name of [`p/${id18}/1/320.webp`, `p/${id17}/2/640.webp`, `p/${id18}/32767/1080.webp`, 'st-probe/ki2x8u1a-AbCdEfGh12345678', ownMark]) {
      expect(isOurs(s3, name)).toBe(true);
    }
    for (const name of [
      `u/${id18}`, // uploads are the primary's only
      `p/${id18}/1/321.webp`,
      `p/${id18}/0/320.webp`,
      `p/${id18}/32768/320.webp`,
      `p/0${id18}/1/320.webp`,
      `p/${id18}/1/320.webp/`,
      `p/${id18}/1/`,
      'p/',
      `exports/${id18}.zip`,
      'bootstrap/origins.json',
      `st-id/${dep}.${'c'.repeat(32)}`, // another member's mark
      `st-id/${'c'.repeat(32)}.${mark}`, // another deployment's
      'st-probe/x-short',
      `.p/${id18}/1/320.webp`,
      `x/p/${id18}/1/320.webp`,
      `p/${id18}/1/320.webp.part`,
      '',
    ]) {
      expect(isOurs(s3, name), name).toBe(false);
    }
    expect(isOurs(primary, `u/${id18}`)).toBe(true);
    expect(isOurs({ ...s3, ownMark: null }, ownMark)).toBe(false);
  });

  it('throws before any call for a name outside it, without repeating the name', () => {
    expect(() => assertOurs(s3, 'exports/123.zip')).toThrow(StorageGrammarError);
    try {
      assertOurs(s3, 'customer/secret-file.txt');
    } catch (error) {
      expect((error as Error).message).not.toContain('secret-file');
      expect((error as StorageGrammarError).code).toBe('not_ours');
    }
    expect(() => assertOurs(s3, `p/${id18}/1/320.webp`)).not.toThrow();
  });

  it('lays FTP copies out in leaf folders of ten minutes of ids, from 17- and 18-digit ids alike', () => {
    expect(ftpLeafOf(id18)).toBe('p/20261130/123');
    expect(ftpLeafOf(id17)).toBe('p/20260315/030');
    expect(ftpVariantPath(id18, 1, 1080)).toBe(`p/20261130/123/${id18}.1.1080.webp`);
    expect(idParts(id18).ms).toBe(Date.parse('2026-11-30T12:34:56.000Z'));
    const path = ftpVariantPath(id17, 2, 640);
    expect(isOurs(ftp, path)).toBe(true);
    expect(parseVariantName('ftp', path)).toEqual({ photoId: id17, blobVer: 2, size: 640 });
    // A copy filed under the wrong leaf is not ours.
    expect(isOurs(ftp, `p/20261130/124/${id18}.1.1080.webp`)).toBe(false);
    expect(parseVariantName('ftp', `p/20261130/124/${id18}.1.1080.webp`)).toBeNull();
    expect(() => ftpVariantPath(id18, 0, 1080)).toThrow(RangeError);
  });

  it('knows the FTP temporaries, the probe temp and our folders, and no dot names', () => {
    const temp = ftpTempPath(id18, 1, 1080, 'ki2x8u1a', 'AbCd1234');
    expect(temp).toBe(`tmp/${id18}.1.1080.ki2x8u1a-AbCd1234.part`);
    expect(isOurs(ftp, temp)).toBe(true);
    expect(isOurs(ftp, 'tmp/ki2x8u1a-AbCd1234.probe')).toBe(true);
    expect(isOurs(ftp, `tmp/.${id18}.1.1080.ki2x8u1a-AbCd1234.part`)).toBe(false);
    expect(isOurs(ftp, 'tmp/other.txt')).toBe(false);
    expect(isOurs(s3, temp)).toBe(false);
    for (const folder of ['p/20261130/123', 'p/20261130', 'p', 'tmp', 'st-probe', 'st-id', 'st-probe/ki2x8u1a-AbCdEfGh12345678']) {
      expect(isOurs(ftp, folder, 'rmd'), folder).toBe(true);
    }
    for (const folder of ['', '/', 'q', 'p/2026113', 'p/20261130/12', 'p/20261130/123/x', 'exports', '..']) {
      expect(isOurs(ftp, folder, 'rmd'), folder).toBe(false);
    }
    expect(isOurs(s3, 'p', 'rmd')).toBe(false);
  });

  it('builds and reads marks, probes and the time a name carries', () => {
    expect(storageMarkKey(dep, mark)).toBe(ownMark);
    expect(parseMarkKey(ownMark)).toEqual({ deploymentId: dep, mark });
    expect(parseMarkKey('st-id/readme.txt')).toBeNull();
    expect(() => storageMarkKey('x', mark)).toThrow(TypeError);
    const at = Date.parse('2026-11-30T00:00:00Z');
    const probe = storageProbeKey(at, 'AbCdEfGh12345678');
    expect(isOurs(s3, probe)).toBe(true);
    expect(storageNameTime(probe)).toBe(at);
    expect(storageNameTime(`tmp/${id18}.1.1080.${at.toString(36)}-AbCd1234.part`)).toBe(at);
    expect(storageNameTime(`tmp/${at.toString(36)}-AbCd1234.probe`)).toBe(at);
    expect(storageNameTime('p/1/1/320.webp')).toBeNull();
  });

  it('takes a photo-named probe for a probe of ours (deleted, swept by its time), never for a photo variant', () => {
    const at = Date.parse('2026-12-01T09:00:00Z');
    const image = storageImageProbeKey(at, 'AbCdEfGh12345678');
    expect(image).toBe(`st-probe/${at.toString(36)}-AbCdEfGh12345678.webp`);
    // The extension the copies write: a variant key ends with it too.
    expect(photoVariantKey(id18, 1, 1080).endsWith(image.slice(image.lastIndexOf('.')))).toBe(true);
    expect(STORAGE_GRAMMAR.probe.test(image)).toBe(true);
    expect(isOurs(s3, image)).toBe(true);
    expect(isOurs(primary, image)).toBe(true);
    expect(isOurs(ftp, image)).toBe(true);
    expect(() => assertOurs(s3, image)).not.toThrow();
    expect(storageNameTime(image)).toBe(at);
    // Never a photo: not a variant in either layout, not an upload, not a probe folder an RMD may remove.
    expect(STORAGE_GRAMMAR.s3Variant.test(image)).toBe(false);
    expect(parseVariantName('s3', image)).toBeNull();
    expect(parseVariantName('ftp', image)).toBeNull();
    expect(STORAGE_GRAMMAR.upload.test(image)).toBe(false);
    expect(isOurs(ftp, image, 'rmd')).toBe(false);
    // Only that one extension, after a whole probe name.
    for (const name of [
      `st-probe/${at.toString(36)}-AbCdEfGh12345678.jpg`,
      `st-probe/${at.toString(36)}-AbCdEfGh12345678.webp.webp`,
      `st-probe/${at.toString(36)}-AbCdEfGh1234567.webp`,
      `st-probe/${at.toString(36)}-AbCdEfGh12345678/x.webp`,
      `st-probe/x.webp`,
    ]) {
      expect(isOurs(s3, name), name).toBe(false);
    }
    expect(() => storageImageProbeKey(at, 'short')).toThrow(TypeError);
  });
});

describe('the database backup copies\' names', () => {
  const deployment = 'a'.repeat(32);
  const ownMark = storageMarkKey(deployment, 'b'.repeat(32));
  const s3 = { kind: 's3' as const, primary: false, ownMark };
  const ftp = { kind: 'ftp' as const, primary: false, ownMark };
  const file = 'app-20261214T031700Z.dump.gpg';

  it('reads the stamp of a name pg-backup writes, and refuses every other name, a path or a date that does not exist', () => {
    expect(backupFileTime(file)).toBe(Date.UTC(2026, 11, 14, 3, 17, 0));
    expect(backupFileTime('app_prod_2-20260101T000000Z.dump.gpg')).toBe(Date.UTC(2026, 0, 1));
    for (const name of [
      `${file}.partial`,
      `${file}.part`,
      `.part-${file}`,
      `db/${file}`,
      `/backups/${file}`,
      `../${file}`,
      'App-20261214T031700Z.dump.gpg',
      'app-20261331T031700Z.dump.gpg',
      'app-20261214T251700Z.dump.gpg',
      'app-20261214T031700Z.dump',
      `${'a'.repeat(64)}-20261214T031700Z.dump.gpg`,
      `${file}\n`,
      '',
    ]) {
      expect(backupFileTime(name), JSON.stringify(name)).toBeNull();
    }
  });

  it('names a copy db/<deployment>/<file> on S3 and db/<file> on FTP, with the FTP temporary name beside it', () => {
    expect(storageBackupName('s3', deployment, file)).toBe(`db/${deployment}/${file}`);
    expect(storageBackupName('ftp', deployment, file)).toBe(`db/${file}`);
    expect(storageBackupTempName(file)).toBe(`db/.part-${file}`);
    // Where a member's copies (and its uploads in progress) are looked for: this deployment's own folder on S3.
    expect(storageBackupPrefix('s3', deployment)).toBe(`db/${deployment}/`);
    expect(storageBackupPrefix('ftp', deployment)).toBe('db');
    expect(() => storageBackupPrefix('s3', '../x')).toThrow(TypeError);
    for (const bad of [`../${file}`, `x/${file}`, `${file}.partial`]) {
      expect(() => storageBackupName('s3', deployment, bad), bad).toThrow(TypeError);
      expect(() => storageBackupName('ftp', deployment, bad), bad).toThrow(TypeError);
      expect(() => storageBackupTempName(bad), bad).toThrow(TypeError);
    }
  });

  it('takes a copy as ours only under this deployment\'s id on S3 (by the member\'s own mark), never on the deployment store or without a mark', () => {
    expect(isOurs(s3, `db/${deployment}/${file}`)).toBe(true);
    expect(isBackupCopy(s3, `db/${deployment}/${file}`)).toBe(true);
    expect(isOurs(s3, `db/${'c'.repeat(32)}/${file}`)).toBe(false);
    expect(isOurs({ ...s3, ownMark: null }, `db/${deployment}/${file}`)).toBe(false);
    expect(isOurs({ ...s3, primary: true }, `db/${deployment}/${file}`)).toBe(false);
    for (const name of [`db/${file}`, `db/${deployment}/${file}.partial`, `db/${deployment}/x/${file}`, `db/${deployment}/../${file}`, `db/${deployment}/app-20261331T031700Z.dump.gpg`]) {
      expect(isOurs(s3, name), name).toBe(false);
    }
    expect(() => assertOurs(s3, `db/${deployment}/../${file}`)).toThrow(StorageGrammarError);
  });

  it('takes db/<file>, its temporary name and the db folder as ours on FTP, and nothing deeper', () => {
    expect(isOurs(ftp, `db/${file}`)).toBe(true);
    expect(isOurs(ftp, `db/.part-${file}`)).toBe(true);
    expect(isOurs(ftp, 'db', 'rmd')).toBe(true);
    for (const name of [`db/${deployment}/${file}`, `db/.part-${file}.x`, `db/sub/${file}`, `db/${file}.partial`, `../db/${file}`]) {
      expect(isOurs(ftp, name), name).toBe(false);
    }
    expect(isOurs(ftp, 'db/sub', 'rmd')).toBe(false);
  });
});
