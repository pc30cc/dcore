import { z } from 'zod';
import type { ControlId } from '../controls.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { permissions, type Permission } from '../permissions.js';
import { CONTROL_CHANGES_MAX, controlIdSchema } from './adminControls.js';
import { adminRefSchema } from './adminUsers.js';
import { idSchema, timeSchema } from './common.js';
import { controlValueSchema } from './controlValue.js';
import { CONTROL_NOTE_MAX } from './limits.js';

/**
 * The history of the control centre (`/v1/admin/changes`): what was
 * published, by whom and when, newest first, and the way back.
 *
 * It is read from the audit log, where each publish leaves one row per
 * setting it moved, all with the same `batch`. A publish is taken back
 * control by control, a setting that holds two parts part by part, and only
 * while nobody changed that part since. Taking back is a publish like any
 * other (`undoes` names the one it took back), so it can be taken back too.
 */

/** What a line of the history is about: controls (with their values and a way back), another setting, or a page with a history of its own. */
export const changeKinds = ['controls', 'setting', 'plans', 'products', 'texts'] as const;
export type ChangeKind = (typeof changeKinds)[number];

/**
 * Whether a part can be taken back: `yes`; `same`, it says that already;
 * `changed`, somebody changed it since; `over`, it would close something for
 * a time that has passed; `gone`, that value does not fit any more.
 */
export const changeWays = ['yes', 'same', 'changed', 'over', 'gone'] as const;
export type ChangeWay = (typeof changeWays)[number];

const endSchema = timeSchema.nullable().optional();

export const adminChangePartSchema = z.object({
  id: controlIdSchema,
  /** Null: the app's own (a picture, sentences). */
  before: controlValueSchema.nullable(),
  after: controlValueSchema.nullable(),
  /** The end each of the two had: a time, or null (until somebody changes it); absent: none was named. */
  untilBefore: endSchema,
  untilAfter: endSchema,
  back: z.enum(changeWays),
  /** The permission a way back needs (null: not changed from the panel). */
  write: z.enum(permissions as [Permission, ...Permission[]]).nullable(),
});
export type AdminChangePart = z.infer<typeof adminChangePartSchema>;

export const adminChangeSchema = z.object({
  /** Names the publish. */
  id: idSchema,
  at: timeSchema,
  /** Null: nobody; the time of a brake or a switch was over. */
  admin: adminRefSchema.nullable(),
  kind: z.enum(changeKinds),
  /** The name it was given when it was published. */
  note: z.string().max(CONTROL_NOTE_MAX).optional(),
  /** `controls` only; empty otherwise. */
  parts: z.array(adminChangePartSchema),
  /** `setting` only: its key. */
  setting: z.string().optional(),
  /** `plans`, `products` and `texts` only: how many saves in a row it stands for, all of one person and day. */
  count: z.number().int().positive().optional(),
  /** What was stored could not be read, and went. */
  mended: z.literal(true).optional(),
  /** The publish this one took back. */
  undoes: idSchema.optional(),
});
export type AdminChange = z.infer<typeof adminChangeSchema>;

/**
 * Of changes read newest first, only the last one of a control can go back:
 * one whose control was changed again since says so, also where that led to
 * the same value.
 */
export function latestGoesBack(changes: readonly AdminChange[]): AdminChange[] {
  const moved = new Set<ControlId>();
  return changes.map((change) => {
    const parts = change.parts.map((part): AdminChangePart => (part.back === 'yes' && moved.has(part.id) ? { ...part, back: 'changed' } : part));
    for (const { id } of parts) moved.add(id);
    return { ...change, parts };
  });
}

export const adminChangesQuerySchema = pageQuerySchema;
export const adminChangePageSchema = pageSchema(adminChangeSchema);
export type AdminChangePage = z.infer<typeof adminChangePageSchema>;

export const adminChangeParamsSchema = z.object({ id: idSchema });
/** What of the publish goes back, all or none. */
export const adminChangeUndoSchema = z.strictObject({
  ids: z
    .array(controlIdSchema)
    .min(1)
    .max(CONTROL_CHANGES_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'each control once'),
});
export type AdminChangeUndo = z.infer<typeof adminChangeUndoSchema>;
export const adminChangeUndoResultSchema = z.object({ change: adminChangeSchema });
export type AdminChangeUndoResult = z.infer<typeof adminChangeUndoResultSchema>;
