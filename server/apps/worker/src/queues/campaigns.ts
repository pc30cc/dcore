import type { Job } from 'bullmq';
import { z } from 'zod';
import { campaignPrepare, campaignPrepareFailed, campaignResults, campaignSend, campaignSweep, campaignTest, campaignTick } from '../campaigns/jobs.js';
import type { QueueDefinition } from './types.js';

/** Push campaigns (`campaigns/jobs.ts`): the tick every 30 s, the hourly sweep at :07, and the jobs they queue. */

export const CAMPAIGNS_QUEUE = 'campaigns';

const id = z.string().regex(/^[1-9][0-9]{0,9}$/);
const prepareSchema = z.object({ campaignId: id, n: z.number().int().min(0).max(100_000) });
const sendSchema = z.object({ campaignId: id });
const resultsSchema = z.object({ campaignId: id, k: z.number().int().min(1).max(4) });
const testSchema = z.object({ campaignId: id, userId: z.string().regex(/^[1-9][0-9]{0,18}$/) });

export const campaignsQueue: QueueDefinition = {
  name: CAMPAIGNS_QUEUE,
  concurrency: 1,
  schedules: [
    { id: 'tick', name: 'tick', repeat: { every: 30_000 }, opts: { attempts: 1 } },
    { id: 'sweep', name: 'sweep', repeat: { pattern: '7 * * * *', tz: 'UTC' }, opts: { attempts: 3, backoff: { type: 'exponential', delay: 300_000 } } },
  ],
  async process(job: Job, context) {
    switch (job.name) {
      case 'tick':
        return campaignTick(context);
      case 'prepare': {
        const data = prepareSchema.parse(job.data);
        try {
          return await campaignPrepare(context, data);
        } catch (error) {
          if ((job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1)) {
            await campaignPrepareFailed(context, data.campaignId).catch((e: unknown) => context.log.error({ err: e }, 'campaign: the failed walk could not be recorded'));
          }
          throw error;
        }
      }
      case 'send':
        return campaignSend(context, sendSchema.parse(job.data));
      case 'results':
        return campaignResults(context, resultsSchema.parse(job.data));
      case 'test':
        return campaignTest(context, testSchema.parse(job.data));
      case 'sweep':
        return campaignSweep(context);
      default:
        throw new Error(`the campaigns queue has no job named "${job.name}"`);
    }
  },
};
