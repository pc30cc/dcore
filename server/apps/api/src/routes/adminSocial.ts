import {
  adminClearSocialLine,
  adminRemoveSocialPlan,
  adminUserSocial,
  configValueForUpdate,
  configValues,
  configValueSave,
  type AdminUserSocialRow,
  type ConfigValueRow,
} from '@app/db';
import {
  SOCIAL_LIMITS,
  adminSocialLineClearResultSchema,
  adminSocialLineClearSchema,
  adminSocialPlanRemoveResultSchema,
  adminSocialPlanRemoveSchema,
  adminSocialSettingsSchema,
  adminSocialSettingsUpdateSchema,
  adminSocialStatsQuerySchema,
  adminSocialStatsSchema,
  adminUserSocialSchema,
  appConfigSchemas,
  idSchema,
  locales,
  publicUidSchema,
  socialPlanStatus,
  socialPurposeIds,
  statsAddDays,
  statsDay,
  statsDaysBetween,
  textRejectReason,
  wireTime,
  type AdminSocialSettings,
  type AdminSocialStats,
  type AdminUserSocial,
  type AppConfig,
} from '@app/shared';
import { SOCIAL_PLAN_END_MS, jobId, writeSocialPlanLive } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { settingsVersion, stableJson } from '../admin/configRules.js';
import { afterCommit, withIdLease } from '../admin/effects.js';
import { adminConflict } from '../admin/problems.js';
import { englishReason } from '../admin/reasons.js';
import { noSuchUser, readUserParam } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { textRejectText } from '../services/me.js';
import { adminIdOf } from './adminAuth.js';

/**
 * Social mode in the panel (Growth → Social):
 *
 *   GET  /v1/admin/social/settings                 campaigns.read
 *   PUT  /v1/admin/social/settings                 campaigns.write  at its baseVersion; audit `social.settings`
 *   GET  /v1/admin/social/stats                    campaigns.read   ?from&to (UTC days, at most 92): members, waves,
 *                                                                   chats, plans, requests to join and requests
 *                                                                   accepted a day (kv-core day counters, no statement)
 *   GET  /v1/admin/users/{id}/social               users.read       the person's social profile, wave counts and plans
 *   POST /v1/admin/users/{id}/social/clear-line    users.edit       {reason}: the line removed, a kind-7 record with
 *                                                                   the reason (note `social_line`); audit
 *                                                                   `user.social_line_clear` (never the line itself)
 *   POST /v1/admin/users/{id}/social/plans/{planId}/remove
 *                                                  users.edit       {reason}: the plan removed (status 5), a kind-7
 *                                                                   record with the reason (note `social_plan`); the
 *                                                                   host told with the reason, the guests going told
 *                                                                   it was cancelled; audit `social.plan_remove`
 *                                                                   (never the title or the note)
 *
 * The map's tiles template is the panel's: no host is fixed in the code.
 */

const SETTINGS_KEY = 'social.settings';
const LINE_CHANGE_KEEP_MS = 15 * 60_000;

type Settings = AppConfig[typeof SETTINGS_KEY];

function settingsOf(app: FastifyInstance, row: ConfigValueRow | undefined): AdminSocialSettings {
  const parsed = appConfigSchemas[SETTINGS_KEY].safeParse(row?.value);
  const v: Settings = parsed.success ? parsed.data : app.cfg.get().app[SETTINGS_KEY];
  return {
    version: settingsVersion(row ? row.value : undefined),
    enabled: v.enabled,
    purposes: v.purposes.map((p) => ({ id: p.id, enabled: p.enabled, label: { ...p.label } })),
    map: v.map ? { tiles: v.map.tiles, attribution: v.map.attribution, maxZoom: v.map.max_zoom } : null,
    dailyWaves: v.daily_waves,
    listRadiusKm: v.list_radius_km,
    plans: { enabled: v.plans.enabled, maxOpen: v.plans.max_open, dailyRequests: v.plans.daily_requests },
  };
}

function badQuery(pointer: string, code: 'invalid' | 'ends_before_start', message: string): HttpProblem {
  return new HttpProblem('validation_failed', { detail: message, errors: [{ in: 'query', pointer, code, message }] });
}

function socialOf(row: AdminUserSocialRow, now: number = Date.now()): AdminUserSocial {
  const p = row.profile;
  return {
    profile: p
      ? {
          on: row.on,
          purposes: socialPurposeIds(p.purposes),
          line: p.line,
          onMap: p.onMap,
          updatedAt: wireTime(p.updatedAtMs),
          ...(p.lineRejectReason !== null && textRejectReason.nameOrUndefined(p.lineRejectReason)
            ? { lineRejectReason: textRejectReason.name(p.lineRejectReason) }
            : {}),
        }
      : null,
    listed: row.listed,
    wavesSent: row.wavesSent,
    wavesReceived: row.wavesReceived,
    plans: row.plans.map((plan) => {
      const live = plan.status === socialPlanStatus.code('open') || plan.status === socialPlanStatus.code('full');
      const status = live && plan.startsAtMs + SOCIAL_PLAN_END_MS <= now ? 'ended' : socialPlanStatus.name(plan.status);
      const reason = plan.removeReason === null ? undefined : textRejectReason.nameOrUndefined(plan.removeReason);
      return {
        id: plan.id,
        purpose: plan.purpose,
        title: plan.title,
        ...(plan.note ? { note: plan.note } : {}),
        startsAt: wireTime(plan.startsAtMs),
        createdAt: wireTime(plan.createdAtMs),
        capacity: plan.capacity,
        going: plan.going,
        status,
        pending: plan.pending,
        requests: plan.requests,
        ...(reason ? { removeReason: reason } : {}),
      };
    }),
  };
}

const metaSchema = z.object({ at: z.number().int(), members: z.number().int().min(0), onMap: z.number().int().min(0) });

export const adminSocialRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('campaigns.read');
  const write = app.requirePermission('campaigns.write');
  const userParams = z.object({ id: publicUidSchema });

  app.get(
    '/v1/admin/social/settings',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Social mode settings', response: { 200: adminSocialSettingsSchema } } },
    async (_request, reply) => {
      const rows = await configValues(app.pg, [SETTINGS_KEY]);
      reply.header('cache-control', 'no-store');
      return settingsOf(app, rows[0]);
    },
  );

  app.put(
    '/v1/admin/social/settings',
    {
      preHandler: write,
      // The locked read, the value, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change the social mode settings', body: adminSocialSettingsUpdateSchema, response: { 200: adminSocialSettingsSchema } },
    },
    async (request) => {
      const body = request.body;
      const valueWith = (plans: Settings['plans']) =>
        appConfigSchemas[SETTINGS_KEY].parse({
          enabled: body.enabled,
          purposes: [...body.purposes].sort((a, b) => a.id - b.id).map((p) => ({ id: p.id, enabled: p.enabled, label: { ...p.label } })),
          map: body.map ? { tiles: body.map.tiles, attribution: body.map.attribution, max_zoom: body.map.maxZoom } : null,
          daily_waves: body.dailyWaves,
          list_radius_km: body.listRadiusKm,
          plans,
        } satisfies Settings);
      const saved = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, SETTINGS_KEY);
        if (settingsVersion(stored.exists ? stored.value : undefined) !== body.baseVersion) {
          throw adminConflict('settings_changed', 'The social settings were changed meanwhile; load them again.');
        }
        // Left out: the stored plans (or the default) stay.
        const storedPlans = stored.exists ? appConfigSchemas[SETTINGS_KEY].safeParse(stored.value) : null;
        const value = valueWith(
          body.plans
            ? { enabled: body.plans.enabled, max_open: body.plans.maxOpen, daily_requests: body.plans.dailyRequests }
            : storedPlans?.success
              ? storedPlans.data.plans
              : app.cfg.get().app[SETTINGS_KEY].plans,
        );
        if (stored.exists && stableJson(stored.value) === stableJson(value)) {
          trail.unchanged();
          return null;
        }
        const row = await configValueSave(tx, SETTINGS_KEY, value, actorOf(request).adminId, stored.exists);
        if (!row) throw adminConflict('settings_changed', 'The social settings were changed meanwhile; load them again.');
        trail.record({ action: 'social.settings', target: 'config', detail: { key: SETTINGS_KEY, before: stored.exists ? stored.value : null, after: value } });
        return row;
      });
      if (saved) {
        if (!(await app.cfg.announce())) request.log.warn({ key: SETTINGS_KEY }, 'social settings: saved; the announcement is retried in the background');
        return settingsOf(app, saved);
      }
      return settingsOf(app, (await configValues(app.pg, [SETTINGS_KEY]))[0]);
    },
  );

  app.get(
    '/v1/admin/social/stats',
    {
      preHandler: read,
      // Day counters and the map's last snapshot, both in Valkey.
      config: { pgBudget: 0 },
      schema: { tags, summary: 'Social mode a day: members, waves, chats, plans, requests to join and requests accepted', querystring: adminSocialStatsQuerySchema, response: { 200: adminSocialStatsSchema } },
    },
    async (request, reply) => {
      const { from, to } = request.query;
      if (from > to) throw badQuery('/to', 'ends_before_start', 'The end comes before the start.');
      const span = statsDaysBetween(from, to);
      if (span > SOCIAL_LIMITS.statsMaxDays) throw badQuery('/from', 'invalid', `At most ${SOCIAL_LIMITS.statsMaxDays} days.`);
      if (to > statsDay(Date.now())) throw badQuery('/to', 'invalid', 'The range ends after today.');
      const days = Array.from({ length: span }, (_, i) => statsAddDays(from, i));
      const compact = (day: string) => day.replaceAll('-', '');
      const names = ['members', 'waves', 'chats', 'plans', 'plan_requests', 'plan_accepted'] as const;
      const keys = days.flatMap((day) => names.map((name) => app.keys.socialDay(name, compact(day))));
      const [values, meta] = await Promise.all([app.redis.mget(...keys), app.cache.get(app.keys.socialMapMeta())]);
      const count = (value: string | null | undefined) => {
        const n = Number(value ?? 0);
        return Number.isInteger(n) && n > 0 ? n : 0;
      };
      const totals = { waves: 0, chats: 0, plans: 0, requests: 0, accepted: 0 };
      const rows: AdminSocialStats['days'] = days.map((day, i) => {
        const at = (name: (typeof names)[number]) => values[i * names.length + names.indexOf(name)];
        const members = at('members');
        const counts = { waves: count(at('waves')), chats: count(at('chats')), plans: count(at('plans')), requests: count(at('plan_requests')), accepted: count(at('plan_accepted')) };
        for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += counts[key];
        return { day, members: members === null || members === undefined ? null : count(members), ...counts };
      });
      let now: AdminSocialStats['now'] = null;
      if (meta !== null) {
        try {
          const parsed = metaSchema.safeParse(JSON.parse(meta));
          if (parsed.success) now = { members: parsed.data.members, onMap: parsed.data.onMap, at: wireTime(parsed.data.at) };
        } catch {
          now = null;
        }
      }
      reply.header('cache-control', 'no-store');
      return { from, to, days: rows, totals, now };
    },
  );

  app.get(
    '/v1/admin/users/:id/social',
    {
      preHandler: app.requirePermission('users.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's social mode: the profile, the waves and the plans", params: userParams, response: { 200: adminUserSocialSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const row = await adminUserSocial(app.pg, userId);
      if (!row) throw noSuchUser();
      reply.header('cache-control', 'no-store');
      return socialOf(row);
    },
  );

  app.post(
    '/v1/admin/users/:id/social/clear-line',
    {
      preHandler: app.requirePermission('users.edit'),
      // The clearing with its record, the audit row, the person's social mode read again.
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: "Clear a person's social line (with the reason)",
        params: userParams,
        body: adminSocialLineClearSchema,
        response: { 200: adminSocialLineClearResultSchema },
      },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { reason } = request.body;
      const cfg = app.cfg.get();
      const reasonCode = textRejectReason.code(reason);
      const adminId = adminIdOf(request);
      const actionId = await withIdLease(() => app.ids.nextId());
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const cleared = await adminClearSocialLine(tx, { userId, reasonCode, reasonText: englishReason(cfg, 'text', reasonCode), actionId, adminId });
        if (cleared.outcome === 'missing') throw noSuchUser();
        if (cleared.outcome === 'unchanged') trail.unchanged();
        // Never the line itself: it is often contact details, and audit rows outlive the account.
        else trail.record({ action: 'user.social_line_clear', target: 'user', targetId: userId, detail: { before: { length: cleared.length }, reason, actionId } });
        return cleared;
      });
      const sideEffects = await afterCommit(
        request,
        'social line',
        async () => {
          if (outcome.outcome !== 'cleared') return;
          // Lists built before drop the line at once.
          await app.redis
            .multi()
            .zadd(app.keys.socialLineChanged(), Date.now(), userId)
            .zremrangebyscore(app.keys.socialLineChanged(), '-inf', Date.now() - LINE_CHANGE_KEEP_MS)
            .exec();
        },
        { userId: request.params.id },
      );
      const row = await adminUserSocial(app.pg, userId);
      if (!row) throw noSuchUser();
      return { social: socialOf(row), sideEffects };
    },
  );

  app.post(
    '/v1/admin/users/:id/social/plans/:planId/remove',
    {
      preHandler: app.requirePermission('users.edit'),
      // The removal with its record, the audit row, the person's social mode read again.
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: "Remove a person's plan (with the reason)",
        params: z.object({ id: publicUidSchema, planId: idSchema }),
        body: adminSocialPlanRemoveSchema,
        response: { 200: adminSocialPlanRemoveResultSchema },
      },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { planId } = request.params;
      const { reason } = request.body;
      const cfg = app.cfg.get();
      const reasonCode = textRejectReason.code(reason);
      const adminId = adminIdOf(request);
      const actionId = await withIdLease(() => app.ids.nextId());
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const removed = await adminRemoveSocialPlan(tx, { userId, planId, reasonCode, reasonText: englishReason(cfg, 'text', reasonCode), actionId, adminId });
        if (removed.outcome === 'missing_user') throw noSuchUser();
        if (removed.outcome === 'missing') throw new HttpProblem('not_found', { detail: 'This person has no such plan.' });
        if (removed.outcome === 'unchanged') trail.unchanged();
        // Never the title or the note: audit rows outlive the plan.
        else {
          trail.record({
            action: 'social.plan_remove',
            target: 'user',
            targetId: userId,
            detail: { planId, before: { status: socialPlanStatus.name(removed.before) }, reason, actionId },
          });
        }
        return removed;
      });
      const sideEffects = await afterCommit(
        request,
        'social plan',
        async () => {
          if (outcome.outcome !== 'removed') return;
          await writeSocialPlanLive(app.redis, app.keys, planId, outcome.startsAtMs, { status: socialPlanStatus.code('removed') });
          await tellPlanRemoved(request, planId, userId, reasonCode, outcome.guests);
        },
        { userId: request.params.id },
      );
      const row = await adminUserSocial(app.pg, userId);
      if (!row) throw noSuchUser();
      return { social: socialOf(row), sideEffects };
    },
  );

  /**
   * The host of a removed plan is told with the reason in each language
   * (the push `social`, kind `plan_cancelled`, the panel's words of the
   * reason), and the guests going that it was cancelled.
   */
  async function tellPlanRemoved(request: FastifyRequest, planId: string, hostId: string, reasonCode: number, guests: readonly string[]): Promise<void> {
    const cfg = app.cfg.get();
    const reason = Object.fromEntries(locales.map((locale) => [locale, textRejectText(cfg, reasonCode, locale)]));
    const options = { attempts: 3, backoffMs: 5_000 };
    await app.jobs.add('push', 'send', jobId('send', 'social', 'removed', planId), { type: 'social', userId: hostId, kind: 'plan_cancelled', planId, reason }, options);
    for (const guestId of guests) {
      await app.jobs.add('push', 'send', jobId('send', 'social', 'cancelled', planId, guestId), { type: 'social', userId: guestId, kind: 'plan_cancelled', planId }, options);
    }
  }
};

