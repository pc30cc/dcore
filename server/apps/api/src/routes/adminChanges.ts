import { adminChange, adminChanges } from '@app/db';
import {
  adminChangePageSchema,
  adminChangeParamsSchema,
  adminChangeUndoResultSchema,
  adminChangeUndoSchema,
  adminChangesQuerySchema,
  encodeCursor,
  latestGoesBack,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changeActions, changeGroups, changeOf, oneChange, standing, writesBack } from '../admin/changes.js';
import { CONTROL_PUBLISH_STATEMENTS, controlRowKeys, mayChange, publishControls } from '../admin/controlWrites.js';
import { readCursorKey } from '../admin/cursors.js';
import { adminConflict } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The history of the admin panel's control centre («تغییرها»):
 *
 *   GET  /v1/admin/changes            config.read; what was published, by whom and when, newest first
 *   POST /v1/admin/changes/:id/undo   config.read, and for each control its own permission
 *
 * The list is the audit log's rows of the control centre, the settings, the
 * plans, the products and the texts (one statement, by the action's index);
 * only what the controls hold is shown and can be taken back, the others are
 * named with a way to their page. A publish is taken back control by
 * control, only while nobody changed that one since, and leaves a row of its
 * own (`undoes`), so it can be taken back too.
 */

const cursorSchema = z.object({ before: z.string().regex(/^[1-9][0-9]{0,18}$/) });
/** Rows read for a page: a publish may be many rows, and a day's texts are one line. */
const ROWS_READ = 300;

export const adminChangeRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('config.read');

  app.get(
    '/v1/admin/changes',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'What was changed in the app’s settings, newest first', querystring: adminChangesQuerySchema, response: { 200: adminChangePageSchema } },
    },
    async (request, reply) => {
      const { cursor, limit } = request.query;
      const key = readCursorKey(cursorSchema, cursor);
      const { rows, stored } = await adminChanges(app.pg, { actions: changeActions, keys: controlRowKeys, beforeId: key?.before ?? null, limit: ROWS_READ });
      const { groups, beforeId } = changeGroups(rows, limit, rows.length === ROWS_READ);
      const nowMs = Date.now();
      const now = standing(stored, nowMs);
      reply.header('cache-control', 'no-store');
      return { items: latestGoesBack(groups.map((group) => changeOf(group, now, nowMs))), nextCursor: beforeId === null ? null : encodeCursor({ before: beforeId }) };
    },
  );

  app.post(
    '/v1/admin/changes/:id/undo',
    {
      preHandler: read,
      // The publish, the change it takes back and what was changed since, and the answer.
      config: { pgBudget: CONTROL_PUBLISH_STATEMENTS + 3, rateLimit: { max: 60, timeWindow: 60_000 } },
      schema: { tags, summary: 'Take a change back', params: adminChangeParamsSchema, body: adminChangeUndoSchema, response: { 200: adminChangeUndoResultSchema } },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { ids } = request.body;
      await mayChange(app, request, reply, ids);
      const made = await publishControls(app, request, ids, { writes: (now) => writesBack(id, ids, now), undoes: id }).catch((error: unknown) => {
        // The value itself is refused now: a picture that left the library, a bound that moved.
        if (error instanceof HttpProblem && error.code === 'field_invalid' && !error.init.errors?.some(({ pointer }) => pointer.startsWith('/ids'))) {
          throw adminConflict('value_gone', 'The value it had does not fit any more.');
        }
        throw error;
      });
      const nowMs = Date.now();
      const change = made === null ? null : oneChange(made, await adminChange(app.pg, made, controlRowKeys), nowMs);
      if (change === null) throw adminConflict('changed_since', 'There is nothing to take back any more.');
      return { change };
    },
  );
};
