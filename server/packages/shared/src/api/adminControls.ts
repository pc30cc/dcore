import { z } from 'zod';
import { controlIds, type ControlId } from '../controls.js';
import { permissions, type Permission } from '../permissions.js';
import { adminRefSchema } from './adminUsers.js';
import { settingsVersionSchema } from './adminSettings.js';
import { timeSchema } from './common.js';
import { controlValueSchema } from './controlValue.js';

/**
 * The control centre (`/v1/admin/controls`): every control of the app with
 * what the phones follow now, and one write for all that was changed on the
 * page. Each change names the version its control was read at and is refused
 * with 409 `settings_changed` when somebody else saved it meanwhile, then
 * nothing of the write is kept.
 */

export const controlIdSchema = z.enum(controlIds as [ControlId, ...ControlId[]]);

export const adminControlSchema = z.object({
  id: controlIdSchema,
  /** What the phones follow; null: the app's own (a picture, sentences). */
  value: controlValueSchema.nullable(),
  /** Whether it says something else than the app's own. */
  changed: z.boolean(),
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
});
export type AdminControlChange = z.infer<typeof adminControlChangeSchema>;

export const adminControlsUpdateSchema = z.strictObject({ changes: z.array(adminControlChangeSchema).min(1).max(CONTROL_CHANGES_MAX) });
export type AdminControlsUpdate = z.infer<typeof adminControlsUpdateSchema>;
