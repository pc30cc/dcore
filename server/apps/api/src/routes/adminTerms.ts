import {
  adminBannedTermList,
  adminBannedTermStarterLoad,
  adminCreateBannedTerm,
  adminDeleteBannedTerm,
  adminUpdateBannedTerm,
  hasSqlState,
  SqlState,
  type AdminBannedTermRow,
  type BannedTermInput,
  type BannedTermRule,
} from '@app/db';
import {
  adminBannedTermCreateSchema,
  adminBannedTermListQuerySchema,
  adminBannedTermPageSchema,
  adminBannedTermResultSchema,
  adminBannedTermUpdateSchema,
  adminTermStarterResultSchema,
  bannedTermMatch,
  bannedTermScope,
  bannedTermSeverity,
  idSchema,
  isLocale,
  STARTER_TERMS,
  toBitmask,
  wireTime,
  type AdminBannedTerm,
  type BannedTermPlaces,
  type SideEffects,
} from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { adminRefOf } from '../admin/refs.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';
import { checkTerm } from '../services/bannedTerms.js';
import { adminIdOf } from './adminAuth.js';

/**
 * Banned terms in the admin panel:
 *
 *   GET    /v1/admin/banned-terms            newest first; ?q= a part of the term
 *   POST   /v1/admin/banned-terms            { term, match, places, locale?, active? } → 201
 *   PATCH  /v1/admin/banned-terms/{id}       any of those (`places` replaces them all)
 *   DELETE /v1/admin/banned-terms/{id}       the term, everywhere → 204
 *   POST   /v1/admin/terms/starter           the starter terms that are missing (second factor)
 *
 * A term is one word (its text, match and language) with a severity for each
 * place: refused in a profile, asked about in a message. It is stored as a
 * row per severity (banned_terms, 0085); its id is its first row's.
 *
 * A pattern is RE2 syntax, run by a linear-time engine; it is checked
 * before it is stored ({@link checkTerm}: the supported subset, its size,
 * not every text). Every write has its audit row (the term
 * itself included: a rule, not personal data) and, once committed,
 * announces `cfg:changed`: every API process loads the terms again within
 * seconds and checks names, profile texts, prompt answers and messages
 * against them from then on.
 */

const termParams = z.object({ id: idSchema });
const termCursor = z.object({ id: idSchema });

/** A term's rows as the severity of each place (in the places' order). */
function placesOf(rules: readonly BannedTermRule[]): BannedTermPlaces {
  const places: BannedTermPlaces = {};
  for (const name of bannedTermScope.names) {
    const severity = Math.max(0, ...rules.filter((rule) => (rule.scope & bannedTermScope.code(name)) !== 0).map((rule) => rule.severity));
    if (severity > 0) places[name] = bannedTermSeverity.name(severity);
  }
  return places;
}

/** The rows of the severities of each place: one per severity, with its places. */
function rulesOf(places: BannedTermPlaces): BannedTermRule[] {
  return bannedTermSeverity.names.flatMap((name) => {
    const scope = toBitmask(bannedTermScope.names.filter((place) => places[place] === name).map((place) => bannedTermScope.code(place)));
    return scope === 0 ? [] : [{ severity: bannedTermSeverity.code(name), scope }];
  });
}

function termOf(row: AdminBannedTermRow): AdminBannedTerm {
  return {
    id: row.id,
    term: row.term,
    match: bannedTermMatch.name(row.matchKind),
    places: placesOf(row.rules),
    locale: row.locale !== null && isLocale(row.locale) ? row.locale : null,
    active: row.active,
    createdAt: wireTime(row.createdAtMs),
    createdBy: adminRefOf(row.createdBy),
  };
}

/** What the audit row keeps of a term: the rule itself, without who made it. */
function termAudit(row: AdminBannedTermRow) {
  const { term, match, places, locale, active } = termOf(row);
  return { term, match, places, locale, active };
}

function checked(term: string, matchKind: number, pointer = '/term'): void {
  const check = checkTerm(term, bannedTermMatch.name(matchKind));
  if (!check.ok) throw fieldInvalid(pointer, check.code, check.message);
}

const exists = () => adminConflict('term_exists', 'This term exists.');

/**
 * The starter list as the create path writes it, each term checked by the
 * same rule ({@link checkTerm}); a term the list broke is a 422 here, before
 * anything is written.
 */
function starterTermRows(): Omit<BannedTermInput, 'active'>[] {
  return STARTER_TERMS.map((entry, i) => {
    const matchKind = bannedTermMatch.code(entry.match);
    checked(entry.term, matchKind, `/${i}/term`);
    return { term: entry.term, matchKind, locale: entry.locale, rules: rulesOf(entry.places) };
  });
}

/** After the commit: every process loads the terms again (this one too, by the same message). */
async function announce(app: FastifyInstance, request: FastifyRequest): Promise<SideEffects> {
  if (await app.cfg.announce()) return 'done';
  request.log.warn('banned terms: saved; the announcement is retried in the background');
  return 'failed';
}

/** A unique-key refusal (a save of the same term by an older API process at the same moment) is the same 409. */
async function keyed<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (hasSqlState(error, SqlState.uniqueViolation)) throw exists();
    throw error;
  }
}

export const adminTermRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const write = app.requirePermission('moderation.terms');

  app.get(
    '/v1/admin/banned-terms',
    {
      preHandler: app.requirePermission('moderation.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Banned terms, newest first', querystring: adminBannedTermListQuerySchema, response: { 200: adminBannedTermPageSchema } },
    },
    async (request) => {
      const { q, limit, cursor } = request.query;
      const key = readCursorKey(termCursor, cursor);
      const rows = await adminBannedTermList(app.pg, { q, beforeId: key?.id ?? null, limit: limit + 1 });
      return pageOf(rows, limit, termOf, (row) => ({ id: row.id }));
    },
  );

  app.post(
    '/v1/admin/banned-terms',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Add a banned term', body: adminBannedTermCreateSchema, response: { 201: adminBannedTermResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const input: BannedTermInput = {
        term: body.term,
        matchKind: bannedTermMatch.code(body.match),
        locale: body.locale ?? null,
        active: body.active ?? true,
        rules: rulesOf(body.places),
      };
      checked(input.term, input.matchKind);
      const adminId = adminIdOf(request);
      const row = await adminWrite(app, request, async (tx, trail) => {
        const created = await keyed(() => adminCreateBannedTerm(tx, { ...input, adminId }));
        if (!created) throw exists();
        trail.record({ action: 'banned_term.create', target: 'banned_term', targetId: created.id, detail: { after: termAudit(created) } });
        return created;
      });
      const sideEffects = await announce(app, request);
      return reply.code(201).send({ term: termOf(row), sideEffects });
    },
  );

  app.post(
    '/v1/admin/terms/starter',
    {
      preHandler: [write, app.requireMfa],
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Add the starter terms that are missing', response: { 200: adminTermStarterResultSchema } },
    },
    async (request) => {
      const rows = starterTermRows();
      const adminId = adminIdOf(request);
      const added = await adminWrite(app, request, async (tx, trail) => {
        const loaded = await adminBannedTermStarterLoad(tx, { terms: rows, adminId });
        if (loaded.length === 0) {
          trail.unchanged();
          return loaded;
        }
        trail.record({ action: 'safety.terms_starter_load', target: 'none', detail: { added: loaded.length, skipped: rows.length - loaded.length } });
        return loaded;
      });
      // Announced as a panel save of terms is: every process loads them again.
      const sideEffects: SideEffects = added.length > 0 ? await announce(app, request) : 'done';
      return { terms: added.map(termOf), skipped: rows.length - added.length, sideEffects };
    },
  );

  app.patch(
    '/v1/admin/banned-terms/:id',
    {
      preHandler: write,
      config: { pgBudget: 4 },
      schema: { tags, summary: 'Change a banned term', params: termParams, body: adminBannedTermUpdateSchema, response: { 200: adminBannedTermResultSchema } },
    },
    async (request) => {
      const body = request.body;
      const patch: Partial<BannedTermInput> = {
        ...(body.term !== undefined ? { term: body.term } : {}),
        ...(body.match !== undefined ? { matchKind: bannedTermMatch.code(body.match) } : {}),
        ...(body.locale !== undefined ? { locale: body.locale } : {}),
        ...(body.active !== undefined ? { active: body.active } : {}),
        ...(body.places !== undefined ? { rules: rulesOf(body.places) } : {}),
      };
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const updated = await keyed(() => adminUpdateBannedTerm(tx, request.params.id, patch));
        switch (updated.outcome) {
          case 'missing':
            throw new HttpProblem('not_found', { detail: 'No such term.' });
          case 'conflict':
            throw exists();
          case 'unchanged':
            trail.unchanged();
            return { row: updated.term, changed: false };
          case 'updated': {
            // The term as it now reads (a new match with the old text, or the other way round); refused, it rolls back.
            if (patch.term !== undefined || patch.matchKind !== undefined) checked(updated.after.term, updated.after.matchKind, patch.term !== undefined ? '/term' : '/match');
            const before = termAudit(updated.before);
            const after = termAudit(updated.after);
            const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
            trail.record({ action: 'banned_term.update', target: 'banned_term', targetId: updated.after.id, detail: { changed, before, after } });
            return { row: updated.after, changed: true };
          }
        }
      });
      const sideEffects: SideEffects = outcome.changed ? await announce(app, request) : 'done';
      return { term: termOf(outcome.row), sideEffects };
    },
  );

  app.delete(
    '/v1/admin/banned-terms/:id',
    {
      preHandler: write,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Remove a banned term', params: termParams },
    },
    async (request, reply) => {
      await adminWrite(app, request, async (tx, trail) => {
        const removed = await adminDeleteBannedTerm(tx, request.params.id);
        if (!removed) throw new HttpProblem('not_found', { detail: 'No such term.' });
        trail.record({ action: 'banned_term.delete', target: 'banned_term', targetId: removed.id, detail: { before: termAudit(removed) } });
      });
      await announce(app, request);
      return reply.code(204).send();
    },
  );
};
