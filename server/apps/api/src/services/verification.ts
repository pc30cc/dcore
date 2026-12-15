/**
 * Face verification is not offered: `GET /v1/config` says
 * `verification.enabled` false, and while it is false the
 * verified-profiles-only filter (preferences.flags bit 2) is never stored
 * and always answered as off. Widened to `boolean` so both branches stay checked.
 */
export const FACE_VERIFICATION_ENABLED = false as boolean;
