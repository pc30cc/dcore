import { voicePromptRecordingState } from '@app/db';
import { voicePromptKey, voicePromptPrefixes, voicePromptSweepJobSchema, voicePromptUploadKey, type MediaStore } from '@app/shared/server';
import type { Job } from 'bullmq';
import type { WorkerServices } from '../services.js';
import type { JobContext } from './types.js';

/**
 * Voice prompts' files (queue `photo`, job `voice-prompt-sweep`): after an
 * upload's set window, and once an edit replaced or removed a recording.
 * The upload goes once a prompt names its recording or not at all; the
 * recording goes unless a prompt of the account names it. A legal hold on
 * the account keeps both. One statement.
 */

export type VoicePromptSweepResult = { outcome: 'swept'; objects: number } | { outcome: 'kept'; reason: 'held' } | { outcome: 'no_store' };

export async function voicePromptSweepJob(job: Job, context: JobContext): Promise<VoicePromptSweepResult> {
  const { userId, mediaId } = voicePromptSweepJobSchema.parse(job.data);
  const { services } = context;
  const media = services.media;
  if (!media) return { outcome: 'no_store' };
  const state = await voicePromptRecordingState(services.pg, userId, mediaId);
  if (state.held) return { outcome: 'kept', reason: 'held' };
  const owner = services.publicIds.user.encode(userId);
  await media.storage.deleteObject(media.privateBucket, voicePromptUploadKey(owner, mediaId));
  if (state.used) return { outcome: 'swept', objects: 1 };
  await media.storage.deleteObject(media.mediaBucket, voicePromptKey(owner, mediaId));
  return { outcome: 'swept', objects: 2 };
}

/** Every voice prompt file of a purged account (its uploads and recordings); the count deleted. */
export async function purgeVoicePrompts(media: MediaStore, publicIds: WorkerServices['publicIds'], userId: string): Promise<number> {
  const prefixes = voicePromptPrefixes(publicIds.user.encode(userId));
  let deleted = 0;
  for (const [bucket, prefix] of [
    [media.privateBucket, prefixes.uploads],
    [media.mediaBucket, prefixes.recordings],
  ] as const) {
    // Each page is listed again from the start: what was deleted is no longer listed.
    for (;;) {
      const page = await media.storage.listObjects(bucket, { prefix });
      for (const item of page.items) {
        await media.storage.deleteObject(bucket, item.key);
        deleted += 1;
      }
      if (!page.truncated || page.items.length === 0) break;
    }
  }
  return deleted;
}
