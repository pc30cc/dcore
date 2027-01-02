import {
  cancelSocialPlan,
  decideSocialPlanRequest,
  mySocialPlans,
  postSocialPlan,
  profileCards,
  requestSocialPlan,
  socialPlanRequests,
  withdrawSocialPlanRequest,
  type SocialPlanRow,
} from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  idSchema,
  publicUidSchema,
  socialMyPlansSchema,
  socialPlanAnswerSchema,
  socialPlanBodySchema,
  socialPlanDecisionBodySchema,
  socialPlanDecisionResultSchema,
  socialPlanRequestBodySchema,
  socialPlanRequestResultSchema,
  socialPlanRequestStatus,
  socialPlanRequestsSchema,
  socialPlanStatus,
  socialPlansListKey,
  socialPlansPageSchema,
  socialPlansQuerySchema,
  SOCIAL_LIMITS,
  SOCIAL_PLAN_DAYS_AHEAD,
  SOCIAL_PLAN_LEAD_MINUTES,
  wireTime,
  type SocialPlan,
  type SocialPlanRequests,
} from '@app/shared';
import {
  NOBODY,
  SOCIAL_PLAN_END_MS,
  jobId,
  loadCards,
  readSocialPlansLive,
  socialListServes,
  socialPlansListSchema,
  useCounter,
  utcDay,
  writeSocialPlanLive,
  type CardSource,
  type SocialPlansList,
} from '@app/shared/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { nextId } from '../auth/sessions.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { activeAccount, type ActiveAccount } from '../services/active.js';
import { requireScope } from '../services/session.js';
import { announceSocialMatch } from '../services/socialMatch.js';
import { enabledPurposeIds, refuseSocialContact, renderSocialCard, renderSocialPlan, socialPlansOpen, type SocialPlanView, type SocialSettings } from '../services/socialMode.js';

/**
 * Social plans, for an active account in social mode (409 `social_off`
 * otherwise) while plans are open (social mode's switch and the plans
 * switch; 409 `social_disabled` otherwise):
 *
 *   GET    /v1/social/plans                      a page of the list the worker builds (`soc:<uid>:plans:<purpose|all>`,
 *                                                job `social` with `plans`), `building: true` until it exists; each
 *                                                plan's live state from `splan:<id>`; the page's missing cards in
 *                                                one statement
 *   GET    /v1/social/plans/mine                 hosted and asked-to-join plans not ended (1 statement, and the
 *                                                missing cards)
 *   POST   /v1/social/plans                      a plan (1 statement); 422 field_invalid, 422 line_rejected (a banned
 *                                                term; `reason` `contact` with a pointer at /title or /note for a
 *                                                link or a contact), 429 quota_exceeded (`social_plans`), 403
 *                                                location_required
 *   DELETE /v1/social/plans/{id}                 the host cancels (1 statement); the guests going are pushed
 *   POST   /v1/social/plans/{id}/requests        ask to join (1 statement); 422 line_rejected (as a plan's texts, at
 *                                                /message), 404, 409 plan_full, 409
 *                                                already_requested, 429 quota_exceeded (`social_plan_requests`);
 *                                                the host pushed at most once an hour per plan
 *   DELETE /v1/social/plans/{id}/requests        withdraw a pending request (1 statement); 409 conflict once answered
 *   GET    /v1/social/plans/{id}/requests        the host reads the requests (1 statement, and the missing cards)
 *   POST   /v1/social/plans/{id}/requests/{uid}  the host answers (1 statement); accepting opens or reuses the
 *                                                conversation (source 5) and pushes the guest; 409 plan_full
 *
 * A plan is shown like a social card: its city and rounded distance between
 * cell centres, none while either side hides distances; never a cell or a
 * position. A plan ends 6 h after its start.
 */

const BUILD_SLOT_MS = 30_000;
/** Clock slack between the API and the worker when comparing change times with the list's build time. */
const CHANGE_SLACK_MS = 60_000;
const STATS_TTL_SECONDS = 100 * 86_400;
const PLAN_PUSH_GAP_SECONDS = 3_600;
const REQUESTS_MAX = 100;
const LEAD_MS = SOCIAL_PLAN_LEAD_MINUTES * 60_000;
const AHEAD_MS = SOCIAL_PLAN_DAYS_AHEAD * 86_400_000;
/** Control characters other than a line break (a title holds none at all). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;

const pageCursorSchema = z.object({ b: z.number().int(), o: z.number().int().min(0) });
const planParamsSchema = z.object({ id: idSchema });
const decisionParamsSchema = z.object({ id: idSchema, publicId: publicUidSchema });
const PUSH_OPTIONS = { attempts: 3, backoffMs: 5_000 };

type DayCounter = 'plans' | 'plan_requests' | 'plan_accepted';

function fieldProblem(where: 'body' | 'query', pointer: string, message: string): HttpProblem {
  return new HttpProblem('field_invalid', { detail: message, errors: [{ in: where, pointer, code: 'invalid', message }] });
}

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** A plan's stored status as its readers see it: cancelled and removed alike, ended 6 h after the start. */
export function planStatusOf(code: number, startsAtMs: number, now: number): SocialPlan['status'] {
  const name = socialPlanStatus.nameOrUndefined(code);
  if (name === 'cancelled' || name === 'removed') return 'cancelled';
  if (name === 'ended' || startsAtMs + SOCIAL_PLAN_END_MS <= now) return 'ended';
  return name === 'full' ? 'full' : 'open';
}

/** A request status code as the plan's reader sees their own (a withdrawn one is none). */
function myRequestOf(code: number | null | undefined): SocialPlan['myRequest'] {
  const name = code === null || code === undefined ? undefined : socialPlanRequestStatus.nameOrUndefined(code);
  return name === 'pending' || name === 'accepted' || name === 'declined' ? name : undefined;
}

export const socialPlansRoutes: FastifyPluginAsyncZod = async (app) => {
  const fullOnly = requireScope(app, app.account, ['full']);
  const tags = ['social'];
  const renderer = () => ({ publicIds: app.publicIds, cities: app.cities, media: app.mediaCdn.media, catalogue: app.cfg.get() });

  const settingsOf = (): SocialSettings => {
    const settings = app.cfg.get().app['social.settings'];
    if (!socialPlansOpen(settings)) throw new HttpProblem('social_disabled', { detail: 'Plans are not available.' });
    return settings;
  };

  /** The active account in social mode while plans are open. */
  const planAccount = async (request: FastifyRequest): Promise<{ account: ActiveAccount; settings: SocialSettings }> => {
    const settings = settingsOf();
    const account = await activeAccount(app, request);
    if (account.view.profile?.modeSocial !== true) throw new HttpProblem('social_off', { detail: 'Turn social mode on first.' });
    return { account, settings };
  };

  /** Counts a social day counter (kv-core); a failure only costs a number in the panel. */
  const countDay = (request: FastifyRequest, name: DayCounter) => {
    const key = app.keys.socialDay(name, utcDay(Date.now()));
    return app.redis
      .multi()
      .incr(key)
      .expire(key, STATS_TTL_SECONDS)
      .exec()
      .catch((error: unknown) => request.log.warn({ err: error }, 'social plans: day counter not counted'));
  };

  /** A plan's live state written; a failure leaves lists built before stale until they are built again. */
  const noteLive = (request: FastifyRequest, planId: string, startsAtMs: number, change: Parameters<typeof writeSocialPlanLive>[4]) =>
    writeSocialPlanLive(app.redis, app.keys, planId, startsAtMs, change).catch((error: unknown) =>
      request.log.warn({ err: error }, 'social plans: live state not written'),
    );

  const push = (request: FastifyRequest, id: string, data: Record<string, unknown>) =>
    app.jobs.add('push', 'send', id, data, PUSH_OPTIONS).catch((error: unknown) => request.log.warn({ err: error }, 'social plans: push not queued'));

  /** Cards of `refs` from the card cache, the misses built in one statement. */
  const cardsOf = async (request: FastifyRequest, refs: { userId: string; version: number }[]): Promise<Map<string, CardSource>> => {
    if (refs.length === 0) return new Map();
    const catalogue = (await app.redis.get(app.keys.catalogueVersion())) ?? '0';
    return (
      await loadCards(
        app.cache,
        app.keys,
        refs,
        catalogue,
        (ids) => profileCards(app.pg, ids),
        (error) => request.log.warn({ err: error }, 'social plans: cards not cached'),
      )
    ).cards;
  };

  const viewOf = (row: SocialPlanRow, now: number, hosting: boolean): SocialPlanView => ({
    id: row.id,
    hostId: row.hostId,
    hostKm: row.hostDistanceM === null ? null : row.hostDistanceM / 1_000,
    hostPurposes: row.hostPurposes,
    hostLine: row.hostLine,
    purpose: row.purpose,
    title: row.title,
    note: row.note,
    startsAtMs: row.startsAtMs,
    cityId: row.cityId,
    km: row.distanceM === null ? null : row.distanceM / 1_000,
    capacity: row.capacity,
    going: row.going,
    status: planStatusOf(row.status, row.startsAtMs, now),
    ...(hosting ? { mine: true, pending: row.pending } : { myRequest: myRequestOf(row.myRequest) }),
  });

  // ─── The list ───────────────────────────────────────────────────────────

  app.get(
    '/v1/social/plans',
    {
      preHandler: fullOnly,
      // The page's missing cards (one statement, a second when cards of the page are gone); the own view raises it itself.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Plans near the viewer, soonest first', querystring: socialPlansQuerySchema, response: { 200: socialPlansPageSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await planAccount(request);
      const { purpose, limit } = request.query;
      const offered = enabledPurposeIds(settings);
      if (purpose !== undefined && !offered.has(purpose)) throw fieldProblem('query', '/purpose', 'This purpose is not offered.');
      const userId = account.session.userId;
      const now = Date.now();
      reply.header('cache-control', 'private, no-store');

      const [stored, outdated] = await app.cache.mget(app.keys.socialList(userId, socialPlansListKey(purpose)), app.keys.socialOutdated(userId));
      let list: SocialPlansList | null = null;
      if (stored) {
        try {
          const parsed = socialPlansListSchema.safeParse(JSON.parse(stored));
          if (parsed.success && socialListServes(parsed.data.b, outdated)) list = parsed.data;
        } catch {
          list = null;
        }
      }
      const cursor = request.query.cursor === undefined ? null : decodeCursor(pageCursorSchema, request.query.cursor);
      if (request.query.cursor !== undefined && !cursor) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      if (!list) {
        if (cursor) return { plans: [] };
        try {
          await app.jobs.add('deck', 'social', jobId('social', userId, 'plans', purpose ?? 0, Math.floor(now / BUILD_SLOT_MS)), {
            userId,
            plans: true,
            ...(purpose !== undefined ? { purpose } : {}),
          });
        } catch (error) {
          request.log.warn({ err: error }, 'social plans: list build not queued');
        }
        return { plans: [], building: true as const };
      }
      if (cursor && cursor.b !== list.b) return { plans: [] };

      const start = cursor?.o ?? 0;
      const window = list.e.slice(start, start + limit + 10);
      const hosts = [...new Set(window.map((e) => e.h))];
      const pipeline = app.redis.pipeline();
      if (hosts.length > 0) {
        pipeline.zmscore(app.keys.accountsHidden(), ...hosts);
        pipeline.zmscore(app.keys.socialLineChanged(), ...hosts);
        for (const host of hosts) pipeline.exists(app.keys.likesBlocked(userId, host));
      }
      const [replies, live] = await Promise.all([
        hosts.length > 0 ? pipeline.exec() : Promise.resolve([]),
        readSocialPlansLive(app.redis, app.keys, window.map((e) => e.i), userId),
      ]);
      const failed = replies?.find(([error]) => error !== null)?.[0];
      if (failed) throw failed;
      const hiddenAt = (replies?.[0]?.[1] ?? []) as (string | null)[];
      const changedAt = (replies?.[1]?.[1] ?? []) as (string | null)[];
      const hidden = new Set<string>();
      const lineStale = new Set<string>();
      hosts.forEach((host, i) => {
        const at = hiddenAt[i];
        if (at !== null && at !== undefined && Number(at) >= list.b - CHANGE_SLACK_MS) hidden.add(host);
        const changed = changedAt[i];
        if (changed !== null && changed !== undefined && Number(changed) >= list.b - CHANGE_SLACK_MS) lineStale.add(host);
        if (Number(replies?.[2 + i]?.[1] ?? 0) > 0) hidden.add(host);
      });

      const shown = window.filter((e) => {
        if (hidden.has(e.h) || !offered.has(e.p) || e.s <= now) return false;
        const status = live.get(e.i)?.status ?? e.st;
        return status === socialPlanStatus.code('open') || status === socialPlanStatus.code('full');
      });
      const head = shown.slice(0, limit);
      const loaded = await cardsOf(request, head.map((e) => ({ userId: e.h, version: e.v })));
      const missing = head.filter((e) => !loaded.has(e.h)).length;
      if (missing > 0) {
        const extra = shown.slice(limit, limit + missing + 2).filter((e) => !loaded.has(e.h));
        for (const [id, card] of await cardsOf(request, extra.map((e) => ({ userId: e.h, version: e.v })))) loaded.set(id, card);
      }

      const hidesDistance = account.view.profile?.hideDistance === true;
      const deps = renderer();
      const plans: SocialPlan[] = [];
      const visible = new Set(shown.map((e) => e.i));
      let consumed = 0;
      for (const e of window) {
        if (plans.length >= limit) break;
        consumed += 1;
        const card = visible.has(e.i) ? loaded.get(e.h) : undefined;
        if (!card) continue;
        const state = live.get(e.i);
        plans.push(
          renderSocialPlan(
            deps,
            offered,
            {
              id: e.i,
              hostId: e.h,
              hostKm: e.hk,
              hostPurposes: e.hp,
              hostLine: lineStale.has(e.h) ? null : e.hl,
              purpose: e.p,
              title: e.t,
              note: e.n,
              startsAtMs: e.s,
              cityId: e.c,
              km: e.k,
              capacity: e.cap,
              going: Math.min(state?.going ?? e.g, e.cap),
              status: planStatusOf(state?.status ?? e.st, e.s, now),
              myRequest: myRequestOf(state?.requests.get(userId) ?? e.r),
            },
            card,
            hidesDistance,
            request.locale,
          ),
        );
      }
      const next = start + consumed;
      return { plans, ...(next < list.e.length ? { nextCursor: encodeCursor({ b: list.b, o: next }) } : {}) };
    },
  );

  // ─── The own plans ──────────────────────────────────────────────────────

  app.get(
    '/v1/social/plans/mine',
    {
      preHandler: fullOnly,
      // The plans (1) and their missing cards (1).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The plans the viewer hosts or asked to join, not ended, soonest first', response: { 200: socialMyPlansSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await planAccount(request);
      const userId = account.session.userId;
      const now = Date.now();
      const mine = await scrubbed(() => mySocialPlans(app.pg, userId, SOCIAL_LIMITS.plansMineMax));
      const all = [...mine.hosting, ...mine.joined];
      const loaded = await cardsOf(request, [...new Map(all.map((p) => [p.hostId, { userId: p.hostId, version: p.hostVer }])).values()]);
      const hidesDistance = account.view.profile?.hideDistance === true;
      const offered = enabledPurposeIds(settings);
      const deps = renderer();
      const render = (rows: SocialPlanRow[], hosting: boolean): SocialPlan[] =>
        rows.flatMap((row) => {
          const card = loaded.get(row.hostId);
          return card ? [renderSocialPlan(deps, offered, viewOf(row, now, hosting), card, hidesDistance, request.locale)] : [];
        });
      reply.header('cache-control', 'private, no-store');
      return { hosting: render(mine.hosting, true), joined: render(mine.joined, false) };
    },
  );

  // ─── Posting and cancelling ─────────────────────────────────────────────

  app.post(
    '/v1/social/plans',
    {
      preHandler: fullOnly,
      // The plan (1) and, when not cached, the own card (1).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Post a plan', body: socialPlanBodySchema, response: { 201: socialPlanAnswerSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await planAccount(request);
      const userId = account.session.userId;
      const body = request.body;
      const now = Date.now();
      const offered = enabledPurposeIds(settings);
      if (!offered.has(body.purpose)) throw fieldProblem('body', '/purpose', 'This purpose is not offered.');
      const startsAtMs = Date.parse(body.startsAt);
      if (!Number.isFinite(startsAtMs) || startsAtMs < now + LEAD_MS || startsAtMs > now + AHEAD_MS) {
        throw fieldProblem('body', '/startsAt', `A plan starts between ${SOCIAL_PLAN_LEAD_MINUTES} minutes and ${SOCIAL_PLAN_DAYS_AHEAD} days from now.`);
      }
      if (CONTROL.test(body.title)) throw fieldProblem('body', '/title', 'One line of text.');
      if (body.note !== undefined && CONTROL.test(body.note)) throw fieldProblem('body', '/note', 'Text and line breaks only.');
      const terms = app.cfg.get().bannedTerms;
      const locales = [request.locale, account.view.locale];
      if (terms.severity(body.title, 'about', locales) >= 2 || (body.note !== undefined && terms.severity(body.note, 'about', locales) >= 2)) {
        throw new HttpProblem('line_rejected', { detail: 'This text cannot be used.' });
      }
      refuseSocialContact(body.title, '/title', 'A title cannot hold a link or a contact.');
      refuseSocialContact(body.note, '/note', 'A note cannot hold a link or a contact.');

      const planId = nextId(app);
      const posted = await scrubbed(() =>
        postSocialPlan(app.pg, {
          id: planId,
          hostId: userId,
          purpose: body.purpose,
          title: body.title,
          note: body.note ?? null,
          startsAtMs,
          capacity: body.capacity,
          maxOpen: account.test ? null : settings.plans.max_open,
        }),
      );
      switch (posted.outcome) {
        case 'no_profile':
          throw new HttpProblem('social_off', { detail: 'Turn social mode on first.' });
        case 'no_place':
          throw new HttpProblem('location_required');
        case 'quota':
          throw new HttpProblem('quota_exceeded', { extensions: { feature: 'social_plans', resetsAt: wireTime(posted.resetsAtMs), canBuy: false } });
        case 'posted':
          break;
      }
      await countDay(request, 'plans');
      await noteLive(request, planId, startsAtMs, { status: socialPlanStatus.code('open'), going: 0 });
      const card = (await cardsOf(request, [{ userId, version: posted.hostVer }])).get(userId);
      if (!card) throw new HttpProblem('internal', { detail: 'The plan was posted; read it again from your plans.' });
      const plan = renderSocialPlan(
        renderer(),
        offered,
        {
          id: planId,
          hostId: userId,
          hostKm: 0,
          hostPurposes: posted.purposes,
          hostLine: posted.line,
          purpose: body.purpose,
          title: body.title,
          note: body.note ?? null,
          startsAtMs,
          cityId: posted.cityId,
          km: 0,
          capacity: body.capacity,
          going: 0,
          status: 'open',
          mine: true,
          pending: 0,
        },
        card,
        account.view.profile?.hideDistance === true,
        request.locale,
      );
      reply.code(201).header('cache-control', 'private, no-store');
      return { plan };
    },
  );

  app.delete(
    '/v1/social/plans/:id',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Cancel an own plan (the guests going are told)', params: planParamsSchema },
    },
    async (request, reply) => {
      const { account } = await planAccount(request);
      const planId = request.params.id;
      const cancelled = await scrubbed(() => cancelSocialPlan(app.pg, planId, account.session.userId));
      if (cancelled.outcome === 'missing') throw new HttpProblem('not_found');
      if (cancelled.outcome === 'cancelled') {
        await noteLive(request, planId, cancelled.startsAtMs, { status: socialPlanStatus.code('cancelled') });
        for (const guestId of cancelled.guests) {
          await push(request, jobId('send', 'social', 'cancelled', planId, guestId), { type: 'social', userId: guestId, kind: 'plan_cancelled', planId });
        }
      }
      return reply.code(204).send();
    },
  );

  // ─── Requests ───────────────────────────────────────────────────────────

  app.post(
    '/v1/social/plans/:id/requests',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: 'Ask to join a plan',
        params: planParamsSchema,
        // The message is optional: no body at all asks without one.
        body: socialPlanRequestBodySchema.nullish(),
        response: { 200: socialPlanRequestResultSchema },
      },
    },
    async (request) => {
      const { account, settings } = await planAccount(request);
      const userId = account.session.userId;
      const planId = request.params.id;
      const message = request.body?.message ?? null;
      if (message !== null) {
        if (CONTROL.test(message)) throw fieldProblem('body', '/message', 'Text and line breaks only.');
        if (app.cfg.get().bannedTerms.severity(message, 'about', [request.locale, account.view.locale]) >= 2) {
          throw new HttpProblem('line_rejected', { detail: 'This text cannot be used.' });
        }
        refuseSocialContact(message, '/message', 'A message cannot hold a link or a contact.');
      }
      const now = Date.now();
      const quotaKey = app.keys.quota('plan_requests', userId, utcDay(now));
      let counted = false;
      if (!account.test) {
        const used = await useCounter(app.redis, quotaKey, settings.plans.daily_requests, 2 * 86_400);
        if (!used.allowed) {
          throw new HttpProblem('quota_exceeded', { extensions: { feature: 'social_plan_requests', resetsAt: wireTime(nextUtcMidnight(now)), canBuy: false } });
        }
        counted = true;
      }
      const giveBack = async () => {
        if (counted) await useCounter(app.redis, quotaKey, -1, 1, -1).catch(() => undefined);
      };

      let outcome;
      try {
        outcome = await scrubbed(() => requestSocialPlan(app.pg, { planId, userId, message }));
      } catch (error) {
        await giveBack();
        throw error;
      }
      switch (outcome.outcome) {
        case 'not_found':
          await giveBack();
          throw new HttpProblem('not_found');
        case 'full':
          await giveBack();
          throw new HttpProblem('plan_full', { detail: 'This plan is full.' });
        case 'already':
          await giveBack();
          throw new HttpProblem('already_requested', { detail: 'You asked to join this plan already.' });
        case 'requested':
          break;
      }
      await countDay(request, 'plan_requests');
      await noteLive(request, planId, outcome.startsAtMs, { requests: { [userId]: socialPlanRequestStatus.code('pending') } });
      await notifyHost(request, planId, outcome.hostId, outcome.notify);
      return { status: 'pending' as const };
    },
  );

  /**
   * One push an hour at most per plan to its host (`splanw:<id>`, kv-core), the plan's requests grouped under its tag. A
   * host who may not see the asker is not told, which the asker's wait must not show: the gap is taken for nobody, and
   * the push is not waited for.
   */
  async function notifyHost(request: FastifyRequest, planId: string, hostId: string, told: boolean): Promise<void> {
    const failed = (error: unknown) => request.log.warn({ err: error }, 'social plans: request push not queued');
    try {
      const first = await app.redis.set(app.keys.socialPlanPush(told ? planId : NOBODY), '1', 'EX', PLAN_PUSH_GAP_SECONDS, 'NX');
      if (!told || first !== 'OK') return;
      const slot = Math.floor(Date.now() / (PLAN_PUSH_GAP_SECONDS * 1_000));
      void app.jobs
        .add('push', 'send', jobId('send', 'social', 'plan', planId, slot), { type: 'social', userId: hostId, kind: 'plan_request', planId }, PUSH_OPTIONS)
        .catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  app.delete(
    '/v1/social/plans/:id/requests',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Withdraw a pending request to join', params: planParamsSchema },
    },
    async (request, reply) => {
      const { account } = await planAccount(request);
      const userId = account.session.userId;
      const planId = request.params.id;
      const withdrawn = await scrubbed(() => withdrawSocialPlanRequest(app.pg, planId, userId));
      if (withdrawn.outcome === 'answered') throw new HttpProblem('conflict', { detail: 'The host answered this request already.' });
      if (withdrawn.outcome === 'withdrawn') {
        await noteLive(request, planId, withdrawn.startsAtMs, { requests: { [userId]: socialPlanRequestStatus.code('withdrawn') } });
      }
      return reply.code(204).send();
    },
  );

  app.get(
    '/v1/social/plans/:id/requests',
    {
      preHandler: fullOnly,
      // The requests (1) and their missing cards (1).
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The requests to join an own plan, pending first', params: planParamsSchema, response: { 200: socialPlanRequestsSchema } },
    },
    async (request, reply) => {
      const { account, settings } = await planAccount(request);
      const hostId = account.session.userId;
      const rows = await scrubbed(() => socialPlanRequests(app.pg, request.params.id, hostId, REQUESTS_MAX));
      if (!rows) throw new HttpProblem('not_found');
      const loaded = await cardsOf(request, rows.map((r) => ({ userId: r.userId, version: r.profileVer })));
      const hidesDistance = account.view.profile?.hideDistance === true;
      const offered = enabledPurposeIds(settings);
      const deps = renderer();
      const requests: SocialPlanRequests['requests'] = [];
      for (const r of rows) {
        const card = loaded.get(r.userId);
        const status = socialPlanRequestStatus.nameOrUndefined(r.status);
        if (!card || !status) continue;
        requests.push({
          user: renderSocialCard(
            deps,
            offered,
            r.userId,
            card,
            { km: hidesDistance || r.distanceM === null ? null : r.distanceM / 1_000, purposes: r.purposes, line: r.line, wavedAtYou: false },
            request.locale,
          ),
          ...(r.message ? { message: r.message } : {}),
          status,
          createdAt: wireTime(r.createdAtMs),
        });
      }
      reply.header('cache-control', 'private, no-store');
      return { requests };
    },
  );

  app.post(
    '/v1/social/plans/:id/requests/:publicId',
    {
      preHandler: fullOnly,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: 'Accept or decline a request to join an own plan; accepting opens the conversation',
        params: decisionParamsSchema,
        body: socialPlanDecisionBodySchema,
        response: { 200: socialPlanDecisionResultSchema },
      },
    },
    async (request) => {
      const { account } = await planAccount(request);
      const hostId = account.session.userId;
      const planId = request.params.id;
      const guestId = app.publicIds.user.decodeId(request.params.publicId);
      if (!guestId || guestId === hostId) throw new HttpProblem('not_found');
      const accept = request.body.decision === 'accept';
      const outcome = await scrubbed(() => decideSocialPlanRequest(app.pg, { planId, hostId, userId: guestId, accept, matchId: nextId(app) }));
      switch (outcome.outcome) {
        case 'not_found':
          throw new HttpProblem('not_found');
        case 'full':
          throw new HttpProblem('plan_full', { detail: 'This plan is full.' });
        case 'conflict':
          throw new HttpProblem('conflict', { detail: 'This request was answered the other way already.' });
        case 'declined':
          // The person learns it from the request's status only.
          await noteLive(request, planId, outcome.startsAtMs, { requests: { [guestId]: socialPlanRequestStatus.code('declined') } });
          return {};
        case 'again':
          return { chat: { conversationId: outcome.chatId } };
        case 'accepted':
          break;
      }
      await countDay(request, 'plan_accepted');
      await noteLive(request, planId, outcome.startsAtMs, {
        status: outcome.status,
        going: outcome.going,
        requests: { [guestId]: socialPlanRequestStatus.code('accepted') },
      });
      if (outcome.match) await announceSocialMatch(app, request, outcome.match, hostId, guestId, { matchPush: false });
      await push(request, jobId('send', 'social', 'accepted', planId, guestId), { type: 'social', userId: guestId, kind: 'plan_accepted', planId });
      return { chat: { conversationId: outcome.chatId } };
    },
  );
};
