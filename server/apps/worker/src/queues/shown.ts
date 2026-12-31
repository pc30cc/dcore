import { heldRequestsDue, photoStanding } from '@app/db';
import { PHOTOS_MIN } from '@app/shared';
import { ACCOUNT_QUEUE, accountJobAttempts, accountJobIds, accountJobNames, forgetHeld, jobId, releaseHeld, shownDataSchema, type ShownData } from '@app/shared/server';
import type { Job } from 'bullmq';
import { LIKE_PUSH_DELAY_MS } from '../streams/likes.js';
import { queueJob, queueJobsBulk, type LaterJob } from '../social/jobs.js';
import type { JobContext } from './types.js';

/**
 * `shown` (queue `account`): after a decision on a photo, where its owner
 * stands now. With the approval that makes two photos they are shown from
 * now on: they hear it, and the likes and letters they sent meanwhile are
 * told to the people they went to. With the refusal after which two are out
 * of reach they hear that another photo is needed. Judged by the photos
 * alone, so an account hidden by a ban hears what everybody hears; nobody
 * hears of what it sent, as ever.
 */

export type ShownResult = { outcome: 'shown'; likes: number; requests: number } | { outcome: 'unseen' | 'unchanged' };

export async function shownJob(job: Pick<Job<ShownData>, 'data'>, context: JobContext): Promise<ShownResult> {
  const { services, redis, config } = context;
  const data = shownDataSchema.parse(job.data);
  const { approved, waiting } = await photoStanding(services.pg, data.userId);
  const tell = (shown: boolean) =>
    queueJob(redis, config.queuePrefix, {
      queue: 'push',
      name: 'send',
      id: jobId('send', 'photos', data.photoId, shown ? 'in' : 'out'),
      data: { type: 'photos', userId: data.userId, shown },
      attempts: 3,
      backoffMs: 5_000,
    });
  if (!data.approved) {
    // One short of what is needed: the second refusal of the same round says nothing new.
    if (approved + waiting !== PHOTOS_MIN - 1) return { outcome: 'unchanged' };
    await tell(false);
    return { outcome: 'unseen' };
  }
  if (approved < PHOTOS_MIN) return { outcome: 'unchanged' };
  if (approved === PHOTOS_MIN) await tell(true);

  const held = await releaseHeld(redis, services.keys, data.userId);
  const letters = held.requests.length > 0 ? await heldRequestsDue(services.pg, data.userId, held.requests) : [];
  const jobs: LaterJob<'push'>[] = [
    ...held.liked.map((targetId) => ({
      queue: 'push' as const,
      name: 'send' as const,
      id: jobId('send', 'like', targetId),
      data: { type: 'like', userId: targetId },
      delayMs: LIKE_PUSH_DELAY_MS,
      attempts: 3,
      backoffMs: 5_000,
    })),
    ...letters.map((letter) => ({
      queue: 'push' as const,
      name: 'send' as const,
      id: jobId('send', 'request', letter.id),
      data: { type: 'request', userId: letter.toId, requestId: letter.id },
      attempts: 3,
      backoffMs: 5_000,
    })),
  ];
  await queueJobsBulk(redis, config.queuePrefix, jobs);
  await forgetHeld(redis, services.keys, data.userId, held);
  return { outcome: 'shown', likes: held.liked.length, requests: letters.length };
}

export function shownJobOf(data: ShownData): LaterJob<typeof ACCOUNT_QUEUE> {
  return { queue: ACCOUNT_QUEUE, name: accountJobNames.shown, id: accountJobIds.shown(data), data, ...accountJobAttempts.shown };
}
