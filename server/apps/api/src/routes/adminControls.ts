import { controlRows, type ControlRow } from '@app/db';
import {
  adminControlListSchema,
  adminControlSchema,
  adminControlsMendSchema,
  adminControlsResultSchema,
  adminControlsUpdateSchema,
  controlIds,
  controlKey,
  controlOf,
  ownValue,
  readControls,
  rowsAt,
  sameControl,
  storedEnd,
  wireTime,
  type AdminControl,
  type AdminControlChange,
  type ControlId,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { settingsVersion } from '../admin/configRules.js';
import { CONTROL_PUBLISH_STATEMENTS, checkControl, controlPermission, controlRowKeys, mayChange, publishControls } from '../admin/controlWrites.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';

/**
 * The control centre of the admin panel («مرکز کنترل»):
 *
 *   GET  /v1/admin/controls        config.read; every control with what the phones follow now
 *   PUT  /v1/admin/controls        config.read, and for each change its own permission
 *   POST /v1/admin/controls/mend   the same; values that cannot be read, back to the app's own
 *
 * A write carries all that was changed on the page and is one publish
 * ({@link publishControls}): each change's version is compared with its
 * `baseVersion` (409 `settings_changed` when it moved), the values are
 * checked against the registry (422 at the change), and all of it is written
 * or none. Null puts a control back to the app's own: its row goes. A switch
 * may carry `until`: from then on the app's own value counts, whoever is
 * awake. After the commit `cfg:changed` makes every API process load the
 * configuration again, and the phones hear of what concerns them.
 *
 * The brakes that are nothing but a brake have a page and routes of their
 * own (adminBrakes.ts) and are not listed here.
 */

/** Publishes an admin may send in a minute: more than anybody presses, fewer than a stuck key. */
export const CONTROL_PUBLISHES_PER_MINUTE = 60;
const rateLimit = { max: CONTROL_PUBLISHES_PER_MINUTE, timeWindow: 60_000 };

const listed = controlIds.filter((id) => controlOf(id).screen !== 'brakes');

function itemsOf(ids: readonly ControlId[], stored: readonly ControlRow[]): AdminControl[] {
  const byKey = new Map(stored.map((row) => [row.key, row]));
  const { rows, ends } = rowsAt(Object.fromEntries(stored.map((row) => [row.key, row.value])), Date.now());
  const { values } = readControls(rows, ids);
  return ids.map((id) => {
    const row = byKey.get(controlKey(id));
    const end = ends.get(id);
    const until = end ? storedEnd(end).until : null;
    return adminControlSchema.parse({
      id,
      value: values[id],
      changed: !sameControl(values[id], ownValue(id)),
      ...(until !== null && { until }),
      version: settingsVersion(rows[controlKey(id)]),
      write: controlPermission(id),
      updatedAt: row?.updatedAtMs === null || row?.updatedAtMs === undefined ? null : wireTime(row.updatedAtMs),
      updatedBy: adminRefOf(row?.updatedBy ?? null),
    });
  });
}

/** One change against the registry and the clock: 422 at its place in the write. */
function checkChange({ id, value, until }: AdminControlChange, at: number): void {
  if (controlOf(id).screen === 'brakes') throw fieldInvalid(`/changes/${at}/id`, 'invalid', 'A brake is closed and opened on its own page.');
  checkControl(id, value, `/changes/${at}/value`);
  if (until === undefined) return;
  if (controlOf(id).kind !== 'switch' || value === null || sameControl(value, ownValue(id))) {
    throw fieldInvalid(`/changes/${at}/until`, 'invalid', 'Only a switch that is not on the app’s own value goes back by itself.');
  }
  if (Date.parse(until) <= Date.now()) throw fieldInvalid(`/changes/${at}/until`, 'ends_in_past', 'This time is over already.');
}

export const adminControlRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('config.read');

  app.get(
    '/v1/admin/controls',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Every control of the app', response: { 200: adminControlListSchema } },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return { items: itemsOf(listed, await controlRows(app.pg, controlRowKeys)) };
    },
  );

  app.put(
    '/v1/admin/controls',
    {
      preHandler: read,
      // The publish, and the answer.
      config: { pgBudget: CONTROL_PUBLISH_STATEMENTS + 1, rateLimit },
      schema: { tags, summary: 'Change controls of the app, all or none', body: adminControlsUpdateSchema, response: { 200: adminControlsResultSchema } },
    },
    async (request, reply) => {
      const { changes, note } = request.body;
      changes.forEach((change, at) => {
        if (changes.findIndex((other) => other.id === change.id) !== at) throw fieldInvalid(`/changes/${at}/id`, 'invalid', 'A control is named once.');
      });
      await mayChange(app, request, reply, changes.map(({ id }) => id));
      changes.forEach(checkChange);
      const change = await publishControls(
        app,
        request,
        changes.map(({ id }) => id),
        {
          writes: ({ rows }) => {
            if (changes.some(({ id, baseVersion }) => baseVersion !== settingsVersion(rows[controlKey(id)]))) {
              throw adminConflict('settings_changed', 'The setting was changed meanwhile; load it again and save from there.');
            }
            return changes.map(({ id, value, until }) => ({ id, value, untilMs: until === undefined ? null : Date.parse(until) }));
          },
          note,
          pointer: (id) => `/changes/${changes.findIndex((candidate) => candidate.id === id)}/value`,
        },
      );
      // Two parts of one setting share its version: both are answered, whichever of them was changed.
      const keys = new Set(changes.map(({ id }) => controlKey(id)));
      const ids = listed.filter((id) => keys.has(controlKey(id)));
      return { items: itemsOf(ids, await controlRows(app.pg, controlRowKeys)), change };
    },
  );

  app.post(
    '/v1/admin/controls/mend',
    {
      preHandler: read,
      config: { pgBudget: CONTROL_PUBLISH_STATEMENTS + 1, rateLimit },
      schema: { tags, summary: 'Put controls whose stored value cannot be read back to the app’s own', body: adminControlsMendSchema, response: { 200: adminControlsResultSchema } },
    },
    async (request, reply) => {
      const ids = [...new Set(request.body.ids)];
      await mayChange(app, request, reply, ids);
      const change = await publishControls(app, request, ids, {
        writes: ({ stored }) => {
          const { refused } = rowsAt(stored, Date.now());
          return ids.filter((id) => refused.includes(id)).map((id) => ({ id, value: null }));
        },
        mended: true,
      });
      return { items: itemsOf(listed.filter((id) => ids.includes(id)), await controlRows(app.pg, controlRowKeys)), change };
    },
  );
};
