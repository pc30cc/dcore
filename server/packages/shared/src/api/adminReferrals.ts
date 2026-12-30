import { z } from 'zod';
import { referralRefuseReason, referralStatus } from '../codes.js';
import { REFERRAL_LIMITS, referralQualifyModes } from '../growth.js';
import { settingsVersionSchema } from './adminSettings.js';
import { adminUserRefSchema } from './adminUsers.js';
import { dateSchema, timeSchema, walletItemSchema } from './common.js';
import { referralCodeSchema } from './referral.js';

/**
 * The panel's invites (Growth → Referrals): the settings
 * (`/v1/admin/referrals/settings`), the counts of a range of UTC days and its
 * top inviters (`/v1/admin/referrals/stats`), and on a person's page who
 * invited them and how many they invited (`/v1/admin/users/{id}/referral`).
 * A person's code is on their own page only, never in a list.
 */

const rewardSchema = z.strictObject({
  item: walletItemSchema,
  quantity: z.number().int().min(1).max(REFERRAL_LIMITS.quantityMax),
});
export type AdminReferralReward = z.infer<typeof rewardSchema>;

const settingsFields = {
  enabled: z.boolean(),
  qualify: z.enum(referralQualifyModes),
  inviterReward: rewardSchema,
  inviteeReward: rewardSchema,
  capPer30Days: z.number().int().min(REFERRAL_LIMITS.capMin).max(REFERRAL_LIMITS.capMax),
  claimDays: z.number().int().min(1).max(REFERRAL_LIMITS.claimDaysMax),
  pendingDays: z.number().int().min(1).max(REFERRAL_LIMITS.pendingDaysMax),
};

export const adminReferralSettingsSchema = z.object({
  version: settingsVersionSchema,
  ...settingsFields,
  /** Whether `qualify: verified` may be chosen (the server has face verification). */
  verificationAvailable: z.boolean(),
});
export type AdminReferralSettings = z.infer<typeof adminReferralSettingsSchema>;

export const adminReferralSettingsUpdateSchema = z.strictObject({ baseVersion: settingsVersionSchema, ...settingsFields });
export type AdminReferralSettingsUpdate = z.infer<typeof adminReferralSettingsUpdateSchema>;

/** A range of UTC days, both included (at most `REFERRAL_LIMITS.statsMaxDays`). */
export const adminReferralStatsQuerySchema = z.object({ from: dateSchema, to: dateSchema });
export type AdminReferralStatsQuery = z.infer<typeof adminReferralStatsQuerySchema>;

/** Claims that earned the inviter nothing, by reason (`self` is never stored: such a claim is refused outright). */
const refusedSchema = z.object(
  Object.fromEntries(referralRefuseReason.names.map((name) => [name, z.number().int().min(0)])) as Record<
    (typeof referralRefuseReason.names)[number],
    z.ZodNumber
  >,
);

const countsFields = {
  /** Claims made that day. */
  claimed: z.number().int().min(0),
  /** Claims decided that day: rewarded, refused (by reason) and expired. */
  rewarded: z.number().int().min(0),
  refused: refusedSchema,
  expired: z.number().int().min(0),
};

export const adminReferralStatsSchema = z.object({
  from: dateSchema,
  to: dateSchema,
  days: z.array(z.object({ day: dateSchema, ...countsFields })),
  totals: z.object(countsFields),
  /** The people whose codes were claimed most in the range (claims, then those rewarded), at most `REFERRAL_LIMITS.topInviters`. */
  topInviters: z.array(z.object({ user: adminUserRefSchema, invited: z.number().int().min(0), rewarded: z.number().int().min(0) })),
});
export type AdminReferralStats = z.infer<typeof adminReferralStatsSchema>;

export const adminUserReferralSchema = z.object({
  /** The person's own code; null until they first open their invite. */
  code: referralCodeSchema.nullable(),
  /** Whose code this person claimed, and how that claim stands. */
  invitedBy: z
    .object({
      user: adminUserRefSchema,
      status: referralStatus.schema,
      /** Null as well for `inviter_hidden`, which only the counts have: the panel names nobody somebody hides from. */
      refuseReason: referralRefuseReason.schema.nullable(),
      claimedAt: timeSchema,
      decidedAt: timeSchema.nullable(),
    })
    .nullable(),
  /** People who claimed this person's code, and of those the ones rewarded. */
  invited: z.number().int().min(0),
  rewarded: z.number().int().min(0),
});
export type AdminUserReferral = z.infer<typeof adminUserReferralSchema>;
