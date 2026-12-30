import { callsQueue } from '../calls/queue.js';
import { campaignsQueue } from './campaigns.js';
import type { WorkerConfig } from '../config.js';
import { storageCtlQueue, storageQueue } from '../storage/queue.js';
import { accountQueue } from './account.js';
import { chatQueue } from './chat.js';
import { deckQueue } from './deck.js';
import { iapQueue } from './iap.js';
import { maintQueue } from './maint.js';
import { photoQueue } from './photo.js';
import { pushQueue } from './push.js';
import { safetyQueue } from './safety.js';
import { statsQueue } from './stats.js';
import { systemQueue } from './system.js';
import { videoQueue } from './video.js';
import type { QueueDefinition } from './types.js';

/**
 * Every queue this worker runs (the queues of the shared `queueJobs` table).
 * Moderation, store reconciliation, campaigns and stats are added here as
 * they are built.
 */
export function defaultQueues(config: WorkerConfig): QueueDefinition[] {
  return [
    systemQueue,
    photoQueue(config.photos.concurrency),
    videoQueue(),
    accountQueue(),
    deckQueue(),
    pushQueue,
    callsQueue(),
    chatQueue,
    safetyQueue,
    iapQueue(),
    ...(config.maint.enabled ? [maintQueue] : []),

    // dashboard
    statsQueue,

    // content

    // revenue

    // growth
    campaignsQueue,

    // app
    storageQueue(config.storagePool.concurrency),
    storageCtlQueue(config.storagePool.ctlConcurrency),

    // support

    // system
  ];
}

export * from '../calls/queue.js';
export * from '../export/job.js';
export * from '../export/zip.js';
export * from './account.js';
export * from './chat.js';
export * from './chatMedia.js';
export * from './chatRetention.js';
export * from './viewOnce.js';
export * from './unmatch.js';
export * from './deck.js';
export * from './evidence.js';
export * from './iap.js';
export * from '../iap/core.js';
export { PlayJobs } from '../iap/play.js';
export * from '../iap/verifiers.js';
export * from './maint.js';
export * from './timerSweep.js';
export * from './photo.js';
export * from './push.js';
export * from './safety.js';
export * from './system.js';
export * from './video.js';
export * from './faceChecks.js';
export * from '../video/pipeline.js';
export * from '../video/tools.js';
export * from './types.js';

// dashboard
export * from './stats.js';
export * from '../stats/live.js';
export * from '../stats/queueCounts.js';
export * from '../stats/rollup.js';

// content

// revenue

// growth
export * from './campaigns.js';
export * from '../campaigns/jobs.js';
export * from '../campaigns/zones.js';
export * from '../deck/preview.js';

// app
export * from '../storage/queue.js';
export * from '../storage/pool.js';
export * from '../storage/lanes.js';

// support
export * from './supportSweep.js';

// system
