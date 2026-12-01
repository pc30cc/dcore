import {
  STORAGE_APPROVAL_COPY_DELAY_MS,
  STORAGE_QUEUE,
  storageFanoutDataSchema,
  storageJobAttempts,
  storageJobIds,
  type StorageView,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import type { LaterJob } from '../social/jobs.js';
import { NO_VIEW_RETRY_MS, addStorageJobs, later, mirrorsOn, storageOf, type StorageQueueName } from './common.js';

/**
 * `storage/fanout` (`fanout.<photoId>.<ver>`): a photo processed while its
 * process had no view of the pool yet. Once a view exists it becomes one copy
 * job per mirror that is on (`copy.<m>.<photoId>.<ver>.p`, the same ids the
 * photo pipeline uses, so nothing is copied twice). No statement.
 */

/** The copy jobs of one photo version for every mirror that is on in a view. */
export function copyJobsFor(
  view: StorageView,
  photoId: string,
  blobVer: number,
  origin: 'p' | { approvedAtMs: number } | { recopyAtMs: number },
): LaterJob<StorageQueueName>[] {
  const originWord = origin === 'p' ? 'p' : 'approvedAtMs' in origin ? 'a' : 'r';
  // A re-copy waits past a kind-2 delete batch that may have claimed the same keys before the lift (its 5-minute
  // lease and its run), like an approval's copy (V21a): the batch's DELETE can then never land after the copy.
  const delayMs = originWord === 'r' ? STORAGE_APPROVAL_COPY_DELAY_MS : undefined;
  return mirrorsOn(view).map((member) => ({
    queue: STORAGE_QUEUE,
    name: 'copy',
    id: storageJobIds.copy(member.id, photoId, blobVer, origin),
    data: { memberId: member.id, photoId, blobVer, origin: originWord },
    ...(delayMs !== undefined ? { delayMs } : {}),
    attempts: storageJobAttempts.copy.attempts,
    backoffMs: storageJobAttempts.copy.backoffMs,
  }));
}

export async function fanoutJob(job: Job, context: JobContext): Promise<{ outcome: 'queued'; copies: number }> {
  const data = storageFanoutDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const jobs = copyJobsFor(found.view, data.photoId, data.blobVer, 'p');
  if (jobs.length > 0) await addStorageJobs(context, jobs);
  return { outcome: 'queued', copies: jobs.length };
}
