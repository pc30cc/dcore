import {
  contentPromptCreate,
  contentPromptImpact,
  contentPromptList,
  contentPromptLock,
  contentPromptLockAll,
  contentPromptOrder,
  contentPromptUpdate,
  type ContentPromptRow,
} from '@app/db';
import {
  adminCatalogOrderSchema,
  adminCatalogParamsSchema,
  adminPromptCreateSchema,
  adminPromptImpactSchema,
  adminPromptListSchema,
  adminPromptOrderResultSchema,
  adminPromptResultSchema,
  adminPromptUpdateSchema,
  promptKind,
  PROMPTS_MAX,
  wireTime,
  type AdminPrompt,
  type LocalizedTexts,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { adminWrite } from '../admin/audit.js';
import { catalogueEffects } from '../admin/contentEffects.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The prompt catalogue in the admin panel:
 *
 *   GET   /v1/admin/prompts          the catalogue, in its order
 *   POST  /v1/admin/prompts          a new prompt (text answers) → 201
 *   PATCH /v1/admin/prompts/{id}     its texts or its switch, on `baseRev`
 *   PUT   /v1/admin/prompts/order    every id, in the new order
 *   GET   /v1/admin/prompts/{id}/impact  what turning it off costs (a count)
 *
 * Turning a prompt off takes its answers off every card (`profile_card()`
 * joins the catalogue; cards served meanwhile are filtered in memory); the
 * people who answered it still see their answer.
 */

const stale = () => adminConflict('stale', 'The prompt changed since it was read.');

function textsOf(i18n: Record<string, unknown>): LocalizedTexts {
  const out: LocalizedTexts = {};
  for (const locale of ['fa', 'en', 'tr'] as const) {
    const value = i18n[locale];
    if (typeof value === 'string' && value.length > 0) out[locale] = value;
  }
  return out;
}

function promptOf(row: ContentPromptRow): AdminPrompt {
  return {
    id: row.id,
    kind: promptKind.name(row.kind),
    texts: textsOf(row.i18n),
    active: row.active,
    sort: row.sort,
    rev: row.rev,
    updatedAt: wireTime(row.updatedAtMs),
    updatedBy: adminRefOf(row.updatedBy),
  };
}

const auditOf = (row: { texts: LocalizedTexts; active: boolean }) => ({ texts: row.texts, active: row.active });

export const adminPromptRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('content.read');
  const write = app.requirePermission('content.write');

  app.get(
    '/v1/admin/prompts',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'The prompt catalogue, in its order', response: { 200: adminPromptListSchema } } },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return { items: (await contentPromptList(app.pg, PROMPTS_MAX + 1)).map(promptOf) };
    },
  );

  app.post(
    '/v1/admin/prompts',
    {
      preHandler: write,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Add a prompt', body: adminPromptCreateSchema, response: { 201: adminPromptResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      if (body.kind === 'voice') throw fieldInvalid('/kind', 'voice_not_supported', 'Prompts are answered in text.');
      const adminId = adminIdOf(request);
      const row = await adminWrite(app, request, async (tx, trail) => {
        const created = await contentPromptCreate(tx, { kind: promptKind.code('text'), i18n: { ...body.texts }, active: body.active ?? true, adminId, max: PROMPTS_MAX });
        if (!created) throw fieldInvalid('/texts', 'catalogue_full', `The catalogue holds ${PROMPTS_MAX} prompts.`);
        trail.record({ action: 'prompt.create', target: 'prompt', targetId: created.id, detail: { after: auditOf(promptOf(created)) } });
        return created;
      });
      const sideEffects = await catalogueEffects(app, request, { announce: true });
      return reply.code(201).send({ prompt: promptOf(row), sideEffects });
    },
  );

  app.patch(
    '/v1/admin/prompts/:id',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change a prompt', params: adminCatalogParamsSchema, body: adminPromptUpdateSchema, response: { 200: adminPromptResultSchema } },
    },
    async (request) => {
      const body = request.body;
      const adminId = adminIdOf(request);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const current = await contentPromptLock(tx, request.params.id);
        if (!current) throw new HttpProblem('not_found', { detail: 'No such prompt.' });
        if (current.rev !== body.baseRev) throw stale();
        const before = promptOf(current);
        const texts = body.texts ?? before.texts;
        const active = body.active ?? before.active;
        const updated = await contentPromptUpdate(tx, { id: current.id, i18n: { ...texts }, active, adminId });
        if (!updated) {
          trail.unchanged();
          return { row: current, cards: null };
        }
        const after = promptOf(updated);
        const changed = (['texts', 'active'] as const).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
        trail.record({ action: 'prompt.update', target: 'prompt', targetId: updated.id, detail: { changed, before: auditOf(before), after: auditOf(after) } });
        return { row: updated, cards: before.active !== after.active };
      });
      const sideEffects = outcome.cards === null ? 'done' : await catalogueEffects(app, request, { announce: true, cards: outcome.cards });
      return { prompt: promptOf(outcome.row), sideEffects };
    },
  );

  app.put(
    '/v1/admin/prompts/order',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Put the prompts in a new order', body: adminCatalogOrderSchema, response: { 200: adminPromptOrderResultSchema } },
    },
    async (request) => {
      const ids = request.body.ids;
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const all = await contentPromptLockAll(tx);
        const byId = new Map(all.map((p) => [p.id, p]));
        if (all.length !== ids.length || !ids.every((id) => byId.has(id))) throw stale();
        const before = [...all].sort((a, b) => a.sort - b.sort || a.id - b.id);
        if ((await contentPromptOrder(tx, ids)) === 0) {
          trail.unchanged();
          return { items: before, moved: false };
        }
        trail.record({ action: 'prompt.reorder', target: 'prompt', detail: { before: before.map((p) => p.id), after: ids } });
        return { items: ids.map((id, index) => ({ ...byId.get(id)!, sort: index })), moved: true };
      });
      const sideEffects = outcome.moved ? await catalogueEffects(app, request, { announce: true }) : 'done';
      return { items: outcome.items.map(promptOf), sideEffects };
    },
  );

  app.get(
    '/v1/admin/prompts/:id/impact',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'What turning a prompt off costs (a count)', params: adminCatalogParamsSchema, response: { 200: adminPromptImpactSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const impact = await contentPromptImpact(app.pg, request.params.id);
      if (!impact.found) throw new HttpProblem('not_found', { detail: 'No such prompt.' });
      return { listed: impact.listed };
    },
  );
};
