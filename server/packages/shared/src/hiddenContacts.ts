import { z } from 'zod';

/**
 * Hidden from people I know (`/v1/me/hidden-contacts`): a person names phone
 * numbers, and whoever signs in with one of them never sees that person, one
 * way. The switch is app_config `safety.hide`, `GET /v1/config`
 * `hiddenContacts`.
 */

/** The bounds of the switch's numbers: new numbers a day, and numbers in all. */
export const HIDDEN_CONTACTS_BOUNDS = { per_day: { min: 1, max: 100 }, max: { min: 1, max: 1_000 } } as const;
/** The switch without a stored row. */
export const HIDDEN_CONTACTS_DEFAULT = { enabled: true, per_day: 20, max: 300 } as const;

export const hiddenContactsSwitchSchema = z.object({
  enabled: z.boolean(),
  per_day: z.number().int().min(HIDDEN_CONTACTS_BOUNDS.per_day.min).max(HIDDEN_CONTACTS_BOUNDS.per_day.max),
  max: z.number().int().min(HIDDEN_CONTACTS_BOUNDS.max.min).max(HIDDEN_CONTACTS_BOUNDS.max.max),
});
export type HiddenContactsSwitch = z.infer<typeof hiddenContactsSwitchSchema>;
