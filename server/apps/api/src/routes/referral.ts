import { referralClaim, referralCodeCreate, referralView } from '@app/db';
import { idTime, REFERRAL_CODE_PATTERN, REFERRAL_LIMITS, referralClaimBodySchema, referralInfoSchema, wireTime, type ReferralInfo } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { dbErrorInfo, scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { drawReferralCodes, normalizeReferralCode, queueReferralCheck, referralLinkHost, referralRewardOf } from '../services/referrals.js';
import { requireScope, sessionOf } from '../services/session.js';

/**
 * The account's invite:
 *
 *   GET  /v1/me/referral         the code (made on the first read), the link, the counts, the rewards and how many of
 *                                them the last 30 days had, and while the account may still claim someone's code,
 *                                until when
 *   POST /v1/me/referral/claim   {code}: 204; 404 referral_code_unknown, 409 referral_claimed, 410 referral_too_late,
 *                                422 referral_self
 *
 * A read is one statement (two the first time: the code is made). A claim is
 * one statement, ten an hour per account. A claim from a device the
 * inviter used in the last 90 days is answered like any other and stored
 * refused (same device), so it rewards nobody. A pending claim is checked
 * by the worker (`account/referral`) at once and whenever the account may
 * qualify. With invites off, every code is unknown.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Draws of candidates before giving up (a draw only fails when another account takes a candidate at the same moment). */
const CODE_DRAWS = 3;

async function makeCode(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<string> {
  for (let draw = 1; ; draw += 1) {
    // A draw after the first is a statement of its own.
    if (draw > 1 && request.pgTally?.budget !== undefined) request.pgTally.budget += 1;
    try {
      const code = await scrubbed(() => referralCodeCreate(app.pg, userId, drawReferralCodes(4)));
      if (code !== null) return code;
    } catch (error) {
      if (dbErrorInfo(error)?.code !== '23505' || draw >= CODE_DRAWS) throw error;
      continue;
    }
    if (draw >= CODE_DRAWS) throw new HttpProblem('service_unavailable', { detail: 'No invite code could be made; try again.', headers: { 'retry-after': '5' } });
  }
}

export const referralRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tags = ['me'];

  app.get(
    '/v1/me/referral',
    {
      preHandler: fullOnly,
      // The code and counts (1); the code made on the first read (1).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The account’s invite: code, link, counts and rewards', response: { 200: referralInfoSchema } },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const settings = app.cfg.get().app['referral.settings'];
      const view = await scrubbed(() =>
        referralView(app.pg, session.userId, { pendingDays: settings.pending_days, cap: settings.cap_per_30_days, windowDays: REFERRAL_LIMITS.capWindowDays }),
      );
      const code = view.code ?? (await makeCode(app, request, session.userId));
      const claimUntilMs = idTime(session.userId).getTime() + settings.claim_days * DAY_MS;
      const body: ReferralInfo = {
        enabled: settings.enabled,
        code,
        link: `https://${referralLinkHost(app)}/i/${code}`,
        invited: view.invited,
        rewarded: view.rewarded,
        waiting: view.waiting,
        qualify: settings.qualify,
        rewards: { inviter: referralRewardOf(settings.inviter_reward), invitee: referralRewardOf(settings.invitee_reward) },
        month: { limit: settings.cap_per_30_days, given: view.recent, ...(view.roomAtMs === null ? {} : { opensAt: wireTime(view.roomAtMs) }) },
        ...(settings.enabled && !view.claimed && Date.now() < claimUntilMs ? { claimUntil: wireTime(claimUntilMs) } : {}),
      };
      reply.header('cache-control', 'no-store');
      return body;
    },
  );

  app.post(
    '/v1/me/referral/claim',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1, rateLimit: { max: REFERRAL_LIMITS.claimsPerHour, timeWindow: HOUR_MS } },
      schema: { tags, summary: 'Claim someone’s invite code', body: referralClaimBodySchema },
    },
    async (request, reply) => {
      const session = sessionOf(app, request);
      const settings = app.cfg.get().app['referral.settings'];
      const code = normalizeReferralCode(request.body.code);
      if (!settings.enabled || !REFERRAL_CODE_PATTERN.test(code)) throw new HttpProblem('referral_code_unknown', { detail: 'No invite has this code.' });
      const outcome = await scrubbed(() =>
        referralClaim(app.pg, { inviteeId: session.userId, code, claimDays: settings.claim_days, sameDeviceDays: REFERRAL_LIMITS.sameDeviceDays }),
      );
      switch (outcome) {
        case 'unknown':
          throw new HttpProblem('referral_code_unknown', { detail: 'No invite has this code.' });
        case 'self':
          throw new HttpProblem('referral_self', { detail: 'This is your own invite code.' });
        case 'claimed':
          throw new HttpProblem('referral_claimed', { detail: 'An invite was claimed already.' });
        case 'too_late':
          throw new HttpProblem('referral_too_late', { detail: 'Invites are claimed in the first days after signing up.' });
        case 'same_device':
          break;
        case 'pending':
          await queueReferralCheck(app, request.log, session.userId);
          break;
      }
      return reply.code(204).send();
    },
  );
};
