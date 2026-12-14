import { isJobOf } from '@app/shared/server';
import type { Job } from 'bullmq';
import type { QueueDefinition } from '../queues/types.js';
import { BACKUPS_EVERY_MS, backupsJob } from './backups.js';
import { checkJob } from './check.js';
import { copyJob } from './copy.js';
import { deleteJob } from './deletes.js';
import { fanoutJob } from './fanout.js';
import { markJob } from './mark.js';
import { recopyJob } from './recopy.js';
import { dailyJob, weeklyJob } from './schedule.js';
import { sweepJob } from './sweep.js';
import { testJob } from './test.js';
import { TICK_EVERY_MS, tickJob } from './tick.js';
import { walkJob } from './walk.js';

/**
 * The storage pool's queues: `storage` (copies, fan-outs, re-copies,
 * deletes, walks, checks, sweeps and the database backup copies: the
 * data lane, `STORAGE_CONCURRENCY` slots per process) and `storage-ctl`
 * (Tests, marks, the tick and the
 * daily and weekly schedulers: the control lane, `STORAGE_CTL_CONCURRENCY`,
 * so they never wait behind copies). Job names are the shared `queueJobs`
 * table's; any other name is refused.
 */

export function storageQueue(concurrency = 8): QueueDefinition {
  return {
    name: 'storage',
    concurrency,
    // The database backup copies: one run at a time across the workers (its lease), on the data lane.
    schedules: [{ id: 'backups', name: 'backups', repeat: { every: BACKUPS_EVERY_MS } }],
    async process(job: Job, context) {
      if (!isJobOf('storage', job.name)) throw new Error(`the storage queue has no job named "${job.name}"`);
      switch (job.name) {
        case 'copy':
          return copyJob(job, context);
        case 'fanout':
          return fanoutJob(job, context);
        case 'recopy':
          return recopyJob(job, context);
        case 'delete':
          return deleteJob(job, context);
        case 'walk':
          return walkJob(job, context);
        case 'check':
          return checkJob(job, context);
        case 'sweep':
          return sweepJob(job, context);
        case 'backups':
          return backupsJob(job, context);
        default:
          throw new Error(`the storage queue has no job named "${job.name}"`);
      }
    },
  };
}

export function storageCtlQueue(concurrency = 2): QueueDefinition {
  return {
    name: 'storage-ctl',
    concurrency,
    schedules: [
      { id: 'tick', name: 'tick', repeat: { every: TICK_EVERY_MS } },
      // 03:17 UTC: checks, then the sweeps half an hour later.
      { id: 'daily', name: 'daily', repeat: { pattern: '17 3 * * *', tz: 'UTC' }, opts: { attempts: 3, backoff: { type: 'exponential', delay: 600_000 } } },
      // Sundays 04:17 UTC: orphan walks, abandoned members' retries, the monthly sync walks.
      { id: 'weekly', name: 'weekly', repeat: { pattern: '17 4 * * 0', tz: 'UTC' }, opts: { attempts: 3, backoff: { type: 'exponential', delay: 600_000 } } },
    ],
    async process(job: Job, context) {
      if (!isJobOf('storage-ctl', job.name)) throw new Error(`the storage-ctl queue has no job named "${job.name}"`);
      switch (job.name) {
        case 'test':
          return testJob(job, context);
        case 'mark':
          return markJob(job, context);
        case 'tick':
          return tickJob(context);
        case 'daily':
          return dailyJob(job, context);
        case 'weekly':
          return weeklyJob(job, context);
        default:
          throw new Error(`the storage-ctl queue has no job named "${job.name}"`);
      }
    },
  };
}
