import { z } from 'zod';

/**
 * The face check: its switch (app_config `profile.face_check`; the app reads
 * `enabled` as `GET /v1/config` `verification.enabled`) and the bounds a
 * clip is held to. The person films their face while making two movements
 * the server picked; a member of the team compares the clip with the
 * approved photos. No machine decides, and the badge is never sold.
 */

/** The bounds of `keep_days`. */
export const FACE_CHECK_KEEP_DAYS = { min: 1, max: 30 } as const;
/** The switch without a stored row. */
export const FACE_CHECK_DEFAULT = { enabled: false, keep_days: 7, super_like: true } as const;

/** The largest clip: ten seconds of the app's recorder, with room. */
export const FACE_CHECK_MAX_BYTES = 2_500_000;
export const FACE_CHECK_MIN_MS = 4_000;
export const FACE_CHECK_MAX_MS = 15_000;
/** The longest side of its picture. */
export const FACE_CHECK_MAX_SIDE = 1_280;

/** The movements one check asks for. */
export const FACE_CHECK_PROMPTS = 2;
/**
 * The checks an account may start within {@link FACE_CHECK_WINDOW_HOURS}.
 * One whose clip could not be read, or that nobody looked at in time, is not counted.
 */
export const FACE_CHECK_STARTS = 3;
export const FACE_CHECK_WINDOW_HOURS = 24;

export const faceCheckSwitchSchema = z.object({
  /** Off: the app hides the check and the "verified only" filter, every route of it answers as one that does not exist, and nothing is prepared or queued. */
  enabled: z.boolean(),
  /** Days after it was sent before a clip nobody looked at is deleted; a decision deletes it at once. */
  keep_days: z.number().int().min(FACE_CHECK_KEEP_DAYS.min).max(FACE_CHECK_KEEP_DAYS.max),
  /** Whether the first yes of an account also brings one super like. */
  super_like: z.boolean(),
});
export type FaceCheckSwitch = z.infer<typeof faceCheckSwitchSchema>;

/**
 * Where a person's check stands, as they are told: `none` (nothing sent, or
 * nobody looked in time), `started` (the clip is not sent yet), `pending`
 * (the team is to look), `verified` (the badge), `refused` (the reason says
 * why) and `lapsed` (the main photo changed since: check again).
 */
export const faceCheckStates = ['none', 'started', 'pending', 'verified', 'refused', 'lapsed'] as const;
export const faceCheckStateSchema = z.enum(faceCheckStates);
export type FaceCheckState = z.infer<typeof faceCheckStateSchema>;
