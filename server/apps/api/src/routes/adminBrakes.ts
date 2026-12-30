import { controlRows, type ControlRow } from '@app/db';
import {
  adminBrakeListSchema,
  adminBrakeSchema,
  adminBrakesCloseSchema,
  adminBrakesOpenSchema,
  adminBrakesResultSchema,
  appConfigSchemas,
  brakeEnd,
  brakeIds,
  closedBrakes,
  controlEndKey,
  controlKey,
  otpPrefixCap,
  ownValue,
  readControls,
  rowsAt,
  wireTime,
  type AdminBrakeList,
  type AppConfig,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { CONTROL_PUBLISH_STATEMENTS, mayChange, publishControls } from '../admin/controlWrites.js';
import { fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';

/**
 * The brakes of the admin panel («ترمز»): closing one thing in ten seconds.
 *
 *   GET  /v1/admin/brakes         config.read; every brake: open, or closed since when, by whom and until when
 *   POST /v1/admin/brakes/close   config.write; closes brakes for a time chosen beforehand
 *   POST /v1/admin/brakes/open    config.write; opens them
 *
 * Unlike the control centre nothing here is refused because somebody was
 * faster: no version is asked for, the last word counts, and it is written
 * at once. The time is counted by the server's clock and lies with the
 * value, so nothing has to run for a brake to open again. Closing one that
 * is closed gives it the new time; who closed it, and since when, stays.
 */

const KEYS = [...new Set([...brakeIds.map(controlKey), ...brakeIds.map(controlEndKey)])];
/** The wire's word for a brake, turned round: a brake is closed when it is off its own value. */
const closedValue = (id: (typeof brakeIds)[number]) => !ownValue(id);

function listOf(stored: readonly ControlRow[], nowMs: number): Omit<AdminBrakeList, 'codes' | 'reminds'> {
  const byKey = new Map(stored.map((row) => [row.key, row]));
  const { rows, ends } = rowsAt(Object.fromEntries(stored.map((row) => [row.key, row.value])), nowMs);
  const closed = new Map(closedBrakes(readControls(rows, brakeIds).values, ends).map((brake) => [brake.id, brake]));
  const { message } = rows['app.maintenance'] === undefined ? { message: {} } : (rows['app.maintenance'] as AppConfig['app.maintenance']);
  return {
    at: wireTime(nowMs),
    items: brakeIds.map((id) => {
      const brake = closed.get(id);
      if (!brake) return adminBrakeSchema.parse({ id, closed: false, until: null, since: null, closedBy: null });
      // Closed by a build that notes no ends: who saved the row last, and when, says as much.
      const row = byKey.get(controlKey(id));
      const sinceMs = ends.has(id) ? brake.sinceMs : (row?.updatedAtMs ?? null);
      return adminBrakeSchema.parse({
        id,
        closed: true,
        until: brake.untilMs === null ? null : wireTime(brake.untilMs),
        since: sinceMs === null ? null : wireTime(sinceMs),
        closedBy: adminRefOf((ends.has(id) ? byKey.get(controlEndKey(id))?.endBy : row?.updatedBy) ?? null),
      });
    }),
    message,
  };
}

export const adminBrakeRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const list = async (): Promise<AdminBrakeList> => {
    const { caps } = app.authSettings.get();
    return {
      ...listOf(await controlRows(app.pg, KEYS), Date.now()),
      codes: { numberDaily: caps.phone_daily, iranHourly: otpPrefixCap(caps, '+98').cap },
      reminds: app.alerts.enabled,
    };
  };
  /** The publish, and the answer. */
  const pgBudget = CONTROL_PUBLISH_STATEMENTS + 1;
  const rateLimit = { max: 60, timeWindow: 60_000 };

  app.get(
    '/v1/admin/brakes',
    {
      preHandler: app.requirePermission('config.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'What can be closed at once, and what is', response: { 200: adminBrakeListSchema } },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return list();
    },
  );

  app.post(
    '/v1/admin/brakes/close',
    {
      preHandler: app.requirePermission('config.write'),
      config: { pgBudget, rateLimit },
      schema: { tags, summary: 'Close brakes for a time', body: adminBrakesCloseSchema, response: { 200: adminBrakesResultSchema } },
    },
    async (request, reply) => {
      const { ids, for: time, message } = request.body;
      if (message !== undefined && !ids.includes('app.closed')) throw fieldInvalid('/message', 'invalid', 'These words are shown only while the whole app is closed.');
      await mayChange(app, request, reply, ids);
      const untilMs = brakeEnd(time, Date.now());
      const change = await publishControls(app, request, ids, {
        writes: ids.map((id) => ({ id, value: closedValue(id), untilMs })),
        with: (key, row) => {
          if (message === undefined || key !== 'app.maintenance') return row;
          const setting = appConfigSchemas['app.maintenance'].parse(row);
          const said = Object.entries({ ...setting.message, ...message }).filter(([, text]) => text.trim() !== '');
          return { ...setting, message: Object.fromEntries(said) };
        },
      });
      return { ...(await list()), change };
    },
  );

  app.post(
    '/v1/admin/brakes/open',
    {
      preHandler: app.requirePermission('config.write'),
      config: { pgBudget, rateLimit },
      schema: { tags, summary: 'Open brakes', body: adminBrakesOpenSchema, response: { 200: adminBrakesResultSchema } },
    },
    async (request, reply) => {
      const { ids } = request.body;
      await mayChange(app, request, reply, ids);
      const change = await publishControls(app, request, ids, { writes: ids.map((id) => ({ id, value: null })) });
      return { ...(await list()), change };
    },
  );
};
