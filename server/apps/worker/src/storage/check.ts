import { storageCheckRecorded, storageCheckSample, storageHeadHashes, storageHeldHeads, storageHeldRestored } from '@app/db';
import {
  PHOTO_VARIANT_CACHE_CONTROL,
  PHOTO_VARIANT_MIME,
  PHOTO_VARIANT_SIZES,
  STORAGE_DEADLINES,
  STORAGE_QUEUE,
  memberBucketVerdict,
  openObject,
  photoVariantKey,
  runDeadline,
  sealedObjectAad,
  sealedSize,
  storageJobIds,
  storageMemberDataSchema,
  storedSizes,
  utcDay,
  variantLocation,
  type PhotoVariantSize,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { BUSY_RETRY_MS, NO_VIEW_RETRY_MS, VARIANT_MAX_BYTES, addStorageJob, failureCode, later, sha256Hex, storageOf } from './common.js';
import { copyVersion, toRepairSet } from './copy.js';
import { enterLane } from './lanes.js';
import { breakerLets, markAnswers, memberGate } from './members.js';
import { extraPermits } from './deletes.js';
import { PRIMARY_PERMITS, storedVerdict, type StoragePool } from './pool.js';

/**
 * The daily check (D17), `storage/check` (`check.<member>.<yyyymmdd>`), two
 * statements per member: a sample of 300 photo versions with variants and
 * older than an hour (three random starts × 100 by primary key), then the
 * record. A mirror: each size it keeps is HEADed against the primary's size
 * (+33 when encrypted); 30 of them are read on both sides (opened when
 * encrypted) and compared by SHA-256; missing → repair set, different →
 * written again; versioning, object lock, the mark and foreign marks read
 * again. The primary: its statuses 2-4 sample HEADed (sources lost are
 * counted, never repaired from a mirror), its verdict, and the held check of
 * D15: every held head's recorded sizes HEADed on the primary; a missing one
 * is restored only with bytes whose SHA-256 is the recorded one, or from an
 * encrypted member whose tag verifies; each restore is audited.
 */

const DEEP_CHECKS = 30;
const HELD_PAGE = 500;
/** Held heads checked at once (each on a permit of the primary's). */
const HELD_IN_FLIGHT = PRIMARY_PERMITS;
/** No held head is started with less than this left of the run (its calls, then the records written after the loop). */
const HELD_STOP_MS = 20_000;

export interface CheckResult {
  outcome: 'checked' | 'skipped';
  reason?: string;
  sampled?: number;
  missing?: number;
  mismatched?: number;
  sourceMissing?: number;
  heldMissing?: number;
  heldRestored?: number;
}

/** The plain bytes a member holds for a variant (opened when encrypted; null when absent or not openable). */
async function memberBytes(view: StorageView, member: StorageViewMember, photoId: string, blobVer: number, size: PhotoVariantSize, signal: AbortSignal): Promise<{ bytes: Uint8Array; sealed: boolean } | null> {
  if (!member.driver) return null;
  const at = variantLocation(member.kind, photoId, blobVer, size);
  const stored = await member.driver.get(at.bucket, at.name, { signal, maxBytes: VARIANT_MAX_BYTES + 64 });
  if (!stored) return null;
  if (!member.encrypt) return { bytes: stored, sealed: false };
  if (!member.dataKey) return null;
  try {
    return { bytes: openObject(member.dataKey, sealedObjectAad(view.deploymentId, member.id, photoVariantKey(photoId, blobVer, size)), stored), sealed: true };
  } catch {
    return null;
  }
}

/** Where a held check stands across runs (carried in the next run's job data). */
export interface HeldProgress {
  after: string | null;
  startedAtMs: number;
  missing: number;
  restored: number;
}

/**
 * The held check (D15, the primary only): HEADs every held head's recorded sizes (several heads at once, on permits
 * this run holds, never the primary's last free one); records the SHA-256s of heads that have none (from the
 * primary's variants; `{}` when the primary holds none); restores a missing held copy only with bytes of the recorded
 * SHA-256 (or from an encrypted member whose tag verifies). It goes on from `progress.after` and stops near the
 * run's deadline (no head is started with less than {@link HELD_STOP_MS} left; one cut by the deadline or the worker
 * stopping is not counted): `complete` when the last held head was seen, else the progress the next run starts from,
 * which is the last head of the leading run of heads finished in order (a head finished after an unfinished one is
 * seen again by the next run, and its missing sizes are counted then). Restores are audited even when the run stops
 * or fails; a call failing for another reason ends the check with that error once the heads in flight are done.
 */
export async function heldCheck(
  pool: StoragePool,
  view: StorageView,
  context: JobContext,
  signal: AbortSignal,
  remaining: () => number,
  progress: HeldProgress = { after: null, startedAtMs: Date.now(), missing: 0, restored: 0 },
): Promise<HeldProgress & { complete: boolean }> {
  const primary = view.members.get(view.primaryId);
  if (!primary?.driver) return { ...progress, complete: false };
  const driver = primary.driver;
  let after = progress.after;
  let missing = progress.missing;
  let restored = progress.restored;
  const restoredBy = new Map<number, number>();
  let complete = false;
  /** A call that failed for another reason than the run's end (the check ends with it). */
  const failed: unknown[] = [];
  const stopNow = () => failed.length > 0 || signal.aborted || remaining() < HELD_STOP_MS;

  /** One held head: its missing sizes, or null when the run was cut inside it. */
  const checkHead = async (head: Awaited<ReturnType<typeof storageHeldHeads>>[number], hashes: { photoId: string; sha256: Record<string, string> }[]): Promise<number | null> => {
    let lost = 0;
    let record = head.sha256;
    if (record === null) {
      record = {};
      for (const size of PHOTO_VARIANT_SIZES) {
        const bytes = await driver.get('media', photoVariantKey(head.photoId, head.blobVer, size), { signal, maxBytes: VARIANT_MAX_BYTES });
        if (bytes) record[String(size)] = sha256Hex(bytes);
      }
      hashes.push({ photoId: head.photoId, sha256: record });
    }
    for (const [sizeText, hex] of Object.entries(record)) {
      const size = Number(sizeText) as PhotoVariantSize;
      if (!PHOTO_VARIANT_SIZES.includes(size)) continue;
      const key = photoVariantKey(head.photoId, head.blobVer, size);
      if ((await driver.head('media', key, { signal })) !== null) continue;
      // Missing on the primary: only bytes that are ours and unchanged come back.
      let back: { bytes: Uint8Array; from: number } | null = null;
      for (const member of view.members.values()) {
        if (member.id === view.primaryId || !member.driver || !storedSizes(member.copies).includes(size)) continue;
        const found = await memberBytes(view, member, head.photoId, head.blobVer, size, signal).catch(() => null);
        if (found && (sha256Hex(found.bytes) === hex || found.sealed)) {
          back = { bytes: found.bytes, from: member.id };
          break;
        }
      }
      // A read cut by the run's end is not an answer: the size is looked at again by the next run.
      if (signal.aborted) return null;
      if (!back) {
        lost += 1;
        continue;
      }
      await driver.put('media', key, back.bytes, { signal, contentType: PHOTO_VARIANT_MIME, cacheControl: PHOTO_VARIANT_CACHE_CONTROL });
      restored += 1;
      restoredBy.set(back.from, (restoredBy.get(back.from) ?? 0) + 1);
    }
    return lost;
  };

  const extra = await extraPermits(pool, primary, HELD_IN_FLIGHT - 1);
  try {
    for (;;) {
      if (stopNow()) break;
      const heads: Awaited<ReturnType<typeof storageHeldHeads>> = await storageHeldHeads(pool.pg, after, HELD_PAGE);
      if (heads.length === 0) {
        complete = true;
        break;
      }
      const hashes: { photoId: string; sha256: Record<string, string> }[] = [];
      const lost: (number | null)[] = heads.map(() => null);
      await inParallel(heads, 1 + extra.length, stopNow, async (head, index) => {
        try {
          lost[index] = await checkHead(head, hashes);
        } catch (error) {
          // Cut by the deadline or the worker stopping: a normal stop. Anything else ends the check after the heads in flight.
          if (!signal.aborted) failed.push(error);
        }
      });
      if (hashes.length > 0) await storageHeadHashes(pool.pg, hashes);
      let done = 0;
      while (done < heads.length && lost[done] !== null) {
        missing += lost[done]!;
        done += 1;
      }
      if (done > 0) after = heads[done - 1]!.photoId;
      if (done < heads.length) break;
      if (heads.length < HELD_PAGE) {
        complete = true;
        break;
      }
    }
  } finally {
    for (const holder of extra) await pool.lanes.releasePermit(primary.id, holder);
    for (const [source, count] of restoredBy) {
      await storageHeldRestored(pool.pg, { auditId: context.services.ids.nextId(), primaryId: view.primaryId, sourceMemberId: source, count });
    }
  }
  if (failed.length > 0) throw failed[0];
  if (complete) {
    if (missing > 0) await pool.notice(view.primaryId, { set: { code: 'held_missing', atMs: Date.now(), count: missing } });
    else await pool.notice(view.primaryId, { clear: ['held_missing'] });
  }
  return { after, startedAtMs: progress.startedAtMs, missing, restored, complete };
}

/** Runs `fn` over the items, `limit` at a time, in order; no item is started once `stop()` answers true. */
async function inParallel<T>(items: readonly T[], limit: number, stop: () => boolean, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !stop()) {
        const index = next;
        next += 1;
        await fn(items[index]!, index);
      }
    }),
  );
}

export async function checkJob(job: Job, context: JobContext): Promise<CheckResult> {
  const data = storageMemberDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const { pool, view } = found;
  const member = view.members.get(data.memberId);
  if (!member) return { outcome: 'skipped', reason: 'no_member' };
  const isPrimary = member.id === view.primaryId;
  if (!isPrimary && member.status !== 'on') return { outcome: 'skipped', reason: 'off' };
  const gate = memberGate(member);
  if (gate !== null) return { outcome: 'skipped', reason: gate };
  if (!(await breakerLets(pool, view, member))) return { outcome: 'skipped', reason: 'breaker' };
  const ticket = await enterLane(pool.lanes, member.id, member.concurrency);
  if (ticket === 'slow' || ticket === 'busy') return later(job, context, BUSY_RETRY_MS);
  const deadline = runDeadline(STORAGE_DEADLINES.checkRunMs, pool.shutdownSignal);
  const signal = deadline.signal;
  const counts = { sampled: 0, missing: 0, mismatched: 0, sourceMissing: 0, heldMissing: 0, heldRestored: 0 };
  let heldCheckedAt: number | undefined;
  if (isPrimary && data.held) {
    // A continuation of the primary's held check: only that, from where the last run stopped.
    try {
      const held = await heldCheck(pool, view, context, signal, () => deadline.remaining(), data.held);
      return await heldEnd(context, pool, member.id, data.run, held);
    } finally {
      deadline.dispose();
      await ticket.release();
    }
  }
  try {
    const sample = await storageCheckSample(pool.pg, { primary: isPrimary });
    const at = Date.now();
    const verdict = memberBucketVerdict(member.type, await member.driver!.bucketStates({ signal }));
    await pool.recordVerdict(member.id, verdict, at, { skipSql: true });
    for (const bucket of member.driver!.buckets) {
      if (!(await markAnswers(view, member, bucket, signal))) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing');
    }
    // Another mark at its place (or, D5, a place shared with the deployment store) sets the notice at once; a clean
    // listing clears it with the record (statement 2), so a day without a conflict costs no statement more.
    const place = pool.placeConflict(view, member, await member.driver!.marks({ signal }));
    if (place.conflict) await pool.notice(member.id, { set: { code: 'location_conflict', atMs: at, ...(place.members ? { members: place.members } : {}) } });
    const primary = view.members.get(view.primaryId)!;
    if (isPrimary) {
      for (const version of sample) {
        if (deadline.remaining() < HELD_STOP_MS) break;
        counts.sampled += 1;
        for (const size of PHOTO_VARIANT_SIZES) {
          if ((await member.driver!.head('media', photoVariantKey(version.photoId, version.blobVer, size), { signal })) === null) {
            counts.sourceMissing += 1;
            break;
          }
        }
      }
      const held = await heldCheck(pool, view, context, signal, () => deadline.remaining());
      counts.heldMissing = held.missing;
      counts.heldRestored = held.restored;
      if (held.complete) heldCheckedAt = Date.now();
      // Not done within this run (its deadline, or the worker stopping): the next run goes on from the last head
      // finished in order; this run's sample is recorded below, and the last good `heldCheckedAt` stays.
      else await queueHeldRun(context, member.id, data.run + 1, held);
    } else {
      const missing: { photoId: string; blobVer: number }[] = [];
      const different: { photoId: string; blobVer: number }[] = [];
      let deep = 0;
      for (const version of sample) {
        if (deadline.remaining() < 20_000) break;
        counts.sampled += 1;
        let state: 'ok' | 'missing' | 'different' = 'ok';
        for (const size of storedSizes(member.copies)) {
          const target = variantLocation(member.kind, version.photoId, version.blobVer, size);
          const there = await member.driver!.head(target.bucket, target.name, { signal });
          if (!there) {
            state = 'missing';
            break;
          }
          const source = await primary.driver!.head('media', photoVariantKey(version.photoId, version.blobVer, size), { signal });
          if (source && there.size !== (member.encrypt ? sealedSize(source.size) : source.size)) {
            state = 'different';
            break;
          }
          if (deep < DEEP_CHECKS && source) {
            deep += 1;
            const original = await primary.driver!.get('media', photoVariantKey(version.photoId, version.blobVer, size), { signal, maxBytes: VARIANT_MAX_BYTES });
            const copy = await memberBytes(view, member, version.photoId, version.blobVer, size, signal);
            if (original && (!copy || sha256Hex(copy.bytes) !== sha256Hex(original))) {
              state = 'different';
              break;
            }
          }
        }
        if (state === 'missing') missing.push(version);
        else if (state === 'different') different.push(version);
      }
      counts.missing = missing.length;
      counts.mismatched = different.length;
      if (missing.length > 0) await toRepairSet(pool, member.id, missing, 2);
      const failed: { photoId: string; blobVer: number }[] = [];
      for (const version of different) {
        try {
          await copyVersion(view, member, version.photoId, version.blobVer, signal, { force: true });
        } catch (error) {
          failed.push(version);
          context.log.warn({ memberId: member.id, code: failureCode(member.type, error) }, 'storage: a copy the check found different was not written again');
        }
      }
      if (failed.length > 0) await toRepairSet(pool, member.id, failed, 3);
    }
    const lastCheck = { at, ...counts, ...(heldCheckedAt !== undefined ? { heldCheckedAt } : {}) };
    await storageCheckRecorded(pool.pg, {
      memberId: member.id,
      lastCheck,
      bucketVerdict: storedVerdict(verdict, at),
      dirtyReason: counts.missing > 0 ? 2 : counts.mismatched > 0 ? 3 : null,
      clearNotice: place.conflict ? undefined : 'location_conflict',
    });
    return { outcome: 'checked', ...counts };
  } finally {
    deadline.dispose();
    await ticket.release();
  }
}

/** Queues the next run of the primary's held check. */
async function queueHeldRun(context: JobContext, memberId: number, run: number, held: HeldProgress): Promise<void> {
  await addStorageJob(context, {
    queue: STORAGE_QUEUE,
    name: 'check',
    id: storageJobIds.check(memberId, utcDay(held.startedAtMs), run),
    data: { memberId, run, held: { after: held.after, startedAtMs: held.startedAtMs, missing: held.missing, restored: held.restored } },
    attempts: 2,
    backoffMs: 60_000,
  });
}

/** A held-check run ended: done (its record merged: `heldCheckedAt` and the counts) or queued on. */
async function heldEnd(context: JobContext, pool: StoragePool, memberId: number, run: number, held: HeldProgress & { complete: boolean }): Promise<CheckResult> {
  if (!held.complete) {
    await queueHeldRun(context, memberId, run + 1, held);
    return { outcome: 'checked', heldMissing: held.missing, heldRestored: held.restored };
  }
  await storageCheckRecorded(pool.pg, { memberId, lastCheck: { heldMissing: held.missing, heldRestored: held.restored, heldCheckedAt: Date.now() } });
  return { outcome: 'checked', heldMissing: held.missing, heldRestored: held.restored };
}
