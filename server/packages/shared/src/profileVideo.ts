import { z } from 'zod';

/**
 * The profile's short video: its switch (app_config `profile.video`,
 * `GET /v1/config` `profileVideo`) and the bounds an upload is held to.
 * The length bound follows the switch's `maxSeconds`, with one second of
 * slack for a recorder's rounding; the file the server writes is cut to
 * `maxSeconds`.
 */

/** The bounds of `maxSeconds`. */
export const PROFILE_VIDEO_MAX_SECONDS = { min: 5, max: 30 } as const;
/** The switch without a stored row. */
export const PROFILE_VIDEO_DEFAULT = { enabled: false, maxSeconds: 15 } as const;

/** The largest upload: 25 MiB. */
export const PROFILE_VIDEO_MAX_BYTES = 26_214_400;
export const PROFILE_VIDEO_MIN_MS = 1_000;
/** Accepted beyond `maxSeconds` in a declared or probed length. */
export const PROFILE_VIDEO_SLACK_MS = 1_000;

/** The longest declared length while the switch allows `maxSeconds`. */
export function profileVideoMaxMs(maxSeconds: number): number {
  return maxSeconds * 1_000 + PROFILE_VIDEO_SLACK_MS;
}

export const profileVideoSwitchSchema = z.object({
  enabled: z.boolean(),
  maxSeconds: z.number().int().min(PROFILE_VIDEO_MAX_SECONDS.min).max(PROFILE_VIDEO_MAX_SECONDS.max),
});
export type ProfileVideoSwitch = z.infer<typeof profileVideoSwitchSchema>;
