import { storageMarkBehind, storageMarkDirty, storagePhotoStates } from '@app/db';
import {
  PHOTO_VARIANT_CACHE_CONTROL,
  PHOTO_VARIANT_MIME,
  STORAGE_DEADLINES,
  photoVariantKey,
  runDeadline,
  sealObject,
  sealedObjectAad,
  sealedSize,
  storageCopyDataSchema,
  storedSizes,
  variantLocation,
  type RepairEntry,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { NO_VIEW_RETRY_MS, VARIANT_MAX_BYTES, failureCode, later, storageOf } from './common.js';
import { copyFailureFacts, copyStep } from './failures.js';
import { enterLane } from './lanes.js';
import { memberGate } from './members.js';
import type { StoragePool } from './pool.js';

/**
 * Copies (D8): `storage/copy` (`copy.<member>.<photoId>.<ver>.<origin>`)
 * puts one photo version on one mirror. One statement per run (is the photo
 * still served, at this version, and the member on?), one more only when
 * the primary answers 404 (gone, or a source that is missing). For each size
 * the member keeps: present at the expected size (plain, or 33 bytes more
 * when encrypted) → nothing; else the primary's variant (at most 4 MB),
 * sealed for an encrypted member, written without metadata, and its stored
 * size checked. Without a call the version goes to the member's repair set
 * (bounded) when the breaker is open, no permit is free, the member is slow
 * or needs a Test; the last failed attempt goes there too. Walks, the check
 * and the repair copy inline through `copyVersion`, never one job per key.
 * A failed attempt is logged (`CopyFailureLog`: the member's first at once,
 * then at most once a minute with the failures counted since, those held
 * inside a minute at its end).
 */

export type CopyOutcome = 'copied' | 'present' | 'source_missing';

export class CopyCheckError extends Error {
  readonly code = 'copy_size';

  constructor() {
    super('the stored copy does not have the size written');
    this.name = 'CopyCheckError';
  }
}

/** The bytes a member stores for one variant (sealed for an encrypted member). */
export function storedBody(view: StorageView, member: StorageViewMember, photoId: string, blobVer: number, size: 320 | 640 | 1080, bytes: Uint8Array): Uint8Array {
  if (!member.encrypt) return bytes;
  if (!member.dataKey) throw Object.assign(new Error('the member has no data key'), { code: 'unreadable' });
  return sealObject(member.dataKey, sealedObjectAad(view.deploymentId, member.id, photoVariantKey(photoId, blobVer, size)), bytes);
}

/** The headers a copy's PUT carries (a sealed copy is opaque bytes, and no cache may keep it); the Test sends the same. */
export function variantPutOptions(member: Pick<StorageViewMember, 'encrypt'>): { contentType: string; cacheControl: string | undefined } {
  return member.encrypt ? { contentType: 'application/octet-stream', cacheControl: undefined } : { contentType: PHOTO_VARIANT_MIME, cacheControl: PHOTO_VARIANT_CACHE_CONTROL };
}

/** Copies one photo version from the primary to a member (each size it keeps). Throws on a failed call (its call named, `copyStageOf`). */
export async function copyVersion(view: StorageView, member: StorageViewMember, photoId: string, blobVer: number, signal: AbortSignal, options: { force?: boolean } = {}): Promise<CopyOutcome> {
  const primary = view.members.get(view.primaryId);
  if (!primary?.driver || !member.driver) throw Object.assign(new Error('no driver'), { code: 'no_driver' });
  const to = member.driver;
  const from = primary.driver;
  let copied = false;
  for (const size of storedSizes(member.copies)) {
    const source = photoVariantKey(photoId, blobVer, size);
    const target = variantLocation(member.kind, photoId, blobVer, size);
    // `force`: the check found a copy whose bytes differ (same size): it is written again.
    const there = options.force ? null : await copyStep('target_head', () => to.head(target.bucket, target.name, { signal }));
    if (there) {
      const original = await copyStep('source_head', () => from.head('media', source, { signal }));
      // The source is gone while the copy is there: the copy stays (the primary's check reports lost sources).
      if (original === null || there.size === (member.encrypt ? sealedSize(original.size) : original.size)) continue;
    }
    const bytes = await copyStep('source_get', () => from.get('media', source, { signal, maxBytes: VARIANT_MAX_BYTES }));
    if (bytes === null) return 'source_missing';
    const body = await copyStep('seal', () => storedBody(view, member, photoId, blobVer, size, bytes));
    await copyStep('target_put', () => to.put(target.bucket, target.name, body, { signal, ...variantPutOptions(member) }));
    await copyStep('target_check', async () => {
      const stored = await to.head(target.bucket, target.name, { signal });
      if (stored?.size !== body.length) throw new CopyCheckError();
    });
    copied = true;
  }
  return copied ? 'copied' : 'present';
}

/**
 * Sends photo versions to a member's repair set: `dirty_at` is set when the set gains its first entry, and a set
 * that reached its cap owes a full sync walk (`storage_mark_dirty`, once).
 */
export async function toRepairSet(pool: StoragePool, memberId: number, entries: readonly RepairEntry[], reason: 1 | 2 | 3 = 1): Promise<void> {
  const added = await pool.lanes.toRepair(memberId, entries);
  if (added.first) await storageMarkBehind(pool.pg, [memberId], reason);
  if (added.overflowed) await storageMarkDirty(pool.pg, [memberId], 2);
}

export type CopyJobResult =
  | { outcome: 'copied' | 'present' }
  | { outcome: 'skipped'; reason: 'off' | 'not_served' | 'gone' }
  | { outcome: 'source_missing' }
  | { outcome: 'deferred'; reason: 'breaker' | 'busy' | 'slow' | 'needs_test' | 'no_driver' | 'retired' | 'unreadable' | 'failed' };

export async function copyJob(job: Job, context: JobContext): Promise<CopyJobResult> {
  const data = storageCopyDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const { pool, view } = found;
  const member = view.members.get(data.memberId);
  if (member?.status !== 'on' || member.id === view.primaryId) return { outcome: 'skipped', reason: 'off' };
  const entry = { photoId: data.photoId, blobVer: data.blobVer };
  const defer = async (reason: Extract<CopyJobResult, { outcome: 'deferred' }>['reason']): Promise<CopyJobResult> => {
    await toRepairSet(pool, member.id, [entry], 1);
    return { outcome: 'deferred', reason };
  };
  const gate = memberGate(member);
  if (gate !== null) return defer(gate);
  if ((await pool.lanes.breaker.read(member.id)).state === 'open') return defer('breaker');
  const ticket = await enterLane(pool.lanes, member.id, member.concurrency);
  if (ticket === 'slow' || ticket === 'busy') return defer(ticket);
  const deadline = runDeadline(STORAGE_DEADLINES.copyRunMs, pool.shutdownSignal);
  try {
    const states = await storagePhotoStates(pool.pg, member.id, [data.photoId]);
    const state = states.photos[0];
    if (states.memberStatus !== 2) return { outcome: 'skipped', reason: 'off' };
    if (!state?.present || !state.served || state.blobVer !== data.blobVer) {
      await pool.lanes.count(member.id, { skipped: 1 });
      await pool.lanes.repair.remove(member.id, [entry]).catch(() => undefined);
      return { outcome: 'skipped', reason: state?.present ? 'not_served' : 'gone' };
    }
    const outcome = await copyVersion(view, member, data.photoId, data.blobVer, deadline.signal);
    if (outcome === 'source_missing') {
      // The primary lost it, or the row went meanwhile: one more statement says which.
      const again = (await storagePhotoStates(pool.pg, member.id, [data.photoId])).photos[0];
      await pool.lanes.repair.remove(member.id, [entry]).catch(() => undefined);
      if (!again?.present || !again.served) {
        await pool.lanes.count(member.id, { skipped: 1 });
        return { outcome: 'skipped', reason: 'gone' };
      }
      await pool.lanes.count(member.id, { sourceMissing: 1 });
      return { outcome: 'source_missing' };
    }
    if (outcome === 'copied') await pool.lanes.count(member.id, { copied: 1 });
    await pool.lanes.repair.remove(member.id, [entry]).catch(() => undefined);
    return { outcome };
  } catch (error) {
    const code = failureCode(member.type, error);
    const attempts = job.opts?.attempts ?? 1;
    const forGood = job.attemptsMade + 1 >= attempts;
    pool.copyFailures.failed(member.id, copyFailureFacts(member.type, error), forGood);
    if (forGood) {
      await pool.lanes.count(member.id, { copyFailed: 1 }, code);
      return defer('failed');
    }
    await pool.lanes.count(member.id, {}, code);
    throw Object.assign(new Error(`copy failed: ${code}`), { code });
  } finally {
    deadline.dispose();
    await ticket.release();
  }
}
