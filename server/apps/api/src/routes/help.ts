import { helpPublished, type HelpPublishedRow } from '@app/db';
import {
  HELP_CACHE_SECONDS,
  HELP_FALLBACK_LOCALE,
  HELP_MAX_AGE_SECONDS,
  helpDocumentSchema,
  helpQuerySchema,
  helpTopic,
  store as storeCodes,
  type HelpDocument,
  type HelpTopicEntry,
} from '@app/shared';
import { readVersion } from '@app/shared/server';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HttpProblem } from '../lib/problem.js';
import { notModified } from './me.js';

/**
 * `GET /v1/help?store=&locale=`: the help page, before anyone signs in (no
 * session; the app's `X-Client`). The published articles of that store (or
 * of both) in the language asked for, English for an article without it.
 * Its version is `help:v` (kv-core; every panel save moves it), which the
 * ETag names; the document of each version, store and language is built
 * once, from one statement, and kept in kv-cache, so a steady read sends no
 * statement and a matching `If-None-Match` gets a 304 before the cache is
 * read.
 */

/** The document of `rows` (already in topic and position order): topics with no article are left out. */
export function helpDocumentOf(v: number, rows: readonly HelpPublishedRow[]): HelpDocument {
  const topics: HelpTopicEntry[] = [];
  for (const row of rows) {
    const topic = helpTopic.nameOrUndefined(row.topic);
    if (!topic) continue;
    let entry = topics.at(-1);
    if (entry?.topic !== topic) {
      entry = { topic, articles: [] };
      topics.push(entry);
    }
    entry.articles.push({ id: row.id, question: row.question, answer: row.answer });
  }
  return { v, topics };
}

export const helpRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/v1/help',
    {
      config: {
        // A cache miss builds the document: one statement.
        pgBudget: 1,
        rateLimit: { max: 60, timeWindow: 60_000 },
      },
      schema: {
        tags: ['config'],
        summary: 'The help page for one store and language',
        querystring: helpQuerySchema,
        response: { 200: helpDocumentSchema },
      },
    },
    async (request, reply) => {
      const { store, locale } = request.query;
      let v: number;
      try {
        v = await readVersion(app.redis, app.keys.helpVersion());
      } catch (error) {
        throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '5' }, cause: error });
      }
      const etag = `"${v}"`;
      reply.header('etag', etag);
      reply.header('cache-control', `public, max-age=${HELP_MAX_AGE_SECONDS}`);
      const inm = request.headers['if-none-match'];
      if (typeof inm === 'string' && inm.split(',').some((tag) => tag.trim() === etag || tag.trim() === `W/${etag}`)) {
        return notModified(reply);
      }
      const key = app.keys.helpDocument(v, store, locale);
      const send = (body: string) => (reply as unknown as FastifyReply).type('application/json; charset=utf-8').serializer((payload) => payload as string).send(body);
      const cached = await app.cache.get(key).catch((error: unknown) => {
        request.log.warn({ err: error }, 'help: cache not read');
        return null;
      });
      if (cached) return send(cached);
      const rows = await helpPublished(app.pg, storeCodes.code(store), locale, HELP_FALLBACK_LOCALE);
      const body = JSON.stringify(helpDocumentSchema.parse(helpDocumentOf(v, rows)));
      await app.cache.set(key, body, 'EX', HELP_CACHE_SECONDS).catch((error: unknown) => request.log.warn({ err: error }, 'help: cache not written'));
      return send(body);
    },
  );
};
