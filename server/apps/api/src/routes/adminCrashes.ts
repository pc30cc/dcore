import { crashGet, crashList, crashSolve, type CrashDetailRow, type CrashFaultRow } from '@app/db';
import {
  CRASH_FAULT_BUILDS,
  CRASH_FAULT_DAYS,
  CRASH_FAULT_VALUES,
  CRASH_LIST_BUILDS,
  CRASH_LIST_DAYS,
  SYSTEM_WRITES_PER_HOUR,
  adminCrashDetailSchema,
  adminCrashParamsSchema,
  adminCrashSolveSchema,
  adminCrashSolvedSchema,
  adminCrashesPageSchema,
  adminCrashesQuerySchema,
  crashKind,
  decodeCursor,
  encodeCursor,
  store as storeCodes,
  wireTime,
  type AdminCrashDetail,
  type AdminCrashFault,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { takeAdminLimit } from '../admin/limits.js';
import { fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { adminIdOf } from './adminAuth.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The app's crashes (`system.read`; marking one solved `system.write` and
 * the second factor):
 *
 *   GET /v1/admin/system/crashes               the faults, the newest build's first; the first page with the builds and the last days (1 statement)
 *   GET /v1/admin/system/crashes/:id           a fault: where it happens and its newest stacks (1 statement)
 *   PUT /v1/admin/system/crashes/:id/solved    solved in a build, or open again (audited: crash.solve, crash.reopen)
 *
 * A fault is said to be solved in a build that has not reported it yet; the
 * first report of that build or a newer one brings it back by itself. The
 * stacks are answered as they are kept: class and method names, shrunk as
 * the build carries them. Reading them with the build's mapping happens in
 * the panel's browser, so the mapping never comes here.
 */

const tags = ['admin'];
const noStore = { 'cache-control': 'no-store' } as const;
const DAY_MS = 86_400_000;

/** The last row of a page: its build (0 in one build's list), its reports there, its id. */
const cursorKey = z.object({ build: z.number().int().min(0), reports: z.number().int().min(0), id: z.string().regex(/^[1-9][0-9]{0,18}$/) });

function readCursor(cursor: string | undefined): z.output<typeof cursorKey> | null {
  if (cursor === undefined) return null;
  const key = decodeCursor(cursorKey, cursor);
  if (key === null) {
    throw new HttpProblem('validation_failed', { detail: 'The cursor is not valid.', errors: [{ in: 'query', pointer: '/cursor', code: 'invalid', message: 'not a cursor of this list' }] });
  }
  return key;
}

function faultOf(row: CrashFaultRow): AdminCrashFault {
  return {
    id: row.id,
    kind: crashKind.name(row.kind),
    error: row.error,
    place: row.place,
    reports: row.reports,
    days: row.days,
    phones: row.phones,
    firstSeenAt: wireTime(row.firstSeenAtMs),
    lastSeenAt: wireTime(row.lastSeenAtMs),
    firstBuild: row.firstBuild,
    lastBuild: row.lastBuild,
    lastBuildReports: row.lastBuildReports,
    state: row.solvedBuild === null ? 'open' : row.returned ? 'returned' : 'solved',
    solvedBuild: row.solvedBuild,
  };
}

/** The last `count` UTC days, today last, each with its reports (0 for a day the rows do not name). */
function lastDays(rows: readonly { day: string; reports: number }[], count: number, nowMs: number): { day: string; reports: number }[] {
  const byDay = new Map(rows.map((row) => [row.day, row.reports]));
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(nowMs - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    return { day, reports: byDay.get(day) ?? 0 };
  });
}

function detailOf(row: CrashDetailRow, nowMs: number): AdminCrashDetail {
  const time = (ms: number | null) => (ms === null ? null : wireTime(ms));
  return {
    ...faultOf(row),
    lowMemory: row.lowMemory,
    solvedAt: time(row.solvedAtMs),
    solvedBy: adminRefOf(row.solvedBy),
    returnedAt: time(row.returnedAtMs),
    builds: row.builds.map((b) => ({ build: b.build, name: b.name, reports: b.reports, lastSeenAt: wireTime(b.lastSeenAtMs) })),
    dayReports: lastDays(row.dayReports, CRASH_FAULT_DAYS, nowMs),
    where: {
      phones: row.byPhone,
      androids: row.byAndroid,
      screens: row.byScreen,
      stores: row.byStore.map((s) => ({ value: storeCodes.name(Number(s.value)) as 'play' | 'bazaar', reports: s.reports })),
    },
    samples: row.samples.map((s) => ({
      id: s.id,
      happenedAt: wireTime(s.happenedAtMs),
      build: s.build,
      buildName: s.buildName,
      store: storeCodes.name(s.store) as 'play' | 'bazaar',
      phone: s.phone,
      android: s.android,
      screen: s.screen,
      freeMemoryMb: s.freeMb,
      lowMemory: s.lowMemory,
      openSeconds: s.openSeconds,
      stack: s.stack,
    })),
  };
}

export const adminCrashRoutes: FastifyPluginAsyncZod = async (app) => {
  const read = app.requirePermission('system.read');
  const write = [app.requirePermission('system.write'), app.requireMfa];

  app.get(
    '/v1/admin/system/crashes',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The app\'s faults by build, most reported first', querystring: adminCrashesQuerySchema, response: { 200: adminCrashesPageSchema } },
    },
    async (request, reply) => {
      const { build, kind, state, cursor, limit } = request.query;
      const after = readCursor(cursor);
      const settings = app.cfg.get().app['crash.reports'];
      const { faults, overview } = await crashList(app.pg, {
        state,
        kind: kind === undefined ? null : crashKind.code(kind),
        build: build ?? null,
        cursor: after,
        limit: limit + 1,
        overview: after === null ? { builds: CRASH_LIST_BUILDS, days: CRASH_LIST_DAYS } : null,
      });
      const page = faults.slice(0, limit);
      const last = page.at(-1);
      const lastKey = (row: CrashFaultRow) => (build === undefined ? { build: row.lastBuild, reports: row.lastBuildReports, id: row.id } : { build: 0, reports: row.reports, id: row.id });
      return reply.headers(noStore).send({
        items: page.map(faultOf),
        nextCursor: faults.length > limit && last !== undefined ? encodeCursor(lastKey(last)) : null,
        ...(overview === null
          ? {}
          : { overview: { enabled: settings.enabled, keepDays: settings.keep_days, builds: overview.builds, days: lastDays(overview.days, CRASH_LIST_DAYS, Date.now()) } }),
      });
    },
  );

  app.get(
    '/v1/admin/system/crashes/:id',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'A fault of the app: where it happens and its newest stacks', params: adminCrashParamsSchema, response: { 200: adminCrashDetailSchema } },
    },
    async (request, reply) => {
      const row = await crashGet(app.pg, request.params.id, { builds: CRASH_FAULT_BUILDS, days: CRASH_FAULT_DAYS, values: CRASH_FAULT_VALUES });
      if (row === null) throw new HttpProblem('not_found', { detail: 'No such fault (a fault nobody reports is deleted after a while).' });
      return reply.headers(noStore).send(detailOf(row, Date.now()));
    },
  );

  app.put(
    '/v1/admin/system/crashes/:id/solved',
    {
      preHandler: write,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Say a fault is solved in a build, or open again', params: adminCrashParamsSchema, body: adminCrashSolveSchema, response: { 200: adminCrashSolvedSchema } },
    },
    async (request) => {
      const { id } = request.params;
      const { build } = request.body;
      const ticket = await takeAdminLimit(app, request, 'system_write', SYSTEM_WRITES_PER_HOUR);
      const { before, after } = await adminWrite(app, request, async (tx, trail) => {
        const change = await crashSolve(tx, id, build, Number(adminIdOf(request)));
        if (change.after === null) trail.unchanged();
        else {
          const was = change.before?.solvedBuild ?? null;
          trail.record({ action: build === null ? 'crash.reopen' : 'crash.solve', target: 'app_fault', targetId: id, detail: build === null ? { was } : { build, was } });
        }
        return change;
      });
      if (after === null) {
        await ticket.refund();
        if (before === null) throw new HttpProblem('not_found', { detail: 'No such fault (a fault nobody reports is deleted after a while).' });
        if (build !== null && build <= before.lastBuild) throw fieldInvalid('/build', 'already_reported', `Build ${before.lastBuild} has reported this fault: only a newer one can carry its fix.`);
        return { fault: faultOf(before) };
      }
      request.log.info({ faultId: id, build }, build === null ? 'system: fault open again' : 'system: fault said to be solved');
      return { fault: faultOf(after) };
    },
  );
};
