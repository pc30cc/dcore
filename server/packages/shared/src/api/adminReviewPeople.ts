import { z } from 'zod';
import { photoRejectReason, textRejectReason, verificationPrompt, verificationRejectReason } from '../codes.js';
import { FACE_CHECK_PROMPTS } from '../faceCheck.js';
import { localeSchema } from '../locale.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { adminCaughtTextsSchema, adminQueuePersonSchema, adminQueuePhotoSchema, adminQueueVideoSchema } from './adminModeration.js';
import { adminConflictReasons } from './adminProblems.js';
import { adminProfileReviewItemSchema, PROFILE_REVIEW_TEXT_MAX } from './adminSettings.js';
import { adminTextItemSchema, sideEffectsSchema } from './adminUsers.js';
import { httpUrl, idSchema, timeSchema } from './common.js';

/**
 * Judging a person once: everything of one person that waits for a human
 * together, in place of the five queues it would otherwise be met in.
 *
 *   GET  /v1/admin/moderation/people               the people with something waiting, the longest waiting first
 *   POST /v1/admin/moderation/people/{id}/decide   { parts: [{ kind, id, decision, reason? }] }
 *
 * A part names what the admin saw: a photo, a clip and a face check by their
 * id, the words and a new profile by the id this answer gave them, which
 * another edit or another sending changes. The card holds nothing the queues
 * do not show already, but the year of birth and the city.
 */

/** People on one page. */
export const REVIEW_PEOPLE_PAGE = 10;
/** Nine photos, a clip, a face check, the words and the new profile. */
export const REVIEW_PARTS_MAX = 13;

export const adminReviewPartKinds = ['photo', 'video', 'face', 'text', 'profile'] as const;
export type AdminReviewPartKind = (typeof adminReviewPartKinds)[number];

/** A person as the card shows them: the queue's person, the year of birth, the city, since when they are here and their language. */
export const adminReviewPersonSchema = adminQueuePersonSchema.extend({
  /** The year of birth in the Persian and the Gregorian calendar, never the day. */
  birthYear: z.object({ persian: z.number().int(), gregorian: z.number().int() }).nullable(),
  /** The home city's names; null: not known. */
  city: z.partialRecord(localeSchema, z.string()).nullable(),
  joinedAt: timeSchema,
  /** A message to them is written in it. */
  locale: localeSchema,
});
export type AdminReviewPerson = z.infer<typeof adminReviewPersonSchema>;

/** Since when a part waits. The words carry no time of their own: they wait at least since the profile last changed. */
const waits = { at: timeSchema };

export const adminReviewPhotoSchema = adminQueuePhotoSchema
  .pick({ id: true, position: true, modFlags: true, hasFace: true, width: true, height: true, url: true, thumbUrl: true })
  .extend({ kind: z.literal('photo'), ...waits });
export type AdminReviewPhoto = z.infer<typeof adminReviewPhotoSchema>;

export const adminReviewVideoSchema = adminQueueVideoSchema
  .pick({ id: true, modFlags: true, durationMs: true, width: true, height: true, url: true, posterUrl: true })
  .extend({ kind: z.literal('video'), ...waits });
export type AdminReviewVideo = z.infer<typeof adminReviewVideoSchema>;

/** The clip itself comes from `POST /v1/admin/moderation/faces/{id}/clip` (audited), as in the face queue; it is compared with the card's `photos`. */
export const adminReviewFaceSchema = z.object({
  kind: z.literal('face'),
  id: idSchema,
  ...waits,
  /** The movements asked, in this order. */
  prompts: z.array(verificationPrompt.schema).length(FACE_CHECK_PROMPTS),
  durationMs: z.number().int().nullable(),
  /** When the clip is deleted though nobody looked. */
  expiresAt: timeSchema,
});
export type AdminReviewFace = z.infer<typeof adminReviewFaceSchema>;

export const adminReviewTextSchema = adminTextItemSchema
  .pick({ about: true, job: true, textRejectReason: true, prompts: true, opener: true })
  .extend({ kind: z.literal('text'), id: idSchema, ...waits, caught: adminCaughtTextsSchema.optional() });
export type AdminReviewText = z.infer<typeof adminReviewTextSchema>;

/** A new profile waiting to be let in, with what was decided about it before. */
export const adminReviewProfileSchema = adminProfileReviewItemSchema
  .pick({ rounds: true, decision: true })
  .extend({ kind: z.literal('profile'), id: idSchema, ...waits });
export type AdminReviewProfile = z.infer<typeof adminReviewProfileSchema>;

export const adminReviewPartSchema = z.discriminatedUnion('kind', [
  adminReviewPhotoSchema,
  adminReviewVideoSchema,
  adminReviewFaceSchema,
  adminReviewTextSchema,
  adminReviewProfileSchema,
]);
export type AdminReviewPart = z.infer<typeof adminReviewPartSchema>;

export const adminReviewItemSchema = z.object({
  user: adminReviewPersonSchema,
  /** The earliest `at` of the parts. */
  waitingSince: timeSchema,
  /** What waits: photos by position, then the clip, the face check, the words, the new profile. Never empty. */
  parts: z.array(adminReviewPartSchema).min(1),
  /** The photos already approved, the main one first: what the rest is compared with. `url` is 1080 px wide. */
  photos: z.array(z.object({ id: idSchema, position: z.number().int().min(0).max(8), url: httpUrl.optional(), thumbUrl: httpUrl.optional() })),
});
export type AdminReviewItem = z.infer<typeof adminReviewItemSchema>;

export const adminReviewPeopleQuerySchema = pageQuerySchema.extend({ limit: z.coerce.number().int().min(1).max(50).default(REVIEW_PEOPLE_PAGE) });

export const adminReviewPeopleSchema = pageSchema(adminReviewItemSchema).extend({
  /** Everyone waiting, and since when the first of them. */
  waiting: z.number().int().nonnegative(),
  oldestAt: timeSchema.optional(),
});
export type AdminReviewPeople = z.infer<typeof adminReviewPeopleSchema>;

// ─── Deciding ─────────────────────────────────────────────────────────────

/** The pieces of the words one refusal names (none named: every piece that waits); the pieces that wait and are not named are accepted. */
export const adminReviewPiecesSchema = z.strictObject({
  /** The about and the job, which share one state. */
  profile: z.boolean().optional(),
  prompts: z
    .array(z.number().int().min(0).max(2))
    .max(3)
    .refine((list) => new Set(list).size === list.length, 'each position once')
    .optional(),
  opener: z.boolean().optional(),
});
export type AdminReviewPieces = z.infer<typeof adminReviewPiecesSchema>;

const approveOrReject = z.enum(['approve', 'reject']);

/**
 * One press on one part. A refusal carries the queues' own reason; a new
 * profile sent back or refused carries `reasonText`, what the person reads.
 */
export const adminReviewDecisionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('photo'), id: idSchema, decision: approveOrReject, reason: photoRejectReason.schema.optional() }),
  z.strictObject({ kind: z.literal('video'), id: idSchema, decision: approveOrReject, reason: photoRejectReason.schema.optional() }),
  z.strictObject({ kind: z.literal('face'), id: idSchema, decision: approveOrReject, reason: verificationRejectReason.schema.optional() }),
  z.strictObject({ kind: z.literal('text'), id: idSchema, decision: approveOrReject, reason: textRejectReason.schema.optional(), pieces: adminReviewPiecesSchema.optional() }),
  z.strictObject({
    kind: z.literal('profile'),
    id: idSchema,
    decision: z.enum(['approve', 'needs_changes', 'reject']),
    reasonText: z.string().trim().min(1).max(PROFILE_REVIEW_TEXT_MAX).optional(),
  }),
]);
export type AdminReviewDecision = z.infer<typeof adminReviewDecisionSchema>;

/** The parts pressed, each once; what is not named keeps waiting. */
export const adminReviewDecideRequestSchema = z.strictObject({
  parts: z
    .array(adminReviewDecisionSchema)
    .min(1)
    .max(REVIEW_PARTS_MAX)
    .superRefine((parts, ctx) => {
      const seen = new Set<string>();
      parts.forEach((part, index) => {
        const key = `${part.kind}:${part.id}`;
        if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'a part is named once' });
        seen.add(key);
        const word = part.kind === 'profile' ? 'reasonText' : 'reason';
        const given = part.kind === 'profile' ? part.reasonText : part.reason;
        if (part.decision === 'approve' && given !== undefined) ctx.addIssue({ code: 'custom', path: [index, word], message: 'an accepted part has no reason' });
        if (part.decision !== 'approve' && given === undefined) ctx.addIssue({ code: 'custom', path: [index, word], message: 'a refused part names its reason' });
        if (part.kind === 'text' && part.decision === 'approve' && part.pieces !== undefined) {
          ctx.addIssue({ code: 'custom', path: [index, 'pieces'], message: 'pieces belong to a refusal' });
        }
      });
    }),
});
export type AdminReviewDecideRequest = z.infer<typeof adminReviewDecideRequestSchema>;

/**
 * What became of each part: `done` (written, with its audit row), `stale`
 * (somebody decided it or the person changed it meanwhile: nothing is
 * written and their decision stands; `why` says which) or `failed` (nothing
 * of that part is written). One part never undoes another.
 */
export const adminReviewOutcomes = ['done', 'stale', 'failed'] as const;
export const adminReviewResultSchema = z.object({
  kind: z.enum(adminReviewPartKinds),
  id: idSchema,
  outcome: z.enum(adminReviewOutcomes),
  why: z.enum(adminConflictReasons).optional(),
  sideEffects: sideEffectsSchema.optional(),
});
export type AdminReviewResult = z.infer<typeof adminReviewResultSchema>;

/** The parts in the order they were named. */
export const adminReviewDecideSchema = z.object({ results: z.array(adminReviewResultSchema) });
export type AdminReviewDecide = z.infer<typeof adminReviewDecideSchema>;
