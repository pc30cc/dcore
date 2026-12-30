import { z } from 'zod';
import { appStores, fieldType, promptKind } from '../codes.js';
import { localeSchema } from '../locale.js';
import { cursorSchema, pageQuerySchema, pageSchema } from '../pagination.js';
import { appTextGroups, TEXT_KEY_PATTERN, textCounts } from '../texts.js';
import { timeSchema } from './common.js';
import { adminRefSchema, sideEffectsSchema } from './adminUsers.js';

/**
 * The admin panel's content routes: the profile field catalogue
 * (`/v1/admin/fields*`), the prompt catalogue (`/v1/admin/prompts*`) and
 * the text overrides (`/v1/admin/i18n*`). Field and prompt ids are the
 * catalogues' small integers, as `GET /v1/config` and `GET /v1/me` carry
 * them. Bodies are strict.
 *
 * Edits of a field or a prompt name the revision they were made on
 * (`baseRev`); another admin's save in between answers 409 with the reason
 * `stale`. A field's key, type and an existing "sensitive" are fixed once
 * saved; a private field never becomes public; options are turned off,
 * never removed.
 */

export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const fieldKeySchema = z.string().regex(FIELD_KEY_PATTERN, 'a-z, 0-9 and _, starting with a letter, 2-40 characters');
export const FIELD_LABEL_MAX = 60;
export const FIELD_OPTION_MAX = 60;
export const PROMPT_TEXT_MAX = 120;
export const FIELDS_MAX = 200;
export const PROMPTS_MAX = 500;
export const FIELD_OPTIONS_MAX = 100;
export const FIELD_OPTION_ID_MAX = 255;
export const FIELD_MAX_CHOICES = 30;
/** A number field's range stays within this, both ways. */
export const FIELD_NUMBER_LIMIT = 1_000_000;
/** Filter places (`discovery.attrs` slot * 256 + option): assigned once per choice field, never reused. */
export const FILTER_SLOTS = 127;
export const fieldUnits = ['cm'] as const;
export const fieldUnitSchema = z.enum(fieldUnits);

/** A text people read: trimmed, no control characters. */
function text(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, 'must not contain control characters');
}

/** Texts per locale; a Persian or an English one is required (the fallbacks every reader uses). */
function localizedText(max: number) {
  return z
    .strictObject({ fa: text(max).optional(), en: text(max).optional(), tr: text(max).optional() })
    .refine((t) => t.fa !== undefined || t.en !== undefined, { message: 'a Persian or an English text is required' });
}

const localizedOut = z.object({ fa: z.string().optional(), en: z.string().optional(), tr: z.string().optional() });
export type LocalizedTexts = z.infer<typeof localizedOut>;

export const catalogIdSchema = z.coerce.number().int().min(1).max(32_767);
export const adminCatalogParamsSchema = z.object({ id: catalogIdSchema });

// ─── Fields ──────────────────────────────────────────────────────────────

export const adminFieldOptionSchema = z.object({ id: z.number().int().min(1).max(FIELD_OPTION_ID_MAX), labels: localizedOut, active: z.boolean() });

export const adminFieldSchema = z.object({
  id: z.number().int().positive(),
  key: z.string(),
  kind: fieldType.schema,
  labels: localizedOut,
  /** In order; [] for kinds without options. */
  options: z.array(adminFieldOptionSchema),
  maxChoices: z.number().int().nullable(),
  min: z.number().int().nullable(),
  max: z.number().int().nullable(),
  unit: fieldUnitSchema.nullable(),
  /** The deck's height filter reads this field. */
  heightFilter: z.boolean(),
  required: z.boolean(),
  public: z.boolean(),
  filterable: z.boolean(),
  premiumFilter: z.boolean(),
  sensitive: z.boolean(),
  /** Answers of people without the sensitive-fields consent are still being deleted (after the field became sensitive). */
  purging: z.boolean(),
  active: z.boolean(),
  sort: z.number().int(),
  rev: z.number().int().positive(),
  updatedAt: timeSchema,
  updatedBy: adminRefSchema.nullable(),
});
export type AdminField = z.infer<typeof adminFieldSchema>;

export const adminFieldListSchema = z.object({ items: z.array(adminFieldSchema) });

const numberLimit = z.number().int().min(-FIELD_NUMBER_LIMIT).max(FIELD_NUMBER_LIMIT);

export const adminFieldCreateSchema = z.strictObject({
  key: fieldKeySchema,
  kind: fieldType.schema,
  labels: localizedText(FIELD_LABEL_MAX),
  options: z
    .array(z.strictObject({ labels: localizedText(FIELD_OPTION_MAX), active: z.boolean().optional() }))
    .max(FIELD_OPTIONS_MAX)
    .optional(),
  maxChoices: z.number().int().min(1).max(FIELD_MAX_CHOICES).optional(),
  min: numberLimit.optional(),
  max: numberLimit.optional(),
  unit: fieldUnitSchema.nullable().optional(),
  heightFilter: z.boolean().optional(),
  required: z.boolean().optional(),
  public: z.boolean().optional(),
  filterable: z.boolean().optional(),
  premiumFilter: z.boolean().optional(),
  sensitive: z.boolean().optional(),
  active: z.boolean().optional(),
});
export type AdminFieldCreate = z.infer<typeof adminFieldCreateSchema>;

export const adminFieldUpdateSchema = z.strictObject({
  baseRev: z.number().int().positive(),
  labels: localizedText(FIELD_LABEL_MAX).optional(),
  /** The whole ordered list: every existing id present (turned off, never removed); entries without an id are new. */
  options: z
    .array(z.strictObject({ id: z.number().int().min(1).max(FIELD_OPTION_ID_MAX).optional(), labels: localizedText(FIELD_OPTION_MAX), active: z.boolean() }))
    .max(FIELD_OPTIONS_MAX)
    .optional(),
  maxChoices: z.number().int().min(1).max(FIELD_MAX_CHOICES).optional(),
  min: numberLimit.nullable().optional(),
  max: numberLimit.nullable().optional(),
  unit: fieldUnitSchema.nullable().optional(),
  heightFilter: z.boolean().optional(),
  required: z.boolean().optional(),
  public: z.boolean().optional(),
  filterable: z.boolean().optional(),
  premiumFilter: z.boolean().optional(),
  /** Only ever from false to true: the answers of people without the sensitive-fields consent are then deleted. */
  sensitive: z.boolean().optional(),
  active: z.boolean().optional(),
});
export type AdminFieldUpdate = z.infer<typeof adminFieldUpdateSchema>;

export const adminFieldResultSchema = z.object({ field: adminFieldSchema, sideEffects: sideEffectsSchema });

export const adminCatalogOrderSchema = z.strictObject({
  ids: z
    .array(z.number().int().min(1).max(32_767))
    .min(1)
    .max(PROMPTS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'ids must be unique' }),
});

export const adminFieldOrderResultSchema = adminFieldListSchema.extend({ sideEffects: sideEffectsSchema });

export const adminResyncResultSchema = z.object({ sideEffects: sideEffectsSchema });

/**
 * A count the panel names in a confirm. `estimate`: read from the planner's
 * statistics ("about"); `capped`: counting stopped at `count` ("more than").
 */
export const adminCountSchema = z.object({ count: z.number().int().min(0), estimate: z.boolean(), capped: z.boolean() });

/**
 * What a change to the field would cost, for the panel's confirms: the
 * people in decks whose filter row and card are rebuilt (turning off,
 * making private), and the answers that making it sensitive deletes (those
 * of people without the sensitive-fields consent).
 */
export const adminFieldImpactSchema = z.object({
  listed: adminCountSchema,
  answers: adminCountSchema,
  withoutConsent: adminCountSchema,
});
export type AdminFieldImpact = z.infer<typeof adminFieldImpactSchema>;

// ─── Prompts ─────────────────────────────────────────────────────────────

export const adminPromptSchema = z.object({
  id: z.number().int().positive(),
  kind: promptKind.schema,
  texts: localizedOut,
  active: z.boolean(),
  sort: z.number().int(),
  rev: z.number().int().positive(),
  updatedAt: timeSchema,
  updatedBy: adminRefSchema.nullable(),
});
export type AdminPrompt = z.infer<typeof adminPromptSchema>;

export const adminPromptListSchema = z.object({ items: z.array(adminPromptSchema) });

export const adminPromptCreateSchema = z.strictObject({
  texts: localizedText(PROMPT_TEXT_MAX),
  active: z.boolean().optional(),
  /** How it is answered: `text` (the default) or `voice` (a recording, up to 30 s); fixed once created. */
  kind: promptKind.schema.optional(),
});

export const adminPromptUpdateSchema = z.strictObject({
  baseRev: z.number().int().positive(),
  texts: localizedText(PROMPT_TEXT_MAX).optional(),
  active: z.boolean().optional(),
});

export const adminPromptResultSchema = z.object({ prompt: adminPromptSchema, sideEffects: sideEffectsSchema });
/** What turning a prompt off costs, for the panel's confirm: the people in decks whose cached cards are rebuilt. */
export const adminPromptImpactSchema = z.object({ listed: adminCountSchema });
export type AdminPromptImpact = z.infer<typeof adminPromptImpactSchema>;
export const adminPromptOrderResultSchema = adminPromptListSchema.extend({ sideEffects: sideEffectsSchema });

// ─── The starter list ────────────────────────────────────────────────────

/**
 * `POST /v1/admin/fields/starter`: the starter fields and prompts added (the
 * fields in the catalogue's order), and what was left out: the keys of the
 * starter fields not added (a field with the key or the height column
 * exists, no filter place is free, or the catalogue is full) and the number
 * of starter prompts not added (the prompt catalogue holds prompts).
 */
export const adminStarterResultSchema = z.object({
  fields: z.array(adminFieldSchema),
  prompts: z.array(adminPromptSchema),
  skipped: z.object({ fields: z.array(z.string()), prompts: z.number().int().min(0) }),
  sideEffects: sideEffectsSchema,
});
export type AdminStarterResult = z.infer<typeof adminStarterResultSchema>;

// ─── App texts ───────────────────────────────────────────────────────────

export const appTextGroupSchema = z.enum(appTextGroups);
export const appTextKeySchema = z.string().regex(TEXT_KEY_PATTERN, 'not a text key');

export const adminAppTextListQuerySchema = pageQuerySchema.extend({
  locale: localeSchema,
  q: z.string().trim().min(1).max(100).optional(),
  group: appTextGroupSchema.optional(),
  changed: z.enum(['true']).optional(),
});

const textOverrideSchema = z.object({ value: z.string(), updatedAt: timeSchema, updatedBy: adminRefSchema.nullable() });
const storeOf = <T extends z.ZodType>(schema: T) => z.object(Object.fromEntries(appStores.map((s) => [s, schema.optional()])) as Record<(typeof appStores)[number], z.ZodOptional<T>>);

export const adminAppTextSchema = z.object({
  /** The key an override of every build is stored under (`app.<name>`, `push.match.title`). */
  key: z.string(),
  group: appTextGroupSchema,
  source: z.enum(['app', 'server']),
  /** The only build that has the text, when one alone has it. */
  flavor: z.enum(appStores).nullable(),
  /** The default in this language (null: an override whose key this server does not know). */
  default: z.string().nullable(),
  /** A build's own default where it differs from `default` (app texts). */
  storeDefaults: storeOf(z.string()),
  override: textOverrideSchema.nullable(),
  /** Overrides for one build only (`app.<store>.<name>`): they win over `override` there. */
  storeOverrides: storeOf(textOverrideSchema),
  /** What an override may use: the default's format specifiers (`%1$s`) and placeholders (`{name}`, `{appName}`), no others. Texts that must keep theirs are locked. */
  placeholders: z.array(z.string()),
  max: z.number().int().positive(),
  /** Never overridden: consent, legal, deletion and payment terms. */
  locked: z.boolean(),
  /**
   * A sentence with a number, which its override keeps: its words for any
   * number (`other`), or for one (`one`: listed only in a language that words
   * one another way). null: a text without a number.
   */
  count: z.enum(textCounts).nullable(),
});
export type AdminAppText = z.infer<typeof adminAppTextSchema>;

export const adminAppTextPageSchema = pageSchema(adminAppTextSchema);

export const adminAppTextParamsSchema = z.object({ locale: localeSchema, key: appTextKeySchema });
export const adminAppTextSetSchema = z.strictObject({ value: z.string().max(4_000) });
export const adminAppTextResultSchema = z.object({ text: adminAppTextSchema, sideEffects: sideEffectsSchema });

export const adminAppTextHistoryQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminAppTextChangeSchema = z.object({
  id: z.string(),
  at: timeSchema,
  admin: adminRefSchema.nullable(),
  action: z.enum(['app_text.set', 'app_text.reset']),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export const adminAppTextHistorySchema = pageSchema(adminAppTextChangeSchema);
