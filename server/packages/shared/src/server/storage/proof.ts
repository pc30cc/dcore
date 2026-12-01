import type { StorageType } from '../../api/adminStorage.js';
import type { BucketReadOutcome, StorageBucket, StorageBucketState } from './driver.js';
import type { BucketVersioningStatus, ObjectLockState } from '../clients/s3.js';

/**
 * Proofs of absence that cannot lie. A delete target is closed only by one of
 * these, never by a provider's answer to the delete itself:
 *
 * - **No versions, no locks.** A bucket that keeps versions or locks objects
 *   would keep what a plain HEAD calls gone, so none of a member's proofs
 *   count unless both reads of every bucket say "off".
 * - **S3**: a `HEAD 404` is gone only when the member's identity mark in the
 *   same bucket answered `HEAD 200` at the start and at the end of the batch
 *   (a HEAD has no body, so a wrong endpoint, a renamed domain or a
 *   virtual-host bucket one level off would otherwise read as "gone").
 * - **FTP**: a DELE reply proves nothing (vsftpd answers 550 to "permission
 *   denied" too) and neither does an empty or filtered listing by itself
 *   (vsftpd lists a folder it cannot open as empty, or as its parent filtered
 *   by its name, with a 226). A name is gone when SIZE answers 550 and it is
 *   missing from a complete listing that read its folder, while the session's
 *   mark answers SIZE 213. A listing read its folder only when it shows an
 *   entry known to be there (a name an earlier listing of that folder in the
 *   batch showed, a file the database expects there, the batch's own probe),
 *   or when it is empty and an RMD of the folder then succeeds.
 */

export type BucketVerdict = 'off' | 'versioning_on' | 'object_lock_on' | 'versioning_unknown';

export interface BucketVerdictResult {
  verdict: BucketVerdict;
  /** `bucket_read_actions`: the key lacks GetBucketVersioning or GetBucketObjectLockConfiguration (never an `auth` failure). */
  hint: 'bucket_read_actions' | null;
}

/** `GET ?versioning`: 200 without `Status` is off; Enabled or Suspended keep versions; AccessDenied is unknown with a hint. */
export function versioningVerdict(type: StorageType, outcome: BucketReadOutcome<BucketVersioningStatus>): BucketVerdictResult {
  if (outcome.ok) return { verdict: outcome.value === null ? 'off' : 'versioning_on', hint: null };
  if (outcome.code === 'NotImplemented' && type === 'r2') return { verdict: 'off', hint: null };
  if (outcome.code === 'AccessDenied' || (outcome.status === 403 && outcome.code === null)) return { verdict: 'versioning_unknown', hint: 'bucket_read_actions' };
  return { verdict: 'versioning_unknown', hint: null };
}

/** `GET ?object-lock`: 404 ObjectLockConfigurationNotFoundError is off; a configuration that is enabled locks; AccessDenied is unknown with a hint. */
export function objectLockVerdict(type: StorageType, outcome: BucketReadOutcome<ObjectLockState>): BucketVerdictResult {
  if (outcome.ok) return { verdict: outcome.value.enabled ? 'object_lock_on' : 'off', hint: null };
  if (outcome.status === 404 && outcome.code === 'ObjectLockConfigurationNotFoundError') return { verdict: 'off', hint: null };
  if (outcome.code === 'NotImplemented' && type === 'r2') return { verdict: 'off', hint: null };
  if (outcome.code === 'AccessDenied' || (outcome.status === 403 && outcome.code === null)) return { verdict: 'versioning_unknown', hint: 'bucket_read_actions' };
  return { verdict: 'versioning_unknown', hint: null };
}

export interface MemberBucketVerdict {
  verdict: BucketVerdict;
  hint: 'bucket_read_actions' | null;
  buckets: { bucket: StorageBucket; versioning: BucketVerdict; objectLock: BucketVerdict }[];
}

/** A member's verdict over every bucket: off only when both reads of every bucket are off; otherwise the first other answer. */
export function memberBucketVerdict(type: StorageType, states: readonly StorageBucketState[]): MemberBucketVerdict {
  const buckets = states.map((state) => {
    const versioning = versioningVerdict(type, state.versioning);
    const objectLock = objectLockVerdict(type, state.objectLock);
    return { bucket: state.bucket, versioning, objectLock };
  });
  const order: BucketVerdict[] = ['versioning_on', 'object_lock_on', 'versioning_unknown'];
  let verdict: BucketVerdict = 'off';
  let hint: 'bucket_read_actions' | null = null;
  for (const candidate of order) {
    if (buckets.some((b) => b.versioning.verdict === candidate || b.objectLock.verdict === candidate)) {
      verdict = candidate;
      break;
    }
  }
  if (buckets.some((b) => b.versioning.hint !== null || b.objectLock.hint !== null)) hint = 'bucket_read_actions';
  return {
    verdict,
    hint: verdict === 'off' ? null : hint,
    buckets: buckets.map((b) => ({ bucket: b.bucket, versioning: b.versioning.verdict, objectLock: b.objectLock.verdict })),
  };
}

/** The verdicts are read again before a destructive step when the last read is older than a day. */
export const BUCKET_VERDICT_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

export function bucketVerdictStale(readAtMs: number | null, nowMs: number): boolean {
  return readAtMs === null || nowMs - readAtMs > BUCKET_VERDICT_MAX_AGE_MS;
}

/** Whether a member's proofs may count at all: a fresh "off" verdict on every bucket. */
export function proofsMayCount(verdict: { verdict: BucketVerdict; readAtMs: number | null }, nowMs: number): boolean {
  return verdict.verdict === 'off' && !bucketVerdictStale(verdict.readAtMs, nowMs);
}

/** The positive control of one bucket: the member's mark answered `HEAD 200` (or SIZE 213) at the start and at the end. */
export interface BucketControl {
  start: boolean;
  end: boolean;
}

export type HeadResult = 'absent' | 'present' | 'error';

/**
 * Which names an S3 batch proved gone: a `HEAD 404` in a bucket whose control held at both ends. A control missing at
 * either end, or held only in another bucket, proves nothing in that bucket.
 */
export function s3BatchProven(controls: Partial<Record<StorageBucket, BucketControl>>, heads: readonly { bucket: StorageBucket; name: string; result: HeadResult }[]): Set<string> {
  const proven = new Set<string>();
  for (const head of heads) {
    const control = controls[head.bucket];
    if (control?.start === true && control.end === true && head.result === 'absent') proven.add(`${head.bucket}/${head.name}`);
  }
  return proven;
}

/** Whether every object a target needs gone is in the proven set (`bucket/name`). */
export function targetProven(keys: readonly { bucket: StorageBucket; name: string }[], proven: ReadonlySet<string>): boolean {
  return keys.length > 0 && keys.every((key) => proven.has(`${key.bucket}/${key.name}`));
}

/** One FTP folder listing as the driver read it. */
export interface FtpListing {
  /** The folder, relative to the member's folder (`p/20261130/123`, `tmp`, `p`). */
  folder: string;
  /** Entry names (leaf names, as listed). */
  names: readonly string[];
  /** Not capped by entries or bytes. */
  complete: boolean;
  /** The 226 reply's text (a server that could not open the folder says so there). */
  replyText: string;
}

/** A 226 text that admits the listing is not the folder's content (vsftpd's "failed to open directory", a truncation). */
export function ftpReplyAdmitsFailure(replyText: string): boolean {
  return /fail|truncat|could ?not|cannot|can't|unable|denied|error|partial|not open|no such|limit/i.test(replyText);
}

/** What a listing is checked against: entries known to be in that folder. */
export interface FtpKnownEntries {
  /** Names of ours an earlier listing of this folder in the same batch showed. */
  earlier?: ReadonlySet<string> | undefined;
  /** Files the database expects there. */
  expected?: ReadonlySet<string> | undefined;
  /** The batch's own probe in that folder (`tmp/`). */
  probe?: string | null | undefined;
}

function leafName(folder: string): string {
  const parts = folder.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Whether a listing read its folder: complete, not admitting a failure, and showing an entry known to be there (the
 * folder's own name does not count: that is vsftpd's parent listing filtered by the leaf), or empty with a successful
 * RMD of the folder right after.
 */
export function ftpListingReadFolder(listing: FtpListing, known: FtpKnownEntries, rmdSucceeded = false): boolean {
  if (!listing.complete || ftpReplyAdmitsFailure(listing.replyText)) return false;
  const self = leafName(listing.folder);
  const names = listing.names.filter((name) => name !== self && name !== '.' && name !== '..');
  if (names.length === 0) return listing.names.length === 0 && rmdSucceeded;
  const isKnown = (name: string) => known.earlier?.has(name) === true || known.expected?.has(name) === true || (known.probe !== undefined && known.probe !== null && name === known.probe);
  return names.some(isKnown);
}

export type SizeReply = 213 | 550 | 'error';

/**
 * Whether an FTP name is proven gone: SIZE 550, absent from a complete listing that read its folder (see
 * {@link ftpListingReadFolder}), and the session's mark at SIZE 213. A name missing from its folder because the folder
 * itself is missing from a listing that read the parent proves it too ({@link ftpFolderGone}).
 */
export function ftpNameGone(input: { name: string; size: SizeReply; listing: FtpListing | null; listingRead: boolean; folderGone?: boolean | undefined; markSize: SizeReply }): boolean {
  if (input.markSize !== 213 || input.size !== 550) return false;
  if (input.folderGone === true) return true;
  if (!input.listing || !input.listingRead) return false;
  return !input.listing.names.includes(leafName(input.name));
}

/** A folder (a leaf in its day, a day in `p/`) missing from a listing that read its parent: everything in it is gone. */
export function ftpFolderGone(childFolder: string, parentListing: FtpListing, parentRead: boolean): boolean {
  if (!parentRead) return false;
  return !parentListing.names.includes(leafName(childFolder));
}
