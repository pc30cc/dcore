import type { StorageCopies, StorageKind } from '../../api/adminStorage.js';
import type { BucketVersioningStatus, ObjectLockState } from '../clients/s3.js';
import type { StorageFileSource } from './backups.js';
import { photoUploadKey, photoVariantKey, PHOTO_VARIANT_SIZES, type PhotoVariantSize } from '../media/layout.js';
import { ftpVariantPath } from './grammar.js';
import type { StoragePlaceRole } from './location.js';

/**
 * What every pool member's driver does, whatever the protocol: the S3 driver
 * (`s3Driver.ts`, here) and the FTP driver (in the worker). Buckets are named
 * by role: an S3 member has a private and a media bucket, an FTP member one
 * folder. Every call takes the run's signal; every delete checks its name
 * against the grammar before the call; errors carry codes, never a name.
 */

export type StorageBucket = StoragePlaceRole;

export interface StorageCallContext {
  signal?: AbortSignal | undefined;
}

export interface StorageListPage {
  /** Names relative to the bucket or folder, with their sizes (null when the listing gave none). */
  items: { name: string; size: number | null }[];
  /** Where the next page starts (the last name), or null at the end. */
  next: string | null;
  /**
   * Whether this page may be taken as complete: false for an FTP listing that reached its cap, that the server said
   * it could not open, or whose reply could not be read. An incomplete page proves no absence.
   */
  complete: boolean;
}

/** A listed `st-id/` mark. */
export interface StorageMarkSeen {
  bucket: StorageBucket;
  deploymentId: string;
  mark: string;
}

export interface StorageMarks {
  marks: StorageMarkSeen[];
  /** Names under `st-id/` that are not marks (another tool's files): counted, never deleted. */
  others: number;
}

/** What a sweep of a member's backup copy uploads in progress did. */
export interface StorageUploadSweep {
  /** Uploads of ours found in progress. */
  found: number;
  /** Aborts that failed (tried again at the next sweep). */
  failed: number;
  /** The pending names whose exact listing shows no upload left, to be taken out of the pending set. */
  cleared: string[];
}

/** The raw answers of the two bucket-level reads; `proof.ts` turns them into verdicts per preset. */
export type BucketReadOutcome<T> = { ok: true; value: T } | { ok: false; status: number; code: string | null };

export interface StorageBucketState {
  bucket: StorageBucket;
  versioning: BucketReadOutcome<BucketVersioningStatus>;
  objectLock: BucketReadOutcome<ObjectLockState>;
}

export interface StorageDriver {
  readonly memberId: number;
  readonly kind: StorageKind;
  /** The buckets (or the folder) this member has. */
  readonly buckets: readonly StorageBucket[];
  /** An object's size, or null when absent. */
  head(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<{ size: number } | null>;
  /** An object's bytes (refused past `maxBytes`), or null when absent. */
  get(bucket: StorageBucket, name: string, options: StorageCallContext & { maxBytes: number }): Promise<Uint8Array | null>;
  put(bucket: StorageBucket, name: string, body: Uint8Array, options: StorageCallContext & { contentType: string; cacheControl?: string | undefined }): Promise<void>;
  /**
   * A local file streamed under a database backup copy's name (anything else throws before a call), never held whole
   * in memory: S3, one PUT under 16 MiB, else a multipart upload in parts of 16 MiB aborted on any failure; FTP, one
   * STOR into its temporary name, its SIZE, then a rename. Each request takes the member's rate token and reports to
   * its lane (never to its slow share; nothing at all when the local file failed to read, `local_read`).
   * The caller proves the copy whole by its `head`.
   */
  putFile?(bucket: StorageBucket, name: string, source: StorageFileSource, options: StorageCallContext & { contentType: string }): Promise<void>;
  /**
   * S3 only: the multipart uploads in progress of this deployment's backup copies in the private bucket are aborted,
   * first those a listing under the backup prefix shows (stores that honour a folder prefix), then, for each pending
   * name, those a listing with that exact name as its prefix shows (stores that list only an exact name for a
   * prefix). Only names of the backup grammar are touched, and in the second pass only uploads whose key equals the
   * name. Returns how many were found, how many aborts failed (tried again later), and the pending names whose
   * listing shows no upload left (a name not of the grammar among them: nothing is ever done with it).
   */
  abortBackupUploads?(pending: readonly string[], ctx?: StorageCallContext): Promise<StorageUploadSweep>;
  /** Deletes a name of our grammar (anything else throws before a call). Says nothing about whether it is gone: proofs do. */
  delete(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<void>;
  /** One page of names under a prefix (S3) or of one folder (FTP), after `cursor`. */
  list(bucket: StorageBucket, prefixOrFolder: string, cursor: string | null, ctx?: StorageCallContext): Promise<StorageListPage>;
  /** The `st-id/` marks in every bucket. */
  marks(ctx?: StorageCallContext): Promise<StorageMarks>;
  /** Versioning and object lock of every bucket (S3); FTP members have neither and answer an empty list. */
  bucketStates(ctx?: StorageCallContext): Promise<StorageBucketState[]>;
  /** Releases what the driver keeps open (kept connections). */
  close(): Promise<void>;
}

/** One stored object of a photo on a member. */
export interface StoredPhotoKey {
  bucket: StorageBucket;
  name: string;
  blobVer: number;
  /** The variant size, or null for the upload `u/<id>`. */
  size: PhotoVariantSize | null;
}

/** The variant sizes a member keeps. */
export function storedSizes(copies: StorageCopies): readonly PhotoVariantSize[] {
  return copies === 'all' ? PHOTO_VARIANT_SIZES : [1080];
}

/** Where a member keeps one variant: the media bucket's `p/` key (S3) or the folder's leaf path (FTP). */
export function variantLocation(kind: StorageKind, photoId: string, blobVer: number, size: PhotoVariantSize): { bucket: StorageBucket; name: string } {
  return kind === 'ftp' ? { bucket: 'folder', name: ftpVariantPath(photoId, blobVer, size) } : { bucket: 'media', name: photoVariantKey(photoId, blobVer, size) };
}

/**
 * Every object a member may hold of a photo, for versions 1..`blobVer` (the sizes its `copies` keeps; the primary
 * keeps every size and, for a photo that is gone, its upload `u/<id>` too). What a delete removes and proves gone.
 */
export function storedKeys(member: { kind: StorageKind; copies: StorageCopies }, photoId: string, blobVer: number, options: { upload?: boolean } = {}): StoredPhotoKey[] {
  if (!Number.isInteger(blobVer) || blobVer < 1 || blobVer > 32_767) throw new RangeError('not a blob version');
  const keys: StoredPhotoKey[] = [];
  for (let version = 1; version <= blobVer; version += 1) {
    for (const size of storedSizes(member.copies)) keys.push({ ...variantLocation(member.kind, photoId, version, size), blobVer: version, size });
  }
  if (options.upload) {
    if (member.kind !== 's3') throw new TypeError('only an S3 primary holds uploads');
    keys.push({ bucket: 'private', name: photoUploadKey(photoId), blobVer, size: null });
  }
  return keys;
}

/** The objects a copy of one photo version writes on a member (the current version only). */
export function copyKeys(member: { kind: StorageKind; copies: StorageCopies }, photoId: string, blobVer: number): StoredPhotoKey[] {
  return storedSizes(member.copies).map((size) => ({ ...variantLocation(member.kind, photoId, blobVer, size), blobVer, size }));
}
