import {
  adminGiftTarget,
  countGroupGift,
  groupGiftList,
  startGroupGift,
  stopGroupGift,
  type AdminPeopleFilter as StoredFilter,
  type GroupGiftRow,
} from '@app/db';
import {
  BILLING_GIFTS_PER_HOUR,
  GROUP_GIFT_EVERY_DAYS,
  GROUP_GIFT_PEOPLE_MAX,
  GROUP_GIFT_WAIT_SECONDS,
  adminGiftFilterSchema,
  adminGiftResultSchema,
  adminGiftSchema,
  adminGroupGiftListSchema,
  adminGroupGiftPreviewQuerySchema,
  adminGroupGiftPreviewSchema,
  adminGroupGiftRequestSchema,
  adminGroupGiftResultSchema,
  adminPeopleFilterOf,
  gender,
  groupGiftKind,
  groupGiftState,
  idSchema,
  pageQuerySchema,
  publicUidSchema,
  wireTime,
  type AdminGiftFilter,
  type AdminGroupGift,
  type Permission,
} from '@app/shared';
import { accountJobAttempts, accountJobIds, accountJobNames } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { afterCommit, withIdLease } from '../admin/effects.js';
import { GIFT_LIMIT, checkGift, giftAfterCommit, giftGivenOf, recordGift } from '../admin/gifts.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminConflict, adminForbidden, fieldInvalid } from '../admin/problems.js';
import { claimRequestOnce, viewStoreOf } from '../admin/purchases.js';
import { adminRefOf, callerMay, noSuchUser, readUserParam } from '../admin/refs.js';
import { cityLabelsOf } from '../admin/userDetails.js';
import { nextId } from '../auth/sessions.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';

/**
 * Gifts from the panel (the same gift to 2 to 50 chosen people is a bulk
 * action: adminUserBulk.ts):
 *
 *   POST /v1/admin/users/{id}/gift     one gift to one person (billing.grant or users.gift)
 *   GET  /v1/admin/gifts/preview       how many people a gift to a group would reach (the owner)
 *   POST /v1/admin/gifts               begins one (the owner)
 *   GET  /v1/admin/gifts               gifts to groups, newest first, with how far each has come (billing.read)
 *   POST /v1/admin/gifts/{id}/stop     stops the one that runs (the owner)
 *
 * A person's gift is their wallet's or their plan's in the write's
 * transaction, with the audit row it always had; the days of a plan begin
 * when what they have runs out.
 *
 * A gift to a group is only begun here: who gets it is frozen in the
 * transaction with its audit row, and the worker (`account/gift-group`)
 * gives it a person at a time after GROUP_GIFT_WAIT_SECONDS. Its caps are
 * the server's, whatever asks: so many of a thing a person (GIFT_MAX.group,
 * and the table's own CHECKs), one gift at a time, at most
 * GROUP_GIFT_PEOPLE_MAX people, none who had one in the last
 * GROUP_GIFT_EVERY_DAYS days, and never more people than were counted when
 * the total was typed.
 */

export const GROUP_GIFTS_PER_HOUR = 10;

const userParams = z.object({ id: publicUidSchema });
const giftParams = z.object({ id: idSchema });
const listCursor = z.object({ id: idSchema });

/** 403 `role` unless the caller holds one of `permissions`. */
function requireAny(app: FastifyInstance, request: FastifyRequest, permissions: readonly Permission[]): void {
  if (!permissions.some((permission) => callerMay(app, request, permission))) {
    throw adminForbidden('role', `This needs ${permissions.join(' or ')}.`, { permissions });
  }
}

function storedFilterOf(filter: AdminGiftFilter): StoredFilter {
  return {
    ...(filter.city === undefined ? {} : { cityId: filter.city }),
    ...(filter.gender === undefined ? {} : { gender: gender.code(filter.gender) }),
    ...(filter.new ? { newcomers: true } : {}),
    ...(filter.plan ? { withPlan: true } : {}),
    ...(filter.unliked ? { unliked: true } : {}),
  };
}

function groupGiftOf(app: FastifyInstance, row: GroupGiftRow): AdminGroupGift {
  const filter = adminGiftFilterSchema.parse(row.filter);
  return {
    id: row.id,
    at: wireTime(row.atMs),
    endedAt: row.endedAtMs === null ? null : wireTime(row.endedAtMs),
    state: groupGiftState.name(row.state),
    givenBy: adminRefOf(row.admin),
    stoppedBy: adminRefOf(row.stoppedBy),
    filter,
    city: cityLabelsOf(app.cities, filter.city),
    what: groupGiftKind.name(row.what),
    amount: row.amount,
    plan: row.plan,
    people: row.total,
    given: row.given,
    leftOut: row.leftOut,
    note: row.note,
  };
}

/** The refusals a gift to a group can meet in the database: one runs, or this request was sent before. */
function mapStartError(error: unknown): never {
  const info = dbErrorInfo(error);
  if (info?.code === '23505' && info.constraint === 'gift_groups_running_key') throw adminConflict('gift_running', 'Another gift to a group is being given.');
  if (info?.code === '23505' && info.constraint === 'gift_groups_request_key') throw adminConflict('duplicate_request', 'This request was sent before.');
  throw error;
}

export const adminGiftRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('billing.read');
  const rules = { max: GROUP_GIFT_PEOPLE_MAX, everyDays: GROUP_GIFT_EVERY_DAYS };

  app.post(
    '/v1/admin/users/:id/gift',
    {
      preHandler: app.requirePermission('users.read'),
      // The person (1), the gift (at most 3), the audit row (1); +1 own for the event's view.
      config: { pgBudget: 5 },
      schema: { tags, summary: 'Give a person something for their wallet, or days of a plan after what they have', params: userParams, body: adminGiftSchema, response: { 201: adminGiftResultSchema } },
    },
    async (request, reply) => {
      requireAny(app, request, ['billing.grant', 'users.gift']);
      const body = request.body;
      const gift = checkGift(app, 'person', body);
      const userId = readUserParam(app, request.params.id);
      await takeAdminLimit(app, request, GIFT_LIMIT, BILLING_GIFTS_PER_HOUR);
      const adminId = adminIdOf(request);
      const once = await claimRequestOnce(app, request, body.requestId);
      let viewStore: number;
      let given;
      // Whatever fails before the commit (the id lease included) frees the request id: the dialog's retry runs.
      try {
        viewStore = await viewStoreOf(app, request, userId);
        const id = nextId(app);
        given = await adminWrite(app, request, async (tx, trail) => {
          const target = await adminGiftTarget(tx, userId, adminId);
          if (!target || target.status === 8) throw noSuchUser();
          return recordGift(tx, trail, gift, { id, userId, adminId, note: body.note ?? null });
        });
      } catch (error) {
        await once.release();
        throw error;
      }
      reply.code(201);
      return { given: giftGivenOf(gift, given), sideEffects: await giftAfterCommit(app, request, userId, viewStore, given) };
    },
  );

  app.get(
    '/v1/admin/gifts/preview',
    {
      preHandler: [read, app.requireOwner],
      config: { pgBudget: 1 },
      schema: { tags, summary: 'How many people a gift to a group would reach', querystring: adminGroupGiftPreviewQuerySchema, response: { 200: adminGroupGiftPreviewSchema } },
    },
    async (request) => {
      const { people, lately } = await countGroupGift(app.pg, storedFilterOf(adminPeopleFilterOf(request.query)), rules);
      return { people: Math.min(people, GROUP_GIFT_PEOPLE_MAX), tooMany: people > GROUP_GIFT_PEOPLE_MAX, lately };
    },
  );

  app.post(
    '/v1/admin/gifts',
    {
      preHandler: [read, app.requireOwner, app.requireMfa, app.requireFresh],
      // The gift and its people (1), the audit row (1), the gift read back (1).
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Give the same gift to everybody a filter finds, once each', body: adminGroupGiftRequestSchema, response: { 201: adminGroupGiftResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const gift = checkGift(app, 'group', body);
      if (body.confirm !== body.people * body.amount) {
        throw new HttpProblem('validation_failed', {
          detail: 'The confirmed total is not the people times the amount.',
          errors: [{ in: 'body', pointer: '/confirm', code: 'confirm_mismatch', message: 'must equal the people times the amount' }],
        });
      }
      const ticket = await takeAdminLimit(app, request, 'group-gift', GROUP_GIFTS_PER_HOUR);
      const adminId = adminIdOf(request);
      const begin = async (giftId: string) => adminWrite(app, request, async (tx, trail) => {
        const out = await startGroupGift(tx, {
          ...rules,
          id: giftId,
          requestId: body.requestId,
          adminId,
          what: groupGiftKind.code(body.what),
          amount: body.amount,
          planId: gift.plan?.id ?? null,
          note: body.note ?? null,
          filter: storedFilterOf(body.filter),
          filterJson: body.filter,
          expected: body.people,
        }).catch(mapStartError);
        if (!out.started) {
          if (out.people === 0) throw fieldInvalid('/filter', 'gift_nobody', 'Nobody this filter finds can be given a gift now.');
          if (out.people > GROUP_GIFT_PEOPLE_MAX) throw fieldInvalid('/filter', 'gift_too_many', `A gift reaches at most ${GROUP_GIFT_PEOPLE_MAX} people.`);
          throw adminConflict('gift_changed', 'More people fit the filter now than were counted.');
        }
        trail.record({
          action: 'gift.group',
          target: 'none',
          detail: { giftId, filter: body.filter, what: body.what, amount: body.amount, plan: gift.plan?.key ?? null, people: out.people, total: out.people * body.amount, note: body.note ?? null },
        });
        const [begun] = await groupGiftList(tx, { id: giftId, limit: 1 });
        if (!begun) throw new Error('a gift that was just begun is not there');
        return begun;
      });
      let row: GroupGiftRow;
      try {
        row = await begin(await withIdLease(() => app.ids.nextId()));
      } catch (error) {
        // Nothing was begun: the hour's count is given back.
        await ticket.refund();
        throw error;
      }
      const giftId = row.id;
      const { attempts, backoffMs } = accountJobAttempts.giftGroup;
      // A job that could not be queued is the worker's sweep's to queue: the gift goes on all the same.
      const sideEffects = await afterCommit(
        request,
        'queue the gift',
        () => app.jobs.add('account', accountJobNames.giftGroup, accountJobIds.giftGroup(giftId), { giftId }, { delayMs: GROUP_GIFT_WAIT_SECONDS * 1_000, attempts, backoffMs }),
        { giftId },
      );
      reply.code(201);
      return { gift: groupGiftOf(app, row), sideEffects };
    },
  );

  app.get(
    '/v1/admin/gifts',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Gifts to groups, newest first', querystring: pageQuerySchema, response: { 200: adminGroupGiftListSchema } },
    },
    async (request) => {
      const { limit, cursor } = request.query;
      const rows = await groupGiftList(app.pg, { beforeId: readCursorKey(listCursor, cursor)?.id ?? null, limit: limit + 1 });
      return pageOf(rows, limit, (row) => groupGiftOf(app, row), (row) => ({ id: row.id }));
    },
  );

  app.post(
    '/v1/admin/gifts/:id/stop',
    {
      preHandler: [read, app.requireOwner],
      // The gift stopped (1), the audit row (1), the gift read back (1).
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Stop a gift to a group: nobody else is given it', params: giftParams, response: { 200: adminGroupGiftResultSchema } },
    },
    async (request) => {
      const giftId = request.params.id;
      const row = await adminWrite(app, request, async (tx, trail) => {
        const out = await stopGroupGift(tx, giftId, adminIdOf(request));
        if (out.outcome === 'missing') throw new HttpProblem('not_found', { detail: 'No such gift.' });
        if (out.outcome === 'ended') throw adminConflict('gift_ended', 'This gift is over already.');
        trail.record({ action: 'gift.group_stop', target: 'none', detail: { giftId, given: out.given, people: out.total } });
        const [stopped] = await groupGiftList(tx, { id: giftId, limit: 1 });
        if (!stopped) throw new Error('a gift that was just stopped is not there');
        return stopped;
      });
      // Its job finds the gift over and ends by itself.
      return { gift: groupGiftOf(app, row), sideEffects: 'done' as const };
    },
  );
};
