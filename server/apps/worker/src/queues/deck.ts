import type { Job } from 'bullmq';
import { z } from 'zod';
import { buildExplore, type ExploreResult } from '../deck/explore.js';
import { deckPreviewJob } from '../deck/preview.js';
import { refillDeck, type RefillResult } from '../deck/refill.js';
import { buildSocialList, type SocialListResult } from '../deck/social.js';
import { buildSocialPlansList, type SocialPlansResult } from '../deck/socialPlans.js';
import type { QueueDefinition } from './types.js';

/**
 * The deck queue: `refill` builds or tops up a person's prepared deck
 * (`deck:<uid>` + `deckm:<uid>`, kv-cache). Queued by `GET /v1/deck` when
 * the queue runs low or is gone, with a job id per person and 30-second
 * slot, so a burst of requests queues one refill. See `deck/refill.ts`.
 * `preview` is the panel's dry run of one person's refill (`deck/preview.ts`).
 * `explore` builds one Explore tab's list (`xpl:<uid>:<tab>`), queued by
 * `GET /v1/explore/{tab}` with a job id per person, tab and 30-second slot
 * (`deck/explore.ts`).
 * `social` builds one social list (`soc:<uid>:<key>`), queued by
 * `GET /v1/social/people` the same way (`deck/social.ts`); with `plans`,
 * a plans list (`soc:<uid>:plans:<purpose|all>`), queued by
 * `GET /v1/social/plans` (`deck/socialPlans.ts`).
 */

export const DECK_QUEUE = 'deck';

export const refillDataSchema = z.object({
  userId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  store: z.number().int().min(0).max(3).optional(),
});

export const exploreDataSchema = refillDataSchema.extend({ tab: z.string().regex(/^[a-z][a-z0-9_]{1,23}$/) });

export const socialDataSchema = z.object({
  userId: refillDataSchema.shape.userId,
  cell: z.string().regex(/^[0-9a-f]{15}$/).optional(),
  purpose: z.number().int().min(1).max(15).optional(),
  /** A plans list instead of a people list (no cell). */
  plans: z.literal(true).optional(),
});

type DeckJobResult = RefillResult | ExploreResult | SocialListResult | SocialPlansResult | { outcome: string };

export function deckQueue(concurrency?: number): QueueDefinition<unknown, DeckJobResult> {
  return {
    name: DECK_QUEUE,
    ...(concurrency !== undefined ? { concurrency } : {}),
    async process(job: Job<unknown, DeckJobResult>, context) {
      switch (job.name) {
        case 'refill':
          return refillDeck(context, refillDataSchema.parse(job.data));
        case 'explore':
          return buildExplore(context, exploreDataSchema.parse(job.data));
        case 'social': {
          const data = socialDataSchema.parse(job.data);
          if (data.plans) return buildSocialPlansList(context, { userId: data.userId, ...(data.purpose !== undefined ? { purpose: data.purpose } : {}) });
          return buildSocialList(context, data);
        }
        case 'preview':
          return deckPreviewJob(context, job.data);
        default:
          throw new Error(`the deck queue has no job named "${job.name}"`);
      }
    },
  };
}
