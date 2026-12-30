import { adminUserReferral, configValueForUpdate, configValues, configValueSave, referralDailyCounts, referralTopInviters, type ConfigValueRow } from '@app/db';
import {
  REFERRAL_LIMITS,
  adminReferralSettingsSchema,
  adminReferralSettingsUpdateSchema,
  adminReferralStatsQuerySchema,
  adminReferralStatsSchema,
  adminUserReferralSchema,
  appConfigSchemas,
  publicUidSchema,
  referralRefuseReason,
  referralStatus,
  referralWordOf,
  statsAddDays,
  statsDay,
  statsDaysBetween,
  wireTime,
  type AdminReferralSettings,
  type AdminReferralStats,
  type AppConfig,
} from '@app/shared';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { settingsVersion, stableJson } from '../admin/configRules.js';
import { adminConflict, adminForbidden, fieldInvalid } from '../admin/problems.js';
import { callerMay, noSuchUser, readUserParam, userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { referralRewardOf } from '../services/referrals.js';

/**
 * Invites in the panel (Growth → Referrals):
 *
 *   GET /v1/admin/referrals/settings     campaigns.read
 *   PUT /v1/admin/referrals/settings     campaigns.write   at its baseVersion; audit `referral.settings`
 *   GET /v1/admin/referrals/stats        campaigns.read    ?from&to (UTC days, at most 92): claims and decisions a day,
 *                                                          the top inviters of the range
 *   GET /v1/admin/users/{id}/referral    campaigns.read and users.read: the person's code, who invited them, their counts
 *
 * A code is shown on the person's own page only, never in a list. The
 * reads are aggregates bounded on the claims' primary key (no audit row).
 * `qualify: verified` is refused while the server has no face verification.
 */

const SETTINGS_KEY = 'referral.settings';
const DAY_MS = 86_400_000;
/** The server has no face verification yet, so invites cannot wait for one. */
const VERIFICATION_AVAILABLE = false;

type Settings = AppConfig[typeof SETTINGS_KEY];

function settingsOf(app: FastifyInstance, row: ConfigValueRow | undefined): AdminReferralSettings {
  const parsed = appConfigSchemas[SETTINGS_KEY].safeParse(row?.value);
  const v: Settings = parsed.success ? parsed.data : app.cfg.get().app[SETTINGS_KEY];
  return {
    version: settingsVersion(row ? row.value : undefined),
    enabled: v.enabled,
    qualify: v.qualify,
    inviterReward: referralRewardOf(v.inviter_reward),
    inviteeReward: referralRewardOf(v.invitee_reward),
    capPer30Days: v.cap_per_30_days,
    claimDays: v.claim_days,
    pendingDays: v.pending_days,
    verificationAvailable: VERIFICATION_AVAILABLE,
  };
}

function badQuery(pointer: string, code: 'invalid' | 'ends_before_start', message: string): HttpProblem {
  return new HttpProblem('validation_failed', { detail: message, errors: [{ in: 'query', pointer, code, message }] });
}

type Counts = Omit<AdminReferralStats['days'][number], 'day'>;

const emptyCounts = (): Counts => ({
  claimed: 0,
  rewarded: 0,
  refused: Object.fromEntries(referralRefuseReason.names.map((name) => [name, 0])) as Counts['refused'],
  expired: 0,
});

export const adminReferralRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('campaigns.read');
  const write = app.requirePermission('campaigns.write');

  app.get(
    '/v1/admin/referrals/settings',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Invite settings', response: { 200: adminReferralSettingsSchema } } },
    async (_request, reply) => {
      const rows = await configValues(app.pg, [SETTINGS_KEY]);
      reply.header('cache-control', 'no-store');
      return settingsOf(app, rows[0]);
    },
  );

  app.put(
    '/v1/admin/referrals/settings',
    {
      preHandler: write,
      // The locked read, the value, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change the invite settings', body: adminReferralSettingsUpdateSchema, response: { 200: adminReferralSettingsSchema } },
    },
    async (request) => {
      const body = request.body;
      if (body.qualify === 'verified' && !VERIFICATION_AVAILABLE) {
        throw fieldInvalid('/qualify', 'verification_unavailable', 'Invites cannot wait for face verification: the server has none.');
      }
      const value = appConfigSchemas[SETTINGS_KEY].parse({
        enabled: body.enabled,
        qualify: body.qualify,
        inviter_reward: { item: referralWordOf(body.inviterReward.item), quantity: body.inviterReward.quantity },
        invitee_reward: { item: referralWordOf(body.inviteeReward.item), quantity: body.inviteeReward.quantity },
        cap_per_30_days: body.capPer30Days,
        claim_days: body.claimDays,
        pending_days: body.pendingDays,
      } satisfies Settings);
      const saved = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, SETTINGS_KEY);
        if (settingsVersion(stored.exists ? stored.value : undefined) !== body.baseVersion) {
          throw adminConflict('settings_changed', 'The invite settings were changed meanwhile; load them again.');
        }
        if (stored.exists && stableJson(stored.value) === stableJson(value)) {
          trail.unchanged();
          return null;
        }
        const row = await configValueSave(tx, SETTINGS_KEY, value, actorOf(request).adminId, stored.exists);
        if (!row) throw adminConflict('settings_changed', 'The invite settings were changed meanwhile; load them again.');
        trail.record({ action: 'referral.settings', target: 'config', detail: { key: SETTINGS_KEY, before: stored.exists ? stored.value : null, after: value } });
        return row;
      });
      if (saved) {
        if (!(await app.cfg.announce())) request.log.warn({ key: SETTINGS_KEY }, 'referral settings: saved; the announcement is retried in the background');
        return settingsOf(app, saved);
      }
      return settingsOf(app, (await configValues(app.pg, [SETTINGS_KEY]))[0]);
    },
  );

  app.get(
    '/v1/admin/referrals/stats',
    {
      preHandler: read,
      // The days' counts, the top inviters.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Invites a day and the top inviters of a range', querystring: adminReferralStatsQuerySchema, response: { 200: adminReferralStatsSchema } },
    },
    async (request, reply) => {
      const { from, to } = request.query;
      if (from > to) throw badQuery('/to', 'ends_before_start', 'The end comes before the start.');
      if (statsDaysBetween(from, to) > REFERRAL_LIMITS.statsMaxDays) throw badQuery('/from', 'invalid', `At most ${REFERRAL_LIMITS.statsMaxDays} days.`);
      if (to > statsDay(Date.now())) throw badQuery('/to', 'invalid', 'The range ends after today.');
      const fromMs = Date.parse(`${from}T00:00:00.000Z`);
      const toMs = Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
      const rows = await referralDailyCounts(app.pg, fromMs, toMs);
      const top = await referralTopInviters(app.pg, fromMs, toMs, REFERRAL_LIMITS.topInviters);

      const byDay = new Map<string, Counts>();
      for (let i = 0; i < statsDaysBetween(from, to); i += 1) byDay.set(statsAddDays(from, i), emptyCounts());
      const totals = emptyCounts();
      for (const row of rows) {
        const counts = byDay.get(row.day);
        if (!counts) continue;
        for (const target of [counts, totals]) {
          if (row.kind === 'claimed') target.claimed += row.n;
          else if (row.status === referralStatus.code('rewarded')) target.rewarded += row.n;
          else if (row.status === referralStatus.code('expired')) target.expired += row.n;
          else if (row.status === referralStatus.code('refused') && row.reason !== null) {
            const reason = referralRefuseReason.nameOrUndefined(row.reason);
            if (reason) target.refused[reason] += row.n;
          }
        }
      }
      reply.header('cache-control', 'no-store');
      return {
        from,
        to,
        days: [...byDay].map(([day, counts]) => ({ day, ...counts })),
        totals,
        topInviters: top.map((t) => ({ user: userRefOf(app, t.user), invited: t.invited, rewarded: t.rewarded })),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/referral',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: "A person's invite: their code, who invited them, how many they invited",
        params: z.object({ id: publicUidSchema }),
        response: { 200: adminUserReferralSchema },
      },
    },
    async (request) => {
      if (!callerMay(app, request, 'users.read')) throw adminForbidden('role', "A person's invite is read with their page.", { permissions: ['users.read'] });
      const userId = readUserParam(app, request.params.id);
      const row = await adminUserReferral(app.pg, userId);
      if (!row.found) throw noSuchUser();
      const by = row.invitedBy;
      return {
        code: row.code,
        invitedBy: by
          ? {
              user: userRefOf(app, by.user),
              status: referralStatus.name(by.status),
              // From whom somebody hides is not told here either: such a claim reads as refused, without a reason.
              refuseReason: by.reason === null || by.reason === referralRefuseReason.code('inviter_hidden') ? null : referralRefuseReason.name(by.reason),
              claimedAt: wireTime(by.claimedAtMs),
              decidedAt: by.decidedAtMs === null ? null : wireTime(by.decidedAtMs),
            }
          : null,
        invited: row.invited,
        rewarded: row.rewarded,
      };
    },
  );
};
