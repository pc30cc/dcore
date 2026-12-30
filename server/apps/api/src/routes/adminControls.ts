import { configValues, configValuesDelete, configValuesForUpdate, configValuesSave, picturesForSetting, type ConfigValueRow } from '@app/db';
import {
  adminConfigNeedsMfa,
  adminConfigWritePermission,
  adminControlListSchema,
  adminControlSchema,
  adminControlsUpdateSchema,
  appConfigFallbacks,
  controlIds,
  controlKey,
  controlOf,
  controlProblem,
  isAdminConfigKey,
  ownValue,
  picturesIn,
  readControls,
  wireTime,
  type AdminControl,
  type AdminControlChange,
  type AppConfigKey,
  type ControlId,
  type Permission,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { checkConfigRules, parseConfigValue, settingsVersion, stableJson } from '../admin/configRules.js';
import { adminConflict, adminForbidden, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';

/**
 * The control centre of the admin panel («مرکز کنترل»):
 *
 *   GET /v1/admin/controls   config.read; every control with what the phones follow now
 *   PUT /v1/admin/controls   config.read, and for each change its own permission
 *
 * A write carries all that was changed on the page and is one transaction:
 * the rows locked, each change's version compared with its `baseVersion`
 * (409 `settings_changed` when it moved), the values checked against the
 * registry (422 at the change), written, and one audit row (`config.update`,
 * before and after) for each row that moved. Null puts a control back to the
 * app's own: its row goes. A control that is a part of an older setting is
 * written into that setting, under that setting's own rules, so both pages
 * always say the same. After the commit `cfg:changed` makes every API
 * process load the configuration again, and the phones hear of it.
 */

const KEYS = [...new Set(controlIds.map(controlKey))];

function writePermission(id: ControlId): Permission | null {
  const { setting, content } = controlOf(id);
  if (setting) return isAdminConfigKey(setting.key) ? adminConfigWritePermission(setting.key) : null;
  return content ? 'content.write' : 'config.write';
}

function itemsOf(ids: readonly ControlId[], rows: readonly ConfigValueRow[]): AdminControl[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const { values } = readControls(Object.fromEntries(rows.map((row) => [row.key, row.value])), ids);
  return ids.map((id) => {
    const row = byKey.get(controlKey(id));
    return adminControlSchema.parse({
      id,
      value: values[id],
      changed: stableJson(values[id]) !== stableJson(ownValue(id)),
      version: settingsVersion(row?.value),
      write: writePermission(id),
      updatedAt: row?.updatedAtMs === null || row?.updatedAtMs === undefined ? null : wireTime(row.updatedAtMs),
      updatedBy: adminRefOf(row?.updatedBy ?? null),
    });
  });
}

/** One change against the registry: 422 at its place in the write. */
function checkChange({ id, value }: AdminControlChange, at: number): void {
  if (value === null) return;
  const problem = controlProblem(id, value);
  if (!problem) return;
  if (problem.code === 'out_of_range') throw fieldInvalid(`/changes/${at}/value`, 'out_of_range', `Use a number from ${problem.min} to ${problem.max}.`);
  throw fieldInvalid(`/changes/${at}/value`, 'invalid', `This does not fit ${id} (${problem.code}).`);
}

/** A row as the changes leave it: the control's value itself, or its setting with the changed parts in it. */
function rowAfter(key: string, before: unknown, changes: readonly AdminControlChange[]): unknown {
  let row = before;
  for (const { id, value } of changes) {
    const { setting } = controlOf(id);
    if (!setting) row = value ?? undefined;
    else if (setting.at === undefined) row = value ?? ownValue(id);
    else row = { ...((row ?? appConfigFallbacks[key as AppConfigKey]) as Record<string, unknown>), [setting.at]: value ?? ownValue(id) };
  }
  return row;
}

export const adminControlRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];

  app.get(
    '/v1/admin/controls',
    {
      preHandler: app.requirePermission('config.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Every control of the app', response: { 200: adminControlListSchema } },
    },
    async (_request, reply) => {
      const rows = await configValues(app.pg, KEYS);
      reply.header('cache-control', 'no-store');
      return { items: itemsOf(controlIds, rows) };
    },
  );

  app.put(
    '/v1/admin/controls',
    {
      preHandler: app.requirePermission('config.read'),
      // The locked read, the pictures, the values, the rows that go, the audit rows, and the answer.
      config: { pgBudget: 6 },
      schema: { tags, summary: 'Change controls of the app, all or none', body: adminControlsUpdateSchema, response: { 200: adminControlListSchema } },
    },
    async (request, reply) => {
      const { changes } = request.body;
      const principal = request.principal;
      const roles = principal?.kind === 'admin' ? principal.roles : [];
      const byKey = new Map<string, { change: AdminControlChange; at: number }[]>();
      let mfa = false;
      changes.forEach((change, at) => {
        if (changes.findIndex((other) => other.id === change.id) !== at) throw fieldInvalid(`/changes/${at}/id`, 'invalid', 'A control is named once.');
        const permission = writePermission(change.id);
        if (permission === null) throw adminForbidden('read_only', 'This setting is not changed from the panel.');
        if (app.adminAuth.roles.allows(roles, permission) !== true) {
          throw adminForbidden('role', 'Your role does not allow this action.', { headers: { 'www-authenticate': 'Bearer error="insufficient_scope"' } });
        }
        checkChange(change, at);
        const key = controlKey(change.id);
        if (isAdminConfigKey(key) && adminConfigNeedsMfa(key)) mfa = true;
        byKey.set(key, [...(byKey.get(key) ?? []), { change, at }]);
      });
      if (mfa) await app.requireMfa(request, reply);
      const production = app.config.env === 'production';

      const changed = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValuesForUpdate(tx, [...byKey.keys()]);
        const save: { key: string; value: unknown; existed: boolean }[] = [];
        const remove: string[] = [];
        const pictures: { pointer: string; hash: string }[] = [];
        for (const [key, own] of byKey) {
          const before = stored.get(key);
          const version = settingsVersion(before);
          if (own.some(({ change }) => change.baseVersion !== version)) throw adminConflict('settings_changed', 'The setting was changed meanwhile; load it again and save from there.');
          let after = rowAfter(key, before, own.map(({ change }) => change));
          if (after !== undefined && isAdminConfigKey(key)) {
            after = parseConfigValue(key, after);
            checkConfigRules(key, before === undefined ? null : (before as never), after as never, { production, field: (fieldKey) => app.cfg.get().fieldsByKey.get(fieldKey) });
          }
          if (stableJson(before) === stableJson(after)) continue;
          for (const { change, at } of own) pictures.push(...picturesIn(change.value, `/changes/${at}/value`));
          if (after === undefined) remove.push(key);
          else save.push({ key, value: after, existed: stored.has(key) });
          trail.record({ action: 'config.update', target: 'config', detail: { key, before: before ?? null, after: after ?? null } });
        }
        if (pictures.length > 0) {
          const known = new Set(await picturesForSetting(tx, pictures.map((picture) => picture.hash)));
          const missing = pictures.find((picture) => !known.has(picture.hash));
          if (missing) throw fieldInvalid(missing.pointer, 'picture_missing', 'The library has no such picture (any more).');
        }
        if (save.length + remove.length === 0) {
          trail.unchanged();
          return [];
        }
        if (save.length > 0 && (await configValuesSave(tx, save, actorOf(request).adminId)) !== save.length) {
          throw adminConflict('settings_changed', 'The setting was changed meanwhile; load it again and save from there.');
        }
        if (remove.length > 0) await configValuesDelete(tx, remove);
        return [...save.map(({ key }) => key), ...remove];
      });

      if (changed.length > 0) {
        if (!(await app.cfg.announce())) request.log.warn({ keys: changed }, 'config: saved; the announcement to the other processes is retried in the background');
        request.log.info({ keys: changed }, 'config: controls saved');
      }
      // Two parts of one setting share its version: both are answered, whichever of them was changed.
      const ids = controlIds.filter((id) => byKey.has(controlKey(id)));
      return { items: itemsOf(ids, await configValues(app.pg, [...byKey.keys()])) };
    },
  );
};
