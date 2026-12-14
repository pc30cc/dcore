import { z } from 'zod';
import { identifier, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The help page's articles (0060). `GET /v1/help` builds its document from
 * {@link helpPublished} (one statement, on a cache miss only); the panel's
 * writes are one statement each that locks the row, changes it only when it
 * is in the state and at the revision the caller read, and returns it
 * before and after, so the route tells a missing and a stale row apart and
 * audits the change without a read of its own.
 */

const articleRow = z.object({
  id: z.string(),
  rev: z.number().int(),
  topic: z.number().int(),
  position: z.number().int(),
  store: z.number().int().nullable(),
  status: z.number().int(),
  texts: z.record(z.string(), z.unknown()),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
  createdBy: adminRefRow.nullable(),
  updatedBy: adminRefRow.nullable(),
});
export type HelpArticleRow = z.infer<typeof articleRow>;

/** The row of `alias` (never `a`: the admin references read admin_users as `a`). */
function articleJson(alias: string): SqlFragment {
  const c = (column: string) => identifier(alias, column);
  return sql`jsonb_build_object(
    'id', ${c('id')}::text, 'rev', ${c('rev')}, 'topic', ${c('topic')}, 'position', ${c('position')},
    'store', ${c('store')}, 'status', ${c('status')}, 'texts', ${c('texts')},
    'createdAtMs', ${msOf(c('created_at'))}, 'updatedAtMs', ${msOf(c('updated_at'))},
    'createdBy', ${adminRefSql(c('created_by'))}, 'updatedBy', ${adminRefSql(c('updated_by'))})`;
}

const parseRow = (r: unknown): HelpArticleRow => articleRow.parse(r);

/** A write's outcome: the row as it was (null: no such row) and as it is now (null: nothing written). */
export interface HelpArticleChange {
  before: HelpArticleRow | null;
  after: HelpArticleRow | null;
}

const changeOf = (row: { before: unknown; after: unknown }): HelpArticleChange => ({
  before: row.before === null ? null : parseRow(row.before),
  after: row.after === null ? null : parseRow(row.after),
});

// ─── GET /v1/help ─────────────────────────────────────────────────────────

const publishedRow = z.object({ id: z.number().int(), topic: z.number().int(), question: z.string(), answer: z.string() });
export type HelpPublishedRow = z.infer<typeof publishedRow>;

/**
 * The published articles a build of `store` shows (its own and both
 * stores'), in `locale`, else in `fallback`; one with neither is left out.
 * By topic, then position (help_articles_published_idx).
 */
export const helpPublished = defineQuery(
  { name: 'help.published', statements: 1 },
  async (db, store: number, locale: string, fallback: string): Promise<HelpPublishedRow[]> => {
    const rows = await many<{ id: number; topic: number; question: string; answer: string }>(
      db,
      sql`SELECT a.id, a.topic, t.v ->> 'question' AS question, t.v ->> 'answer' AS answer
            FROM help_articles a
           CROSS JOIN LATERAL (SELECT coalesce(a.texts -> ${locale}::text, a.texts -> ${fallback}::text) AS v) t
           WHERE a.status = 2 AND (a.store IS NULL OR a.store = ${store}::smallint) AND t.v IS NOT NULL
           ORDER BY a.topic, a.position, a.id`,
    );
    return rows.map((row) => publishedRow.parse(row));
  },
);

// ─── The panel ────────────────────────────────────────────────────────────

const summaryRow = z.object({
  id: z.string(),
  rev: z.number().int(),
  topic: z.number().int(),
  position: z.number().int(),
  store: z.number().int().nullable(),
  status: z.number().int(),
  questions: z.record(z.string(), z.string()),
  updatedAtMs: z.number().int(),
});
export type HelpSummaryRow = z.infer<typeof summaryRow>;

/** An article of alias `a` as a list row; `position` overrides its stored place (an order's new one). */
const summaryJsonAt = (position: SqlFragment): SqlFragment =>
  sql`jsonb_build_object('id', a.id::text, 'rev', a.rev, 'topic', a.topic, 'position', ${position},
                         'store', a.store, 'status', a.status,
                         'questions', coalesce((SELECT jsonb_object_agg(l.key, l.value ->> 'question') FROM jsonb_each(a.texts) l), '{}'::jsonb),
                         'updatedAtMs', ${msOf(sql`a.updated_at`)})`;
const summaryJson = summaryJsonAt(sql`a.position`);

/**
 * Every article (`topic`, `status` null: all), by topic then position, at
 * most `limit`; and how many are published in all (the index's rows).
 */
export const helpAdminList = defineQuery(
  { name: 'help.list', statements: 1 },
  async (db, filter: { topic: number | null; status: number | null; limit: number }): Promise<{ items: HelpSummaryRow[]; published: number }> => {
    const row = await one<{ items: unknown; published: number }>(
      db,
      sql`SELECT coalesce((SELECT jsonb_agg(x.s ORDER BY x.topic, x.position, x.id)
                             FROM (SELECT a.topic, a.position, a.id, ${summaryJson} AS s
                                     FROM help_articles a
                                    WHERE (${filter.topic}::smallint IS NULL OR a.topic = ${filter.topic}::smallint)
                                      AND (${filter.status}::smallint IS NULL OR a.status = ${filter.status}::smallint)
                                    ORDER BY a.topic, a.position, a.id
                                    LIMIT ${filter.limit}) x), '[]'::jsonb) AS items,
                 (SELECT count(a.id) FROM help_articles a WHERE a.status = 2)::integer AS published`,
    );
    return { items: z.array(z.unknown()).parse(row.items).map((r) => summaryRow.parse(r)), published: row.published };
  },
);

export const helpAdminGet = defineQuery({ name: 'help.get', statements: 1 }, async (db, id: string): Promise<HelpArticleRow | null> => {
  const row = await maybeOne<{ r: unknown }>(db, sql`SELECT ${articleJson('h')} AS r FROM help_articles h WHERE h.id = ${id}::integer`);
  return row ? parseRow(row.r) : null;
});

/** What a save stores: codes, texts as cleaned by the caller. */
export interface HelpArticleValues {
  topic: number;
  store: number | null;
  texts: Record<string, { question: string; answer: string }>;
}

/** A new draft at the end of its topic. */
export const helpAdminInsert = defineQuery(
  { name: 'help.insert', statements: 1 },
  async (tx, v: HelpArticleValues, adminId: number | null): Promise<HelpArticleRow> => {
    const row = await one<{ r: unknown }>(
      tx,
      sql`WITH n AS (
            INSERT INTO help_articles (topic, position, store, texts, created_by, updated_by)
            VALUES (${v.topic}::smallint,
                    (SELECT coalesce(max(x.position) + 1, 1) FROM help_articles x WHERE x.topic = ${v.topic}::smallint),
                    ${v.store}::smallint, ${JSON.stringify(v.texts)}::jsonb, ${adminId}::integer, ${adminId}::integer)
            RETURNING *)
          SELECT ${articleJson('n')} AS r FROM n`,
    );
    return parseRow(row.r);
  },
);

export type HelpArticlePatch = Partial<HelpArticleValues>;

const PATCH_KEYS: Readonly<Record<keyof HelpArticleValues, true>> = { topic: true, store: true, texts: true };

/**
 * Applies `patch` at `baseRev` (rev + 1), only when it changes something:
 * `after` is null when the row is missing, at another rev, or would not
 * change. A new topic puts the article at that topic's end. The CHECKs and
 * the cap's trigger refuse what they refuse (23514, P0001).
 */
export const helpAdminUpdate = defineQuery(
  { name: 'help.update', statements: 1 },
  async (tx, id: string, baseRev: number, patch: HelpArticlePatch, adminId: number | null): Promise<HelpArticleChange> => {
    const sent = Object.fromEntries(Object.entries(patch).filter(([key, value]) => Object.hasOwn(PATCH_KEYS, key) && value !== undefined));
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH p AS (
            SELECT ${JSON.stringify(sent)}::jsonb AS v
          ), o AS (
            SELECT a.* FROM help_articles a WHERE a.id = ${id}::integer FOR UPDATE
          ), m AS (
            SELECT o.id,
                   CASE WHEN p.v ? 'topic' THEN (p.v ->> 'topic')::smallint ELSE o.topic END AS topic,
                   CASE WHEN p.v ? 'store' THEN (p.v ->> 'store')::smallint ELSE o.store END AS store,
                   CASE WHEN p.v ? 'texts' THEN p.v -> 'texts' ELSE o.texts END AS texts
              FROM o, p
             WHERE o.rev = ${baseRev}::integer
          ), u AS (
            UPDATE help_articles a
               SET topic = m.topic, store = m.store, texts = m.texts,
                   position = CASE WHEN m.topic = a.topic THEN a.position
                                   ELSE (SELECT coalesce(max(x.position) + 1, 1) FROM help_articles x WHERE x.topic = m.topic) END,
                   rev = a.rev + 1, updated_at = now(), updated_by = ${adminId}::integer
              FROM m
             WHERE a.id = m.id AND a.rev = ${baseRev}::integer
               AND (m.topic, m.store, m.texts) IS DISTINCT FROM (a.topic, a.store, a.texts)
            RETURNING a.*
          )
          SELECT (SELECT ${articleJson('o')} FROM o) AS before, (SELECT ${articleJson('u')} FROM u) AS after`,
    );
    return changeOf(row);
  },
);

/** Sets the status of an article at `baseRev` that is in `from` (1 draft, 2 published); rev + 1. */
export const helpAdminSetStatus = defineQuery(
  { name: 'help.status', statements: 1 },
  async (tx, id: string, baseRev: number, from: number, to: number, adminId: number | null): Promise<HelpArticleChange> => {
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH o AS (
            SELECT a.* FROM help_articles a WHERE a.id = ${id}::integer FOR UPDATE
          ), u AS (
            UPDATE help_articles a
               SET status = ${to}::smallint, rev = a.rev + 1, updated_at = now(), updated_by = ${adminId}::integer
              FROM o
             WHERE a.id = o.id AND a.status = ${from}::smallint AND a.rev = ${baseRev}::integer
            RETURNING a.*
          )
          SELECT (SELECT ${articleJson('o')} FROM o) AS before, (SELECT ${articleJson('u')} FROM u) AS after`,
    );
    return changeOf(row);
  },
);

/** Deletes a draft: `deleted` false when the row is missing or not a draft (`before` says which). */
export const helpAdminDelete = defineQuery(
  { name: 'help.delete', statements: 1 },
  async (tx, id: string): Promise<{ before: HelpArticleRow | null; deleted: boolean }> => {
    const row = await one<{ before: unknown; deleted: boolean }>(
      tx,
      sql`WITH o AS (
            SELECT a.* FROM help_articles a WHERE a.id = ${id}::integer FOR UPDATE
          ), d AS (
            DELETE FROM help_articles a USING o WHERE a.id = o.id AND a.status = 1 RETURNING a.id
          )
          SELECT (SELECT ${articleJson('o')} FROM o) AS before, EXISTS (SELECT 1 FROM d) AS deleted`,
    );
    return { before: row.before === null ? null : parseRow(row.before), deleted: row.deleted };
  },
);

export type HelpOrderOutcome =
  /** The ids are not the topic's articles (one added, moved or deleted meanwhile, or a stranger): nothing written. */
  | { outcome: 'mismatch' }
  /** The topic's ids before and after (by position), those whose position moved, and the topic's rows in the new order. */
  | { outcome: 'ordered'; before: string[]; after: string[]; moved: string[]; items: HelpSummaryRow[] };

/**
 * A topic's whole order: `ids` must be every article of the topic, once
 * each; positions become 1..n in that order. The topic's rows are locked
 * first; the rev does not move (the order is the topic's, not an article's).
 */
export const helpAdminOrder = defineQuery(
  { name: 'help.order', statements: 1 },
  async (tx, topic: number, ids: readonly string[]): Promise<HelpOrderOutcome> => {
    const row = await one<{ same: boolean; before: string[] | null; moved: string[] | null; items: unknown }>(
      tx,
      sql`WITH want AS (
            SELECT w.id, w.ord::integer AS ord FROM unnest(${ids}::integer[]) WITH ORDINALITY AS w(id, ord)
          ), cur AS MATERIALIZED (
            SELECT a.id, a.position FROM help_articles a WHERE a.topic = ${topic}::smallint ORDER BY a.id FOR UPDATE
          ), ok AS (
            SELECT (SELECT coalesce(array_agg(c.id ORDER BY c.id), '{}') FROM cur c)
                   = (SELECT coalesce(array_agg(w.id ORDER BY w.id), '{}') FROM want w) AS same
          ), u AS (
            UPDATE help_articles a SET position = w.ord
              FROM want w, ok
             WHERE ok.same AND a.id = w.id AND a.topic = ${topic}::smallint AND a.position <> w.ord
            RETURNING a.id
          )
          SELECT (SELECT ok.same FROM ok) AS same,
                 (SELECT array_agg(c.id::text ORDER BY c.position, c.id) FROM cur c) AS before,
                 (SELECT array_agg(u.id::text ORDER BY u.id) FROM u) AS moved,
                 (SELECT coalesce(jsonb_agg(${summaryJsonAt(sql`w.ord`)} ORDER BY w.ord), '[]'::jsonb)
                    FROM help_articles a JOIN want w ON w.id = a.id, ok
                   WHERE ok.same) AS items`,
    );
    if (!row.same) return { outcome: 'mismatch' };
    const items = z.array(z.unknown()).parse(row.items).map((r) => summaryRow.parse(r));
    return { outcome: 'ordered', before: row.before ?? [], after: [...ids], moved: row.moved ?? [], items };
  },
);
