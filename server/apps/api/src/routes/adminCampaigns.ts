import {
  adminCampaignCancel,
  adminCampaignForUpdate,
  adminCampaignGet,
  adminCampaignInsert,
  adminCampaignList,
  adminCampaignSchedule,
  adminCampaignUpdate,
  campaignEstimate,
  campaignTestTarget,
  configValueForUpdate,
  configValues,
  configValueSave,
  type CampaignDraft,
  type CampaignRow,
  type ConfigValueRow,
} from '@app/db';
import {
  CAMPAIGN_LIMITS,
  adminCampaignAudienceSchema,
  adminCampaignCreateSchema,
  adminCampaignListQuerySchema,
  adminCampaignPageSchema,
  adminCampaignParamsSchema,
  adminCampaignResultSchema,
  adminCampaignRevSchema,
  adminCampaignSettingsSchema,
  adminCampaignSettingsUpdateSchema,
  adminCampaignTestResultSchema,
  adminCampaignTestSchema,
  adminCampaignUpdateSchema,
  adminCitiesQuerySchema,
  adminCityListSchema,
  adminCityParamsSchema,
  adminNearbyCityListSchema,
  appConfigSchemas,
  campaignDeeplink,
  campaignIdFits,
  campaignIdSchema,
  campaignHoldSchema,
  campaignLanguages,
  campaignSegmentArgs,
  campaignSendMode,
  campaignStatus,
  campaignTextNamesStore,
  inQuietWindow,
  isClosed,
  locales,
  minuteOfDay,
  wallTime,
  wireTime,
  type AdminCampaignSettings,
  type AppConfig,
  type CampaignAudience,
  type CampaignHold,
  type CampaignLinkWire,
  type CampaignMessage,
  type CampaignTiming,
  type Locale,
} from '@app/shared';
import { CAMPAIGN_WORK_TTL_SECONDS, campaignBrakes, jobId, resumeCampaign, zonedInstant } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { settingsVersion, stableJson } from '../admin/configRules.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import {
  DEFAULT_AUDIENCE,
  audienceOf,
  campaignOf,
  fieldsInvalid,
  growthPlanChoices,
  liveResultsOfReplies,
  messageOf,
  readsLiveResults,
  resultsOf,
  segmentOf,
  timingOf,
  type CityNamer,
  type LiveResults,
} from '../admin/growth.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminConflict, adminForbidden } from '../admin/problems.js';
import { callerMay } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * Push campaigns and their sending rules:
 *
 *   GET   /v1/admin/campaigns                    campaigns.read   newest first, ?status=draft|scheduled|sending|ended
 *   GET   /v1/admin/campaigns/{id}               campaigns.read   with live results while it sends
 *   POST  /v1/admin/campaigns                    campaigns.write  a draft (or a copy of another campaign)
 *   PATCH /v1/admin/campaigns/{id}               campaigns.write  a draft's fields, at its rev
 *   GET   /v1/admin/campaigns/{id}/audience      campaigns.write  about how many people (30 an hour per admin)
 *   POST  /v1/admin/campaigns/{id}/schedule      campaigns.send   the draft is checked whole and scheduled
 *   POST  /v1/admin/campaigns/{id}/cancel        campaigns.send   scheduled or sending: nothing more goes
 *   POST  /v1/admin/campaigns/{id}/resume        campaigns.send   one that a brake stopped goes on
 *   POST  /v1/admin/campaigns/{id}/test          campaigns.write  one push to a test account (20 an hour)
 *   GET   /v1/admin/campaign-settings            campaigns.read
 *   PUT   /v1/admin/campaign-settings            campaigns.send   (the rate also needs config.write)
 *   GET   /v1/admin/cities                       campaigns.read   the audience's city search (60 a minute per admin)
 *   GET   /v1/admin/cities/{id}/nearby           campaigns.read   the city's nearby places (in the same 60 a minute)
 *
 * A campaign reaches one store's build, so its texts may name that store
 * only. An audience may name home cities of the in-memory city table (each
 * in one of its countries, when it names countries); a campaign answers
 * them named in the admin's language (else English), as the city search
 * does, with no statement. Only a draft changes; a stale `baseRev` answers
 * 409 `stale`. The worker reads scheduled campaigns from `cmp:due` (added after the commit;
 * the hourly sweep re-adds what a failed add left out). No recipient is
 * ever stored: results are Valkey counters until they are kept in the row.
 */

const SETTINGS_KEY = 'campaigns.settings';
const DAY_MS = 86_400_000;
const FIRST_ZONE = 'Etc/GMT-14';
const LAST_ZONE = 'Etc/GMT+12';

const listCursor = z.object({ id: campaignIdSchema });
const ENDED = [campaignStatus.code('done'), campaignStatus.code('cancelled'), campaignStatus.code('failed')];
const FILTER_STATUSES: Record<string, number[]> = {
  draft: [campaignStatus.code('draft')],
  scheduled: [campaignStatus.code('scheduled')],
  sending: [campaignStatus.code('sending')],
  ended: ENDED,
};

interface DraftWire {
  name: string;
  message: CampaignMessage;
  link: CampaignLinkWire;
  audience: CampaignAudience;
  timing: CampaignTiming;
  dailyCap: number;
  ttlHours: number;
}

function draftWireOf(row: CampaignRow): DraftWire {
  const link = campaignOf(row, null, null).link;
  return { name: row.name, message: messageOf(row.message), link, audience: audienceOf(row.segment), timing: timingOf(row), dailyCap: row.dailyCap, ttlHours: row.ttlHours };
}

/** Texts trimmed; a language with both parts empty is left out. */
function cleanMessage(message: CampaignMessage): CampaignMessage {
  const out: CampaignMessage = {};
  for (const locale of locales) {
    const text = message[locale];
    if (!text) continue;
    const title = text.title.trim();
    const body = text.body.trim();
    if (title !== '' || body !== '') out[locale] = { title, body };
  }
  return out;
}

function storedDraft(d: DraftWire): CampaignDraft {
  const t = d.timing;
  return {
    name: d.name,
    message: cleanMessage(d.message),
    segment: segmentOf(d.audience),
    deeplink: campaignDeeplink(d.link.to === 'plans' ? d.link : { to: d.link.to }),
    sendMode: campaignSendMode.code(t.mode),
    scheduledAtMs: t.mode === 'at' ? Date.parse(t.at) : null,
    localDate: t.mode === 'local' ? t.date : null,
    localMinute: t.mode === 'local' ? minuteOfDay(t.time) : null,
    dailyCap: d.dailyCap,
    ttlHours: d.ttlHours,
  };
}

function quietOf(settings: AppConfig['campaigns.settings']): { start: number; end: number } | null {
  return settings.quiet_start === null || settings.quiet_end === null ? null : { start: settings.quiet_start, end: settings.quiet_end };
}

interface Problem {
  pointer: string;
  code: string;
  message: string;
}

/** A draft's own rules (every save); `schedule` adds the send-time ones. */
function checkDraft(app: FastifyInstance, d: DraftWire, schedule: { nowMs: number } | null): void {
  const cfg = app.cfg.get();
  const plans = new Set(cfg.plans.map((p) => p.key));
  const problems: Problem[] = [];
  const message = cleanMessage(d.message);
  for (const locale of locales) {
    const text = message[locale];
    if (!text) continue;
    if ((text.title === '') !== (text.body === '')) problems.push({ pointer: `/message/${locale}`, code: 'text_pair', message: 'A title needs its text, and a text its title.' });
    for (const part of ['title', 'body'] as const) {
      if (text[part] !== '' && campaignTextNamesStore(text[part], d.audience.store)) {
        problems.push({ pointer: `/message/${locale}/${part}`, code: 'store_named', message: 'The text names a store the build does not show.' });
      }
    }
  }
  if (d.link.to === 'plans' && d.link.plan !== undefined && !plans.has(d.link.plan)) problems.push({ pointer: '/link/plan', code: 'unknown_plan', message: 'No such plan.' });
  d.audience.plans.forEach((plan, i) => {
    if (!plans.has(plan)) problems.push({ pointer: `/audience/plans/${i}`, code: 'unknown_plan', message: 'No such plan.' });
  });
  const { min, max } = d.audience.inactiveDays;
  if (min !== null && max !== null && min > max) problems.push({ pointer: '/audience/inactiveDays', code: 'inactive_range', message: '"At least" is above "at most".' });
  const countries: readonly string[] = d.audience.countries;
  (d.audience.cities ?? []).forEach((id, i) => {
    const city = app.cities.get(id);
    if (!city) problems.push({ pointer: `/audience/cities/${i}`, code: 'city_unknown', message: 'No such city.' });
    else if (countries.length > 0 && !countries.includes(city.country)) {
      problems.push({ pointer: `/audience/cities/${i}`, code: 'city_country', message: 'The city is in none of the chosen countries.' });
    }
  });
  if (schedule) {
    const now = schedule.nowMs;
    if (campaignLanguages(message).length === 0) {
      problems.push({ pointer: '/message', code: 'text_required', message: 'Write a title and text in at least one language.' });
    }
    const t = d.timing;
    if (t.mode === 'at') {
      const at = Date.parse(t.at);
      if (at < now + CAMPAIGN_LIMITS.leadMs) problems.push({ pointer: '/timing/at', code: 'time_past', message: 'Choose a time in the future.' });
      else if (at > now + CAMPAIGN_LIMITS.scheduleDays * DAY_MS) problems.push({ pointer: '/timing/at', code: 'time_far', message: 'At most 30 days ahead.' });
    } else if (t.mode === 'local') {
      const minute = minuteOfDay(t.time);
      if (zonedInstant(t.date, minute, LAST_ZONE) < now) problems.push({ pointer: '/timing/date', code: 'time_past', message: 'That time has passed everywhere.' });
      else if (zonedInstant(t.date, minute, FIRST_ZONE) > now + CAMPAIGN_LIMITS.scheduleDays * DAY_MS) {
        problems.push({ pointer: '/timing/date', code: 'time_far', message: 'At most 30 days ahead.' });
      }
      if (inQuietWindow(minute, quietOf(cfg.app[SETTINGS_KEY]))) problems.push({ pointer: '/timing/time', code: 'in_quiet_hours', message: 'This time is inside the quiet hours.' });
    }
  }
  if (problems.length > 0) throw fieldsInvalid(problems);
}

/** The first instant a push may go. */
function startsAtOf(d: DraftWire, nowMs: number): number {
  const t = d.timing;
  if (t.mode === 'at') return Date.parse(t.at);
  if (t.mode === 'local') return Math.max(nowMs, zonedInstant(t.date, minuteOfDay(t.time), FIRST_ZONE));
  return nowMs;
}

const notFound = () => new HttpProblem('not_found', { detail: 'No such campaign.' });
/** A path or copy id: one beyond the column's range names no campaign (404, never a statement). */
const campaignId = (id: string): string => {
  if (!campaignIdFits(id)) throw notFound();
  return id;
};
const stale = () => adminConflict('stale', 'The campaign changed since it was read.');
const locked = () => adminConflict('campaign_locked', 'Only a draft can change.');

async function liveOf(app: FastifyInstance, row: CampaignRow): Promise<{ live: LiveResults | null; hold: CampaignHold | null }> {
  const counted = readsLiveResults(row);
  if (!counted && row.status !== campaignStatus.code('scheduled')) return { live: null, hold: null };
  try {
    const k = app.keys;
    const replies = await app.redis.multi().hgetall(k.campaignCounters(row.id)).pfcount(k.campaignOpens(row.id)).hget(k.campaignHold(), row.id).exec();
    const hold = campaignHoldSchema.safeParse(replies?.[2]?.[1]);
    return { live: counted ? liveResultsOfReplies(replies?.[0], replies?.[1]) : null, hold: hold.success ? hold.data : null };
  } catch {
    // Valkey away: the stored figures (if any) are shown.
    return { live: null, hold: null };
  }
}

/** The audience's cities named in the reader's language, else English (the in-memory table, no statement). */
function cityNamer(app: FastifyInstance, locale: Locale): CityNamer {
  return (id) => {
    const city = app.cities.get(id);
    return city ? { id: city.id, name: app.cities.nameOf(city, locale), country: city.country } : null;
  };
}

function settingsOf(app: FastifyInstance, row: ConfigValueRow | undefined): AdminCampaignSettings {
  const fallback = app.cfg.get().app;
  const parsed = appConfigSchemas[SETTINGS_KEY].safeParse(row?.value);
  const v = parsed.success ? parsed.data : fallback[SETTINGS_KEY];
  return {
    version: settingsVersion(row ? row.value : undefined),
    quietHours: v.quiet_start === null || v.quiet_end === null ? null : { start: wallTime(v.quiet_start), end: wallTime(v.quiet_end) },
    ratePerMinute: v.rate_per_minute,
    maxPerDay: v.max_per_day,
    plans: growthPlanChoices(app.cfg.get().plans),
  };
}

async function afterCommit(request: FastifyRequest, step: () => Promise<unknown>, what: string): Promise<'done' | 'failed'> {
  try {
    await step();
    return 'done';
  } catch (error) {
    request.log.warn({ err: error }, `campaign: ${what} after the commit failed`);
    return 'failed';
  }
}

export const adminCampaignRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('campaigns.read');
  const write = app.requirePermission('campaigns.write');
  const send = app.requirePermission('campaigns.send');

  app.get(
    '/v1/admin/campaigns',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Push campaigns, newest first', querystring: adminCampaignListQuerySchema, response: { 200: adminCampaignPageSchema } },
    },
    async (request, reply) => {
      const q = request.query;
      const after = readCursorKey(listCursor, q.cursor);
      const rows = await adminCampaignList(app.pg, { statuses: q.status ? FILTER_STATUSES[q.status]! : null, beforeId: after?.id ?? null, limit: q.limit });
      // The figures the campaign's page shows: live while it sends and after its end until they are final, and
      // whether a brake stopped one that has not ended: read for the page's rows in one pipeline.
      const shown = rows.slice(0, q.limit);
      const counted = shown.filter(readsLiveResults);
      const open = shown.filter((r) => r.status === campaignStatus.code('scheduled') || r.status === campaignStatus.code('sending'));
      const live = new Map<string, LiveResults | null>();
      const stopped = new Set<string>();
      if (counted.length + open.length > 0) {
        try {
          const pipe = app.redis.pipeline();
          for (const r of counted) pipe.hgetall(app.keys.campaignCounters(r.id)).pfcount(app.keys.campaignOpens(r.id));
          if (open.length > 0) pipe.hmget(app.keys.campaignHold(), ...open.map((r) => r.id));
          const replies = (await pipe.exec()) ?? [];
          counted.forEach((r, i) => live.set(r.id, liveResultsOfReplies(replies[i * 2], replies[i * 2 + 1])));
          const holds = replies[counted.length * 2]?.[1];
          if (Array.isArray(holds)) for (const [i, r] of open.entries()) if (holds[i] === 'paused') stopped.add(r.id);
        } catch (error) {
          request.log.warn({ err: error }, 'campaigns: live figures unreadable');
        }
      }
      reply.header('cache-control', 'no-store');
      return pageOf(
        rows,
        q.limit,
        (r) => {
          const results = resultsOf(r, live.get(r.id) ?? null);
          return {
            id: r.id,
            name: r.name,
            status: campaignStatus.name(r.status),
            store: r.store === 2 ? ('bazaar' as const) : ('play' as const),
            mode: campaignSendMode.nameOrUndefined(r.sendMode) ?? 'now',
            ...(r.startsAtMs !== null ? { startsAt: wireTime(r.startsAtMs) } : {}),
            ...(r.sendMode === campaignSendMode.code('local') && r.localDate !== null && r.localMinute !== null ? { local: { date: r.localDate, time: wallTime(r.localMinute) } } : {}),
            updatedAt: wireTime(r.updatedAtMs),
            ...(stopped.has(r.id) && { hold: 'paused' as const }),
            results: results ? { sent: results.sent, opened: results.opened } : null,
          };
        },
        (r) => ({ id: r.id }),
      );
    },
  );

  app.get(
    '/v1/admin/campaigns/:id',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'A campaign with its results', params: adminCampaignParamsSchema, response: { 200: adminCampaignResultSchema } },
    },
    async (request, reply) => {
      const row = await adminCampaignGet(app.pg, campaignId(request.params.id));
      if (!row) throw notFound();
      const { live, hold } = await liveOf(app, row);
      reply.header('cache-control', 'no-store');
      return { campaign: campaignOf(row, live, hold, cityNamer(app, request.locale)) };
    },
  );

  app.post(
    '/v1/admin/campaigns',
    {
      preHandler: write,
      // The copied row's read and the insert, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'A new draft, or a copy of a campaign', body: adminCampaignCreateSchema, response: { 201: adminCampaignResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const created = await adminWrite(app, request, async (tx, trail) => {
        let base: DraftWire = { name: body.name, message: {}, link: { to: 'discover' }, audience: DEFAULT_AUDIENCE, timing: { mode: 'now' }, dailyCap: 1, ttlHours: 24 };
        if (body.copyFrom !== undefined) {
          const from = await adminCampaignGet(tx, campaignId(body.copyFrom));
          if (!from) throw notFound();
          base = { ...draftWireOf(from), name: body.name };
        }
        const draft: DraftWire = {
          name: body.name,
          message: body.message ?? base.message,
          link: body.link ?? base.link,
          audience: body.audience ?? base.audience,
          timing: body.timing ?? base.timing,
          dailyCap: body.dailyCap ?? base.dailyCap,
          ttlHours: body.ttlHours ?? base.ttlHours,
        };
        checkDraft(app, draft, null);
        const row = await adminCampaignInsert(tx, storedDraft(draft), actorOf(request).adminId);
        trail.record({
          action: 'campaign.create',
          target: 'campaign',
          targetId: row.id,
          detail: body.copyFrom !== undefined ? { copyFrom: body.copyFrom, name: row.name } : { after: draftWireOf(row) },
        });
        return row;
      });
      return reply.code(201).send({ campaign: campaignOf(created, null, null, cityNamer(app, request.locale)) });
    },
  );

  app.patch(
    '/v1/admin/campaigns/:id',
    {
      preHandler: write,
      // The locked read, the update, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: "Change a draft's fields", params: adminCampaignParamsSchema, body: adminCampaignUpdateSchema, response: { 200: adminCampaignResultSchema } },
    },
    async (request) => {
      const { baseRev, ...changes } = request.body;
      const out = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminCampaignForUpdate(tx, campaignId(request.params.id));
        if (!row) throw notFound();
        if (row.status !== campaignStatus.code('draft')) throw locked();
        if (row.rev !== baseRev) throw stale();
        const before = draftWireOf(row);
        const after: DraftWire = { ...before, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) };
        checkDraft(app, after, null);
        const stored = storedDraft(after);
        const normal = draftWireOf({ ...row, name: stored.name, message: stored.message, segment: stored.segment, deeplink: stored.deeplink, sendMode: stored.sendMode, scheduledAtMs: stored.scheduledAtMs, localDate: stored.localDate, localMinute: stored.localMinute, dailyCap: stored.dailyCap, ttlHours: stored.ttlHours });
        const changed = (Object.keys(normal) as (keyof DraftWire)[]).filter((key) => stableJson(normal[key]) !== stableJson(before[key]));
        if (changed.length === 0) {
          trail.unchanged();
          return row;
        }
        const updated = await adminCampaignUpdate(tx, row.id, baseRev, stored, actorOf(request).adminId);
        if (!updated) throw stale();
        trail.record({
          action: 'campaign.update',
          target: 'campaign',
          targetId: row.id,
          detail: { changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, normal[k]])) },
        });
        return updated;
      });
      return { campaign: campaignOf(out, null, null, cityNamer(app, request.locale)) };
    },
  );

  app.get(
    '/v1/admin/campaigns/:id/audience',
    {
      preHandler: write,
      // The campaign and the estimate (none when cached).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'About how many people the campaign reaches now', params: adminCampaignParamsSchema, response: { 200: adminCampaignAudienceSchema } },
    },
    async (request, reply) => {
      const row = await adminCampaignGet(app.pg, campaignId(request.params.id));
      if (!row) throw notFound();
      reply.header('cache-control', 'no-store');
      const key = app.keys.campaignEstimate(row.id, row.rev);
      const cached = await app.cache.get(key).catch(() => null);
      if (cached) {
        const parsed = adminCampaignAudienceSchema.safeParse(JSON.parse(cached));
        if (parsed.success) return parsed.data;
      }
      await takeAdminLimit(app, request, 'campaign-audience', CAMPAIGN_LIMITS.estimatesPerHour);
      // The audience as the page shows it (a stored segment that does not parse reads as the default one).
      const args = campaignSegmentArgs(segmentOf(audienceOf(row.segment)))!;
      const e = await campaignEstimate(app.pg, args, CAMPAIGN_LIMITS.estimateExactMax);
      const out = { estimate: e.matched, reachable: e.reachable, exact: e.exact, byLanguage: { fa: e.fa, en: e.en, tr: e.tr } };
      await app.cache.set(key, JSON.stringify(out), 'EX', 600).catch((error: unknown) => request.log.warn({ err: error }, 'campaigns: estimate not cached'));
      return out;
    },
  );

  app.post(
    '/v1/admin/campaigns/:id/schedule',
    {
      preHandler: send,
      // The locked read, the update, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Schedule a draft', params: adminCampaignParamsSchema, body: adminCampaignRevSchema, response: { 200: adminCampaignResultSchema } },
    },
    async (request) => {
      const nowMs = Date.now();
      const out = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminCampaignForUpdate(tx, campaignId(request.params.id));
        if (!row) throw notFound();
        if (row.status !== campaignStatus.code('draft')) throw locked();
        if (row.rev !== request.body.baseRev) throw stale();
        const draft = draftWireOf(row);
        checkDraft(app, draft, { nowMs });
        const startsAtMs = startsAtOf(draft, nowMs);
        const scheduled = await adminCampaignSchedule(tx, row.id, row.rev, startsAtMs, actorOf(request).adminId);
        if (!scheduled) throw stale();
        trail.record({
          action: 'campaign.schedule',
          target: 'campaign',
          targetId: row.id,
          detail: {
            mode: draft.timing.mode,
            startsAt: wireTime(startsAtMs),
            store: draft.audience.store,
            audience: segmentOf(draft.audience),
            languages: campaignLanguages(cleanMessage(draft.message)),
          },
        });
        return scheduled;
      });
      const sideEffects = await afterCommit(request, () => app.redis.zadd(app.keys.campaignDue(), out.startsAtMs ?? nowMs, out.id), 'arming the tick');
      return { campaign: campaignOf(out, null, null, cityNamer(app, request.locale)), sideEffects };
    },
  );

  app.post(
    '/v1/admin/campaigns/:id/cancel',
    {
      preHandler: send,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Cancel a scheduled or sending campaign', params: adminCampaignParamsSchema, body: adminCampaignRevSchema, response: { 200: adminCampaignResultSchema } },
    },
    async (request) => {
      const out = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminCampaignForUpdate(tx, campaignId(request.params.id));
        if (!row) throw notFound();
        if (row.status !== campaignStatus.code('scheduled') && row.status !== campaignStatus.code('sending')) throw locked();
        if (row.rev !== request.body.baseRev) throw stale();
        const cancelled = await adminCampaignCancel(tx, row.id, row.rev, actorOf(request).adminId);
        if (!cancelled) throw stale();
        trail.record({ action: 'campaign.cancel', target: 'campaign', targetId: row.id, detail: { from: campaignStatus.name(row.status) } });
        return cancelled;
      });
      // The worker stops at its next batch and clears the queue; the tick looks at once.
      const k = app.keys;
      const sideEffects = await afterCommit(
        request,
        () => app.redis.multi().set(k.campaignCancelled(out.id), '1', 'EX', CAMPAIGN_WORK_TTL_SECONDS).zadd(k.campaignDue(), 0, out.id).hdel(k.campaignHold(), out.id).exec(),
        'stopping the sends',
      );
      const { live } = await liveOf(app, out);
      return { campaign: campaignOf(out, live, null, cityNamer(app, request.locale)), sideEffects };
    },
  );

  app.post(
    '/v1/admin/campaigns/:id/resume',
    {
      preHandler: send,
      // The locked read, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Let a campaign that a brake stopped go on', params: adminCampaignParamsSchema, body: adminCampaignRevSchema, response: { 200: adminCampaignResultSchema } },
    },
    async (request) => {
      const { row, goes } = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminCampaignForUpdate(tx, campaignId(request.params.id));
        if (!row) throw notFound();
        if (row.status !== campaignStatus.code('scheduled') && row.status !== campaignStatus.code('sending')) throw locked();
        if (row.rev !== request.body.baseRev) throw stale();
        const { controls } = app.cfg.get();
        if (campaignBrakes.some((id) => isClosed(id, controls))) throw adminConflict('brake_closed', 'The brake that stopped it is still closed; open it first.');
        if ((await app.redis.hget(app.keys.campaignHold(), row.id)) !== 'paused') {
          // Somebody let it go on already.
          trail.unchanged();
          return { row, goes: false };
        }
        trail.record({ action: 'campaign.resume', target: 'campaign', targetId: row.id, detail: { from: campaignStatus.name(row.status) } });
        return { row, goes: true };
      });
      if (goes) {
        try {
          await resumeCampaign(app.redis, app.keys, row.id, row.status === campaignStatus.code('sending'), Date.now());
        } catch (error) {
          throw new HttpProblem('service_unavailable', { detail: 'The campaign could not be let go on; try again.', headers: { 'retry-after': '30' }, cause: error });
        }
      }
      const { live, hold } = await liveOf(app, row);
      return { campaign: campaignOf(row, live, hold, cityNamer(app, request.locale)) };
    },
  );

  app.post(
    '/v1/admin/campaigns/:id/test',
    {
      preHandler: write,
      // The campaign, the person, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Send the campaign to one test account', params: adminCampaignParamsSchema, body: adminCampaignTestSchema, response: { 202: adminCampaignTestResultSchema } },
    },
    async (request, reply) => {
      // The limit comes first: every try counts, whatever it finds. An unknown, purged or ordinary
      // account answers the same, so a role without users.read learns nothing about accounts here.
      await takeAdminLimit(app, request, 'campaign-test', CAMPAIGN_LIMITS.testsPerHour);
      const notTestAccount = () => fieldsInvalid([{ pointer: '/user', code: 'not_test_account', message: 'Test pushes go to test accounts only.' }]);
      const userId = app.publicIds.user.decodeId(request.body.user);
      const row = await adminCampaignGet(app.pg, campaignId(request.params.id));
      if (!row) throw notFound();
      if (campaignLanguages(messageOf(row.message)).length === 0) {
        throw fieldsInvalid([{ pointer: '/message', code: 'text_required', message: 'Write a title and text in at least one language.' }]);
      }
      if (userId === null) throw notTestAccount();
      const target = await campaignTestTarget(app.pg, userId);
      if (!target || target.status === 8 || !target.test) throw notTestAccount();
      await adminWrite(app, request, async (_tx, trail) => {
        trail.record({ action: 'campaign.test', target: 'campaign', targetId: row.id, detail: { to: request.body.user } });
      });
      try {
        await app.jobs.add('campaigns', 'test', jobId('test', row.id, userId, Math.floor(Date.now() / 60_000)), { campaignId: row.id, userId }, { attempts: 3, backoffMs: 30_000 });
      } catch (error) {
        throw new HttpProblem('service_unavailable', { detail: 'The test push could not be queued; try again.', headers: { 'retry-after': '30' }, cause: error });
      }
      return reply.code(202).send({ queued: true as const });
    },
  );

  // ─── The audience's city picker ───

  app.get(
    '/v1/admin/cities',
    {
      preHandler: read,
      // The in-memory city table (the app's search); the limit is in Valkey.
      config: { pgBudget: 0 },
      schema: { tags, summary: 'Search the city table for an audience', querystring: adminCitiesQuerySchema, response: { 200: adminCityListSchema } },
    },
    async (request, reply) => {
      await takeAdminLimit(app, request, 'campaign-cities', CAMPAIGN_LIMITS.citySearchesPerMinute, 60_000);
      const { q, country } = request.query;
      reply.header('cache-control', 'no-store');
      return { items: app.cities.search(q, request.locale, country) };
    },
  );

  app.get(
    '/v1/admin/cities/:id/nearby',
    {
      preHandler: read,
      // The in-memory city table; the limit (the search's own) is in Valkey.
      config: { pgBudget: 0 },
      schema: { tags, summary: "A city's nearby places in its country", params: adminCityParamsSchema, response: { 200: adminNearbyCityListSchema } },
    },
    async (request, reply) => {
      await takeAdminLimit(app, request, 'campaign-cities', CAMPAIGN_LIMITS.citySearchesPerMinute, 60_000);
      const city = app.cities.get(Number(request.params.id));
      if (!city) throw new HttpProblem('not_found', { detail: 'No such city.' });
      const items = app.cities
        .within(city, CAMPAIGN_LIMITS.nearbyKm)
        .filter((near) => near.city.id !== city.id && near.city.country === city.country)
        .slice(0, CAMPAIGN_LIMITS.nearbyMax)
        .map((near) => ({ id: near.city.id, name: app.cities.nameOf(near.city, request.locale), country: near.city.country, km: Math.round(near.km) }));
      reply.header('cache-control', 'no-store');
      return { items };
    },
  );

  // ─── Sending rules ───

  app.get(
    '/v1/admin/campaign-settings',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Campaign sending rules', response: { 200: adminCampaignSettingsSchema } } },
    async (_request, reply) => {
      const rows = await configValues(app.pg, [SETTINGS_KEY]);
      reply.header('cache-control', 'no-store');
      return settingsOf(app, rows[0]);
    },
  );

  app.put(
    '/v1/admin/campaign-settings',
    {
      preHandler: send,
      // The locked read, the value, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change the campaign sending rules', body: adminCampaignSettingsUpdateSchema, response: { 200: adminCampaignSettingsSchema } },
    },
    async (request) => {
      const body = request.body;
      const quiet = body.quietHours;
      if (quiet && quiet.start === quiet.end) throw fieldsInvalid([{ pointer: '/quietHours', code: 'quiet_empty', message: 'Start and end must differ.' }]);
      const value = appConfigSchemas[SETTINGS_KEY].parse({
        quiet_start: quiet ? minuteOfDay(quiet.start) : null,
        quiet_end: quiet ? minuteOfDay(quiet.end) : null,
        rate_per_minute: body.ratePerMinute,
        max_per_day: body.maxPerDay,
      });
      const saved = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, SETTINGS_KEY);
        if (settingsVersion(stored.exists ? stored.value : undefined) !== body.baseVersion) {
          throw adminConflict('settings_changed', 'The sending rules were changed meanwhile; load them again.');
        }
        const before = appConfigSchemas[SETTINGS_KEY].safeParse(stored.value);
        const beforeRate = before.success ? before.data.rate_per_minute : app.cfg.get().app[SETTINGS_KEY].rate_per_minute;
        if (beforeRate !== value.rate_per_minute && !callerMay(app, request, 'config.write')) {
          throw adminForbidden('role', 'The send rate is changed by a role that may change the app settings.', { permissions: ['config.write'] });
        }
        if (stored.exists && stableJson(stored.value) === stableJson(value)) {
          trail.unchanged();
          return null;
        }
        const row = await configValueSave(tx, SETTINGS_KEY, value, actorOf(request).adminId, stored.exists);
        if (!row) throw adminConflict('settings_changed', 'The sending rules were changed meanwhile; load them again.');
        trail.record({ action: 'config.update', target: 'config', detail: { key: SETTINGS_KEY, before: stored.exists ? stored.value : null, after: value } });
        return row;
      });
      if (saved) {
        if (!(await app.cfg.announce())) request.log.warn({ key: SETTINGS_KEY }, 'campaign settings: saved; the announcement is retried in the background');
        return settingsOf(app, saved);
      }
      return settingsOf(app, (await configValues(app.pg, [SETTINGS_KEY]))[0]);
    },
  );
};

