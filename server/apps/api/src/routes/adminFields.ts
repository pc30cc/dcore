import {
  contentFieldCreate,
  contentFieldImpact,
  contentFieldList,
  contentFieldLock,
  contentFieldLockAll,
  contentFieldOrder,
  contentFieldUpdate,
  contentStarterLoad,
  hasSqlState,
  SqlState,
  type ContentFieldRow,
} from '@app/db';
import {
  adminCatalogOrderSchema,
  adminCatalogParamsSchema,
  adminFieldCreateSchema,
  adminFieldImpactSchema,
  adminFieldListSchema,
  adminFieldOrderResultSchema,
  adminFieldResultSchema,
  adminFieldUpdateSchema,
  adminResyncResultSchema,
  adminStarterResultSchema,
  consentKind,
  FIELDS_MAX,
  fieldType,
  promptKind,
  STARTER_FIELDS,
  STARTER_PROMPTS,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { adminWrite } from '../admin/audit.js';
import { catalogueEffects } from '../admin/contentEffects.js';
import {
  changedProperties,
  checkFieldRules,
  createdFieldState,
  editedFieldState,
  fieldAuditOf,
  fieldStateOf,
  fieldWireOf,
  fieldWriteOf,
  HEIGHT_COLUMN,
  needsSlot,
  type FieldState,
} from '../admin/fieldRules.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';
import { promptOf } from './adminPrompts.js';

/**
 * The profile field catalogue in the admin panel:
 *
 *   GET   /v1/admin/fields               the catalogue, in its order
 *   POST  /v1/admin/fields               a new field (last) → 201
 *   PATCH /v1/admin/fields/{id}          an edit, on the revision it was made on (`baseRev`)
 *   PUT   /v1/admin/fields/order         every id, in the new order
 *   POST  /v1/admin/fields/resync        "Rebuild filters": the debounced walk, armed now → 202
 *   POST  /v1/admin/fields/starter       the starter fields and prompts that are missing (second factor)
 *   GET   /v1/admin/fields/{id}/impact   what turning it off, making it private or sensitive costs
 *
 * Every write has its audit row in its transaction; once committed the
 * configuration is announced and, when cards or filters change, the bounded
 * after-effects run (`admin/contentEffects.ts`). Nothing about people is
 * read or answered here but counts.
 */

const SENSITIVE_CONSENT = consentKind.code('sensitive_fields');

const keyTaken = () => adminConflict('key_taken', 'This key exists.');
const heightTaken = () => adminConflict('height_taken', 'Another field is the height filter.');
const stale = () => adminConflict('stale', 'The field changed since it was read.');

/** Unique violations of a field write, as the panel words them. */
async function keyed<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (hasSqlState(error, SqlState.uniqueViolation)) {
      if (error.constraint === 'profile_field_defs_key_key') throw keyTaken();
      if (error.constraint === 'profile_field_defs_discovery_column_key') throw heightTaken();
      // Two edits gave the same free filter place at once: the second is read again and saved again.
      throw stale();
    }
    throw error;
  }
}

/**
 * The starter list as the create path writes it: each field's state from its
 * create body, checked by the same rules, and its row. A rule the list broke
 * is a 422 here, before anything is written.
 */
function starterRows() {
  const fields = STARTER_FIELDS.map((body) => {
    const state = createdFieldState(body);
    checkFieldRules(state);
    return { key: body.key, type: fieldType.code(body.kind), write: fieldWriteOf(state, false), assignSlot: needsSlot(state) };
  });
  const prompts = STARTER_PROMPTS.map((prompt) => ({ kind: promptKind.code(prompt.kind), i18n: { ...prompt.texts } }));
  return { fields, prompts };
}

/**
 * What a change moved outside the table: cards (a field on or off, made
 * private), filters (a place given, the height column moved, or a field
 * holding a place or the column turned on or off, made private, or its
 * filter switched: discovery copies only active filters), a purge.
 */
function effectsOf(before: ContentFieldRow | null, after: ContentFieldRow, beforeState: FieldState | null, afterState: FieldState) {
  const filtersHeld = (row: ContentFieldRow) => row.filterSlot !== null || row.discoveryColumn !== null;
  const activeMoved = beforeState !== null && beforeState.active !== afterState.active;
  const filterMoved = before !== null && (before.filterable !== after.filterable || before.public !== after.public);
  return {
    cards: beforeState !== null && (activeMoved || beforeState.public !== afterState.public),
    filters:
      before !== null &&
      (before.filterSlot !== after.filterSlot ||
        before.discoveryColumn !== after.discoveryColumn ||
        ((activeMoved || filterMoved) && (filtersHeld(before) || filtersHeld(after)))),
    purge: before !== null && !before.purge && after.purge,
  };
}

export const adminFieldRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('content.read');
  const write = app.requirePermission('content.write');
  const wire = (row: ContentFieldRow) => fieldWireOf(row, adminRefOf(row.updatedBy));

  app.get(
    '/v1/admin/fields',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The profile field catalogue, in its order', response: { 200: adminFieldListSchema } },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      const rows = await contentFieldList(app.pg, FIELDS_MAX + 1);
      return { items: rows.map(wire) };
    },
  );

  app.post(
    '/v1/admin/fields',
    {
      preHandler: write,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Add a profile field', body: adminFieldCreateSchema, response: { 201: adminFieldResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const state = createdFieldState(body);
      checkFieldRules(state);
      const adminId = adminIdOf(request);
      const row = await adminWrite(app, request, async (tx, trail) => {
        const created = await keyed(() =>
          contentFieldCreate(tx, { key: body.key, type: fieldType.code(body.kind), write: fieldWriteOf(state, false), assignSlot: needsSlot(state), adminId, max: FIELDS_MAX }),
        );
        if (!created) throw fieldInvalid('/key', 'catalogue_full', `The catalogue holds ${FIELDS_MAX} fields.`);
        if (needsSlot(state) && created.filterSlot === null) throw fieldInvalid('/filterable', 'slots_full', 'No filter places are left.');
        trail.record({ action: 'field.create', target: 'profile_field', targetId: created.id, detail: { after: fieldAuditOf(state, body.key) } });
        return created;
      });
      // A new field changes no card and no discovery row (nobody answered it yet).
      const sideEffects = await catalogueEffects(app, request, { announce: true });
      return reply.code(201).send({ field: wire(row), sideEffects });
    },
  );

  app.patch(
    '/v1/admin/fields/:id',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Change a profile field', params: adminCatalogParamsSchema, body: adminFieldUpdateSchema, response: { 200: adminFieldResultSchema } },
    },
    async (request) => {
      const body = request.body;
      const adminId = adminIdOf(request);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const current = await contentFieldLock(tx, request.params.id);
        if (!current) throw new HttpProblem('not_found', { detail: 'No such field.' });
        if (current.rev !== body.baseRev) throw stale();
        const before = fieldStateOf(current);
        const next = editedFieldState(before, body);
        checkFieldRules(next);
        const purge = current.purge || (next.sensitive && !before.sensitive);
        const updated = await keyed(() => contentFieldUpdate(tx, { id: current.id, write: fieldWriteOf(next, purge), assignSlot: needsSlot(next), adminId }));
        if (!updated) {
          trail.unchanged();
          return { row: current, effects: null };
        }
        if (needsSlot(next) && updated.filterSlot === null) throw fieldInvalid('/filterable', 'slots_full', 'No filter places are left.');
        trail.record({
          action: 'field.update',
          target: 'profile_field',
          targetId: updated.id,
          detail: { changed: changedProperties(before, next), before: fieldAuditOf(before, current.key), after: fieldAuditOf(next, current.key) },
        });
        return { row: updated, effects: effectsOf(current, updated, before, next) };
      });
      const sideEffects = outcome.effects ? await catalogueEffects(app, request, { announce: true, ...outcome.effects }) : 'done';
      return { field: wire(outcome.row), sideEffects };
    },
  );

  app.put(
    '/v1/admin/fields/order',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Put the profile fields in a new order', body: adminCatalogOrderSchema, response: { 200: adminFieldOrderResultSchema } },
    },
    async (request) => {
      const ids = request.body.ids;
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const all = await contentFieldLockAll(tx);
        const byId = new Map(all.map((f) => [f.id, f]));
        if (all.length !== ids.length || !ids.every((id) => byId.has(id))) throw stale();
        const before = [...all].sort((a, b) => a.sort - b.sort || a.id - b.id);
        const moved = await contentFieldOrder(tx, ids);
        if (moved === 0) {
          trail.unchanged();
          return { items: before, moved: false };
        }
        trail.record({ action: 'field.reorder', target: 'profile_field', detail: { before: before.map((f) => f.id), after: ids } });
        return { items: ids.map((id, index) => ({ ...byId.get(id)!, sort: index })), moved: true };
      });
      const sideEffects = outcome.moved ? await catalogueEffects(app, request, { announce: true }) : 'done';
      return { items: outcome.items.map(wire), sideEffects };
    },
  );

  app.post(
    '/v1/admin/fields/resync',
    {
      preHandler: write,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Rebuild the deck filters from the catalogue', response: { 202: adminResyncResultSchema } },
    },
    async (request, reply) => {
      await adminWrite(app, request, async (_tx, trail) => {
        trail.record({ action: 'field.resync', target: 'none' });
      });
      const sideEffects = await catalogueEffects(app, request, { announce: false, now: true });
      return reply.code(202).send({ sideEffects });
    },
  );

  app.post(
    '/v1/admin/fields/starter',
    {
      preHandler: [write, app.requireMfa],
      config: { pgBudget: 4 },
      schema: { tags, summary: 'Add the starter fields and prompts that are missing', response: { 200: adminStarterResultSchema } },
    },
    async (request) => {
      const rows = starterRows();
      const adminId = adminIdOf(request);
      const added = await adminWrite(app, request, async (tx, trail) => {
        const loaded = await keyed(() => contentStarterLoad(tx, { ...rows, adminId, maxFields: FIELDS_MAX }));
        if (loaded.fields.length === 0 && loaded.prompts.length === 0) {
          trail.unchanged();
          return loaded;
        }
        const keys = new Set(loaded.fields.map((field) => field.key));
        trail.record({
          action: 'content.starter_load',
          target: 'none',
          detail: {
            fields: loaded.fields.length,
            prompts: loaded.prompts.length,
            skipped: { fields: rows.fields.filter((field) => !keys.has(field.key)).length, prompts: rows.prompts.length - loaded.prompts.length },
          },
        });
        return loaded;
      });
      const keys = new Set(added.fields.map((field) => field.key));
      const changed = added.fields.length > 0 || added.prompts.length > 0;
      // New fields and prompts change no card and no discovery row (nobody answered them yet): the configuration is announced, as a panel save is.
      const sideEffects = changed ? await catalogueEffects(app, request, { announce: true }) : 'done';
      return {
        fields: added.fields.map(wire),
        prompts: added.prompts.map(promptOf),
        skipped: { fields: rows.fields.filter((field) => !keys.has(field.key)).map((field) => field.key), prompts: rows.prompts.length - added.prompts.length },
        sideEffects,
      };
    },
  );

  app.get(
    '/v1/admin/fields/:id/impact',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'What a change to a field costs (counts)', params: adminCatalogParamsSchema, response: { 200: adminFieldImpactSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const impact = await contentFieldImpact(app.pg, request.params.id, SENSITIVE_CONSENT);
      if (!impact.found) throw new HttpProblem('not_found', { detail: 'No such field.' });
      return { listed: impact.listed, answers: impact.answers, withoutConsent: impact.withoutConsent };
    },
  );
};

export { HEIGHT_COLUMN };
