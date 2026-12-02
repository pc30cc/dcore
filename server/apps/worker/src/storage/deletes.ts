import { storageDeleteClaim, storageDeleteHeads, storageDeleteSettle, storagePrimaryConflict, type StorageClaimedTarget } from '@app/db';
import {
  PHOTO_VARIANT_SIZES,
  STORAGE_DEADLINES,
  STORAGE_QUEUE,
  photoVariantKey,
  runDeadline,
  s3BatchProven,
  storageDeleteWakeDataSchema,
  storageJobAttempts,
  storageJobIds,
  storedKeys,
  storedSizes,
  targetProven,
  variantLocation,
  type HeadResult,
  type StorageBucket,
  type StorageView,
  type StorageViewMember,
  type StoredPhotoKey,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import { releaseLease, renewLease, takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';
import { BUSY_RETRY_MS, VARIANT_MAX_BYTES, addStorageJob, deleteErrorOf, failureCode, later, sha256Hex, storageOf } from './common.js';
import { FTP_LIMITS, FtpMemberDriver, ftpProveTargets } from './ftp.js';
import { enterLane } from './lanes.js';
import { breakerLets, markAnswers, memberGate, ownMarkOf } from './members.js';
import type { StoragePool } from './pool.js';

/**
 * The deletion ledger's worker (D13, D14, D15): `storage/delete`
 * (`delete.<member>.<minute>`) runs one member's chain under its delete
 * lease (`st:del:<id>`, 3 minutes, renewed per batch). Per batch three
 * statements: the claim (at most 200 due targets, leased 5 minutes; held
 * kind-1 targets a day ahead; kind-2 targets of a photo served again
 * dropped), the settle, and the heads (alone, after the settle). A target
 * closes only by a proof: every key it owes is deleted and then HEADs 404
 * while the member's own mark in the same bucket answers at the start and
 * at the end of the batch, and the member's versioning and object-lock
 * verdict is "off" (read again when more than a day old). A held kind-2
 * target goes only once the primary is proven to hold each size this member
 * stores (else a day later, and `held_missing` is raised). Members without a
 * usable driver (retired, unreadable, needing a Test) are not attempted:
 * their targets wait. An abandoned member is attempted on its weekly retry
 * only. A member the deployment store's `location_conflict` notice names (its
 * place under another spelling), or that holds one of its places, deletes
 * nothing: its targets stay open and the chain comes back in an hour (one
 * statement per run; a kind-2 target there would delete what the deployment
 * store keeps). While that notice names no member (a mark of the deployment
 * store's place that no member carries: any mirror may be an unattributed
 * alias), a mirror's chain claims kind-1 targets only (gone everywhere, the
 * deployment store's copy included); its kind-2 targets (rejected or hidden,
 * kept by the deployment store) stay open until the notice clears.
 */

export const DELETE_BATCH = 200;
const DELETE_LEASE_MS = 3 * 60_000;
/** Parallel targets inside one batch (each target's keys go in order). */
const TARGETS_IN_FLIGHT = 4;
/** A batch stops starting new work this long before the run's deadline. */
const DEADLINE_MARGIN_MS = 20_000;
/** How long a chain waits for one of the member's permits before it re-arms. */
const DELETE_PERMIT_WAIT_MS = 20_000;
/** The "a chain is waiting" flag outlives the wait a little (a chain that died leaves it for this long at most). */
const DELETE_WAIT_FLAG_MS = 60_000;
/** A chain held back by the deployment store's place comes back after this long. */
const PRIMARY_HOLD_MS = 60 * 60_000;
/** Target kinds a chain claims: every kind, or only "gone" (kind 1) while a mirror may be an unattributed alias. */
const ALL_KINDS: readonly (1 | 2)[] = [1, 2];
const GONE_ONLY: readonly (1 | 2)[] = [1];

export type DeleteResult =
  | {
      outcome: 'skipped';
      reason: 'no_member' | 'running' | 'abandoned' | 'retired' | 'unreadable' | 'no_driver' | 'needs_test' | 'breaker' | 'no_prover' | 'location_conflict';
    }
  | { outcome: 'busy' }
  | { outcome: 'done'; batches: number; proven: number; failed: number; held: number; dropped: number; deferred: number };

export interface BatchOutcome {
  proven: string[];
  failed: { photoId: string; error: number }[];
  heldMissing: string[];
  hashes: { photoId: string; sha256: Record<string, string> }[];
}

/** How a member's deletes are proven (S3 or FTP). Targets left out of the outcome come back after their lease. */
export interface DeleteProver {
  run(input: {
    pool: StoragePool;
    view: StorageView;
    member: StorageViewMember;
    targets: readonly StorageClaimedTarget[];
    signal: AbortSignal;
    /** What is left of the run's deadline (a prover stops starting work near it). */
    remaining?: (() => number) | undefined;
  }): Promise<BatchOutcome>;
}

async function inParallel<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next]!;
      next += 1;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Held kind-2 targets (D15): may go only while the primary holds each size this member stores (every version); a
 * head without a SHA-256 record gets the primary's variants hashed. Returns the targets that may go, the ones to defer.
 */
export async function heldGate(
  view: StorageView,
  member: StorageViewMember,
  targets: readonly StorageClaimedTarget[],
  signal: AbortSignal,
): Promise<{ go: StorageClaimedTarget[]; missing: string[]; hashes: { photoId: string; sha256: Record<string, string> }[] }> {
  const primary = view.members.get(view.primaryId);
  const go: StorageClaimedTarget[] = [];
  const missing: string[] = [];
  const hashes: { photoId: string; sha256: Record<string, string> }[] = [];
  for (const target of targets) {
    if (!(target.held && target.kind === 2)) {
      go.push(target);
      continue;
    }
    if (!primary?.driver) {
      missing.push(target.photoId);
      continue;
    }
    let holds = true;
    for (let version = 1; version <= target.blobVer && holds; version += 1) {
      for (const size of storedSizes(member.copies)) {
        const at = variantLocation('s3', target.photoId, version, size);
        if ((await primary.driver.head(at.bucket, at.name, { signal })) === null) {
          holds = false;
          break;
        }
      }
    }
    if (!holds) {
      missing.push(target.photoId);
      continue;
    }
    if (target.unhashed) {
      const record: Record<string, string> = {};
      for (const size of PHOTO_VARIANT_SIZES) {
        const bytes = await primary.driver.get('media', photoVariantKey(target.photoId, target.blobVer, size), { signal, maxBytes: VARIANT_MAX_BYTES });
        if (bytes) record[String(size)] = sha256Hex(bytes);
      }
      hashes.push({ photoId: target.photoId, sha256: record });
    }
    go.push(target);
  }
  return { go, missing, hashes };
}

/**
 * The S3 proof: the member's own mark answers in every bucket the batch touches before anything is sent (a bucket
 * whose mark does not answer gets no DELETE: its targets fail `mark_missing` and the breaker hears it); then every
 * key is deleted and HEADed, and the marks answer again. Targets go in parallel only on permits the chain holds:
 * up to {@link TARGETS_IN_FLIGHT}, never the member's last free permit (a Test or a copy keeps one).
 */
export const s3Prover: DeleteProver = {
  async run({ pool, view, member, targets, signal }) {
    const out: BatchOutcome = { proven: [], failed: [], heldMissing: [], hashes: [] };
    const driver = member.driver!;
    const isPrimary = member.id === view.primaryId;
    if (!ownMarkOf(view, member)) {
      for (const t of targets) out.failed.push({ photoId: t.photoId, error: deleteErrorOf('mark_missing') });
      return out;
    }
    const held = await heldGate(view, member, targets, signal);
    out.heldMissing.push(...held.missing);
    out.hashes.push(...held.hashes);
    const keysOf = new Map<string, StoredPhotoKey[]>();
    for (const t of held.go) keysOf.set(t.photoId, storedKeys(member, t.photoId, t.blobVer, { upload: isPrimary && t.kind === 1 }));
    const buckets = new Set<StorageBucket>();
    for (const keys of keysOf.values()) for (const k of keys) buckets.add(k.bucket);
    // D4.4: the positive control of every bucket first; nothing is deleted where it does not answer.
    const controls: Partial<Record<StorageBucket, { start: boolean; end: boolean }>> = {};
    for (const bucket of buckets) controls[bucket] = { start: await markAnswers(view, member, bucket, signal), end: false };
    const startLost = [...buckets].some((b) => !controls[b]!.start);
    if (startLost && !signal.aborted) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
    const work = [...keysOf.entries()].filter(([, keys]) => keys.every((k) => controls[k.bucket]!.start));
    for (const [photoId, keys] of keysOf) {
      if (!keys.every((k) => controls[k.bucket]!.start)) out.failed.push({ photoId, error: deleteErrorOf('mark_missing') });
    }
    if (work.length === 0) return out;
    const failures = new Map<string, string>();
    const heads: { bucket: StorageBucket; name: string; result: HeadResult }[] = [];
    const extra = await extraPermits(pool, member, Math.min(TARGETS_IN_FLIGHT, work.length) - 1);
    try {
      await inParallel(work, 1 + extra.length, async ([photoId, keys]) => {
        for (const key of keys) {
          try {
            await driver.delete(key.bucket, key.name, { signal });
          } catch (error) {
            if (!failures.has(photoId)) failures.set(photoId, failureCode(member.type, error));
          }
        }
        for (const key of keys) {
          try {
            heads.push({ bucket: key.bucket, name: key.name, result: (await driver.head(key.bucket, key.name, { signal })) === null ? 'absent' : 'present' });
          } catch (error) {
            heads.push({ bucket: key.bucket, name: key.name, result: 'error' });
            if (!failures.has(photoId)) failures.set(photoId, failureCode(member.type, error));
          }
        }
      });
    } finally {
      for (const holder of extra) await pool.lanes.releasePermit(member.id, holder);
    }
    const touched = new Set<StorageBucket>();
    for (const [, keys] of work) for (const k of keys) touched.add(k.bucket);
    for (const bucket of touched) controls[bucket]!.end = await markAnswers(view, member, bucket, signal);
    const endLost = [...touched].some((b) => !controls[b]!.end);
    // A mark (or bucket) gone during the batch opens the breaker: nothing in that bucket is proven.
    if (endLost && !signal.aborted) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
    const proven = s3BatchProven(controls, heads);
    for (const [photoId, keys] of work) {
      if (targetProven(keys, proven)) out.proven.push(photoId);
      else {
        const controlFailed = keys.some((k) => !controls[k.bucket]?.start || !controls[k.bucket]?.end);
        out.failed.push({ photoId, error: deleteErrorOf(controlFailed ? 'mark_missing' : (failures.get(photoId) ?? 'not_proven')) });
      }
    }
    return out;
  },
};

/**
 * Up to `want` more of a member's permits for one batch, taken without waiting and never the last free one (the
 * Test, or another chain, always finds it). Returns the holders to give back.
 */
export async function extraPermits(pool: StoragePool, member: StorageViewMember, want: number): Promise<string[]> {
  const extra: string[] = [];
  for (let i = 0; i < want && member.concurrency > 1; i += 1) {
    const holder = pool.lanes.holder();
    if (!(await pool.lanes.acquirePermit(member.id, holder, member.concurrency - 1).catch(() => false))) break;
    extra.push(holder);
  }
  return extra;
}

/**
 * The FTP proof (D11, D14): in one connection, the member's mark answers SIZE 213; the temporary files of the
 * batch's ids are deleted with the `tmp/` probe; then per folder: listed, every key deleted, listed again, and each
 * key is gone only when SIZE answers 550 and a listing that read its folder (a known entry, or empty and removed by
 * RMD; else the folder missing from its parent's) does not show it; the mark answers again at the end. A target
 * with a temporary file left stays open. Folders not reached before the deadline's margin are left for the next
 * batch (their targets come back after the lease).
 */
export const ftpProver: DeleteProver = {
  async run({ pool, view, member, targets, signal, remaining }) {
    const out: BatchOutcome = { proven: [], failed: [], heldMissing: [], hashes: [] };
    const driver = member.driver;
    const ownMark = ownMarkOf(view, member);
    if (!(driver instanceof FtpMemberDriver) || !ownMark) {
      for (const t of targets) out.failed.push({ photoId: t.photoId, error: deleteErrorOf(ownMark ? 'other' : 'mark_missing') });
      return out;
    }
    const held = await heldGate(view, member, targets, signal);
    out.heldMissing.push(...held.missing);
    out.hashes.push(...held.hashes);
    const keysOf = new Map<string, string[]>();
    for (const t of held.go) keysOf.set(t.photoId, storedKeys(member, t.photoId, t.blobVer).map((k) => k.name));
    if (keysOf.size === 0) return out;
    try {
      const result = await driver.withSession(
        { signal },
        (session) => ftpProveTargets(session, { ownMark, keysOf, signal, stop: remaining ? () => remaining() < FTP_LIMITS.batchMarginMs : undefined }),
        'delete',
      );
      if (result.markLost) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
      out.proven.push(...result.proven);
      for (const failed of result.failed) out.failed.push({ photoId: failed.photoId, error: deleteErrorOf(failed.code) });
    } catch (error) {
      if (signal.aborted) throw error;
      const code = failureCode(member.type, error);
      for (const id of keysOf.keys()) out.failed.push({ photoId: id, error: deleteErrorOf(code) });
    }
    return out;
  },
};

/** The prover of a member's kind (a test may replace the FTP one). */
export function proverFor(pool: StoragePool, member: StorageViewMember): DeleteProver | null {
  if (member.kind === 's3') return s3Prover;
  return pool.ftpProver ?? ftpProver;
}

/** A wake of a member's chain at `atMs` (a continuation of a run that ran out of time takes its own id). */
export async function wakeDeletes(context: JobContext, memberId: number, atMs: number, options: { continuation?: boolean | undefined; weekly?: boolean | undefined } = {}): Promise<void> {
  const now = Date.now();
  const due = Math.max(atMs, now);
  await addStorageJob(context, {
    queue: STORAGE_QUEUE,
    name: 'delete',
    id: options.continuation ? storageJobIds.deleteWake(memberId, due, now) : storageJobIds.deleteWake(memberId, due),
    data: { memberId, ...(options.weekly ? { weekly: true } : {}) },
    delayMs: due - now,
    attempts: storageJobAttempts.deleteWake.attempts,
    backoffMs: storageJobAttempts.deleteWake.backoffMs,
  });
}

export async function deleteJob(job: Job, context: JobContext): Promise<DeleteResult> {
  const data = storageDeleteWakeDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, BUSY_RETRY_MS);
  const { pool, view } = found;
  const member = view.members.get(data.memberId);
  if (!member) return { outcome: 'skipped', reason: 'no_member' };
  if (member.status === 'abandoned' && !data.weekly) return { outcome: 'skipped', reason: 'abandoned' };
  const gate = memberGate(member);
  if (gate !== null) return { outcome: 'skipped', reason: gate };
  const prover = proverFor(pool, member);
  if (!prover) return { outcome: 'skipped', reason: 'no_prover' };
  let kinds: readonly (1 | 2)[] = ALL_KINDS;
  if (member.id !== view.primaryId) {
    const hold = pool.holdsPrimaryPlace(member.id) ? 'named' : await storagePrimaryConflict(pool.pg, member.id);
    if (hold === 'named') {
      await wakeDeletes(context, member.id, Date.now() + PRIMARY_HOLD_MS, { weekly: data.weekly });
      return { outcome: 'skipped', reason: 'location_conflict' };
    }
    // Possibly an unattributed alias of the deployment store: what it keeps as evidence (kind 2) waits.
    if (hold === 'unnamed') kinds = GONE_ONLY;
  }
  const { redis, keys } = pool;
  const leaseKey = keys.storageDeleteLease(member.id);
  const holder = pool.lanes.holder();
  if (!(await takeLease(redis, leaseKey, DELETE_LEASE_MS, holder))) return { outcome: 'skipped', reason: 'running' };
  const totals = { batches: 0, proven: 0, failed: 0, held: 0, dropped: 0, deferred: 0 };
  let nextAtMs: number | null = null;
  let ranOut = false;
  try {
    if (!(await breakerLets(pool, view, member))) return { outcome: 'skipped', reason: 'breaker' };
    // A walk of this member yields its permit between pages while a chain waits (the flag), so deletes go first.
    const waitKey = keys.storageDeleteWaiting(member.id);
    await redis.set(waitKey, '1', 'PX', DELETE_WAIT_FLAG_MS).catch(() => undefined);
    let ticket: Awaited<ReturnType<typeof enterLane>>;
    try {
      ticket = await enterLane(pool.lanes, member.id, member.concurrency, { timeoutMs: DELETE_PERMIT_WAIT_MS });
    } finally {
      await redis.del(waitKey).catch(() => undefined);
    }
    if (ticket === 'slow' || ticket === 'busy') {
      await wakeDeletes(context, member.id, Date.now() + BUSY_RETRY_MS, { continuation: true, weekly: data.weekly });
      return { outcome: 'busy' };
    }
    const deadline = runDeadline(STORAGE_DEADLINES.deleteBatchMs, pool.shutdownSignal);
    try {
      const verdict = await pool.verdictAllows(member, deadline.signal);
      for (;;) {
        if (deadline.remaining() < DEADLINE_MARGIN_MS) {
          ranOut = true;
          break;
        }
        const claim = await storageDeleteClaim(pool.pg, member.id, DELETE_BATCH, { kinds });
        totals.dropped += claim.dropped.length;
        totals.deferred += claim.deferred;
        if (claim.act.length === 0 && claim.dropped.length === 0) {
          // A claim of held kind-1 targets only (deferred a day) is not the end: the targets behind them are due too.
          if (claim.deferred > 0) continue;
          break;
        }
        totals.batches += 1;
        let outcome: BatchOutcome;
        if (!verdict.allows) {
          outcome = { proven: [], failed: claim.act.map((t) => ({ photoId: t.photoId, error: deleteErrorOf('versioning') })), heldMissing: [], hashes: [] };
        } else {
          try {
            outcome = await prover.run({ pool, view, member, targets: claim.act, signal: deadline.signal, remaining: () => deadline.remaining() });
          } catch (error) {
            // The run's own deadline or a broken lane: what was not settled comes back after its 5-minute lease.
            if (deadline.signal.aborted) {
              ranOut = true;
              break;
            }
            throw error;
          }
        }
        const settled = await storageDeleteSettle(pool.pg, member.id, outcome);
        await storageDeleteHeads(pool.pg, [...claim.act.map((t) => t.photoId), ...claim.dropped]);
        totals.proven += settled.proven;
        totals.failed += settled.failed;
        totals.held += settled.heldMissing;
        nextAtMs = settled.nextAtMs;
        await pool.lanes.count(member.id, { deleted: settled.proven, deleteFailed: settled.failed });
        if (outcome.heldMissing.length > 0) {
          await pool.notice(view.primaryId, { set: { code: 'held_missing', atMs: Date.now(), count: outcome.heldMissing.length } });
        }
        if (!(await renewLease(redis, leaseKey, holder, DELETE_LEASE_MS)) || !(await ticket.renew())) break;
        if (claim.act.length + claim.dropped.length + claim.deferred < DELETE_BATCH) break;
      }
    } finally {
      deadline.dispose();
      await ticket.release();
    }
  } finally {
    await releaseLease(redis, leaseKey, holder).catch(() => undefined);
  }
  if (ranOut) await wakeDeletes(context, member.id, Date.now(), { continuation: true, weekly: data.weekly });
  else if (nextAtMs !== null && member.status !== 'abandoned') await wakeDeletes(context, member.id, nextAtMs);
  if (nextAtMs === null && totals.batches > 0) await redis.hdel(keys.storageAlert(), String(member.id), `a:${member.id}`).catch(() => undefined);
  context.log.info({ memberId: member.id, ...totals }, 'storage: delete chain');
  return { outcome: 'done', ...totals };
}
