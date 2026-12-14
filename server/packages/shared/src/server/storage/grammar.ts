import { idTime } from '../../ids.js';
import { PHOTO_VARIANT_EXTENSION, PHOTO_VARIANT_SIZES, type PhotoVariantSize } from '../media/layout.js';

/**
 * The exact names this deployment writes into a pool member, and the only
 * ones it ever deletes. Every delete and every RMD checks its name with
 * {@link assertOurs} before the call: a bucket or folder shared with other
 * files is safe even when an identity check was missed, and nothing outside
 * these grammars (`exports/`, `bootstrap/`, a folder marker, another
 * prefix) is ever removed.
 *
 * S3 keys (in the media bucket, marks and probes in both):
 *   `p/<photoId>/<blobVer>/<320|640|1080>.webp`, `st-probe/<ms36>-<rand16>`
 *   and its photo-named form `st-probe/<ms36>-<rand16>.webp` (a probe, never
 *   a variant), `st-id/<deployment>.<mark>` (the member's own mark only), and
 *   on the primary also `u/<photoId>` (uploads, in the private bucket).
 * FTP paths (relative to the member's folder):
 *   `p/<yyyymmdd>/<hh><m>/<photoId>.<blobVer>.<size>.webp`, where the day,
 *   hour and tens of minutes are the UTC time the photo id carries (one leaf
 *   folder per ten minutes of ids), the temporary
 *   `tmp/<photoId>.<blobVer>.<size>.<ms36>-<rand8>.part` of a write, the
 *   batch probe `tmp/<ms36>-<rand8>.probe`, the same probe and mark names, and
 *   RMD of our folders only (`p/<day>/<leaf>`, `p/<day>`, `p`, `tmp`,
 *   `st-probe`, a probe folder under it, `st-id`).
 */

export const STORAGE_GRAMMAR = {
  s3Variant: /^p\/([0-9]{1,19})\/([0-9]{1,5})\/(320|640|1080)\.webp$/,
  upload: /^u\/([0-9]{1,19})$/,
  probe: /^st-probe\/[0-9a-z]{1,11}-[A-Za-z0-9]{16}(?:\.webp)?$/,
  mark: /^st-id\/([0-9a-f]{32})\.([0-9a-f]{32})$/,
  ftpVariant: /^p\/([0-9]{8})\/([0-9]{3})\/([0-9]{1,19})\.([0-9]{1,5})\.(320|640|1080)\.webp$/,
  ftpTemp: /^tmp\/([0-9]{1,19})\.([0-9]{1,5})\.(320|640|1080)\.[0-9a-z]{1,11}-[A-Za-z0-9]{8}\.part$/,
  ftpTempProbe: /^tmp\/[0-9a-z]{1,11}-[A-Za-z0-9]{8}\.probe$/,
  ftpLeafFolder: /^p\/[0-9]{8}\/[0-9]{3}$/,
  ftpDayFolder: /^p\/[0-9]{8}$/,
  ftpProbeFolder: /^st-probe\/[0-9a-z]{1,11}-[A-Za-z0-9]{16}$/,
  ftpOwnFolders: /^(?:p|tmp|st-probe|st-id|db)$/,
  /** A database backup file as pg-backup names it (a name, never a path): `<database>-<yyyymmdd>T<hhmmss>Z.dump.gpg`. */
  backupFile: /^[a-z0-9_]{1,63}-([0-9]{8})T([0-9]{6})Z\.dump\.gpg$/,
  /** A backup copy in an S3 member's private bucket, under the deployment's id. */
  s3Backup: /^db\/([0-9a-f]{32})\/([a-z0-9_]{1,63}-[0-9]{8}T[0-9]{6}Z\.dump\.gpg)$/,
  /** A backup copy in an FTP member's folder. */
  ftpBackup: /^db\/([a-z0-9_]{1,63}-[0-9]{8}T[0-9]{6}Z\.dump\.gpg)$/,
  /** An FTP backup copy while its STOR runs (renamed once its size answered). */
  ftpBackupTemp: /^db\/\.part-([a-z0-9_]{1,63}-[0-9]{8}T[0-9]{6}Z\.dump\.gpg)$/,
} as const;

/** What a delete or RMD is aimed at: the member's kind, whether it is the primary (only there `u/<id>` is ours), and its own mark. */
export interface GrammarTarget {
  kind: 's3' | 'ftp';
  primary: boolean;
  /** The member's own mark key (`st-id/<deployment>.<mark>`), or null when none is recorded. */
  ownMark: string | null;
}

/** A name outside our grammars: thrown before any provider call (the message never repeats the name). */
export class StorageGrammarError extends Error {
  readonly code = 'not_ours' as const;

  constructor(operation: string) {
    super(`refused to ${operation} a name outside the storage grammar`);
    this.name = 'StorageGrammarError';
  }
}

function photoIdOk(id: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9_223_372_036_854_775_807n;
}

function versionOk(ver: string): boolean {
  const n = Number(ver);
  return /^[1-9][0-9]{0,4}$/.test(ver) && n <= 32_767;
}

/** Whether a name is one this deployment may delete from a member (`delete`) or remove as a folder (`rmd`). */
export function isOurs(target: GrammarTarget, name: string, operation: 'delete' | 'rmd' = 'delete'): boolean {
  if (operation === 'rmd') {
    if (target.kind !== 'ftp') return false;
    return STORAGE_GRAMMAR.ftpOwnFolders.test(name) || STORAGE_GRAMMAR.ftpLeafFolder.test(name) || STORAGE_GRAMMAR.ftpDayFolder.test(name) || STORAGE_GRAMMAR.ftpProbeFolder.test(name);
  }
  if (STORAGE_GRAMMAR.probe.test(name)) return true;
  if (STORAGE_GRAMMAR.mark.test(name)) return target.ownMark !== null && name === target.ownMark;
  if (isBackupCopy(target, name)) return true;
  if (target.kind === 's3') {
    const variant = STORAGE_GRAMMAR.s3Variant.exec(name);
    if (variant) return photoIdOk(variant[1]!) && versionOk(variant[2]!);
    const upload = STORAGE_GRAMMAR.upload.exec(name);
    if (upload) return target.primary && photoIdOk(upload[1]!);
    return false;
  }
  const variant = STORAGE_GRAMMAR.ftpVariant.exec(name);
  if (variant) return photoIdOk(variant[3]!) && versionOk(variant[4]!) && ftpLeafOf(variant[3]!) === `p/${variant[1]}/${variant[2]}`;
  const temp = STORAGE_GRAMMAR.ftpTemp.exec(name);
  if (temp) return photoIdOk(temp[1]!) && versionOk(temp[2]!);
  return STORAGE_GRAMMAR.ftpTempProbe.test(name);
}

/**
 * A database backup copy of this deployment (never on the deployment's own store): S3, `db/<deployment>/<file>` with
 * the deployment of the member's own mark (no mark recorded: none is ours); FTP, `db/<file>` or its temporary name.
 */
export function isBackupCopy(target: GrammarTarget, name: string): boolean {
  if (target.primary) return false;
  if (target.kind === 's3') {
    const m = STORAGE_GRAMMAR.s3Backup.exec(name);
    if (!m || !backupStampOk(m[2]!)) return false;
    const own = target.ownMark === null ? null : parseMarkKey(target.ownMark);
    return own !== null && own.deploymentId === m[1];
  }
  const m = STORAGE_GRAMMAR.ftpBackup.exec(name) ?? STORAGE_GRAMMAR.ftpBackupTemp.exec(name);
  return m !== null && backupStampOk(m[1]!);
}

/** When a backup file's run wrote it (its stamp, epoch ms), or null when the name is not a backup file's. */
export function backupFileTime(file: string): number | null {
  const m = STORAGE_GRAMMAR.backupFile.exec(file);
  if (!m) return null;
  const [d, t] = [m[1]!, m[2]!];
  const ms = Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)), Number(t.slice(0, 2)), Number(t.slice(2, 4)), Number(t.slice(4, 6)));
  // Refuses a date that does not exist (20261331, 25:00): it would not read back the same.
  const iso = new Date(ms).toISOString();
  return Number.isFinite(ms) && iso.slice(0, 10).replaceAll('-', '') === d && iso.slice(11, 19).replaceAll(':', '') === t ? ms : null;
}

function backupStampOk(file: string): boolean {
  return backupFileTime(file) !== null;
}

/** Where a backup file's copy is kept on a member: S3, `db/<deployment>/<file>` in its private bucket; FTP, `db/<file>`. */
export function storageBackupName(kind: 's3' | 'ftp', deploymentId: string, file: string): string {
  if (backupFileTime(file) === null) throw new TypeError('not a backup file name');
  const name = kind === 's3' ? `db/${deploymentId}/${file}` : `db/${file}`;
  if (!(kind === 's3' ? STORAGE_GRAMMAR.s3Backup : STORAGE_GRAMMAR.ftpBackup).test(name)) throw new TypeError('not a backup copy name');
  return name;
}

/** Where a member's backup copies are listed: S3, `db/<deployment>/` (a key prefix); FTP, the folder `db`. */
export function storageBackupPrefix(kind: 's3' | 'ftp', deploymentId: string): string {
  if (kind === 'ftp') return 'db';
  if (!/^[0-9a-f]{32}$/.test(deploymentId)) throw new TypeError('not a deployment id');
  return `db/${deploymentId}/`;
}

/** An FTP backup copy's temporary name while its STOR runs. */
export function storageBackupTempName(file: string): string {
  const name = `db/.part-${file}`;
  if (!STORAGE_GRAMMAR.ftpBackupTemp.test(name) || backupFileTime(file) === null) throw new TypeError('not a backup file name');
  return name;
}

/** Throws {@link StorageGrammarError} unless {@link isOurs}: called by every delete and RMD, before the call. */
export function assertOurs(target: GrammarTarget, name: string, operation: 'delete' | 'rmd' = 'delete'): void {
  if (!isOurs(target, name, operation)) throw new StorageGrammarError(operation);
}

/** The leaf folder of a photo's FTP copies: `p/<yyyymmdd>/<hh><m>` from the UTC time its id carries. */
export function ftpLeafOf(photoId: string): string {
  if (!photoIdOk(photoId)) throw new TypeError('not a photo id');
  const iso = idTime(photoId).toISOString();
  return `p/${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}/${iso.slice(11, 13)}${iso.slice(14, 15)}`;
}

/** One variant's FTP path (relative to the member's folder). */
export function ftpVariantPath(photoId: string, blobVer: number, size: PhotoVariantSize): string {
  if (!Number.isInteger(blobVer) || blobVer < 1 || blobVer > 32_767) throw new RangeError('not a blob version');
  if (!PHOTO_VARIANT_SIZES.includes(size)) throw new RangeError('not a variant size');
  return `${ftpLeafOf(photoId)}/${photoId}.${blobVer}.${size}.webp`;
}

/** A write's temporary FTP path (no leading dot, so every listing shows it). */
export function ftpTempPath(photoId: string, blobVer: number, size: PhotoVariantSize, ms36: string, rand8: string): string {
  const path = `tmp/${photoId}.${blobVer}.${size}.${ms36}-${rand8}.part`;
  if (!STORAGE_GRAMMAR.ftpTemp.test(path)) throw new TypeError('not a temporary name');
  return path;
}

export interface ParsedVariant {
  photoId: string;
  blobVer: number;
  size: PhotoVariantSize;
}

/** A listed name read back as a variant (S3 key or FTP path), or null for anything else. */
export function parseVariantName(kind: 's3' | 'ftp', name: string): ParsedVariant | null {
  if (kind === 's3') {
    const m = STORAGE_GRAMMAR.s3Variant.exec(name);
    if (!m || !photoIdOk(m[1]!) || !versionOk(m[2]!)) return null;
    return { photoId: m[1]!, blobVer: Number(m[2]), size: Number(m[3]) as PhotoVariantSize };
  }
  const m = STORAGE_GRAMMAR.ftpVariant.exec(name);
  if (!m || !photoIdOk(m[3]!) || !versionOk(m[4]!) || ftpLeafOf(m[3]!) !== `p/${m[1]}/${m[2]}`) return null;
  return { photoId: m[3]!, blobVer: Number(m[4]), size: Number(m[5]) as PhotoVariantSize };
}

/** A mark's name for a deployment and member mark (both 32 hex). */
export function storageMarkKey(deploymentId: string, mark: string): string {
  const key = `st-id/${deploymentId}.${mark}`;
  if (!STORAGE_GRAMMAR.mark.test(key)) throw new TypeError('not a mark');
  return key;
}

/** A listed `st-id/` name read back as (deployment, mark), or null for a name that is not a mark. */
export function parseMarkKey(name: string): { deploymentId: string; mark: string } | null {
  const m = STORAGE_GRAMMAR.mark.exec(name);
  return m ? { deploymentId: m[1]!, mark: m[2]! } : null;
}

/** A Test probe's name (`st-probe/<ms36>-<rand16>`). */
export function storageProbeKey(ms: number, rand16: string): string {
  const key = `st-probe/${ms.toString(36)}-${rand16}`;
  if (!STORAGE_GRAMMAR.probe.test(key)) throw new TypeError('not a probe name');
  return key;
}

/**
 * A Test probe named like a photo variant (`st-probe/<ms36>-<rand16>.webp`): the extension every copy's key ends
 * with, under the probe prefix, so it is swept and proven like any probe and never read as a photo.
 */
export function storageImageProbeKey(ms: number, rand16: string): string {
  const key = `${storageProbeKey(ms, rand16)}${PHOTO_VARIANT_EXTENSION}`;
  if (!STORAGE_GRAMMAR.probe.test(key)) throw new TypeError('not a probe name');
  return key;
}

/** The time a probe or temporary name carries (its base-36 milliseconds), for the sweep's "older than an hour". */
export function storageNameTime(name: string): number | null {
  const m = /(?:^st-probe\/|^tmp\/(?:[0-9]{1,19}\.[0-9]{1,5}\.(?:320|640|1080)\.)?)([0-9a-z]{1,11})-[A-Za-z0-9]{8,16}(?:\.part|\.probe|\.webp)?$/.exec(name);
  if (!m) return null;
  const ms = Number.parseInt(m[1]!, 36);
  return Number.isSafeInteger(ms) ? ms : null;
}
