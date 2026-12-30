import { z } from 'zod';
import { referralQualifyModes } from '../growth.js';
import { timeSchema, walletItemSchema } from './common.js';

/**
 * Invites (`GET /v1/me/referral`, `POST /v1/me/referral/claim`). A code is 8
 * characters of Crockford's base32 without the letters that read as others
 * (no 0, 1, I, L, O or U), made the first time the account reads its invite;
 * the link is `https://<links host>/i/<code>`. Both people get their reward
 * once the invited person qualifies.
 */

export const REFERRAL_CODE_PATTERN = /^[2-9A-HJKMNP-TV-Z]{8}$/;
export const referralCodeSchema = z.string().regex(REFERRAL_CODE_PATTERN, 'must be an invite code');

export const referralRewardSchema = z.object({
  item: walletItemSchema,
  quantity: z.number().int().min(1).max(10),
});
export type ReferralReward = z.infer<typeof referralRewardSchema>;

export const referralInfoSchema = z.object({
  enabled: z.boolean(),
  code: referralCodeSchema,
  link: z.url({ protocol: /^https$/ }),
  /** People who joined with this account's code. */
  invited: z.number().int().min(0),
  /** Of those, the ones whose reward was given. */
  rewarded: z.number().int().min(0),
  /**
   * Of those, the ones who have yet to qualify (`qualify`). Someone who never
   * will, for a reason the inviter is not told, is counted here until their
   * claim would have run out.
   */
  waiting: z.number().int().min(0),
  /** What an invited person needs before the rewards are given: a photo approved, or the face check's badge as well. */
  qualify: z.enum(referralQualifyModes),
  rewards: z.object({ inviter: referralRewardSchema, invitee: referralRewardSchema }),
  /** The inviter's reward comes at most `limit` times in any 30 days: how many came in the last 30, and, once that is all of them, when there is room for the next. */
  month: z.object({ limit: z.number().int().min(1), given: z.number().int().min(0), opensAt: timeSchema.optional() }),
  /** While this account may still claim someone's code and has not. */
  claimUntil: timeSchema.optional(),
});
export type ReferralInfo = z.infer<typeof referralInfoSchema>;

/** Typed or read from a link: spaces, dashes and lower case are the server's to normalise. */
export const referralClaimBodySchema = z.strictObject({ code: z.string().trim().min(1).max(16) });
export type ReferralClaimBody = z.infer<typeof referralClaimBodySchema>;
