import { z } from 'zod';
import { socialPlanStatus, textRejectReason } from '../codes.js';
import { SOCIAL_LIMITS, socialTilesTemplateValid } from '../growth.js';
import { localeSchema } from '../locale.js';
import { settingsVersionSchema } from './adminSettings.js';
import { sideEffectsSchema } from './adminUsers.js';
import { dateSchema, idSchema, timeSchema } from './common.js';
import {
  SOCIAL_LINE_MAX,
  SOCIAL_PLAN_CAPACITY_MAX,
  SOCIAL_PLAN_NOTE_MAX,
  SOCIAL_PLAN_TITLE_MAX,
  SOCIAL_PURPOSE_MAX,
  socialPurposeIdSchema,
} from './socialMode.js';

/**
 * The panel's social mode: the settings (`/v1/admin/social/settings`), the
 * counts of a range of UTC days (`/v1/admin/social/stats`) and a person's
 * social profile and plans on their page (`/v1/admin/users/{id}/social`,
 * with `POST …/social/clear-line` and `POST …/social/plans/{planId}/remove`).
 */

export const adminSocialPurposeSchema = z.strictObject({
  id: socialPurposeIdSchema,
  /** A turned-off purpose is not offered and not kept on a new save of a profile. */
  enabled: z.boolean(),
  /** Its label per language; at least one. A language without one reads the English, else the first. */
  label: z
    .partialRecord(localeSchema, z.string().trim().min(1).max(SOCIAL_LIMITS.labelMax))
    .refine((labels) => Object.keys(labels).length > 0, 'a purpose needs a label'),
});
export type AdminSocialPurpose = z.infer<typeof adminSocialPurposeSchema>;

export const adminSocialMapSchema = z.strictObject({
  /** An https URL template with `{z}`, `{x}` and `{y}` once each, and optionally `{s}`. */
  tiles: z.string().trim().max(SOCIAL_LIMITS.tilesMax).refine(socialTilesTemplateValid, 'must be an https template with {z}, {x} and {y}'),
  attribution: z.string().trim().min(1).max(SOCIAL_LIMITS.attributionMax),
  maxZoom: z.number().int().min(SOCIAL_LIMITS.maxZoomMin).max(SOCIAL_LIMITS.maxZoomMax),
});
export type AdminSocialMap = z.infer<typeof adminSocialMapSchema>;

const settingsFields = {
  enabled: z.boolean(),
  purposes: z
    .array(adminSocialPurposeSchema)
    .max(SOCIAL_LIMITS.purposesMax)
    .refine((list) => new Set(list.map((p) => p.id)).size === list.length, 'a purpose id is used twice'),
  /** Null: no map, the list only. */
  map: adminSocialMapSchema.nullable(),
  dailyWaves: z.number().int().min(SOCIAL_LIMITS.dailyWavesMin).max(SOCIAL_LIMITS.dailyWavesMax),
  listRadiusKm: z.number().int().min(SOCIAL_LIMITS.listRadiusMinKm).max(SOCIAL_LIMITS.listRadiusMaxKm),
};

/** Plans: the switch (only with social mode's), the open plans one host may have, the requests to join one person may send a UTC day. */
export const adminSocialPlansSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  maxOpen: z.number().int().min(SOCIAL_LIMITS.plansMaxOpenMin).max(SOCIAL_LIMITS.plansMaxOpenMax),
  dailyRequests: z.number().int().min(SOCIAL_LIMITS.planRequestsMin).max(SOCIAL_LIMITS.planRequestsMax),
});
export type AdminSocialPlansSettings = z.infer<typeof adminSocialPlansSettingsSchema>;

export const adminSocialSettingsSchema = z.object({ version: settingsVersionSchema, ...settingsFields, plans: adminSocialPlansSettingsSchema });
export type AdminSocialSettings = z.infer<typeof adminSocialSettingsSchema>;

/** `plans` left out keeps the stored ones. */
export const adminSocialSettingsUpdateSchema = z.strictObject({
  baseVersion: settingsVersionSchema,
  ...settingsFields,
  plans: adminSocialPlansSettingsSchema.optional(),
});
export type AdminSocialSettingsUpdate = z.infer<typeof adminSocialSettingsUpdateSchema>;

/** A range of UTC days, both included (at most `SOCIAL_LIMITS.statsMaxDays`). */
export const adminSocialStatsQuerySchema = z.object({ from: dateSchema, to: dateSchema });
export type AdminSocialStatsQuery = z.infer<typeof adminSocialStatsQuerySchema>;

export const adminSocialStatsSchema = z.object({
  from: dateSchema,
  to: dateSchema,
  /**
   * Per day: `members`, the people in social mode as the map's last snapshot
   * of that day counted them (null for a day without one); `waves`, waves
   * sent; `chats`, conversations opened by two waves; `plans`, plans
   * posted; `requests`, requests to join sent; `accepted`, requests the
   * hosts accepted.
   */
  days: z.array(
    z.object({
      day: dateSchema,
      members: z.number().int().min(0).nullable(),
      waves: z.number().int().min(0),
      chats: z.number().int().min(0),
      plans: z.number().int().min(0),
      requests: z.number().int().min(0),
      accepted: z.number().int().min(0),
    }),
  ),
  totals: z.object({
    waves: z.number().int().min(0),
    chats: z.number().int().min(0),
    plans: z.number().int().min(0),
    requests: z.number().int().min(0),
    accepted: z.number().int().min(0),
  }),
  /** The people in social mode now, and of those the ones on the map (the last snapshot; null before the first). */
  now: z.object({ members: z.number().int().min(0), onMap: z.number().int().min(0), at: timeSchema }).nullable(),
});
export type AdminSocialStats = z.infer<typeof adminSocialStatsSchema>;

/** A plan a person hosts, as the panel reads it: `ended` once 6 h past its start, `removed` by the team (with the reason). */
export const adminSocialPlanSchema = z.object({
  id: idSchema,
  purpose: socialPurposeIdSchema,
  title: z.string().min(1).max(SOCIAL_PLAN_TITLE_MAX),
  note: z.string().min(1).max(SOCIAL_PLAN_NOTE_MAX).optional(),
  startsAt: timeSchema,
  createdAt: timeSchema,
  capacity: z.number().int().min(1).max(SOCIAL_PLAN_CAPACITY_MAX),
  going: z.number().int().min(0),
  status: socialPlanStatus.schema,
  /** Requests waiting for the host's answer, and all requests (withdrawn ones not counted). */
  pending: z.number().int().min(0),
  requests: z.number().int().min(0),
  removeReason: textRejectReason.schema.optional(),
});
export type AdminSocialPlan = z.infer<typeof adminSocialPlanSchema>;

/** A person's social profile as the panel reads it; `profile` null when they never opened social mode. */
export const adminUserSocialSchema = z.object({
  profile: z
    .object({
      on: z.boolean(),
      purposes: z.array(socialPurposeIdSchema).max(SOCIAL_PURPOSE_MAX),
      line: z.string().min(1).max(SOCIAL_LINE_MAX).nullable(),
      onMap: z.boolean(),
      updatedAt: timeSchema,
      /** The line was cleared by the team for this reason (until the person writes another). */
      lineRejectReason: textRejectReason.schema.optional(),
    })
    .nullable(),
  /** Whether the person is listed (on, a purpose, the photos, a place, not hidden by the visibility rules). */
  listed: z.boolean(),
  wavesSent: z.number().int().min(0),
  wavesReceived: z.number().int().min(0),
  /** The plans the person hosts (deleted 30 days after their end), the newest start first, at most `SOCIAL_LIMITS.plansMineMax`. */
  plans: z.array(adminSocialPlanSchema),
});
export type AdminUserSocial = z.infer<typeof adminUserSocialSchema>;

export const adminSocialLineClearSchema = z.strictObject({ reason: textRejectReason.schema });
export type AdminSocialLineClear = z.infer<typeof adminSocialLineClearSchema>;

/** The person's social mode after the line was cleared, and whether the app side followed. */
export const adminSocialLineClearResultSchema = z.object({ social: adminUserSocialSchema, sideEffects: sideEffectsSchema });
export type AdminSocialLineClearResult = z.infer<typeof adminSocialLineClearResultSchema>;

export const adminSocialPlanRemoveSchema = z.strictObject({ reason: textRejectReason.schema });
export type AdminSocialPlanRemove = z.infer<typeof adminSocialPlanRemoveSchema>;

/** The person's social mode after a plan was removed, and whether the app side followed (the guests and the host told). */
export const adminSocialPlanRemoveResultSchema = z.object({ social: adminUserSocialSchema, sideEffects: sideEffectsSchema });
export type AdminSocialPlanRemoveResult = z.infer<typeof adminSocialPlanRemoveResultSchema>;
