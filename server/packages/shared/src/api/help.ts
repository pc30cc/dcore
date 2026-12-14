import { z } from 'zod';
import { helpArticleStatus, helpTopic } from '../codes.js';
import { HELP_LIMITS } from '../help.js';
import { localeSchema } from '../locale.js';
import { adminRefSchema, sideEffectsSchema } from './adminUsers.js';
import { appStoreNameSchema, idSchema, timeSchema } from './common.js';

/**
 * The help page: `GET /v1/help?store=&locale=` (public, no session) and the
 * panel's articles (`/v1/admin/help*`).
 *
 * The public document holds the published articles of that store (or of
 * both) with their text in the language asked for, English when an article
 * has none in it; topics in their codes' order, articles by position; a
 * topic with no article is left out. `v` is the version the ETag names.
 */

export const helpQuerySchema = z.object({
  store: appStoreNameSchema,
  locale: localeSchema,
});
export type HelpQuery = z.infer<typeof helpQuerySchema>;

export const helpArticleSchema = z.object({
  id: z.number().int().positive(),
  question: z.string(),
  /** Plain text; line breaks kept. */
  answer: z.string(),
});
export type HelpArticle = z.infer<typeof helpArticleSchema>;

export const helpTopicSchema = z.object({
  topic: helpTopic.schema,
  articles: z.array(helpArticleSchema),
});
export type HelpTopicEntry = z.infer<typeof helpTopicSchema>;

export const helpDocumentSchema = z.object({
  v: z.number().int().nonnegative(),
  topics: z.array(helpTopicSchema),
});
export type HelpDocument = z.infer<typeof helpDocumentSchema>;

// ─── Panel ────────────────────────────────────────────────────────────────

/**
 * Refused in a question: control characters, line breaks included, and the
 * invisible format characters, ZWNJ and ZWJ aside (Persian words need them).
 */
export const HELP_LINE_REFUSED = /\p{Cc}|(?![\u200c\u200d])\p{Cf}/u;
/** Refused in an answer: as {@link HELP_LINE_REFUSED}, line breaks allowed. */
export const HELP_TEXT_REFUSED = /(?!\n)\p{Cc}|(?![\u200c\u200d])\p{Cf}/u;

/** An article id in a path or an order (`help_articles.id` is an integer column). */
export const HELP_ID_MAX = 2_147_483_647;
export function helpIdFits(id: string): boolean {
  return /^[0-9]{1,10}$/.test(id) && Number(id) >= 1 && Number(id) <= HELP_ID_MAX;
}

/**
 * A language's texts: the question (one line) and its answer (line breaks
 * allowed). Both empty: the language is left out; one of the two empty is
 * refused (`text_pair`).
 */
export const helpTextSchema = z.strictObject({
  question: z
    .string()
    .trim()
    .max(HELP_LIMITS.questionMax)
    .refine((value) => !HELP_LINE_REFUSED.test(value), 'one line, no control or format characters'),
  answer: z
    .string()
    .trim()
    .max(HELP_LIMITS.answerMax)
    .refine((value) => !HELP_TEXT_REFUSED.test(value), 'no control or format characters'),
});
export type HelpText = z.infer<typeof helpTextSchema>;
export const helpTextsSchema = z.partialRecord(localeSchema, helpTextSchema);
export type HelpTexts = z.infer<typeof helpTextsSchema>;

export const adminHelpArticleSchema = z.object({
  id: idSchema,
  rev: z.number().int().positive(),
  topic: helpTopic.schema,
  /** Its place in the topic (lower first). */
  position: z.number().int().nonnegative(),
  /** The build that shows it; null: both. */
  store: appStoreNameSchema.nullable(),
  status: helpArticleStatus.schema,
  texts: helpTextsSchema,
  createdAt: timeSchema,
  updatedAt: timeSchema,
  createdBy: adminRefSchema.nullable(),
  updatedBy: adminRefSchema.nullable(),
});
export type AdminHelpArticle = z.infer<typeof adminHelpArticleSchema>;

export const adminHelpSummarySchema = z.object({
  id: idSchema,
  rev: z.number().int().positive(),
  topic: helpTopic.schema,
  position: z.number().int().nonnegative(),
  store: appStoreNameSchema.nullable(),
  status: helpArticleStatus.schema,
  /** The question in each language it is written in. */
  questions: z.partialRecord(localeSchema, z.string()),
  updatedAt: timeSchema,
});
export type AdminHelpSummary = z.infer<typeof adminHelpSummarySchema>;

/** Every article (or those of a topic, a status), by topic then position. */
export const adminHelpListSchema = z.object({
  items: z.array(adminHelpSummarySchema),
  /** Published articles in all, and how many may be. */
  published: z.number().int().nonnegative(),
  publishedMax: z.number().int().positive(),
});
export type AdminHelpList = z.infer<typeof adminHelpListSchema>;

export const adminHelpListQuerySchema = z.object({
  topic: helpTopic.schema.optional(),
  status: helpArticleStatus.schema.optional(),
});
export type AdminHelpListQuery = z.infer<typeof adminHelpListQuerySchema>;

export const adminHelpParamsSchema = z.object({ id: idSchema });

/** A new draft (at the end of its topic). */
export const adminHelpCreateSchema = z.strictObject({
  topic: helpTopic.schema,
  store: appStoreNameSchema.nullable().optional(),
  texts: helpTextsSchema.optional(),
});
export type AdminHelpCreate = z.infer<typeof adminHelpCreateSchema>;

/** A change at the article's rev: the fields sent replace the stored ones (a new topic puts it at that topic's end). */
export const adminHelpUpdateSchema = z.strictObject({
  baseRev: z.number().int().positive(),
  topic: helpTopic.schema.optional(),
  store: appStoreNameSchema.nullable().optional(),
  texts: helpTextsSchema.optional(),
});
export type AdminHelpUpdate = z.infer<typeof adminHelpUpdateSchema>;

export const adminHelpRevSchema = z.strictObject({ baseRev: z.number().int().positive() });

/** A topic's whole order: every article of the topic, drafts included, once each. */
export const adminHelpOrderSchema = z.strictObject({
  topic: helpTopic.schema,
  ids: z
    .array(idSchema)
    .min(1)
    .max(HELP_LIMITS.listMax)
    .refine((ids) => new Set(ids).size === ids.length, 'an article is listed twice'),
});
export type AdminHelpOrder = z.infer<typeof adminHelpOrderSchema>;

export const adminHelpResultSchema = z.object({ article: adminHelpArticleSchema, sideEffects: sideEffectsSchema.optional() });
export const adminHelpOrderResultSchema = z.object({ items: z.array(adminHelpSummarySchema), sideEffects: sideEffectsSchema });
