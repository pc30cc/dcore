import { storageRecopyClaim, storageRecopyDone } from '@app/db';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { STORAGE_QUEUE, storageJobIds } from '@app/shared/server';
import { NO_VIEW_RETRY_MS, addStorageJob, addStorageJobs, later, storageOf } from './common.js';
import { copyJobsFor } from './fanout.js';

/**
 * `storage/recopy` (`recopy.<minute>`, woken by the tick): accounts whose
 * photos became visible again (a lift of a suspension or ban, a restore).
 * Statement 1 leases up to 50 due requests for 5 minutes with their served
 * photo versions; their copies (`copy.<m>.<photoId>.<ver>.r<ms>`) go to
 * every mirror that is on in one `addBulk`; statement 2 deletes the
 * requests. A failed `addBulk` leaves them to come back after the lease.
 */

export const RECOPY_BATCH = 50;

export async function recopyJob(job: Job, context: JobContext): Promise<{ outcome: 'done'; accounts: number; copies: number }> {
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const { pool, view } = found;
  const claims = await storageRecopyClaim(pool.pg, RECOPY_BATCH);
  if (claims.length === 0) return { outcome: 'done', accounts: 0, copies: 0 };
  const at = Date.now();
  const jobs = claims.flatMap((claim) => claim.photos.flatMap((photo) => copyJobsFor(view, photo.photoId, photo.blobVer, { recopyAtMs: at })));
  if (jobs.length > 0) await addStorageJobs(context, jobs);
  await storageRecopyDone(pool.pg, claims);
  // More may be due: the next minute's wake takes them (the tick is the fallback).
  if (claims.length === RECOPY_BATCH) await wakeRecopy(context, at + 60_000);
  return { outcome: 'done', accounts: claims.length, copies: jobs.length };
}

/** A re-copy wake for the minute `atMs` falls in. */
export async function wakeRecopy(context: JobContext, atMs: number): Promise<void> {
  const now = Date.now();
  await addStorageJob(context, { queue: STORAGE_QUEUE, name: 'recopy', id: storageJobIds.recopy(atMs), data: {}, delayMs: Math.max(0, atMs - now), attempts: 3, backoffMs: 30_000 });
}
