import { z } from 'zod';

/** The approved photos somebody needs to be shown (`discovery_sync()`, `waits_unseen()`), and the least a profile keeps. */
export const PHOTOS_MIN = 2;

/**
 * The rules of photos the panel sets on the photo queue (app_config
 * `photos.rules`): whether a photo or a profile video may be refused for its
 * dress (`photoRejectReason` `dress`), and how many minutes the oldest photo
 * of the queue may wait before the alert `photos_waiting` is sent.
 */

/** The bounds of `alert_minutes`: a week at most; 0 sends no alert. */
export const PHOTO_ALERT_MINUTES = { min: 0, max: 10_080 } as const;
/** The rules without a stored row; `alert_minutes` also applies to a stored value written without it. */
export const PHOTO_RULES_DEFAULT = { dress: false, alert_minutes: 120 } as const;

export const photoRulesSchema = z.object({
  dress: z.boolean(),
  alert_minutes: z.number().int().min(PHOTO_ALERT_MINUTES.min).max(PHOTO_ALERT_MINUTES.max).default(PHOTO_RULES_DEFAULT.alert_minutes),
});
export type PhotoRules = z.infer<typeof photoRulesSchema>;
