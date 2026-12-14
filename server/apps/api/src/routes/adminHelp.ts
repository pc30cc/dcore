import {
  helpAdminDelete,
  helpAdminGet,
  helpAdminInsert,
  helpAdminList,
  helpAdminOrder,
  helpAdminSetStatus,
  helpAdminUpdate,
  type HelpArticleChange,
  type HelpArticlePatch,
  type HelpArticleRow,
  type HelpSummaryRow,
} from '@app/db';
import {
  HELP_LIMITS,
  adminHelpCreateSchema,
  adminHelpListQuerySchema,
  adminHelpListSchema,
  adminHelpOrderResultSchema,
  adminHelpOrderSchema,
  adminHelpParamsSchema,
  adminHelpResultSchema,
  adminHelpRevSchema,
  adminHelpUpdateSchema,
  helpArticleStatus,
  helpIdFits,
  helpLanguages,
  helpTextNamesStore,
  helpTextsStoredSchema,
  helpTopic,
  locales,
  store as storeCodes,
  wireTime,
  type AdminHelpArticle,
  type AdminHelpSummary,
  type AppStore,
  type HelpTexts,
  type HelpTopic,
  type SideEffects,
} from '@app/shared';
import { bumpVersion } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { stableJson } from '../admin/configRules.js';
import { afterCommit } from '../admin/effects.js';
import { fieldsInvalid } from '../admin/growth.js';
import { adminConflict } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The help page's articles:
 *
 *   GET    /v1/admin/help                   content.read   every article by topic and position, ?topic=&status=
 *   GET    /v1/admin/help/{id}              content.read
 *   POST   /v1/admin/help                   content.write  a draft at the end of its topic
 *   PATCH  /v1/admin/help/{id}              content.write  topic, store, texts at the article's rev
 *   POST   /v1/admin/help/{id}/publish      content.write  a draft, at its rev
 *   POST   /v1/admin/help/{id}/unpublish    content.write  a published one, at its rev
 *   POST   /v1/admin/help/order             content.write  a topic's whole order
 *   DELETE /v1/admin/help/{id}              content.write  a draft only
 *
 * Each write is one statement and its audit row (the statement locks the
 * row and writes only in the state and at the rev the caller read); the
 * checks of the result run before the commit, so a refused save leaves
 * nothing. A stale rev or a row in another state answers 409 `stale`; the
 * published cap (the table's trigger) 409 `too_many`. After the commit
 * `help:v` moves, so `GET /v1/help` builds its next document.
 */

const DRAFT = helpArticleStatus.code('draft');
const PUBLISHED = helpArticleStatus.code('published');

interface Fields {
  topic: HelpTopic;
  store: AppStore | null;
  texts: HelpTexts;
}

const storeName = (code: number | null): AppStore | null => (code === 1 ? 'play' : code === 2 ? 'bazaar' : null);

function textsOf(stored: unknown): HelpTexts {
  const parsed = helpTextsStoredSchema.safeParse(stored);
  const out: HelpTexts = {};
  if (!parsed.success) return out;
  for (const locale of locales) {
    const text = parsed.data[locale];
    if (text) out[locale] = { question: text.question, answer: text.answer };
  }
  return out;
}

/** A stored row's fields as the wire reads them. */
function fieldsOf(row: Pick<HelpArticleRow, 'topic' | 'store' | 'texts'>): Fields {
  return { topic: helpTopic.nameOrUndefined(row.topic) ?? 'account', store: storeName(row.store), texts: textsOf(row.texts) };
}

function articleOf(row: HelpArticleRow): AdminHelpArticle {
  return {
    id: row.id,
    rev: row.rev,
    ...fieldsOf(row),
    position: row.position,
    status: helpArticleStatus.nameOrUndefined(row.status) ?? 'draft',
    createdAt: wireTime(row.createdAtMs),
    updatedAt: wireTime(row.updatedAtMs),
    createdBy: adminRefOf(row.createdBy),
    updatedBy: adminRefOf(row.updatedBy),
  };
}

function summaryOf(row: HelpSummaryRow): AdminHelpSummary {
  const questions: AdminHelpSummary['questions'] = {};
  for (const locale of locales) {
    const question = row.questions[locale];
    if (typeof question === 'string') questions[locale] = question;
  }
  return {
    id: row.id,
    rev: row.rev,
    topic: helpTopic.nameOrUndefined(row.topic) ?? 'account',
    position: row.position,
    store: storeName(row.store),
    status: helpArticleStatus.nameOrUndefined(row.status) ?? 'draft',
    questions,
    updatedAt: wireTime(row.updatedAtMs),
  };
}

/** Texts trimmed (the schema did); a language with neither part written is left out. */
function cleanTexts(texts: HelpTexts): HelpTexts {
  const out: HelpTexts = {};
  for (const locale of locales) {
    const text = texts[locale];
    if (!text) continue;
    const question = text.question.trim();
    const answer = text.answer.trim();
    if (question !== '' || answer !== '') out[locale] = { question, answer };
  }
  return out;
}

interface Problem {
  pointer: string;
  code: string;
  message: string;
}

const TEXT_REQUIRED: Problem = { pointer: '/texts', code: 'text_required', message: 'Write a question and its answer in at least one language.' };
const pairProblem = (locale: string): Problem => ({ pointer: `/texts/${locale}`, code: 'text_pair', message: 'A question needs its answer, and an answer its question.' });

/** The texts' own rules (a question with its answer), before any statement. */
function pairProblems(texts: HelpTexts): Problem[] {
  const problems: Problem[] = [];
  for (const locale of locales) {
    const text = texts[locale];
    if (text && (text.question === '' || text.answer === '')) problems.push(pairProblem(locale));
  }
  return problems;
}

/** Every rule of a saved article; `live` adds those of a published one. */
function problemsOf(f: Fields, live: boolean): Problem[] {
  const problems = pairProblems(f.texts);
  for (const locale of locales) {
    const text = f.texts[locale];
    if (!text) continue;
    for (const part of ['question', 'answer'] as const) {
      if (text[part] !== '' && helpTextNamesStore(text[part], f.topic, f.store)) {
        problems.push({ pointer: `/texts/${locale}/${part}`, code: 'store_named', message: 'The text names a store the build does not show.' });
      }
    }
  }
  if (live && helpLanguages(f.texts).length === 0) problems.push(TEXT_REQUIRED);
  return problems;
}

function check(f: Fields, live: boolean): void {
  const problems = problemsOf(f, live);
  if (problems.length > 0) throw fieldsInvalid(problems);
}

const notFound = () => new HttpProblem('not_found', { detail: 'No such help article.' });
/** A path id beyond the column's range names no article (404, never a statement). */
const articleId = (id: string): string => {
  if (!helpIdFits(id)) throw notFound();
  return id;
};
const stale = (detail = 'The article changed since it was read.') => adminConflict('stale', detail);

/** The database's refusals of a write as the panel reads them; anything else is thrown as it is. */
function refusalOf(error: unknown): unknown {
  const info = dbErrorInfo(error);
  if (info?.code === 'P0001' && (error as { hint?: unknown }).hint === 'too_many_help_articles') {
    return adminConflict('too_many', `At most ${HELP_LIMITS.publishedMax} help articles are published at once.`);
  }
  if (info?.code === '23514' && info.constraint === 'help_articles_published_text') return fieldsInvalid([TEXT_REQUIRED]);
  if (info?.code === '23514' && info.constraint === 'help_articles_texts') return fieldsInvalid([{ ...TEXT_REQUIRED, code: 'text_pair', message: 'A question needs its answer, and an answer its question.' }]);
  return error;
}

async function writing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw refusalOf(error);
  }
}

/** The row a write found, or the refusal: missing (404), not in `allowed` or at another rev (409 stale). */
function found(change: HelpArticleChange, baseRev: number | null, allowed: readonly number[], detail: string): HelpArticleRow {
  const before = change.before;
  if (!before) throw notFound();
  if (!allowed.includes(before.status)) throw stale(detail);
  if (baseRev !== null && before.rev !== baseRev) throw stale();
  return before;
}

/** A new `help:v` after a commit, so the next `GET /v1/help` builds a new document. */
function moved(app: FastifyInstance, request: FastifyRequest): Promise<SideEffects> {
  return afterCommit(request, 'help.version', () => bumpVersion(app.redis, app.keys.helpVersion()));
}

export const adminHelpRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('content.read');
  const write = app.requirePermission('content.write');

  app.get(
    '/v1/admin/help',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Help articles by topic and position', querystring: adminHelpListQuerySchema, response: { 200: adminHelpListSchema } },
    },
    async (request, reply) => {
      const q = request.query;
      const list = await helpAdminList(app.pg, {
        topic: q.topic ? helpTopic.code(q.topic) : null,
        status: q.status ? helpArticleStatus.code(q.status) : null,
        limit: HELP_LIMITS.listMax,
      });
      reply.header('cache-control', 'no-store');
      return { items: list.items.map(summaryOf), published: list.published, publishedMax: HELP_LIMITS.publishedMax };
    },
  );

  app.get(
    '/v1/admin/help/:id',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'A help article', params: adminHelpParamsSchema, response: { 200: adminHelpResultSchema } },
    },
    async (request, reply) => {
      const row = await helpAdminGet(app.pg, articleId(request.params.id));
      if (!row) throw notFound();
      reply.header('cache-control', 'no-store');
      return { article: articleOf(row) };
    },
  );

  app.post(
    '/v1/admin/help',
    {
      preHandler: write,
      // The insert, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'A new draft at the end of its topic', body: adminHelpCreateSchema, response: { 201: adminHelpResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const fields: Fields = { topic: body.topic, store: body.store ?? null, texts: cleanTexts(body.texts ?? {}) };
      check(fields, false);
      const created = await writing(() =>
        adminWrite(app, request, async (tx, trail) => {
          const row = await helpAdminInsert(
            tx,
            { topic: helpTopic.code(fields.topic), store: fields.store === null ? null : storeCodes.code(fields.store), texts: fields.texts },
            actorOf(request).adminId,
          );
          trail.record({ action: 'help.create', target: 'help_article', targetId: row.id, detail: { after: fieldsOf(row) } });
          return row;
        }),
      );
      const sideEffects = await moved(app, request);
      return reply.code(201).send({ article: articleOf(created), sideEffects });
    },
  );

  app.patch(
    '/v1/admin/help/:id',
    {
      preHandler: write,
      // The locked read and the update in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "Change a help article's topic, store or texts", params: adminHelpParamsSchema, body: adminHelpUpdateSchema, response: { 200: adminHelpResultSchema } },
    },
    async (request) => {
      const { baseRev, topic, store, texts } = request.body;
      const patch: HelpArticlePatch = {};
      if (topic !== undefined) patch.topic = helpTopic.code(topic);
      if (store !== undefined) patch.store = store === null ? null : storeCodes.code(store);
      if (texts !== undefined) {
        const cleaned = cleanTexts(texts);
        const problems = pairProblems(cleaned);
        if (problems.length > 0) throw fieldsInvalid(problems);
        patch.texts = cleaned;
      }
      const out = await writing(() =>
        adminWrite(app, request, async (tx, trail) => {
          const change = await helpAdminUpdate(tx, articleId(request.params.id), baseRev, patch, actorOf(request).adminId);
          const before = found(change, baseRev, [DRAFT, PUBLISHED], 'The article changed since it was read.');
          const after = change.after;
          if (!after) {
            trail.unchanged();
            return { row: before, changed: false };
          }
          const next = fieldsOf(after);
          check(next, after.status === PUBLISHED);
          const prev = fieldsOf(before);
          const changed = (Object.keys(next) as (keyof Fields)[]).filter((key) => stableJson(next[key]) !== stableJson(prev[key]));
          trail.record({
            action: 'help.update',
            target: 'help_article',
            targetId: after.id,
            detail: {
              status: helpArticleStatus.name(after.status),
              changed,
              before: Object.fromEntries(changed.map((k) => [k, prev[k]])),
              after: Object.fromEntries(changed.map((k) => [k, next[k]])),
            },
          });
          return { row: after, changed: true };
        }),
      );
      const sideEffects = out.changed ? await moved(app, request) : undefined;
      return { article: articleOf(out.row), ...(sideEffects ? { sideEffects } : {}) };
    },
  );

  for (const [verb, from, to] of [
    ['publish', DRAFT, PUBLISHED],
    ['unpublish', PUBLISHED, DRAFT],
  ] as const) {
    app.post(
      `/v1/admin/help/:id/${verb}`,
      {
        preHandler: write,
        // The locked read and the update in one statement, the audit row.
        config: { pgBudget: 2 },
        schema: {
          tags,
          summary: verb === 'publish' ? 'Publish a draft help article' : 'Take a published help article back to draft',
          params: adminHelpParamsSchema,
          body: adminHelpRevSchema,
          response: { 200: adminHelpResultSchema },
        },
      },
      async (request) => {
        const { baseRev } = request.body;
        const out = await writing(() =>
          adminWrite(app, request, async (tx, trail) => {
            const change = await helpAdminSetStatus(tx, articleId(request.params.id), baseRev, from, to, actorOf(request).adminId);
            found(change, baseRev, [from], verb === 'publish' ? 'Only a draft is published.' : 'Only a published article is taken back.');
            const after = change.after;
            if (!after) throw stale();
            const fields = fieldsOf(after);
            if (to === PUBLISHED) check(fields, true);
            trail.record({
              action: verb === 'publish' ? 'help.publish' : 'help.unpublish',
              target: 'help_article',
              targetId: after.id,
              detail: { topic: fields.topic, store: fields.store, languages: helpLanguages(fields.texts) },
            });
            return after;
          }),
        );
        const sideEffects = await moved(app, request);
        return { article: articleOf(out), sideEffects };
      },
    );
  }

  app.post(
    '/v1/admin/help/order',
    {
      preHandler: write,
      // The topic's rows locked and placed in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "A topic's whole order", body: adminHelpOrderSchema, response: { 200: adminHelpOrderResultSchema } },
    },
    async (request) => {
      const { topic, ids } = request.body;
      // An id beyond the column's range is no article of the topic.
      if (!ids.every(helpIdFits)) throw stale('The topic changed since it was read.');
      const out = await adminWrite(app, request, async (tx, trail) => {
        const result = await helpAdminOrder(tx, helpTopic.code(topic), ids);
        if (result.outcome === 'mismatch') throw stale('The topic changed since it was read.');
        if (result.moved.length === 0) {
          trail.unchanged();
          return { items: result.items, changed: false };
        }
        trail.record({ action: 'help.order', target: 'help_article', detail: { topic, before: result.before, after: result.after, moved: result.moved } });
        return { items: result.items, changed: true };
      });
      const sideEffects: SideEffects = out.changed ? await moved(app, request) : 'done';
      return { items: out.items.map(summaryOf), sideEffects };
    },
  );

  app.delete(
    '/v1/admin/help/:id',
    {
      preHandler: write,
      // The locked read and the delete in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Delete a draft help article', params: adminHelpParamsSchema },
    },
    async (request, reply) => {
      await adminWrite(app, request, async (tx, trail) => {
        const result = await helpAdminDelete(tx, articleId(request.params.id));
        const before = found({ before: result.before, after: null }, null, [DRAFT], 'Only a draft is deleted.');
        if (!result.deleted) throw stale('Only a draft is deleted.');
        trail.record({ action: 'help.delete', target: 'help_article', targetId: before.id, detail: { before: fieldsOf(before) } });
      });
      await moved(app, request);
      return reply.code(204).send();
    },
  );
};
