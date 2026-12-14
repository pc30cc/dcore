import { storageBackupCopies, storageBackupForget, storageEmptied, storagePhotoStates, storagePrimaryConflict, storageWalkBegin, storageWalkWrite, type StoragePhotoState, type StorageWalkEnd } from '@app/db';
import {
  STORAGE_DEADLINES,
  STORAGE_GRAMMAR,
  STORAGE_QUEUE,
  isBackupCopy,
  parseMarkKey,
  parseVariantName,
  photoVariantKey,
  runDeadline,
  sealedSize,
  storageBackupName,
  storageBackupPrefix,
  storageJobAttempts,
  storageJobIds,
  storageWalkDataSchema,
  walkGrantsReadiness,
  forgetStorageMember,
  ftpReplyAdmitsFailure,
  type ParsedVariant,
  type RepairEntry,
  type StorageBucket,
  type StorageView,
  type StorageViewMember,
  type StorageWalkData,
  variantLocation,
} from '@app/shared/server';
import { idTime } from '@app/shared';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { forgetPendingNames, readPendingNames } from './backups.js';
import { NO_VIEW_RETRY_MS, addStorageJob, appliedRevs, failureCode, later, storageOf } from './common.js';
import { copyFailureFacts, walkCopyTally, warnWalkCopies, type WalkCopyTally } from './failures.js';
import { FtpBatch, FtpMemberDriver, folderOf, ftpFolderAbsent, ftpMarkAnswers, ftpPhotoPage, ftpProveFolder, ftpProveTemps, ftpTreeFolders, type FolderListing } from './ftp.js';
import { copyVersion, toRepairSet } from './copy.js';
import { enterLane, type LaneTicket } from './lanes.js';
import { breakerLets, deleteWithProof, markAnswers, memberGate, ownMarkOf } from './members.js';
import type { StoragePool } from './pool.js';

/**
 * Walks (D10, D16, D18): `storage/walk` (`walk.<member>.<walkId>.<run>`)
 * runs one walk per member under a lease (`st:walk:<id>`, holding the walk
 * id, 10 minutes, renewed per page), at most 20 pages of 1,000 keys or 2
 * minutes per run, then re-arms its next run. A run reads no state of its
 * own (what the run before handed on is in its data) and writes one record at
 * its end, naming its walk: a walk whose record was replaced stops. One
 * statement per page tells what each listed photo is.
 *
 * - **sync**: the primary's `p/` keys page by page against the member's same
 *   key range (S3: a merge on key and size; FTP: a merge with the listings
 *   of the leaf folders the page falls in, SIZE per key where a leaf's
 *   listing is incomplete); served keys missing or of the wrong size are
 *   copied inline, up to the member's free permits at once. Never deletes.
 *   A failed inline copy goes to the repair set; only a listing or page
 *   failure counts as `failed` (no readiness then). Readiness needs every live process to have applied the
 *   member's turn-on rev when the walk started.
 * - **repair**: up to 500 entries of the repair set per run; `dirty_at` is
 *   cleared at the end of a run that emptied the set, unless an entry came
 *   after the run started.
 * - **orphans**: our keys whose photo is gone without a ledger head, or not
 *   served for a lasting reason (rejected; a suspended or banned account)
 *   without a target here, more than a day old; recorded at the first weekly
 *   sighting, acted on at the second, with brakes; on the primary only
 *   reported.
 * - **empty**: every key of ours but held ones deleted with a proof, listed
 *   again (3 passes at most); held keys left → it waits (a day); none left →
 *   the mark goes last, and the member is removed. On FTP our folders go
 *   too (RMD); a file that is not ours in one of them keeps the member
 *   (`not_empty`).
 *
 * A run whose next run is delayed (a back-off, a day's wait for held keys)
 * writes when that run is due (`waitUntil`) into the record: the page shows
 * the walk waiting, not running. A walk asked for under a pool rev this
 * process has not loaded (`rev`: a turn-on the API wrote a moment ago) reads
 * the pool again before it stops for a member its view shows off or missing.
 */

const WALK_LEASE_MS = 10 * 60_000;
const PAGES_PER_RUN = 20;
const RUN_MARGIN_MS = 15_000;
/** A walk that failed backs off this long (the tick starts no other meanwhile). */
export const WALK_BACKOFF_MS = 60 * 60_000;
const REPAIR_PER_RUN = 500;
/** Run 0 of a sync walk waits this long for every process to apply the member's turn-on before it starts without readiness. */
const READINESS_WAIT_MS = 2 * 60_000;
/** An empty walk with held keys left looks again this much later. */
const HELD_WAIT_MS = 24 * 3_600_000;
/** A run whose next run is at least this much later records when it is due (the page shows the walk waiting). */
const WAIT_SHOWN_MS = 60_000;
/** A run asked for under a rev its process has not loaded waits this long for it, at most this long after it was added. */
const VIEW_RETRY_MS = 5_000;
const VIEW_WAIT_MS = 2 * 60_000;
/** Orphan brakes (D16). */
export const ORPHAN_BRAKES = { share: 0.01, floor: 20, perRun: 1_000, newerMs: 24 * 3_600_000, unverifiableShare: 0.1 } as const;
const ORPHAN_TTL_S = 21 * 86_400;
/** An orphan candidate is acted on when seen again at least this long after its first sighting. */
const ORPHAN_SECOND_SIGHTING_MS = 6 * 86_400_000;
const DAY_MS = 86_400_000;

interface Carry {
  cursor: string | null;
  scanned: number;
  copied: number;
  skipped: number;
  sourceMissing: number;
  failed: number;
  deleted: number;
  held: number;
  orphans: number;
  pass: number;
  passDeleted: number;
  /** Deletes of the empty walk's current pass that were not proven (and leaves not read whole): the pass ends in a back-off, the next pass starts at 0. */
  passFailed: number;
  /** FTP: leaves listed, and those whose listing could not be taken as complete (the orphan brake). */
  leaves: number;
  unverifiable: number;
  grants: boolean;
  startedAtMs: number;
  newest: string | null;
  error: string | null;
  /** The empty walk's last step began (the marks are being deleted): later runs only finish it. */
  finishing: boolean;
}

const ZERO: Omit<Carry, 'grants' | 'startedAtMs' | 'newest'> = {
  cursor: null,
  scanned: 0,
  copied: 0,
  skipped: 0,
  sourceMissing: 0,
  failed: 0,
  deleted: 0,
  held: 0,
  orphans: 0,
  pass: 0,
  passDeleted: 0,
  passFailed: 0,
  leaves: 0,
  unverifiable: 0,
  error: null,
  finishing: false,
};

function carryOf(value: Record<string, unknown> | undefined): Carry | null {
  if (!value) return null;
  const n = (k: string) => (typeof value[k] === 'number' && Number.isFinite(value[k]) ? (value[k]) : 0);
  return {
    cursor: typeof value['cursor'] === 'string' ? value['cursor'] : null,
    scanned: n('scanned'),
    copied: n('copied'),
    skipped: n('skipped'),
    sourceMissing: n('sourceMissing'),
    failed: n('failed'),
    deleted: n('deleted'),
    held: n('held'),
    orphans: n('orphans'),
    pass: n('pass'),
    passDeleted: n('passDeleted'),
    passFailed: n('passFailed'),
    leaves: n('leaves'),
    unverifiable: n('unverifiable'),
    grants: value['grants'] === true,
    startedAtMs: n('startedAtMs'),
    newest: typeof value['newest'] === 'string' ? value['newest'] : null,
    error: typeof value['error'] === 'string' ? value['error'] : null,
    finishing: value['finishing'] === true,
  };
}

/**
 * The walk record's public part (the page reads it; the cursor stays the worker's own). `waitUntil`: when the next
 * run is due, while it is delayed (written as null otherwise: the record is merged, not replaced).
 */
function recordOf(carry: Carry, done: boolean, endedAtMs: number | null, waitUntilMs: number | null = null): Record<string, unknown> {
  return {
    cursor: carry.cursor,
    scanned: carry.scanned,
    copied: carry.copied,
    skipped: carry.skipped,
    sourceMissing: carry.sourceMissing,
    failed: carry.failed,
    deleted: carry.deleted,
    held: carry.held,
    orphans: carry.orphans,
    pass: carry.pass,
    done,
    endedAt: endedAtMs,
    error: carry.error,
    waitUntil: waitUntilMs,
  };
}

export type WalkResult =
  | { outcome: 'stopped'; reason: 'no_member' | 'superseded' | 'off' | 'not_emptying' | 'retired' | 'not_supported' }
  | { outcome: 'waiting'; reason: string }
  | { outcome: 'ran'; done: boolean; scanned: number; copied: number; deleted: number; failed: number };

interface RunState {
  job: Job;
  pool: StoragePool;
  view: StorageView;
  member: StorageViewMember;
  carry: Carry;
  signal: AbortSignal;
  deadline: { remaining(): number };
  ticket: LaneTicket;
  data: StorageWalkData;
  context: JobContext;
  /** FTP leaf listings of this run (the 16 most recent), for the sync walk's merge. */
  leafListings: Map<string, FolderListing>;
  /** The last read of the "a delete chain is waiting" flag. */
  yieldCheckedAt: number;
  yielding: boolean;
  /** This run's inline copies (one warn line at its end when any failed). */
  copies: WalkCopyTally;
}

interface RunOutcome {
  done: boolean;
  /** The next run's delay (a backoff, a wait for held keys). */
  delayMs?: number;
  end?: StorageWalkEnd;
  /** The member was removed (the empty walk's last step wrote its own record). */
  removed?: boolean;
  /** False: a walk that ended with an error holds the member's other walks back for no time (no back-off). */
  backoff?: false;
}

/** A run that gave its permit to a waiting delete chain comes back this much later. */
const YIELD_DELAY_MS = 5_000;
/** How often a run reads the "a delete chain is waiting" flag. */
const YIELD_CHECK_MS = 2_000;

/** Whether a delete chain of this member waits for a permit (read at most every 2 s per run). */
async function deleteWaiting(run: RunState): Promise<boolean> {
  const now = Date.now();
  if (now - run.yieldCheckedAt < YIELD_CHECK_MS) return run.yielding;
  run.yieldCheckedAt = now;
  run.yielding = (await run.pool.redis.exists(run.pool.keys.storageDeleteWaiting(run.member.id)).catch(() => 0)) === 1;
  return run.yielding;
}

interface InlineResult {
  copied: RepairEntry[];
  missing: RepairEntry[];
  failed: RepairEntry[];
  firstError: string | null;
  /** Entries never tried (the run's time or a waiting delete chain stopped it), in their order. */
  untried: RepairEntry[];
}

/**
 * Copies photo versions to a member inline: the run's own permit plus as many more as are free, but never the
 * member's last free one (a delete chain or a Test always finds it) and none while a delete chain waits. Stops
 * starting copies near the run's deadline or when a delete chain waits; what it never tried comes back in order.
 */
async function copyInline(run: RunState, entries: readonly RepairEntry[], served: ReadonlyMap<string, StoragePhotoState>): Promise<InlineResult> {
  const { pool, view, member } = run;
  const out: InlineResult = { copied: [], missing: [], failed: [], firstError: null, untried: [] };
  if (entries.length === 0) return out;
  const extra: string[] = [];
  if (!(await deleteWaiting(run))) {
    for (let i = 1; i < member.concurrency - 1; i += 1) {
      const holder = pool.lanes.holder();
      if (!(await pool.lanes.acquirePermit(member.id, holder, member.concurrency - 1))) break;
      extra.push(holder);
    }
  }
  const halfRate = run.data.reason === 'monthly';
  let next = 0;
  try {
    await Promise.all(
      Array.from({ length: extra.length + 1 }, async () => {
        while (next < entries.length && run.deadline.remaining() > RUN_MARGIN_MS && !(await deleteWaiting(run))) {
          const entry = entries[next]!;
          next += 1;
          if (!served.get(entry.photoId)?.served) continue;
          // The monthly walk runs at half the member's rate: one more token per copy.
          if (halfRate) await pool.lanes.rate.take(member.id, member.maxRps, run.signal);
          run.copies.tried += 1;
          try {
            const outcome = await copyVersion(view, member, entry.photoId, entry.blobVer, run.signal);
            if (outcome === 'source_missing') out.missing.push(entry);
            else if (outcome === 'copied') {
              out.copied.push(entry);
              run.copies.copied += 1;
            }
          } catch (error) {
            out.failed.push(entry);
            out.firstError ??= failureCode(member.type, error);
            run.copies.failed += 1;
            run.copies.first ??= copyFailureFacts(member.type, error);
          }
        }
      }),
    );
  } finally {
    for (const holder of extra) await pool.lanes.releasePermit(member.id, holder);
  }
  out.untried = entries.slice(next);
  return out;
}

/** Splits the source-missing copies of a page into rows that are gone (skipped) and sources lost by the primary. */
async function settleMissing(run: RunState, missing: readonly RepairEntry[]): Promise<{ gone: number; lost: number }> {
  if (missing.length === 0) return { gone: 0, lost: 0 };
  const states = await storagePhotoStates(run.pool.pg, run.member.id, missing.map((m) => m.photoId));
  let gone = 0;
  for (const state of states.photos) if (!state.present || !state.served) gone += 1;
  return { gone, lost: missing.length - gone };
}

// ─── sync ─────────────────────────────────────────────────────────────────

async function syncRun(run: RunState): Promise<RunOutcome> {
  const { pool, view, member, carry } = run;
  const primary = view.members.get(view.primaryId);
  if (!primary?.driver || !member.driver) return { done: false, delayMs: WALK_BACKOFF_MS };
  const largestOnly = member.copies === 'largest';
  for (let pages = 0; pages < PAGES_PER_RUN && run.deadline.remaining() > RUN_MARGIN_MS; pages += 1) {
    if (await deleteWaiting(run)) return { done: false, delayMs: YIELD_DELAY_MS };
    let page;
    try {
      page = await primary.driver.list('media', 'p/', carry.cursor, { signal: run.signal });
    } catch (error) {
      carry.failed += 1;
      carry.error = failureCode(primary.type, error);
      return { done: false, delayMs: WALK_BACKOFF_MS };
    }
    const keys = page.items
      .map((item) => ({ name: item.name, size: item.size, parsed: parseVariantName('s3', item.name) }))
      .filter((k) => k.parsed !== null && (!largestOnly || k.parsed.size === 1080));
    const lastKey = page.items[page.items.length - 1]?.name ?? null;
    /** Where the next listing starts: past this page, or (copies cut short) past the last key whose copy was settled. */
    let resumeAfter: string | null = page.next;
    let cut = false;
    if (keys.length > 0) {
      const ids = [...new Set(keys.map((k) => k.parsed!.photoId))];
      const states = await storagePhotoStates(pool.pg, member.id, ids);
      const byId = new Map(states.photos.map((s) => [s.photoId, s]));
      // The member's sizes for the same key range.
      const have = new Map<string, number>();
      if (member.kind === 's3') {
        let cursor = carry.cursor;
        for (;;) {
          let target;
          try {
            target = await member.driver.list('media', 'p/', cursor, { signal: run.signal });
          } catch (error) {
            carry.failed += 1;
            carry.error = failureCode(member.type, error);
            return { done: false, delayMs: WALK_BACKOFF_MS };
          }
          for (const item of target.items) if (lastKey !== null && item.name <= lastKey) have.set(item.name, item.size ?? -1);
          const last = target.items[target.items.length - 1]?.name;
          if (target.next === null || last === undefined || (lastKey !== null && last >= lastKey)) break;
          cursor = target.next;
        }
      }
      const owed = new Map<string, RepairEntry>();
      for (const key of keys) {
        const state = byId.get(key.parsed!.photoId);
        if (!state?.served || state.blobVer !== key.parsed!.blobVer) continue;
        const expected = member.encrypt ? sealedSize(key.size ?? 0) : (key.size ?? 0);
        let size: number | null;
        if (member.kind === 's3') size = have.get(key.name) ?? null;
        else {
          const where = variantLocation(member.kind, key.parsed!.photoId, key.parsed!.blobVer, key.parsed!.size);
          size = await ftpLeafSize(run, where.name);
        }
        if (size !== expected) owed.set(`${key.parsed!.photoId}.${key.parsed!.blobVer}`, { photoId: key.parsed!.photoId, blobVer: key.parsed!.blobVer });
      }
      const result = await copyInline(run, [...owed.values()], byId);
      let counted = keys.length;
      if (result.untried.length > 0) {
        // Copies cut short (the run's time, or a delete chain waiting): the next run lists again right after the last
        // key before the first version not tried, so no owed copy is skipped and readiness waits for it.
        const first = result.untried[0]!;
        const prefix = `p/${first.photoId}/${first.blobVer}/`;
        const at = page.items.findIndex((item) => item.name.startsWith(prefix));
        resumeAfter = at > 0 ? page.items[at - 1]!.name : carry.cursor;
        counted = at > 0 ? keys.filter((k) => k.name <= page.items[at - 1]!.name).length : 0;
        cut = true;
      }
      carry.copied += result.copied.length;
      const missing = await settleMissing(run, result.missing);
      carry.skipped += missing.gone;
      carry.sourceMissing += missing.lost;
      if (result.failed.length > 0) await toRepairSet(pool, member.id, result.failed, 1);
      await pool.lanes.count(member.id, { copied: result.copied.length, sourceMissing: missing.lost }, result.firstError);
      carry.scanned += counted;
    }
    carry.cursor = resumeAfter;
    if (!(await run.ticket.renew())) return { done: false };
    await renewWalkLease(pool, member.id, run.data.walkId);
    if (cut) return { done: false, ...(run.yielding ? { delayMs: YIELD_DELAY_MS } : {}) };
    if (page.next === null) {
      const grants = carry.grants && carry.failed === 0;
      return { done: true, ...(grants ? { end: { synced: { primaryId: view.primaryId, startedAtMs: carry.startedAtMs } } } : {}) };
    }
  }
  return { done: false };
}

/** How many FTP leaf listings a run keeps (photo ids of one listing page land in a few leaves). */
const LEAF_LISTINGS_KEPT = 16;

/**
 * The size of one variant on an FTP member, from its leaf's listing (kept for the run, 16 at most); a leaf that
 * does not exist yet holds nothing; a capped or unverifiable listing, or one without sizes, falls back to SIZE.
 */
async function ftpLeafSize(run: RunState, name: string): Promise<number | null> {
  const driver = run.member.driver;
  if (!(driver instanceof FtpMemberDriver)) return null;
  const leaf = folderOf(name);
  let listing = run.leafListings.get(leaf);
  if (listing) run.leafListings.delete(leaf);
  else listing = await driver.withSession({ signal: run.signal }, (session) => session.list(leaf, run.signal), 'list');
  run.leafListings.set(leaf, listing);
  while (run.leafListings.size > LEAF_LISTINGS_KEPT) run.leafListings.delete(run.leafListings.keys().next().value!);
  if (listing.missing) return null;
  const entry = listing.entries.find((e) => `${leaf}/${e.name}` === name);
  if (listing.complete && !ftpReplyAdmitsFailure(listing.replyText)) {
    if (!entry) return null;
    if (entry.size !== null) return entry.size;
  }
  const at = await driver.head('folder', name, { signal: run.signal }).catch(() => null);
  return at?.size ?? null;
}

/** One page of a member's photo keys (S3: a listing page of `p/`; FTP: whole leaves of the tree). */
interface PhotoPage {
  keys: { name: string; parsed: ParsedVariant }[];
  next: string | null;
  leaves: number;
  /** FTP leaves whose listing could not be taken as complete: their names are left alone. */
  unverifiable: string[];
}

async function photoPageOf(run: RunState): Promise<PhotoPage> {
  const { member, carry } = run;
  const driver = member.driver!;
  if (driver instanceof FtpMemberDriver) {
    const page = await driver.withSession({ signal: run.signal }, (session) => ftpPhotoPage(session, carry.cursor, 1_000, run.signal), 'list');
    const skip = new Set(page.unverifiable);
    const keys = page.items
      .filter((item) => !skip.has(folderOf(item.name)))
      .map((item) => ({ name: item.name, parsed: parseVariantName('ftp', item.name) }))
      .filter((k): k is { name: string; parsed: ParsedVariant } => k.parsed !== null);
    return { keys, next: page.next, leaves: page.leaves, unverifiable: page.unverifiable };
  }
  const page = await driver.list('media', 'p/', carry.cursor, { signal: run.signal });
  const keys = page.items.map((i) => ({ name: i.name, parsed: parseVariantName('s3', i.name) })).filter((k): k is { name: string; parsed: ParsedVariant } => k.parsed !== null);
  return { keys, next: page.next, leaves: 0, unverifiable: [] };
}

/** The bucket a member keeps its photo copies in. */
function photoBucket(member: StorageViewMember): StorageBucket {
  return member.kind === 'ftp' ? 'folder' : 'media';
}

// ─── repair ───────────────────────────────────────────────────────────────

async function repairRun(run: RunState, runStartMs: number): Promise<RunOutcome> {
  const { pool, member, carry } = run;
  const entries = await pool.lanes.repair.sample(member.id, REPAIR_PER_RUN);
  if (entries.length === 0) return { done: true, end: { repairedSinceMs: runStartMs } };
  const states = await storagePhotoStates(pool.pg, member.id, [...new Set(entries.map((e) => e.photoId))]);
  const byId = new Map(states.photos.map((s) => [s.photoId, s]));
  const drop: RepairEntry[] = [];
  const work: RepairEntry[] = [];
  for (const entry of entries) {
    const state = byId.get(entry.photoId);
    if (!state?.present || !state.served || state.blobVer !== entry.blobVer) drop.push(entry);
    else work.push(entry);
  }
  carry.skipped += drop.length;
  const result = await copyInline(run, work, byId);
  const missing = await settleMissing(run, result.missing);
  carry.copied += result.copied.length;
  carry.skipped += missing.gone;
  carry.sourceMissing += missing.lost;
  await pool.lanes.repair.remove(member.id, [...drop, ...result.copied, ...result.missing]);
  await pool.lanes.count(member.id, { copied: result.copied.length, skipped: drop.length + missing.gone, sourceMissing: missing.lost }, result.firstError);
  carry.scanned += entries.length - result.untried.length;
  const left = await pool.lanes.repair.size(member.id);
  if (left === 0) return { done: true, end: { repairedSinceMs: runStartMs } };
  // Entries not tried stay in the set: the next run takes them (sooner when a delete chain was let through).
  if (result.untried.length > 0) return { done: false, ...(run.yielding ? { delayMs: YIELD_DELAY_MS } : {}) };
  const progressed = drop.length + result.copied.length + result.missing.length > 0;
  if (!progressed) {
    carry.error = result.firstError ?? 'no_progress';
    return { done: true };
  }
  return { done: false };
}

// ─── orphans ──────────────────────────────────────────────────────────────

async function orphansRun(run: RunState): Promise<RunOutcome> {
  const { pool, view, member, carry } = run;
  if (!member.driver) {
    carry.error = 'not_supported';
    return { done: true };
  }
  const isPrimary = member.id === view.primaryId;
  const primary = view.members.get(view.primaryId);
  const orphKey = pool.keys.storageOrphans(member.id);
  const newestDb = carry.newest ? idTime(carry.newest).getTime() : null;
  // D4.4: before any orphan of this run is deleted (a run is at most 20 pages), the own mark answers, no foreign or
  // other mark is listed, and the bucket still keeps no versions. The primary's orphans are only counted.
  if (!isPrimary) {
    const refused = await destructivePrecondition(run);
    if (refused) return refused;
  }
  let runCandidates = 0;
  for (let pages = 0; pages < PAGES_PER_RUN && run.deadline.remaining() > RUN_MARGIN_MS; pages += 1) {
    let page: PhotoPage;
    try {
      page = await photoPageOf(run);
    } catch (error) {
      carry.failed += 1;
      carry.error = failureCode(member.type, error);
      return { done: true };
    }
    const keys = page.keys;
    carry.scanned += keys.length;
    carry.leaves += page.leaves;
    carry.unverifiable += page.unverifiable.length;
    // FTP: a listing that cannot be taken as complete in more than one leaf in ten stops the walk.
    if (carry.leaves >= 10 && carry.unverifiable > carry.leaves * ORPHAN_BRAKES.unverifiableShare) {
      carry.error = 'orphan_brake';
      await pool.notice(member.id, { set: { code: 'orphan_brake', atMs: Date.now() } });
      return { done: true };
    }
    // A listing far newer than the database (a wrong, empty or old database) deletes nothing.
    const newestListed = keys.reduce((max, k) => Math.max(max, idTime(k.parsed.photoId).getTime()), 0);
    if (keys.length > 0 && (newestDb === null || newestListed > newestDb + ORPHAN_BRAKES.newerMs)) {
      carry.error = 'orphan_brake';
      await pool.notice(member.id, { set: { code: 'orphan_brake', atMs: Date.now() } });
      return { done: true };
    }
    const dayAgo = Date.now() - DAY_MS;
    const old = keys.filter((k) => idTime(k.parsed.photoId).getTime() < dayAgo);
    if (old.length > 0) {
      const ids = [...new Set(old.map((k) => k.parsed.photoId))];
      const states = await storagePhotoStates(pool.pg, member.id, ids, { holds: true });
      const candidates = new Map<string, StoragePhotoState>();
      const dropIds: string[] = [];
      for (const state of states.photos) {
        const gone = !state.present && state.headKind === null;
        const hidden = state.present && !state.served && (state.status === 4 || state.account === 5 || state.account === 6) && !state.targeted && state.headKind === null;
        if (gone || hidden) candidates.set(state.photoId, state);
        else dropIds.push(state.photoId);
      }
      if (dropIds.length > 0) await pool.redis.hdel(orphKey, ...dropIds);
      runCandidates += candidates.size;
      const total = carry.orphans + candidates.size;
      if (candidates.size > ORPHAN_BRAKES.perRun || runCandidates > ORPHAN_BRAKES.perRun || (total > ORPHAN_BRAKES.floor && total > carry.scanned * ORPHAN_BRAKES.share)) {
        carry.error = 'orphan_brake';
        await pool.notice(member.id, { set: { code: 'orphan_brake', atMs: Date.now(), count: total } });
        return { done: true };
      }
      if (candidates.size > 0) {
        const seen = await pool.redis.hmget(orphKey, ...candidates.keys());
        const fresh: Record<string, string> = {};
        const second: string[] = [];
        const nowMs = Date.now();
        [...candidates.keys()].forEach((id, i) => {
          const first = Number(seen[i]);
          // The first sighting's time; a second one counts only 6 days or more after it (a "Run now" the day after
          // a Sunday walk is not a second week).
          if (!Number.isSafeInteger(first) || first <= 0) fresh[id] = String(nowMs);
          else if (nowMs - first >= ORPHAN_SECOND_SIGHTING_MS) second.push(id);
        });
        if (Object.keys(fresh).length > 0) await pool.redis.multi().hset(orphKey, fresh).expire(orphKey, ORPHAN_TTL_S).exec();
        if (isPrimary) {
          carry.orphans += second.length;
        } else if (second.length > 0 && primary?.driver) {
          const names: string[] = [];
          for (const key of old) {
            const state = candidates.get(key.parsed.photoId);
            if (!state || !second.includes(state.photoId)) continue;
            const source = photoVariantKey(key.parsed.photoId, key.parsed.blobVer, key.parsed.size);
            const onPrimary = (await primary.driver.head('media', source, { signal: run.signal }).catch(() => null)) !== null;
            // A photo that is gone goes only when the primary lacks it too; a hidden one of a held person only while the primary holds it.
            const go = !state.present ? !onPrimary : !state.userHeld || onPrimary;
            if (go) names.push(key.name);
          }
          const guard = primaryGuard(run);
          const proof = await deleteWithProof(pool, run.view, run.member, photoBucket(member), names, run.signal, () => run.deadline.remaining(), guard.allowed);
          carry.deleted += proof.proven.size;
          carry.orphans += second.length;
          const doneIds = [...new Set([...proof.proven].map((n) => parseVariantName(member.kind, n)!.photoId))];
          if (doneIds.length > 0) await pool.redis.hdel(orphKey, ...doneIds);
          if (guard.outcome) return guard.outcome;
          if (proof.markLost) {
            carry.error = 'mark_missing';
            return { done: false, delayMs: WALK_BACKOFF_MS };
          }
          if (proof.attempted < names.length) {
            // Cut short by the run's time: the next run starts again at this page (S3: right after the last name tried).
            if (member.kind === 's3' && proof.attempted > 0) carry.cursor = names[proof.attempted - 1]!;
            return { done: false };
          }
        } else {
          carry.orphans += second.length;
        }
      }
    }
    carry.cursor = page.next;
    if (!(await run.ticket.renew())) return { done: false };
    await renewWalkLease(pool, member.id, run.data.walkId);
    if (page.next === null) return { done: true };
  }
  return { done: false };
}

// ─── empty ────────────────────────────────────────────────────────────────

/** Whether a listing of `st-id/` shows no foreign deployment's mark and no other member's mark (true: safe to go on). */
async function marksClean(run: RunState): Promise<boolean> {
  const { view, member } = run;
  const listed = run.pool.liveMarks(view, await member.driver!.marks({ signal: run.signal }));
  const foreign = listed.marks.some((m) => m.deploymentId !== view.deploymentId);
  const other = listed.marks.some((m) => m.deploymentId === view.deploymentId && m.mark !== member.mark);
  if (foreign || other) {
    run.carry.error = foreign ? 'foreign_deployment' : 'location_taken';
    await run.pool.notice(member.id, { set: { code: 'location_conflict', atMs: Date.now() } });
    await run.pool.lanes.breaker.report(member.id, 'mark_missing', 'location_conflict').catch(() => undefined);
    return false;
  }
  return true;
}

/**
 * D5: whether the deployment store's open `location_conflict` notice holds this member back: its last start, daily
 * check or Test found this member's mark at the deployment store's place (the same place under another spelling,
 * which a listing of the member's own place cannot show), or a mark it could not attribute. Then nothing more is
 * deleted through the member. Null: go on; else the run's outcome. A member the notice names gets its own notice and
 * its walk waits (it goes on only once the deployment store's notice no longer holds it); a notice that names no
 * member holds an empty walk the same way, but ends an orphan walk for this week without a back-off or a notice on
 * this member (its places may well be clean; its repair and sync walks go on). Read at the start of every orphan and
 * empty run and, through {@link primaryGuard}, before every chunk of names a page deletes.
 */
async function primaryHold(run: RunState): Promise<RunOutcome | null> {
  const { pool, view, member, carry } = run;
  if (member.id === view.primaryId) return null;
  const hold = await storagePrimaryConflict(pool.pg, member.id);
  if (hold === null) return null;
  carry.error = 'location_conflict';
  if (hold === 'unnamed' && run.data.mode === 'orphans') return { done: true, backoff: false };
  await pool.notice(member.id, { set: { code: 'location_conflict', atMs: Date.now() } });
  return { done: false, delayMs: WALK_BACKOFF_MS };
}

/** {@link primaryHold} as {@link deleteWithProof}'s `allowed`: the outcome of the answer that stopped the page. */
function primaryGuard(run: RunState): { allowed: () => Promise<boolean>; outcome: RunOutcome | null } {
  const guard = {
    outcome: null as RunOutcome | null,
    allowed: async () => {
      guard.outcome = await primaryHold(run);
      return guard.outcome === null;
    },
  };
  return guard;
}

/**
 * What every orphan and empty run checks before it deletes anything (D4.4, D5, D14): the member's own mark answers
 * in each of its buckets, a listing of `st-id/` shows no foreign or other member's mark, the member holds none of the
 * deployment store's places and the deployment store's notice does not name it, and versioning and object lock are
 * still off. Null: go on; else the run's outcome.
 */
async function destructivePrecondition(run: RunState): Promise<RunOutcome | null> {
  const { pool, view, member, carry } = run;
  if (pool.holdsPrimaryPlace(member.id)) {
    carry.error = 'location_conflict';
    await pool.notice(member.id, { set: { code: 'location_conflict', atMs: Date.now() } });
    return { done: false, delayMs: WALK_BACKOFF_MS };
  }
  const held = await primaryHold(run);
  if (held) return held;
  for (const bucket of member.driver!.buckets) {
    if (!(await markAnswers(view, member, bucket, run.signal))) {
      carry.error = 'mark_missing';
      await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
      return { done: false, delayMs: WALK_BACKOFF_MS };
    }
  }
  if (!(await marksClean(run))) return { done: false, delayMs: WALK_BACKOFF_MS };
  const verdict = await pool.verdictAllows(member, run.signal);
  if (!verdict.allows) {
    carry.error = 'versioning';
    return { done: false, delayMs: WALK_BACKOFF_MS };
  }
  return null;
}

async function emptyRun(run: RunState): Promise<RunOutcome> {
  const { pool, view, member, carry } = run;
  if (!member.driver) {
    carry.error = 'not_supported';
    return { done: false, delayMs: HELD_WAIT_MS };
  }
  const primary = view.members.get(view.primaryId);
  const ownMark = ownMarkOf(view, member);
  if (!ownMark) {
    carry.error = 'mark_missing';
    return { done: false, delayMs: HELD_WAIT_MS };
  }
  // The last step began in an earlier run (its marks may be gone already): only finish it.
  if (carry.finishing) return finishEmpty(run);
  // Every run (at most 20 pages) starts with the controls of D4.4, a continuation run as well as a pass's first.
  const refused = await destructivePrecondition(run);
  if (refused) return refused;
  if (carry.cursor === null) {
    carry.passDeleted = 0;
    carry.passFailed = 0;
    carry.held = 0;
  }
  for (let pages = 0; pages < PAGES_PER_RUN && run.deadline.remaining() > RUN_MARGIN_MS; pages += 1) {
    const page = await photoPageOf(run);
    const keys = page.keys;
    // FTP leaves that could not be read completely are passed again later (never taken as empty).
    if (page.unverifiable.length > 0) {
      carry.failed += page.unverifiable.length;
      carry.passFailed += page.unverifiable.length;
    }
    if (keys.length > 0) {
      const states = await storagePhotoStates(pool.pg, member.id, [...new Set(keys.map((k) => k.parsed.photoId))], { holds: true });
      const byId = new Map(states.photos.map((s) => [s.photoId, s]));
      const names: string[] = [];
      for (const key of keys) {
        const state = byId.get(key.parsed.photoId);
        if (state?.headKind === 1 && state.held) {
          carry.held += 1;
          continue;
        }
        const heldHidden = (state?.headKind === 2 && state.held) || (state?.present === true && state.userHeld);
        if (heldHidden) {
          const source = photoVariantKey(key.parsed.photoId, key.parsed.blobVer, key.parsed.size);
          const onPrimary = primary?.driver ? (await primary.driver.head('media', source, { signal: run.signal }).catch(() => null)) !== null : false;
          if (!onPrimary) {
            carry.held += 1;
            continue;
          }
        }
        names.push(key.name);
      }
      // The deployment store may find this member at its place while the run deletes: asked before every chunk.
      const guard = primaryGuard(run);
      const proof = await deleteWithProof(pool, run.view, run.member, photoBucket(member), names, run.signal, () => run.deadline.remaining(), guard.allowed);
      carry.deleted += proof.proven.size;
      carry.passDeleted += proof.proven.size;
      carry.failed += proof.attempted - proof.proven.size;
      carry.passFailed += proof.attempted - proof.proven.size;
      if (guard.outcome) return guard.outcome;
      carry.scanned += keys.length;
      if (proof.markLost) {
        carry.error = 'mark_missing';
        return { done: false, delayMs: WALK_BACKOFF_MS };
      }
      if (proof.attempted < names.length) {
        // Cut short by the run's time: the names not tried are listed again by the next run, never counted failed.
        if (member.kind === 's3' && proof.attempted > 0) carry.cursor = names[proof.attempted - 1]!;
        return { done: false };
      }
    }
    carry.cursor = page.next;
    if (!(await run.ticket.renew())) return { done: false };
    await renewWalkLease(pool, member.id, run.data.walkId);
    if (page.next !== null) continue;
    // A pass ended: list again from the start while it still deleted (3 passes at most).
    carry.pass += 1;
    if (carry.passDeleted > 0 && carry.pass < 3) {
      carry.cursor = null;
      return { done: false };
    }
    // Only this pass's failures count: `failed` is the walk's total, and a pass that proved everything ends the walk.
    if (carry.held > 0 || carry.passFailed > 0) {
      carry.cursor = null;
      carry.pass = 0;
      return { done: false, delayMs: carry.held > 0 ? HELD_WAIT_MS : WALK_BACKOFF_MS };
    }
    return finishEmpty(run);
  }
  return { done: false };
}

/**
 * Records that the empty walk's last step begins, before the first mark is deleted: in the walk record and in the
 * run's own job data (a run retried after the process died reads it), and in the carry the next run gets. A run that
 * starts with it set skips the mark controls (the marks may be gone) and only finishes the removal. False: the walk
 * was superseded.
 */
async function beginFinishing(run: RunState): Promise<boolean> {
  run.carry.finishing = true;
  const written = await storageWalkWrite(run.pool.pg, run.member.id, run.data.walkId, { ...recordOf(run.carry, false, null), finishing: true });
  if (!written) return false;
  await run.job.updateData({ ...run.data, carry: { ...run.carry } }).catch(() => undefined);
  return true;
}

/** Whether a listing of `st-id` holds nothing but this deployment's released marks (never the member's own). */
async function onlyReleasedMarks(batch: FtpBatch, pool: StoragePool, view: StorageView, ownMark: string): Promise<boolean> {
  const listing = await batch.list('st-id');
  if (listing.missing || listing.entries.length === 0) return false;
  return listing.entries.every((entry) => {
    const name = `st-id/${entry.name}`;
    const mark = entry.dir || name === ownMark ? null : parseMarkKey(name);
    return mark !== null && pool.releasedMark(view, mark);
  });
}

/**
 * The last step of an FTP empty walk (D18): nothing of ours left under `p/` (else another pass), every temporary
 * file and probe gone by its proof, then RMD of every leaf and day folder, `p`, `tmp`, `st-probe` and `db` (RMD removes an
 * empty folder only: it is the proof), the mark deleted last (SIZE 550, then RMD of `st-id`), and the member removed.
 * A folder holding anything else stays, and so does the member (`not_empty`). Once the mark's deletion began
 * (`finishing`), a later run checks `p/` is still empty and only finishes: the mark gone, `st-id` removed.
 */
async function finishEmptyFtp(run: RunState, driver: FtpMemberDriver): Promise<RunOutcome> {
  const { pool, view, member, carry } = run;
  const ownMark = ownMarkOf(view, member)!;
  const signal = run.signal;
  const step = await driver.withSession(
    { signal },
    async (session): Promise<'done' | 'again' | 'mark_missing' | 'not_proven' | 'not_empty' | 'superseded'> => {
      if (!carry.finishing) {
        if (!(await ftpMarkAnswers(session, ownMark, signal))) return 'mark_missing';
        if ((await ftpPhotoPage(session, null, 1, signal)).items.length > 0) return 'again';
        const batch = new FtpBatch(session, signal);
        const temps = await ftpProveTemps(batch, (leaf) => STORAGE_GRAMMAR.ftpTemp.test(`tmp/${leaf}`) || STORAGE_GRAMMAR.ftpTempProbe.test(`tmp/${leaf}`));
        if (temps.gone.size < temps.chosen.length) return 'not_proven';
        const probes = await batch.list('st-probe');
        if (!probes.missing) {
          for (const entry of probes.entries) {
            const name = `st-probe/${entry.name}`;
            if (entry.dir && STORAGE_GRAMMAR.ftpProbeFolder.test(name) && (await session.rmd(name, signal)) !== 250) return 'not_empty';
          }
          const files = probes.entries.filter((e) => !e.dir && STORAGE_GRAMMAR.probe.test(`st-probe/${e.name}`)).map((e) => `st-probe/${e.name}`);
          if (files.length > 0 && (await ftpProveFolder(batch, 'st-probe', files)).size < files.length) return 'not_proven';
        }
        for (const folder of [...(await ftpTreeFolders(session, signal)), 'tmp', 'st-probe', 'db']) {
          if ((await session.rmd(folder, signal)) === 250) continue;
          if (!(await ftpFolderAbsent(batch, folder))) return 'not_empty';
        }
        if (!(await ftpMarkAnswers(session, ownMark, signal))) return 'mark_missing';
        if (!(await beginFinishing(run))) return 'superseded';
      } else if ((await ftpPhotoPage(session, null, 1, signal)).items.length > 0) {
        // Photos of ours appeared after the marks' deletion began: nothing more is removed here.
        return 'not_empty';
      }
      if ((await session.size(ownMark, signal)).reply !== 550) {
        await session.dele(ownMark, signal);
        if ((await session.size(ownMark, signal)).reply !== 550) return 'not_proven';
      }
      // `st-id` held only the mark: its RMD proves the mark gone (already removed by an earlier run: absent). A removed
      // member's mark left there (released) keeps the folder: a listing of nothing but released marks proves ours gone.
      if ((await session.rmd('st-id', signal)) !== 250) {
        const batch = new FtpBatch(session, signal);
        if (!(await ftpFolderAbsent(batch, 'st-id')) && !(await onlyReleasedMarks(batch, pool, view, ownMark))) return 'not_proven';
      }
      return 'done';
    },
    'delete',
  );
  if (step === 'superseded') return { done: true };
  if (step === 'again') {
    carry.cursor = null;
    carry.pass = 0;
    return { done: false };
  }
  if (step !== 'done') {
    carry.error = step;
    return { done: false, delayMs: WALK_BACKOFF_MS };
  }
  const removed = await storageEmptied(pool.pg, member.id, run.data.walkId, recordOf(carry, true, Date.now()));
  if (removed.rev !== null) await pool.announce().catch(() => undefined);
  if (removed.removed) await forgetStorageMember(pool.redis, pool.keys, member.id, 'removed').catch(() => undefined);
  return { done: true, removed: true };
}

/**
 * Before the last step, the member's database backup copies go: on S3 every multipart upload in progress under
 * `db/<deployment>/` and under each of its pending names (`st:bkp:<id>`, each as its exact prefix) is aborted first;
 * an abort that fails, a pending name still listed or pending names that cannot be read keep the walk back (tried
 * again), and a name whose listing shows none goes from the set (the set itself goes with the member's removal).
 * Then every copy recorded for it and every backup name of ours its listing shows (S3 `db/<deployment>/` in the
 * private bucket; FTP `db/`, temporary names included, whatever their age) is deleted with its proof, and a recorded
 * copy loses its row only once proven gone. An outcome while any is left.
 */
async function emptyBackupCopies(run: RunState): Promise<RunOutcome | null> {
  const { pool, view, member, carry } = run;
  const driver = member.driver;
  if (!driver) return null;
  const kind = member.kind;
  const target = { kind, primary: false, ownMark: ownMarkOf(view, member) };
  const bucket: StorageBucket = kind === 'ftp' ? 'folder' : 'private';
  if (driver.abortBackupUploads) {
    const pending = await readPendingNames(pool, member.id);
    if (pending === null) {
      carry.error = 'not_proven';
      return { done: false, delayMs: WALK_BACKOFF_MS };
    }
    const swept = await driver.abortBackupUploads(pending, { signal: run.signal });
    await forgetPendingNames(pool, member.id, swept.cleared);
    if (swept.failed > 0 || swept.cleared.length < new Set(pending).size) {
      carry.error = 'not_proven';
      return { done: false, delayMs: WALK_BACKOFF_MS };
    }
  }
  const fileOf = new Map<string, string>();
  for (const copy of await storageBackupCopies(pool.pg, [member.id])) fileOf.set(storageBackupName(kind, view.deploymentId, copy.file), copy.file);
  const names = new Set(fileOf.keys());
  const prefix = storageBackupPrefix(kind, view.deploymentId);
  let cursor: string | null = null;
  for (;;) {
    const page = await driver.list(bucket, prefix, cursor, { signal: run.signal });
    for (const item of page.items) if (isBackupCopy(target, item.name)) names.add(item.name);
    if (page.next === null) break;
    cursor = page.next;
  }
  if (names.size === 0) return null;
  const proof = await deleteWithProof(pool, view, member, bucket, [...names], run.signal, () => run.deadline.remaining());
  await storageBackupForget(
    pool.pg,
    member.id,
    [...proof.proven].map((name) => fileOf.get(name)).filter((file): file is string => file !== undefined),
  );
  if (proof.proven.size < names.size) {
    carry.error = proof.markLost ? 'mark_missing' : 'not_proven';
    return { done: false, delayMs: WALK_BACKOFF_MS };
  }
  return null;
}

/**
 * The last step of an empty walk: only the mark is left in every bucket; it goes last, then the member is removed.
 * The first mark's deletion is preceded by {@link beginFinishing}: a run that died, ran out of time or failed to
 * record the removal after that point is followed by one that lists the buckets again (nothing of ours but the
 * member's own mark may be there), deletes whatever is left of the mark, and records the removal.
 */
async function finishEmpty(run: RunState): Promise<RunOutcome> {
  const { pool, view, member, carry } = run;
  if (!carry.finishing) {
    const held = await primaryHold(run);
    if (held) return held;
    const left = await emptyBackupCopies(run);
    if (left) return left;
  }
  if (member.driver instanceof FtpMemberDriver) return finishEmptyFtp(run, member.driver);
  const ownMark = ownMarkOf(view, member)!;
  for (const bucket of member.driver!.buckets) {
    let cursor: string | null = null;
    const probes: string[] = [];
    for (;;) {
      const page = await member.driver!.list(bucket, '', cursor, { signal: run.signal });
      for (const item of page.items) {
        // A Test's probe left behind (a Test cut short) goes with the rest, by its proof.
        if (STORAGE_GRAMMAR.probe.test(item.name)) {
          probes.push(item.name);
          continue;
        }
        // A removed member's mark left here (released) is ours but no member's: it stays, as after its removal.
        const mark = parseMarkKey(item.name);
        const ours =
          STORAGE_GRAMMAR.s3Variant.test(item.name) || isBackupCopy({ kind: 's3', primary: false, ownMark }, item.name) || (mark !== null && !pool.releasedMark(view, mark));
        if (ours && item.name !== ownMark) {
          if (carry.finishing) {
            // Something of ours after the marks' deletion began: nothing more is removed here.
            carry.error = 'not_empty';
            return { done: false, delayMs: WALK_BACKOFF_MS };
          }
          // Something of ours appeared meanwhile: another pass.
          carry.cursor = null;
          carry.pass = 0;
          return { done: false };
        }
      }
      if (page.next === null) break;
      cursor = page.next;
    }
    if (probes.length > 0) {
      if (carry.finishing) {
        // A probe cannot be proven gone without the mark: it waits for the owner (a Test writes a new mark).
        carry.error = 'not_proven';
        return { done: false, delayMs: WALK_BACKOFF_MS };
      }
      const proof = await deleteWithProof(pool, view, member, bucket, probes, run.signal);
      if (proof.proven.size < probes.length) {
        carry.error = proof.markLost ? 'mark_missing' : 'not_proven';
        return { done: false, delayMs: WALK_BACKOFF_MS };
      }
    }
  }
  if (!carry.finishing) {
    for (const bucket of member.driver!.buckets) {
      if (!(await markAnswers(view, member, bucket, run.signal))) {
        carry.error = 'mark_missing';
        return { done: false, delayMs: WALK_BACKOFF_MS };
      }
    }
    if (!(await beginFinishing(run))) return { done: true };
  }
  for (const bucket of member.driver!.buckets) {
    if ((await member.driver!.head(bucket, ownMark, { signal: run.signal })) === null) continue;
    await member.driver!.delete(bucket, ownMark, { signal: run.signal });
    if ((await member.driver!.head(bucket, ownMark, { signal: run.signal })) !== null) {
      carry.error = 'not_proven';
      return { done: false, delayMs: WALK_BACKOFF_MS };
    }
  }
  const removed = await storageEmptied(pool.pg, member.id, run.data.walkId, recordOf(carry, true, Date.now()));
  if (!removed.removed) throw new Error('the member was not recorded removed');
  if (removed.rev !== null) await pool.announce().catch(() => undefined);
  await forgetStorageMember(pool.redis, pool.keys, member.id, 'removed').catch(() => undefined);
  return { done: true, removed: true };
}

// ─── the job ──────────────────────────────────────────────────────────────

/**
 * The member's walk lease. Run 0 of a walk the owner started (turn on, resync, remove, a new mark) takes it over;
 * run 0 of a scheduled walk (the tick's, the weekly orphan walk, the monthly sync) takes it only when it is free and
 * otherwise waits (`wait`) for the running walk to end. Later runs keep it while it names their walk.
 */
async function takeWalkLease(pool: StoragePool, memberId: number, walkId: string, first: boolean, supersedes: boolean): Promise<boolean | 'wait'> {
  const key = pool.keys.storageWalkLease(memberId);
  if (first && supersedes) {
    await pool.redis.set(key, walkId, 'PX', WALK_LEASE_MS);
    return true;
  }
  const holder = await pool.redis.get(key);
  if (holder === walkId) {
    await pool.redis.pexpire(key, WALK_LEASE_MS);
    return true;
  }
  if (holder === null) {
    if ((await pool.redis.set(key, walkId, 'PX', WALK_LEASE_MS, 'NX')) === 'OK') return true;
    return first ? 'wait' : false;
  }
  return first ? 'wait' : false;
}

/** Walks the owner asked for take over a running walk; scheduled ones wait for it. */
const SUPERSEDING_REASONS: ReadonlySet<StorageWalkData['reason']> = new Set(['turn_on', 'resync', 'remove', 'mark']);
/** A scheduled walk's first run looks again this often while another walk holds the member, for at most a week. */
const WALK_WAIT_MS = 30 * 60_000;
const WALK_WAIT_MAX_MS = 7 * DAY_MS;

async function renewWalkLease(pool: StoragePool, memberId: number, walkId: string): Promise<void> {
  const key = pool.keys.storageWalkLease(memberId);
  if ((await pool.redis.get(key)) === walkId) await pool.redis.pexpire(key, WALK_LEASE_MS);
}

async function dropWalkLease(pool: StoragePool, memberId: number, walkId: string): Promise<void> {
  const key = pool.keys.storageWalkLease(memberId);
  if ((await pool.redis.get(key)) === walkId) await pool.redis.del(key);
}

/** Starts a walk (run 0); the tick, the weekly scheduler and the API add them. `rev`: the pool rev it was asked for under. */
export async function startWalk(context: JobContext, memberId: number, walkId: string, mode: StorageWalkData['mode'], reason: StorageWalkData['reason'], rev?: number): Promise<void> {
  await addStorageJob(context, {
    queue: STORAGE_QUEUE,
    name: 'walk',
    id: storageJobIds.walk(memberId, walkId),
    data: { memberId, walkId, mode, reason, run: 0, ...(rev !== undefined ? { rev } : {}) },
    attempts: storageJobAttempts.walk.attempts,
    backoffMs: storageJobAttempts.walk.backoffMs,
  });
}

/** Whether a view holds the member as the walk needs it: on (and not the primary) for sync and repair, emptying for an empty walk. */
function memberAsNeeded(view: StorageView, data: StorageWalkData): boolean {
  const member = view.members.get(data.memberId);
  if (!member) return false;
  if (data.mode === 'sync' || data.mode === 'repair') return member.id !== view.primaryId && member.status === 'on';
  if (data.mode === 'empty') return member.status === 'emptying';
  return true;
}

/**
 * The view a run works with. A run asked for under a rev newer than the view this process holds (the API turned the
 * member on a moment ago and this process has not loaded it yet) whose view does not hold the member as the walk
 * needs it reads the pool again; while the read still gives an older rev it comes back in a few seconds, for at most
 * two minutes after it was added. A view at that rev or newer decides: a member off there stops the walk at once.
 */
async function viewFor(job: Job, context: JobContext, pool: StoragePool, view: StorageView, data: StorageWalkData): Promise<StorageView> {
  if (data.rev === undefined || view.rev >= data.rev || memberAsNeeded(view, data)) return view;
  const fresh = (await pool.refresh()) ?? view;
  if (fresh.rev >= data.rev) return fresh;
  if (Date.now() - job.timestamp < VIEW_WAIT_MS) return later(job, context, VIEW_RETRY_MS);
  return fresh;
}

/** A run that waits before it starts (a member to Test, a breaker open) records when it comes back, while the record is its walk's. */
async function waitBeforeRun(job: Job, context: JobContext, pool: StoragePool, data: StorageWalkData, delayMs: number): Promise<never> {
  if (data.run > 0) await storageWalkWrite(pool.pg, data.memberId, data.walkId, { waitUntil: Date.now() + delayMs }).catch(() => null);
  return later(job, context, delayMs);
}

export async function walkJob(job: Job, context: JobContext): Promise<WalkResult> {
  const data = storageWalkDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const { pool } = found;
  const view = await viewFor(job, context, pool, found.view, data);
  const member = view.members.get(data.memberId);
  if (!member) return { outcome: 'stopped', reason: 'no_member' };
  if (member.source === 'retired') return { outcome: 'stopped', reason: 'retired' };
  const isPrimary = member.id === view.primaryId;
  if ((data.mode === 'sync' || data.mode === 'repair') && (isPrimary || member.status !== 'on')) return { outcome: 'stopped', reason: 'off' };
  if (data.mode === 'empty' && member.status !== 'emptying') return { outcome: 'stopped', reason: 'not_emptying' };
  const gate = memberGate(member);
  // Walks wait for a member that cannot be called (keys to save again, a Test to pass).
  if (gate !== null) return waitBeforeRun(job, context, pool, data, WALK_BACKOFF_MS);
  let carry = carryOf(data.carry);
  // An empty walk finishing its removal does not wait for the breaker: its marks may be gone, so no probe passes.
  const finishing = data.mode === 'empty' && carry?.finishing === true;
  if (!finishing && !(await breakerLets(pool, view, member))) return waitBeforeRun(job, context, pool, data, WALK_BACKOFF_MS);
  const lease = await takeWalkLease(pool, member.id, data.walkId, data.run === 0, SUPERSEDING_REASONS.has(data.reason));
  if (lease === 'wait') {
    if (Date.now() - job.timestamp > WALK_WAIT_MAX_MS) return { outcome: 'stopped', reason: 'superseded' };
    return later(job, context, WALK_WAIT_MS);
  }
  if (!lease) return { outcome: 'stopped', reason: 'superseded' };

  let runStartMs = Date.now() - 1_000;
  if (data.run === 0 || carry === null) {
    if (data.mode === 'sync') {
      const begun = await storageWalkBegin(pool.pg, member.id, { id: data.walkId, mode: data.mode, grants: false, reason: data.reason });
      if (!begun) return { outcome: 'stopped', reason: 'no_member' };
      const grants = walkGrantsReadiness(begun.onRev, await appliedRevs(context));
      if (!grants && Date.now() - job.timestamp < READINESS_WAIT_MS) {
        // Every process should hold the turn-on first: the walk starts again in a moment.
        return later(job, context, 15_000);
      }
      // A sync walk finds every missing copy by its listing merge: the repair set's overflow is answered.
      await pool.lanes.repair.clearOverflow(member.id);
      carry = { ...ZERO, grants, startedAtMs: Number((begun.walk as { startedAt?: unknown }).startedAt ?? begun.nowMs), newest: begun.newestPhotoId };
      runStartMs = begun.nowMs;
    } else {
      const begun = await storageWalkBegin(pool.pg, member.id, { id: data.walkId, mode: data.mode, grants: false, reason: data.reason });
      if (!begun) return { outcome: 'stopped', reason: 'no_member' };
      carry = { ...ZERO, grants: false, startedAtMs: begun.nowMs, newest: begun.newestPhotoId };
      runStartMs = begun.nowMs;
    }
  }

  const deadline = runDeadline(STORAGE_DEADLINES.walkRunMs, pool.shutdownSignal);
  const ticketOrRefusal = await enterLane(pool.lanes, member.id, member.concurrency);
  if (ticketOrRefusal === 'slow' || ticketOrRefusal === 'busy') {
    deadline.dispose();
    // This run comes back in a moment (a slow member holds at most half of the slots; permits are the member's).
    return later(job, context, 30_000);
  }
  const run: RunState = { job, pool, view, member, carry, signal: deadline.signal, deadline, ticket: ticketOrRefusal, data, context, leafListings: new Map(), yieldCheckedAt: 0, yielding: false, copies: walkCopyTally() };
  let outcome: RunOutcome;
  try {
    switch (data.mode) {
      case 'sync':
        outcome = await syncRun(run);
        break;
      case 'repair':
        outcome = await repairRun(run, runStartMs);
        break;
      case 'orphans':
        outcome = await orphansRun(run);
        break;
      case 'empty':
        outcome = await emptyRun(run);
        break;
    }
  } catch (error) {
    if (pool.shutdownSignal.aborted) {
      // The process is stopping: the next run (in another process) picks up where this one was.
      outcome = { done: false };
    } else {
      carry.error = failureCode(member.type, error);
      carry.failed += 1;
      outcome = { done: false, delayMs: WALK_BACKOFF_MS };
    }
  } finally {
    deadline.dispose();
    await run.ticket.release();
  }
  warnWalkCopies(context.log, member.id, data.mode, run.copies);
  if (outcome.removed) {
    await dropWalkLease(pool, member.id, data.walkId);
    return { outcome: 'ran', done: true, scanned: carry.scanned, copied: carry.copied, deleted: carry.deleted, failed: carry.failed };
  }
  const endMs = Date.now();
  const delayMs = outcome.delayMs ?? 0;
  // The next run is delayed (a back-off, a wait for held keys): the record says until when, and the page shows it waiting.
  const waitUntil = !outcome.done && delayMs >= WAIT_SHOWN_MS ? endMs + delayMs : null;
  const written = await storageWalkWrite(pool.pg, member.id, data.walkId, recordOf(carry, outcome.done, outcome.done ? endMs : null, waitUntil), outcome.end ?? {});
  if (!written) {
    await dropWalkLease(pool, member.id, data.walkId);
    return { outcome: 'stopped', reason: 'superseded' };
  }
  if (outcome.done) {
    await dropWalkLease(pool, member.id, data.walkId);
    if (carry.error && carry.error !== 'no_progress' && outcome.backoff !== false) await pool.lanes.walkBackoff(member.id, Date.now() + WALK_BACKOFF_MS);
  } else {
    if (delayMs >= WALK_BACKOFF_MS) await pool.lanes.walkBackoff(member.id, endMs + delayMs);
    // The rev this run found the member as the walk needs it under: a later run in a process that has not loaded it reads the pool again.
    await nextRun(context, { ...data, rev: Math.max(data.rev ?? 0, view.rev) }, { ...carry, error: carry.error }, data.run + 1, delayMs);
  }
  return { outcome: 'ran', done: outcome.done, scanned: carry.scanned, copied: carry.copied, deleted: carry.deleted, failed: carry.failed };
}

async function nextRun(context: JobContext, data: StorageWalkData, carry: Carry, run: number, delayMs: number): Promise<void> {
  await addStorageJob(context, {
    queue: STORAGE_QUEUE,
    name: 'walk',
    id: storageJobIds.walk(data.memberId, data.walkId, run),
    data: { memberId: data.memberId, walkId: data.walkId, mode: data.mode, reason: data.reason, run, carry: carry, ...(data.rev !== undefined ? { rev: data.rev } : {}) },
    delayMs,
    attempts: storageJobAttempts.walk.attempts,
    backoffMs: storageJobAttempts.walk.backoffMs,
  });
}
