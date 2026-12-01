import { adminFlagDelete, adminFlagForUpdate, adminFlagInsert, adminFlagList, adminFlagUpdate, type FlagRow } from '@app/db';
import {
  adminFlagDeleteSchema,
  adminFlagListSchema,
  adminFlagParamsSchema,
  adminFlagResultSchema,
  adminFlagWriteSchema,
  flagKeyNamesStore,
  flagRulesOf,
  isServerFlag,
  serverFlagCatalog,
  type AdminFlagWrite,
} from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { stableJson } from '../admin/configRules.js';
import { fieldsInvalid, flagOf, flagRulesStoredOf, growthPlanChoices } from '../admin/growth.js';
import { adminConflict } from '../admin/problems.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * Feature flags:
 *
 *   GET    /v1/admin/flags        config.read   every flag (at most 200) and the flags the server reads
 *   PUT    /v1/admin/flags/{key}  config.write  create (no baseRev) or replace (baseRev)
 *   DELETE /v1/admin/flags/{key}  config.write  { baseRev } (a flag the server reads is turned off instead)
 *
 * The app reads every flag that is not the server's in `GET /v1/me` (key and
 * on/off only, never the note), so a key stays neutral: it may not name a
 * store. Each write is announced after its commit (`cfg:v`), so the API
 * processes and the worker read it within seconds.
 */

const notFound = () => new HttpProblem('not_found', { detail: 'No such flag.' });

function checkWrite(app: FastifyInstance, key: string, body: AdminFlagWrite): void {
  const problems: { pointer: string; code: string; message: string }[] = [];
  if (flagKeyNamesStore(key)) problems.push({ pointer: '/key', code: 'flag_key_named', message: 'A flag key reaches every app: it may not name a store.' });
  const r = body.rules;
  if (r.minVersion !== undefined && r.maxVersion !== undefined && r.maxVersion < r.minVersion) {
    problems.push({ pointer: '/rules/maxVersion', code: 'version_range', message: 'The lowest version is above the highest.' });
  }
  const server = serverFlagCatalog[key];
  if (server && !server.rules.includes('versions')) {
    if (r.minVersion !== undefined) problems.push({ pointer: '/rules/minVersion', code: 'rule_unsupported', message: 'The server has no app version.' });
    if (r.maxVersion !== undefined) problems.push({ pointer: '/rules/maxVersion', code: 'rule_unsupported', message: 'The server has no app version.' });
  }
  const plans = new Set(app.cfg.get().plans.map((p) => p.key));
  (r.plans ?? []).forEach((plan, i) => {
    if (!plans.has(plan)) problems.push({ pointer: `/rules/plans/${i}`, code: 'unknown_plan', message: 'No such plan.' });
  });
  if (problems.length > 0) throw fieldsInvalid(problems);
}

function auditValues(row: Pick<FlagRow, 'description' | 'enabled' | 'rolloutPct' | 'rules'>) {
  return { description: row.description, enabled: row.enabled, percent: row.rolloutPct, rules: flagRulesOf(row.rules) };
}

async function announced(app: FastifyInstance, request: FastifyRequest): Promise<'done' | 'failed'> {
  if (await app.cfg.announce()) return 'done';
  request.log.warn('flags: saved; the announcement is retried in the background');
  return 'failed';
}

export const adminFlagRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('config.read');
  const write = app.requirePermission('config.write');

  app.get(
    '/v1/admin/flags',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Feature flags', response: { 200: adminFlagListSchema } } },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return {
        items: (await adminFlagList(app.pg)).map(flagOf),
        catalog: Object.entries(serverFlagCatalog).map(([key, info]) => ({ key, rules: [...info.rules] })),
        plans: growthPlanChoices(app.cfg.get().plans),
      };
    },
  );

  app.put(
    '/v1/admin/flags/:key',
    {
      preHandler: write,
      // The locked read, the insert or update, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Create or replace a flag', params: adminFlagParamsSchema, body: adminFlagWriteSchema, response: { 200: adminFlagResultSchema } },
    },
    async (request) => {
      const { key } = request.params;
      const body = request.body;
      checkWrite(app, key, body);
      const values = { description: body.description, enabled: body.enabled, rolloutPct: body.percent, rules: flagRulesStoredOf(body.rules) };
      let outcome: { row: FlagRow; created: boolean; changed: boolean };
      try {
        outcome = await adminWrite(app, request, async (tx, trail) => {
          const current = await adminFlagForUpdate(tx, key);
          if (body.baseRev === undefined) {
            if (current) throw adminConflict('flag_exists', 'This flag exists.');
            const row = await adminFlagInsert(tx, key, values, actorOf(request).adminId);
            trail.record({ action: 'flag.create', target: 'feature_flag', targetId: row.id, detail: { key, after: auditValues(row) } });
            return { row, created: true, changed: true };
          }
          if (!current) throw notFound();
          if (current.rev !== body.baseRev) throw adminConflict('stale', 'The flag changed since it was read.');
          const before = auditValues(current);
          const after = auditValues(values);
          const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => stableJson(after[k]) !== stableJson(before[k]));
          if (changed.length === 0) {
            trail.unchanged();
            return { row: current, created: false, changed: false };
          }
          const row = await adminFlagUpdate(tx, key, values, actorOf(request).adminId);
          trail.record({
            action: 'flag.update',
            target: 'feature_flag',
            targetId: row.id,
            detail: { key, changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) },
          });
          return { row, created: false, changed: true };
        });
      } catch (error) {
        const info = dbErrorInfo(error);
        if (info?.code === '23505') throw adminConflict('flag_exists', 'This flag exists.');
        if (info?.code === 'P0001' && (error as { hint?: string }).hint === 'too_many_flags') {
          throw fieldsInvalid([{ pointer: '/key', code: 'too_many_flags', message: 'At most 200 flags.' }]);
        }
        throw error;
      }
      const sideEffects = outcome.changed ? await announced(app, request) : undefined;
      return { flag: flagOf(outcome.row), created: outcome.created, ...(sideEffects ? { sideEffects } : {}) };
    },
  );

  app.delete(
    '/v1/admin/flags/:key',
    {
      preHandler: write,
      // The locked read, the delete, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Delete a flag (the app reads a missing flag as off)', params: adminFlagParamsSchema, body: adminFlagDeleteSchema },
    },
    async (request, reply) => {
      const { key } = request.params;
      if (isServerFlag(key)) throw fieldsInvalid([{ pointer: '/key', code: 'flag_known', message: 'The server reads this flag: turn it off instead.' }]);
      await adminWrite(app, request, async (tx, trail) => {
        const current = await adminFlagForUpdate(tx, key);
        if (!current) throw notFound();
        if (current.rev !== request.body.baseRev) throw adminConflict('stale', 'The flag changed since it was read.');
        await adminFlagDelete(tx, key);
        trail.record({ action: 'flag.delete', target: 'feature_flag', targetId: current.id, detail: { key, before: auditValues(current) } });
      });
      await announced(app, request);
      return reply.code(204).send();
    },
  );
};
