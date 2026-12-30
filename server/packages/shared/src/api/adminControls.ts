import { z } from 'zod';
import { brakeTimes } from '../controlEnds.js';
import { brakeIds, controlIds, type ControlId } from '../controls.js';
import { localeSchema } from '../locale.js';
import { permissions, type Permission } from '../permissions.js';
import { adminRefSchema } from './adminUsers.js';
import { settingsVersionSchema } from './adminSettings.js';
import { idSchema, timeSchema } from './common.js';
import { controlValueSchema } from './controlValue.js';
import { CONTROL_NOTE_MAX } from './limits.js';

/**
 * The control centre (`/v1/admin/controls`): every control of the app with
 * what the phones follow now, and one write for all that was changed on the
 * page. Each change names the version its control was read at and is refused
 * with 409 `settings_changed` when somebody else saved it meanwhile, then
 * nothing of the write is kept.
 *
 * The brakes (`/v1/admin/brakes`): what can be closed in ten seconds, for a
 * time that is chosen beforehand. A brake is never refused because somebody
 * else was faster: the last word counts.
 */

export const controlIdSchema = z.enum(controlIds as [ControlId, ...ControlId[]]);

export const adminControlSchema = z.object({
  id: controlIdSchema,
  /** What the phones follow; null: the app's own (a picture, sentences). */
  value: controlValueSchema.nullable(),
  /** Whether it says something else than the app's own. */
  changed: z.boolean(),
  /** When it goes back to the app's own by itself; absent: it stands. */
  until: timeSchema.optional(),
  /** Of the row it lies in: two parts of one setting share it. */
  version: settingsVersionSchema,
  /** The permission a change needs (null: not changed from the panel). */
  write: z.enum(permissions as [Permission, ...Permission[]]).nullable(),
  updatedAt: timeSchema.nullable(),
  updatedBy: adminRefSchema.nullable(),
});
export type AdminControl = z.infer<typeof adminControlSchema>;

export const adminControlListSchema = z.object({ items: z.array(adminControlSchema) });
export type AdminControlList = z.infer<typeof adminControlListSchema>;

/** Changes one write may carry. */
export const CONTROL_CHANGES_MAX = 60;

export const adminControlChangeSchema = z.strictObject({
  id: controlIdSchema,
  /** Null: back to the app's own. */
  value: controlValueSchema.nullable(),
  baseVersion: settingsVersionSchema,
  /** A switch off its own value only: when it goes back by itself. Absent: it stands until somebody changes it. */
  until: timeSchema.optional(),
});
export type AdminControlChange = z.infer<typeof adminControlChangeSchema>;

export { CONTROL_NOTE_MAX } from './limits.js';
/** A name for a publish, in the history's list. */
export const controlNoteSchema = z.string().trim().min(1).max(CONTROL_NOTE_MAX);

export const adminControlsUpdateSchema = z.strictObject({
  changes: z.array(adminControlChangeSchema).min(1).max(CONTROL_CHANGES_MAX),
  note: controlNoteSchema.optional(),
});
export type AdminControlsUpdate = z.infer<typeof adminControlsUpdateSchema>;

/** What a write answers: the controls it was about, and its place in the history (null: nothing had to change). */
export const adminControlsResultSchema = adminControlListSchema.extend({ change: idSchema.nullable() });
export type AdminControlsResult = z.infer<typeof adminControlsResultSchema>;

/** Puts controls whose stored value cannot be read back on the app's own; one that can be read is left alone. */
export const adminControlsMendSchema = z.strictObject({ ids: z.array(controlIdSchema).min(1).max(CONTROL_CHANGES_MAX) });

// ─── The brakes ─────────────────────────────────────────────────────────────

export const brakeIdSchema = z.enum(brakeIds);

export const adminBrakeSchema = z.object({
  id: brakeIdSchema,
  closed: z.boolean(),
  /** When it opens by itself; null: it is open, or stays closed until somebody opens it. */
  until: timeSchema.nullable(),
  /** Since when it is closed, and who closed it; null: it is open, or that is not known. */
  since: timeSchema.nullable(),
  closedBy: adminRefSchema.nullable(),
});
export type AdminBrake = z.infer<typeof adminBrakeSchema>;

/** The words on the closed app's page, per language; a language without them shows the app's own. */
export const brakeMessageSchema = z.partialRecord(localeSchema, z.string().max(500));

export const adminBrakeListSchema = z.object({
  /** The server's clock, which the times above are said by. */
  at: timeSchema,
  items: z.array(adminBrakeSchema),
  message: brakeMessageSchema,
  /** The sign-in codes that go out whatever is closed, at most: in a day to one number, and in an hour to all the numbers of Iran. */
  codes: z.object({ numberDaily: z.number().int().nonnegative(), iranHourly: z.number().int().nonnegative() }),
  /** Whether the hourly reminder of a closed one can be sent: a channel for alerts is set up. */
  reminds: z.boolean(),
});
export type AdminBrakeList = z.infer<typeof adminBrakeListSchema>;

const eachOnce = <T>(ids: readonly T[]) => new Set(ids).size === ids.length;

export const adminBrakesCloseSchema = z.strictObject({
  ids: z.array(brakeIdSchema).min(1).max(brakeIds.length).refine(eachOnce, 'each brake once'),
  /** One that is closed already takes this time instead of the one it had. */
  for: z.enum(brakeTimes),
  /** With `app.closed` only: new words for the closed page, the languages named and no other. */
  message: brakeMessageSchema.optional(),
});
export type AdminBrakesClose = z.infer<typeof adminBrakesCloseSchema>;

export const adminBrakesOpenSchema = z.strictObject({ ids: z.array(brakeIdSchema).min(1).max(brakeIds.length).refine(eachOnce, 'each brake once') });
export type AdminBrakesOpen = z.infer<typeof adminBrakesOpenSchema>;

export const adminBrakesResultSchema = adminBrakeListSchema.extend({ change: idSchema.nullable() });
export type AdminBrakesResult = z.infer<typeof adminBrakesResultSchema>;
