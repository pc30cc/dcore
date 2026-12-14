import { z } from 'zod';
import { deckPreviewDistances } from '../../growth.js';

/**
 * A deck preview's state in kv-cache (`deckpv:<previewId>`, 10 minutes):
 * pending when the API queues it, then the worker's result. People are raw
 * ids here; the API turns them into public references for the admin who
 * asked (`adminId`), and nobody else reads it. People who liked the viewer
 * are never listed (only counted, `likersHidden`), and a distance is a band,
 * none for someone who hides theirs; the distance term follows the band.
 */

const entry = z.object({
  u: z.string().regex(/^[1-9][0-9]{0,18}$/),
  score: z.number(),
  /** `dist` is the band's term, null for a hidden distance; `score` is their sum. */
  parts: z.record(z.string(), z.number().nullable()),
  d: z.enum(deckPreviewDistances).nullable(),
  boosted: z.boolean(),
  /** `discovery.giving` (0-1000, 500 at everyone's average); absent in a result stored before it. */
  g: z.number().int().min(0).max(1_000).optional(),
});
export type DeckPreviewStoredEntry = z.infer<typeof entry>;

export const deckPreviewStoredSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), adminId: z.number().int(), userId: z.string() }),
  z.object({ status: z.literal('not_eligible'), adminId: z.number().int(), reason: z.enum(['missing', 'status', 'preferences', 'location', 'basics']) }),
  z.object({ status: z.literal('failed'), adminId: z.number().int() }),
  z.object({
    status: z.literal('ready'),
    adminId: z.number().int(),
    userId: z.string(),
    store: z.enum(['play', 'bazaar', 'none']),
    trial: z.boolean(),
    pool: z.number().int(),
    seenDropped: z.number().int(),
    filteredOut: z.number().int(),
    likersHidden: z.number().int(),
    /** Absent in a result stored before the daily show cap. */
    capped: z.number().int().default(0),
    current: z.array(entry),
    proposed: z.array(entry).nullable(),
  }),
]);
export type DeckPreviewStored = z.infer<typeof deckPreviewStoredSchema>;
