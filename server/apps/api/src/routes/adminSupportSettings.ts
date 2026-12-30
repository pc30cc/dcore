import {
  adminSupportAgentCandidates,
  adminSupportReplies,
  adminSupportReplyCreate,
  adminSupportReplyDelete,
  adminSupportReplyOrder,
  adminSupportReplyUpdate,
  adminSupportTagCreate,
  adminSupportTags,
  adminSupportTagUpdate,
  configValueForUpdate,
  configValues,
  configValueSave,
  type AdminSupportReplyRow,
  type ConfigValueRow,
} from '@app/db';
import {
  SUPPORT_REPLIES_MAX,
  SUPPORT_SETTINGS_BOUNDS,
  SUPPORT_TAGS_MAX,
  adminSupportAgentsSchema,
  adminSupportReplyCreateSchema,
  adminSupportReplyListSchema,
  adminSupportReplyOrderSchema,
  adminSupportReplyParamsSchema,
  adminSupportReplyResultSchema,
  adminSupportReplyUpdateSchema,
  adminSupportSettingsSchema,
  adminSupportSettingsUpdateSchema,
  adminSupportTagCreateSchema,
  adminSupportTagListSchema,
  adminSupportTagParamsSchema,
  adminSupportTagResultSchema,
  adminSupportTagUpdateSchema,
  appConfigSchemas,
  supportCategory,
  wireTime,
  type AdminSupportSettings,
  type AdminSupportSettingsUpdate,
  type AppConfig,
  type SupportCategory,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { settingsVersion, stableJson } from '../admin/configRules.js';
import { withIdLease } from '../admin/effects.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { supportReplyOf } from '../admin/tickets.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The support area's settings, saved replies, tags and agents:
 *
 *   GET    /v1/admin/support/settings        support.read    response times, auto-close, open cap (and the retention, read only here)
 *   PUT    /v1/admin/support/settings        support.manage  { baseVersion, ... } (409 support_settings_changed)
 *   GET    /v1/admin/support/replies         support.read
 *   POST   /v1/admin/support/replies         support.manage  at most 200
 *   PUT    /v1/admin/support/replies/order   support.manage  { order: every id, first to last } (409 support_replies_changed)
 *   PATCH  /v1/admin/support/replies/{id}    support.manage
 *   DELETE /v1/admin/support/replies/{id}    support.manage
 *   GET    /v1/admin/support/tags            support.read
 *   POST   /v1/admin/support/tags            support.manage  at most 50; names unique in any case (409 tag_exists)
 *   PATCH  /v1/admin/support/tags/{id}       support.manage  rename, turn on or off (never deleted)
 *   GET    /v1/admin/support/agents          support.read    enabled admins whose roles may answer requests
 *
 * The settings are app_config `support.settings` (A's settings queries, the
 * `config.update` audit row, announced to every process after the commit);
 * `retention.support_closed_days` is changed on the app settings page.
 */

const SETTINGS_KEY = 'support.settings';
const RETENTION_KEY = 'retention.support_closed_days';
/** One order a drag: more than a hand does in a minute. */
export const REPLY_ORDERS_PER_MINUTE = 60;

function settingsOf(row: ConfigValueRow | undefined, retention: unknown, fallback: AppConfig): AdminSupportSettings {
  const parsed = appConfigSchemas[SETTINGS_KEY].safeParse(row?.value);
  const value = parsed.success ? parsed.data : fallback[SETTINGS_KEY];
  const days = appConfigSchemas[RETENTION_KEY].safeParse(retention);
  return {
    version: settingsVersion(row ? row.value : undefined),
    defaultHours: value.default_hours,
    categoryHours: value.category_hours,
    autoCloseDays: value.auto_close_days,
    maxOpen: value.max_open,
    retentionDays: days.success ? days.data : fallback[RETENTION_KEY],
    updatedAt: row?.updatedAtMs !== null && row?.updatedAtMs !== undefined ? wireTime(row.updatedAtMs) : null,
    updatedBy: adminRefOf(row?.updatedBy ?? null),
  };
}

/** Every number of a save within its bounds, else 422 `out_of_range` at its field (as the app settings' bounds answer). */
function checkSettingsBounds(body: AdminSupportSettingsUpdate): void {
  const bound = (pointer: string, value: number, range: { min: number; max: number }) => {
    if (value < range.min || value > range.max) throw fieldInvalid(pointer, 'out_of_range', `Use a number from ${range.min} to ${range.max}.`);
  };
  bound('/defaultHours', body.defaultHours, SUPPORT_SETTINGS_BOUNDS.hours);
  for (const name of supportCategory.names) {
    const hours = body.categoryHours[name];
    if (hours !== undefined) bound(`/categoryHours/${name}`, hours, SUPPORT_SETTINGS_BOUNDS.hours);
  }
  bound('/autoCloseDays', body.autoCloseDays, SUPPORT_SETTINGS_BOUNDS.autoCloseDays);
  bound('/maxOpen', body.maxOpen, SUPPORT_SETTINGS_BOUNDS.maxOpen);
}

/** A saved reply as its audit row keeps it (its texts are staff templates, capped). */
function replyAudit(row: AdminSupportReplyRow) {
  return { title: row.title, category: row.category === null ? null : (supportCategory.nameOrUndefined(row.category) ?? null), sort: row.sort, body: row.body };
}

function tagTaken(error: unknown): never {
  const info = dbErrorInfo(error);
  if (info?.code === '23505' && info.constraint === 'support_tags_name_key') throw adminConflict('tag_exists', 'A tag of this name exists.');
  throw error;
}

export const adminSupportSettingsRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('support.read');
  const manage = app.requirePermission('support.manage');

  app.get(
    '/v1/admin/support/settings',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Support response times, auto-close and the open-request cap', response: { 200: adminSupportSettingsSchema } },
    },
    async (_request, reply) => {
      const rows = new Map((await configValues(app.pg, [SETTINGS_KEY, RETENTION_KEY])).map((row) => [row.key, row]));
      reply.header('cache-control', 'no-store');
      return settingsOf(rows.get(SETTINGS_KEY), rows.get(RETENTION_KEY)?.value, app.cfg.get().app);
    },
  );

  app.put(
    '/v1/admin/support/settings',
    {
      preHandler: manage,
      // The locked read, the value, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change the support response times, auto-close or open-request cap', body: adminSupportSettingsUpdateSchema, response: { 200: adminSupportSettingsSchema } },
    },
    async (request) => {
      const body = request.body;
      checkSettingsBounds(body);
      const categoryHours: Partial<Record<SupportCategory, number>> = {};
      // In code order, so the same choice always stores the same text.
      for (const name of supportCategory.names) {
        const hours = body.categoryHours[name];
        if (hours !== undefined) categoryHours[name] = hours;
      }
      const value = appConfigSchemas[SETTINGS_KEY].parse({
        default_hours: body.defaultHours,
        category_hours: categoryHours,
        auto_close_days: body.autoCloseDays,
        max_open: body.maxOpen,
      });
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, SETTINGS_KEY);
        if (settingsVersion(stored.exists ? stored.value : undefined) !== body.baseVersion) {
          throw adminConflict('support_settings_changed', 'The support settings were changed meanwhile; load them again.');
        }
        if (stored.exists && stableJson(stored.value) === stableJson(value)) {
          trail.unchanged();
          return null;
        }
        const saved = await configValueSave(tx, SETTINGS_KEY, value, actorOf(request).adminId, stored.exists);
        if (!saved) throw adminConflict('support_settings_changed', 'The support settings were changed meanwhile; load them again.');
        trail.record({ action: 'config.update', target: 'config', detail: { key: SETTINGS_KEY, before: stored.exists ? stored.value : null, after: value } });
        return saved;
      });
      if (outcome) {
        if (!(await app.cfg.announce())) request.log.warn({ key: SETTINGS_KEY }, 'support settings: saved; the announcement is retried in the background');
        return settingsOf(outcome, app.cfg.get().app[RETENTION_KEY], app.cfg.get().app);
      }
      const rows = new Map((await configValues(app.pg, [SETTINGS_KEY])).map((row) => [row.key, row]));
      return settingsOf(rows.get(SETTINGS_KEY), app.cfg.get().app[RETENTION_KEY], app.cfg.get().app);
    },
  );

  // ─── Saved replies ───

  app.get(
    '/v1/admin/support/replies',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Saved replies', response: { 200: adminSupportReplyListSchema } } },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return { items: (await adminSupportReplies(app.pg)).map(supportReplyOf) };
    },
  );

  app.post(
    '/v1/admin/support/replies',
    {
      preHandler: manage,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Add a saved reply', body: adminSupportReplyCreateSchema, response: { 201: adminSupportReplyResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const id = await withIdLease(() => app.ids.nextId());
      const created = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminSupportReplyCreate(tx, {
          id,
          adminId: actorOf(request).adminId,
          title: body.title,
          category: body.category === null ? null : supportCategory.code(body.category),
          sort: body.sort,
          body: body.body,
          max: SUPPORT_REPLIES_MAX,
        });
        if (!row) throw fieldInvalid('', 'support_full', `At most ${SUPPORT_REPLIES_MAX} saved replies.`);
        trail.record({ action: 'support_reply.create', target: 'support_reply', targetId: row.id, detail: { after: replyAudit(row) } });
        return row;
      });
      return reply.code(201).send({ reply: supportReplyOf(created) });
    },
  );

  app.put(
    '/v1/admin/support/replies/order',
    {
      preHandler: manage,
      // The new places, the audit row, then the list.
      config: { pgBudget: 3, rateLimit: { max: REPLY_ORDERS_PER_MINUTE, timeWindow: 60_000 } },
      schema: { tags, summary: 'Put the saved replies in another order', body: adminSupportReplyOrderSchema, response: { 200: adminSupportReplyListSchema } },
    },
    async (request) => {
      await adminWrite(app, request, async (tx, trail) => {
        const moved = await adminSupportReplyOrder(tx, request.body.order);
        if (moved === null) throw adminConflict('support_replies_changed', 'A saved reply was added or deleted meanwhile; load the list again.');
        if (moved === 0) trail.unchanged();
        else trail.record({ action: 'support_reply.order', target: 'support_reply', detail: { moved, replies: request.body.order.length } });
      });
      return { items: (await adminSupportReplies(app.pg)).map(supportReplyOf) };
    },
  );

  app.patch(
    '/v1/admin/support/replies/:id',
    {
      preHandler: manage,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Change a saved reply', params: adminSupportReplyParamsSchema, body: adminSupportReplyUpdateSchema, response: { 200: adminSupportReplyResultSchema } },
    },
    async (request) => {
      const body = request.body;
      const result = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminSupportReplyUpdate(tx, {
          id: request.params.id,
          adminId: actorOf(request).adminId,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.category !== undefined ? { category: body.category === null ? null : supportCategory.code(body.category) } : {}),
          ...(body.sort !== undefined ? { sort: body.sort } : {}),
          ...(body.body !== undefined ? { body: body.body } : {}),
        });
        if (!row) throw new HttpProblem('not_found', { detail: 'No such saved reply.' });
        if (!row.after) {
          trail.unchanged();
          return row.before;
        }
        const before = replyAudit(row.before);
        const after = replyAudit(row.after);
        const changed = (Object.keys(after) as (keyof typeof after)[]).filter((field) => stableJson(before[field]) !== stableJson(after[field]));
        trail.record({ action: 'support_reply.update', target: 'support_reply', targetId: row.after.id, detail: { changed, before, after } });
        return row.after;
      });
      return { reply: supportReplyOf(result) };
    },
  );

  app.delete(
    '/v1/admin/support/replies/:id',
    {
      preHandler: manage,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Delete a saved reply', params: adminSupportReplyParamsSchema },
    },
    async (request, reply) => {
      await adminWrite(app, request, async (tx, trail) => {
        const row = await adminSupportReplyDelete(tx, request.params.id);
        if (!row) throw new HttpProblem('not_found', { detail: 'No such saved reply.' });
        trail.record({ action: 'support_reply.delete', target: 'support_reply', targetId: row.id, detail: { before: replyAudit(row) } });
      });
      return reply.code(204).send();
    },
  );

  // ─── Tags ───

  app.get(
    '/v1/admin/support/tags',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Support tags', response: { 200: adminSupportTagListSchema } } },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return { items: await adminSupportTags(app.pg) };
    },
  );

  app.post(
    '/v1/admin/support/tags',
    {
      preHandler: manage,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Add a support tag', body: adminSupportTagCreateSchema, response: { 201: adminSupportTagResultSchema } },
    },
    async (request, reply) => {
      const tag = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminSupportTagCreate(tx, request.body.name, SUPPORT_TAGS_MAX).catch(tagTaken);
        if (!row) throw fieldInvalid('', 'support_full', `At most ${SUPPORT_TAGS_MAX} tags.`);
        trail.record({ action: 'support_tag.create', target: 'support_tag', targetId: row.id, detail: { after: { name: row.name, active: row.active } } });
        return row;
      });
      return reply.code(201).send({ tag });
    },
  );

  app.patch(
    '/v1/admin/support/tags/:id',
    {
      preHandler: manage,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Rename a support tag, or turn it on or off', params: adminSupportTagParamsSchema, body: adminSupportTagUpdateSchema, response: { 200: adminSupportTagResultSchema } },
    },
    async (request) => {
      const tag = await adminWrite(app, request, async (tx, trail) => {
        const row = await adminSupportTagUpdate(tx, request.params.id, request.body).catch(tagTaken);
        if (!row) throw new HttpProblem('not_found', { detail: 'No such tag.' });
        if (!row.after) {
          trail.unchanged();
          return row.before;
        }
        const changed = (['name', 'active'] as const).filter((field) => row.before[field] !== row.after![field]);
        trail.record({
          action: 'support_tag.update',
          target: 'support_tag',
          targetId: row.after.id,
          detail: { changed, before: { name: row.before.name, active: row.before.active }, after: { name: row.after.name, active: row.after.active } },
        });
        return row.after;
      });
      return { tag };
    },
  );

  // ─── Agents ───

  app.get(
    '/v1/admin/support/agents',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'The admins a request may be given to', response: { 200: adminSupportAgentsSchema } } },
    async (_request, reply) => {
      if (app.adminAuth.roles.current() === null) throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '2' } });
      const candidates = await adminSupportAgentCandidates(app.pg);
      reply.header('cache-control', 'no-store');
      return { items: candidates.filter((admin) => app.adminAuth.roles.allows(admin.roles, 'support.write') === true).map((admin) => ({ id: admin.id, displayName: admin.displayName })) };
    },
  );
};
