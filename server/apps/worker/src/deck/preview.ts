import { DECK_PREVIEW_TOP, DECK_PREVIEW_TTL_SECONDS, deckWeightsOf } from '@app/shared';
import { deckPreviewStoredSchema, type DeckPreviewStored } from '@app/shared/server';
import { z } from 'zod';
import type { JobContext } from '../queues/types.js';
import { refillDeck } from './refill.js';

/**
 * The deck preview (queue `deck`, job `preview`): the refill's dry run for
 * one person, under the weights their deck uses now and, when the panel
 * sent them, the proposed ones. The result replaces the pending entry the
 * API wrote (`deckpv:<id>`, kv-cache, for the admin who asked); nothing else
 * is written. A preview whose entry is gone (expired) is not run. Likers of
 * the person are never listed, distances are bands and the lists are ordered
 * on the figures shown (see `refillDeck` and `previewList`).
 */

export const deckPreviewDataSchema = z.object({
  previewId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  userId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  store: z.number().int().min(0).max(3).optional(),
  weights: z.record(z.string(), z.number().min(0).max(10)).optional(),
});

export async function deckPreviewJob(context: JobContext, raw: unknown): Promise<{ outcome: string }> {
  const data = deckPreviewDataSchema.parse(raw);
  const { cache, keys } = context.services;
  const key = keys.deckPreview(data.previewId);
  const pending = deckPreviewStoredSchema.safeParse(JSON.parse((await cache.get(key)) ?? 'null'));
  if (!pending.success || pending.data.status !== 'pending' || pending.data.userId !== data.userId) return { outcome: 'gone' };
  const adminId = pending.data.adminId;
  let result: DeckPreviewStored;
  try {
    const out = await refillDeck(
      context,
      { userId: data.userId, ...(data.store !== undefined ? { store: data.store } : {}) },
      { preview: { weights: data.weights ? deckWeightsOf(data.weights) : null, top: DECK_PREVIEW_TOP } },
    );
    if (out.outcome === 'not_eligible') {
      const reason = z.enum(['missing', 'status', 'preferences', 'location', 'basics']).catch('missing').parse(out.reason);
      result = { status: 'not_eligible', adminId, reason };
    } else if (out.outcome === 'preview') {
      const entry = (e: (typeof out.current)[number]) => ({ u: e.userId, score: e.score, parts: e.parts, d: e.distance, boosted: e.boosted, g: e.giving });
      result = {
        status: 'ready',
        adminId,
        userId: data.userId,
        store: data.store === 1 ? 'play' : data.store === 2 ? 'bazaar' : 'none',
        trial: out.trial,
        pool: out.pool,
        seenDropped: out.seenDropped,
        filteredOut: out.filteredOut,
        likersHidden: out.likersHidden,
        capped: out.capped,
        current: out.current.map(entry),
        proposed: out.proposed ? out.proposed.map(entry) : null,
      };
    } else {
      result = { status: 'failed', adminId };
    }
  } catch (error) {
    context.log.warn({ err: error }, 'deck preview failed');
    result = { status: 'failed', adminId };
  }
  await cache.set(key, JSON.stringify(result), 'EX', DECK_PREVIEW_TTL_SECONDS);
  return { outcome: result.status };
}
