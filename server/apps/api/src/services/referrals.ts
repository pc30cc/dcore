import { randomBytes } from 'node:crypto';
import { referralItemOf, type AppConfig, type ReferralReward } from '@app/shared';
import { accountJobAttempts, accountJobIds, accountJobNames, referralMayWait, type ReferralCheckData } from '@app/shared/server';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

/**
 * Invites on the API side: the codes it draws, the rewards as the app names
 * them, the link host, and the `account/referral` check it queues when an
 * invited account may have just qualified (a claim, a photo or a profile
 * approved in the panel).
 */

type ReferralSettings = AppConfig['referral.settings'];

/** Crockford's base32 without the letters that read as others (0 1 I L O U): 30 symbols. */
export const REFERRAL_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;

/** `count` random codes (uniform: bytes of 240 and above are drawn again). */
export function drawReferralCodes(count: number): string[] {
  const out: string[] = [];
  let code = '';
  while (out.length < count) {
    for (const byte of randomBytes(32)) {
      if (byte >= 240) continue;
      code += REFERRAL_ALPHABET[byte % REFERRAL_ALPHABET.length];
      if (code.length === CODE_LENGTH) {
        out.push(code);
        code = '';
        if (out.length === count) break;
      }
    }
  }
  return out;
}

/**
 * A code as typed or read from a link: case, spaces and dashes do not
 * count, nor the `ref_` of a store's install referrer.
 */
export function normalizeReferralCode(input: string): string {
  const flat = input.toUpperCase().replace(/[\s\u200C\u200F\u200E-]+/g, '');
  return flat.startsWith('REF_') ? flat.slice(4) : flat;
}

export function referralRewardOf(reward: ReferralSettings['inviter_reward']): ReferralReward {
  return { item: referralItemOf(reward.item), quantity: reward.quantity };
}

/** The host of the invite links: PUBLIC_LINKS_URL, else the brand's domains.links. */
export function referralLinkHost(app: FastifyInstance): string {
  return app.config.linksHost ?? app.brand.domains.links;
}

/**
 * Queues the check of an account's pending claim (if it has one) after
 * something that may qualify it. Accounts older than any claim can wait
 * queue nothing. Best effort: the daily sweep checks every pending claim
 * whose account qualifies, so a failure here only delays a reward.
 */
export async function queueReferralCheck(app: FastifyInstance, log: FastifyBaseLogger, userId: string, nowMs: number = Date.now()): Promise<boolean> {
  if (!referralMayWait(userId, nowMs)) return false;
  try {
    await app.jobs.add('account', accountJobNames.referral, accountJobIds.referral(userId, nowMs), { userId, atMs: nowMs } satisfies ReferralCheckData, {
      attempts: accountJobAttempts.referral.attempts,
      backoffMs: accountJobAttempts.referral.backoffMs,
    });
    return true;
  } catch (error) {
    log.warn({ err: error }, 'referral: the check was not queued; the daily sweep makes it');
    return false;
  }
}
