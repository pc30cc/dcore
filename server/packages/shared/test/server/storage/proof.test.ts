import { describe, expect, it } from 'vitest';
import {
  bucketVerdictStale,
  ftpFolderGone,
  ftpListingReadFolder,
  ftpNameGone,
  ftpReplyAdmitsFailure,
  memberBucketVerdict,
  objectLockVerdict,
  proofsMayCount,
  s3BatchProven,
  targetProven,
  versioningVerdict,
  type FtpListing,
  type StorageBucketState,
} from '../../../src/server/index.js';

const ok = <T>(value: T) => ({ ok: true as const, value });
const err = (status: number, code: string | null) => ({ ok: false as const, status, code });

describe('S3 proofs of absence', () => {
  const heads = [
    { bucket: 'media' as const, name: 'p/1/1/320.webp', result: 'absent' as const },
    { bucket: 'media' as const, name: 'p/1/1/640.webp', result: 'absent' as const },
    { bucket: 'private' as const, name: 'u/1', result: 'absent' as const },
    { bucket: 'media' as const, name: 'p/1/1/1080.webp', result: 'present' as const },
  ];

  it('count a HEAD 404 only when the same bucket mark answered at the start and at the end', () => {
    const proven = s3BatchProven({ media: { start: true, end: true }, private: { start: true, end: true } }, heads);
    expect([...proven].sort()).toEqual(['media/p/1/1/320.webp', 'media/p/1/1/640.webp', 'private/u/1']);
    expect(targetProven([{ bucket: 'media', name: 'p/1/1/320.webp' }, { bucket: 'private', name: 'u/1' }], proven)).toBe(true);
    expect(targetProven([{ bucket: 'media', name: 'p/1/1/1080.webp' }], proven)).toBe(false);
    expect(targetProven([], proven)).toBe(false);
  });

  it('prove nothing in a bucket whose control is missing at either end, or held only in the other bucket', () => {
    expect(s3BatchProven({ media: { start: false, end: true }, private: { start: true, end: true } }, heads).has('media/p/1/1/320.webp')).toBe(false);
    expect(s3BatchProven({ media: { start: true, end: false }, private: { start: true, end: true } }, heads).has('media/p/1/1/320.webp')).toBe(false);
    const onlyMedia = s3BatchProven({ media: { start: true, end: true } }, heads);
    expect(onlyMedia.has('private/u/1')).toBe(false);
    expect(onlyMedia.has('media/p/1/1/320.webp')).toBe(true);
    expect(s3BatchProven({}, heads).size).toBe(0);
    expect(s3BatchProven({ media: { start: true, end: true } }, [{ bucket: 'media', name: 'p/1/1/320.webp', result: 'error' }]).size).toBe(0);
  });
});

describe('FTP proofs of absence', () => {
  const leaf = 'p/20261130/123';
  const listing = (names: string[], extra: Partial<FtpListing> = {}): FtpListing => ({ folder: leaf, names, complete: true, replyText: '226 Transfer complete', ...extra });
  const target = `${leaf}/1287390234923410099.1.1080.webp`;
  const sibling = '1287390234923410100.1.1080.webp';

  it('take a name as gone: SIZE 550, absent from a listing that showed a known sibling, the mark at 213', () => {
    const l = listing([sibling]);
    const read = ftpListingReadFolder(l, { earlier: new Set([sibling]) });
    expect(read).toBe(true);
    expect(ftpNameGone({ name: target, size: 550, listing: l, listingRead: read, markSize: 213 })).toBe(true);
    // The same with the sibling known because the database expects it there.
    expect(ftpListingReadFolder(l, { expected: new Set([sibling]) })).toBe(true);
    // And with the batch's own probe in tmp/.
    expect(ftpListingReadFolder({ folder: 'tmp', names: ['ki2x8u1a-AbCd1234.probe'], complete: true, replyText: '226 OK' }, { probe: 'ki2x8u1a-AbCd1234.probe' })).toBe(true);
  });

  it('take an empty listing as read only when an RMD of the folder then succeeded', () => {
    expect(ftpListingReadFolder(listing([]), {}, true)).toBe(true);
    expect(ftpListingReadFolder(listing([]), {}, false)).toBe(false);
    expect(ftpNameGone({ name: target, size: 550, listing: listing([]), listingRead: ftpListingReadFolder(listing([]), {}, true), markSize: 213 })).toBe(true);
  });

  it('prove nothing from DELE 550 alone, a capped listing, an unknown entry, the folder itself, a failed open, or a name still listed', () => {
    // DELE answered 550, the name still answers SIZE 213 (the file stays): not gone.
    expect(ftpNameGone({ name: target, size: 213, listing: listing([sibling]), listingRead: true, markSize: 213 })).toBe(false);
    // A capped listing.
    expect(ftpListingReadFolder(listing([sibling], { complete: false }), { earlier: new Set([sibling]) })).toBe(false);
    // Entries that nothing makes known.
    expect(ftpListingReadFolder(listing(['someone-else.txt']), { earlier: new Set([sibling]) })).toBe(false);
    // vsftpd's parent listing filtered by the leaf: its only entry is the folder itself.
    expect(ftpListingReadFolder(listing(['123']), { earlier: new Set(['123']) })).toBe(false);
    // An empty listing whose 226 says the folder could not be opened, even with an RMD claim.
    expect(ftpListingReadFolder(listing([], { replyText: '226 Transfer done (but failed to open directory).' }), {}, true)).toBe(false);
    expect(ftpReplyAdmitsFailure('226 Transfer done (but failed to open directory).')).toBe(true);
    expect(ftpReplyAdmitsFailure('226-Options: -a -l\n226 10000 matches total (truncated)')).toBe(true);
    expect(ftpReplyAdmitsFailure('226 Directory send OK.')).toBe(false);
    // SIZE 550 with the name still in the listing.
    const still = listing([sibling, '1287390234923410099.1.1080.webp']);
    expect(ftpNameGone({ name: target, size: 550, listing: still, listingRead: true, markSize: 213 })).toBe(false);
    // The mark not answering.
    expect(ftpNameGone({ name: target, size: 550, listing: listing([sibling]), listingRead: true, markSize: 550 })).toBe(false);
    // No listing that read the folder.
    expect(ftpNameGone({ name: target, size: 550, listing: listing([sibling]), listingRead: false, markSize: 213 })).toBe(false);
  });

  it('take a leaf missing from a listing that read its day as gone, with its files', () => {
    const day: FtpListing = { folder: 'p/20261130', names: ['122', '124'], complete: true, replyText: '226 OK' };
    const read = ftpListingReadFolder(day, { earlier: new Set(['122']) });
    expect(ftpFolderGone(leaf, day, read)).toBe(true);
    expect(ftpNameGone({ name: target, size: 550, listing: null, listingRead: false, folderGone: ftpFolderGone(leaf, day, read), markSize: 213 })).toBe(true);
    expect(ftpFolderGone('p/20261130/122', day, read)).toBe(false);
    expect(ftpFolderGone(leaf, day, false)).toBe(false);
  });
});

describe('versioning and object lock verdicts', () => {
  it('read versioning: no Status is off; Enabled and Suspended keep versions', () => {
    expect(versioningVerdict('minio', ok(null)).verdict).toBe('off');
    expect(versioningVerdict('minio', ok('Enabled')).verdict).toBe('versioning_on');
    expect(versioningVerdict('generic', ok('Suspended')).verdict).toBe('versioning_on');
  });

  it('read object lock: no configuration is off, an enabled one locks', () => {
    expect(objectLockVerdict('minio', err(404, 'ObjectLockConfigurationNotFoundError')).verdict).toBe('off');
    expect(objectLockVerdict('minio', ok({ enabled: true })).verdict).toBe('object_lock_on');
    expect(objectLockVerdict('minio', ok({ enabled: false })).verdict).toBe('off');
    expect(objectLockVerdict('minio', err(404, 'NoSuchBucket')).verdict).toBe('versioning_unknown');
  });

  it('take NotImplemented as off for R2 only', () => {
    expect(versioningVerdict('r2', err(501, 'NotImplemented')).verdict).toBe('off');
    expect(objectLockVerdict('r2', err(501, 'NotImplemented')).verdict).toBe('off');
    expect(versioningVerdict('generic', err(501, 'NotImplemented')).verdict).toBe('versioning_unknown');
    expect(objectLockVerdict('arvan', err(501, 'NotImplemented')).verdict).toBe('versioning_unknown');
  });

  it('read AccessDenied as unknown with the hint, never as auth; anything else as unknown', () => {
    expect(versioningVerdict('minio', err(403, 'AccessDenied'))).toEqual({ verdict: 'versioning_unknown', hint: 'bucket_read_actions' });
    expect(objectLockVerdict('generic', err(403, 'AccessDenied'))).toEqual({ verdict: 'versioning_unknown', hint: 'bucket_read_actions' });
    expect(versioningVerdict('minio', err(500, 'InternalError'))).toEqual({ verdict: 'versioning_unknown', hint: null });
    expect(versioningVerdict('minio', err(0, 'timeout'))).toEqual({ verdict: 'versioning_unknown', hint: null });
  });

  it('call a member off only when both reads of every bucket are off, and keep proofs from counting otherwise', () => {
    const plain = (bucket: 'private' | 'media'): StorageBucketState => ({ bucket, versioning: ok(null), objectLock: err(404, 'ObjectLockConfigurationNotFoundError') });
    expect(memberBucketVerdict('minio', [plain('private'), plain('media')])).toMatchObject({ verdict: 'off', hint: null });
    const versioned = { ...plain('media'), versioning: ok('Enabled' as const) };
    expect(memberBucketVerdict('minio', [plain('private'), versioned]).verdict).toBe('versioning_on');
    const denied = { ...plain('private'), objectLock: err(403, 'AccessDenied') };
    expect(memberBucketVerdict('minio', [denied, plain('media')])).toMatchObject({ verdict: 'versioning_unknown', hint: 'bucket_read_actions' });
    const now = Date.parse('2026-11-30T12:00:00Z');
    expect(proofsMayCount({ verdict: 'off', readAtMs: now - 60_000 }, now)).toBe(true);
    expect(proofsMayCount({ verdict: 'off', readAtMs: now - 25 * 3_600_000 }, now)).toBe(false);
    expect(proofsMayCount({ verdict: 'versioning_on', readAtMs: now }, now)).toBe(false);
    expect(bucketVerdictStale(null, now)).toBe(true);
  });
});
