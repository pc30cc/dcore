import { z } from 'zod';

/**
 * The poems of the app (`app_config` `app.poems`, `GET /v1/config` `poems`).
 * The app carries the poems themselves; the panel only says where they are
 * shown. Which ghazal somebody got stays on their phone.
 */
export const poemsSettingSchema = z.strictObject({
  /** The day's ghazal of Hafez, on Home. */
  daily: z.boolean(),
  /** One couplet the two of a match have in common, at the match and at the head of their chat. */
  couplet: z.boolean(),
});
export type PoemsSetting = z.infer<typeof poemsSettingSchema>;

export const POEMS_DEFAULT: PoemsSetting = { daily: true, couplet: true };
