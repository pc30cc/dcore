import { z } from 'zod';
import { identifier, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The panel's announcements. Each write is one statement that locks the
 * row, applies the change only when the row is in the state and at the
 * revision the caller read, and returns the row before and after, so the
 * route tells a missing, an ended and a stale row apart and audits the
 * change without a read of its own. The live ones reach the apps through
 * `config.snapshot`; nothing here runs on an app request.
 */

const announcementRow = z.object({
  id: z.string(),
  rev: z.number().int(),
  name: z.string(),
  kind: z.number().int(),
  status: z.number().int(),
  store: z.number().int().nullable(),
  texts: z.record(z.string(), z.unknown()),
  link: z.record(z.string(), z.unknown()).nullable(),
  audience: z.record(z.string(), z.unknown()),
  startsAtMs: z.number().int(),
  endsAtMs: z.number().int(),
  dismissible: z.boolean(),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
  publishedAtMs: z.number().int().nullable(),
  endedAtMs: z.number().int().nullable(),
  createdBy: adminRefRow.nullable(),
  updatedBy: adminRefRow.nullable(),
  publishedBy: adminRefRow.nullable(),
  endedBy: adminRefRow.nullable(),
});
export type AnnouncementRow = z.infer<typeof announcementRow>;

/** The row under `alias` as JSON (the admin subqueries use the alias `a`, so the row never does). */
function announcementJson(alias: string): SqlFragment {
  const c = (column: string) => identifier(alias, column);
  return sql`jsonb_build_object(
    'id', ${c('id')}::text, 'rev', ${c('rev')}, 'name', ${c('name')}, 'kind', ${c('kind')}, 'status', ${c('status')},
    'store', ${c('store')}, 'texts', ${c('texts')}, 'link', ${c('link')}, 'audience', ${c('audience')},
    'startsAtMs', ${msOf(c('starts_at'))}, 'endsAtMs', ${msOf(c('ends_at'))}, 'dismissible', ${c('dismissible')},
    'createdAtMs', ${msOf(c('created_at'))}, 'updatedAtMs', ${msOf(c('updated_at'))},
    'publishedAtMs', ${msOf(c('published_at'))}, 'endedAtMs', ${msOf(c('ended_at'))},
    'createdBy', ${adminRefSql(c('created_by'))}, 'updatedBy', ${adminRefSql(c('updated_by'))},
    'publishedBy', ${adminRefSql(c('published_by'))}, 'endedBy', ${adminRefSql(c('ended_by'))})`;
}

const parseRow = (r: unknown): AnnouncementRow => announcementRow.parse(r);

/** A write's outcome: the row as it was (null: no such row) and as it is now (null: nothing written). */
export interface AnnouncementChange {
  before: AnnouncementRow | null;
  after: AnnouncementRow | null;
}

const changeOf = (row: { before: unknown; after: unknown }): AnnouncementChange => ({
  before: row.before === null ? null : parseRow(row.before),
  after: row.after === null ? null : parseRow(row.after),
});

const summaryRow = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.number().int(),
  status: z.number().int(),
  store: z.number().int().nullable(),
  languages: z.array(z.string()),
  startsAtMs: z.number().int(),
  endsAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
});
export type AnnouncementSummaryRow = z.infer<typeof summaryRow>;

/** A page of announcements, newest first (`status` null: all), keyset on the id; one more row than `limit` says another page exists. */
export const adminAnnouncementList = defineQuery(
  { name: 'announcements.list', statements: 1 },
  async (db, filter: { status: number | null; beforeId: string | null; limit: number }): Promise<AnnouncementSummaryRow[]> => {
    const rows = await many<{ r: unknown }>(
      db,
      sql`SELECT jsonb_build_object('id', n.id::text, 'name', n.name, 'kind', n.kind, 'status', n.status, 'store', n.store,
                                    'languages', (SELECT coalesce(jsonb_agg(l ORDER BY l), '[]'::jsonb) FROM jsonb_object_keys(n.texts) l),
                                    'startsAtMs', ${msOf(sql`n.starts_at`)}, 'endsAtMs', ${msOf(sql`n.ends_at`)},
                                    'updatedAtMs', ${msOf(sql`n.updated_at`)}) AS r
            FROM announcements n
           WHERE (${filter.status}::smallint IS NULL OR n.status = ${filter.status}::smallint)
             AND (${filter.beforeId}::integer IS NULL OR n.id < ${filter.beforeId}::integer)
           ORDER BY n.id DESC
           LIMIT ${filter.limit + 1}`,
    );
    return rows.map((row) => summaryRow.parse(row.r));
  },
);

export const adminAnnouncementGet = defineQuery({ name: 'announcements.get', statements: 1 }, async (db, id: string): Promise<AnnouncementRow | null> => {
  const row = await maybeOne<{ r: unknown }>(db, sql`SELECT ${announcementJson('n')} AS r FROM announcements n WHERE n.id = ${id}::integer`);
  return row ? parseRow(row.r) : null;
});

/** What a save stores (the API builds it from the wire): codes, times as ISO text. */
export interface AnnouncementValues {
  name: string;
  kind: number;
  store: number | null;
  texts: Record<string, { title: string; body: string; action?: string | undefined }>;
  link: Record<string, unknown> | null;
  audience: { plans: string; minVersion: number | null; maxVersion: number | null; places?: readonly string[] | undefined };
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

/** A new draft. */
export const adminAnnouncementInsert = defineQuery(
  { name: 'announcements.insert', statements: 1 },
  async (tx, v: AnnouncementValues, adminId: number | null): Promise<AnnouncementRow> => {
    const row = await one<{ r: unknown }>(
      tx,
      sql`WITH n AS (
            INSERT INTO announcements (name, kind, store, texts, link, audience, starts_at, ends_at, dismissible, created_by, updated_by)
            VALUES (${v.name}, ${v.kind}::smallint, ${v.store}::smallint, ${JSON.stringify(v.texts)}::jsonb,
                    ${v.link === null ? null : JSON.stringify(v.link)}::jsonb, ${JSON.stringify(v.audience)}::jsonb,
                    ${v.startsAt}::timestamptz, ${v.endsAt}::timestamptz, ${v.dismissible}::boolean, ${adminId}::integer, ${adminId}::integer)
            RETURNING *)
          SELECT ${announcementJson('n')} AS r FROM n`,
    );
    return parseRow(row.r);
  },
);

/** A new draft with another announcement's fields under a new name; null when there is no such announcement. */
export const adminAnnouncementCopy = defineQuery(
  { name: 'announcements.copy', statements: 1 },
  async (tx, fromId: string, name: string, adminId: number | null): Promise<AnnouncementRow | null> => {
    const row = await maybeOne<{ r: unknown }>(
      tx,
      sql`WITH n AS (
            INSERT INTO announcements (name, kind, store, texts, link, audience, starts_at, ends_at, dismissible, created_by, updated_by)
            SELECT ${name}, f.kind, f.store, f.texts, f.link, f.audience, f.starts_at, f.ends_at, f.dismissible, ${adminId}::integer, ${adminId}::integer
              FROM announcements f WHERE f.id = ${fromId}::integer
            RETURNING *)
          SELECT ${announcementJson('n')} AS r FROM n`,
    );
    return row ? parseRow(row.r) : null;
  },
);

/** The fields a change sends (absent: kept), in stored form. */
export type AnnouncementPatch = Partial<AnnouncementValues>;

const PATCH_KEYS: Readonly<Record<keyof AnnouncementValues, true>> = {
  name: true,
  kind: true,
  store: true,
  texts: true,
  link: true,
  audience: true,
  startsAt: true,
  endsAt: true,
  dismissible: true,
};

/**
 * Applies `patch` to a draft or a published announcement at `baseRev`
 * (rev + 1), only when it changes something: `after` is null when the row
 * is missing, ended, at another rev, or would not change. The window's
 * CHECKs and the cap's trigger refuse what they refuse (23514, P0001).
 */
export const adminAnnouncementUpdate = defineQuery(
  { name: 'announcements.update', statements: 1 },
  async (tx, id: string, baseRev: number, patch: AnnouncementPatch, adminId: number | null): Promise<AnnouncementChange> => {
    const sent = Object.fromEntries(Object.entries(patch).filter(([key, value]) => Object.hasOwn(PATCH_KEYS, key) && value !== undefined));
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH p AS (
            SELECT ${JSON.stringify(sent)}::jsonb AS v
          ), o AS (
            SELECT n.* FROM announcements n WHERE n.id = ${id}::integer FOR UPDATE
          ), m AS (
            SELECT o.id,
                   CASE WHEN p.v ? 'name' THEN p.v ->> 'name' ELSE o.name END AS name,
                   CASE WHEN p.v ? 'kind' THEN (p.v ->> 'kind')::smallint ELSE o.kind END AS kind,
                   CASE WHEN p.v ? 'store' THEN (p.v ->> 'store')::smallint ELSE o.store END AS store,
                   CASE WHEN p.v ? 'texts' THEN p.v -> 'texts' ELSE o.texts END AS texts,
                   CASE WHEN p.v ? 'link' THEN nullif(p.v -> 'link', 'null'::jsonb) ELSE o.link END AS link,
                   CASE WHEN p.v ? 'audience' THEN p.v -> 'audience' ELSE o.audience END AS audience,
                   CASE WHEN p.v ? 'startsAt' THEN (p.v ->> 'startsAt')::timestamptz ELSE o.starts_at END AS starts_at,
                   CASE WHEN p.v ? 'endsAt' THEN (p.v ->> 'endsAt')::timestamptz ELSE o.ends_at END AS ends_at,
                   CASE WHEN p.v ? 'dismissible' THEN (p.v ->> 'dismissible')::boolean ELSE o.dismissible END AS dismissible
              FROM o, p
             WHERE o.status IN (1, 2) AND o.rev = ${baseRev}::integer
          ), u AS (
            UPDATE announcements n
               SET name = m.name, kind = m.kind, store = m.store, texts = m.texts, link = m.link, audience = m.audience,
                   starts_at = m.starts_at, ends_at = m.ends_at, dismissible = m.dismissible,
                   rev = n.rev + 1, updated_at = now(), updated_by = ${adminId}::integer
              FROM m
             WHERE n.id = m.id AND n.status IN (1, 2) AND n.rev = ${baseRev}::integer
               AND (m.name, m.kind, m.store, m.texts, m.link, m.audience, m.starts_at, m.ends_at, m.dismissible)
                   IS DISTINCT FROM (n.name, n.kind, n.store, n.texts, n.link, n.audience, n.starts_at, n.ends_at, n.dismissible)
            RETURNING n.*
          )
          SELECT (SELECT ${announcementJson('o')} FROM o) AS before, (SELECT ${announcementJson('u')} FROM u) AS after`,
    );
    return changeOf(row);
  },
);

/** A draft at `baseRev` is published: a start already past becomes now (unless the end is past too, which the caller refuses). */
export const adminAnnouncementPublish = defineQuery(
  { name: 'announcements.publish', statements: 1 },
  async (tx, id: string, baseRev: number, adminId: number | null): Promise<AnnouncementChange> => {
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH o AS (
            SELECT n.* FROM announcements n WHERE n.id = ${id}::integer FOR UPDATE
          ), u AS (
            UPDATE announcements n
               SET status = 2,
                   starts_at = CASE WHEN n.starts_at < now() AND n.ends_at > now() THEN now() ELSE n.starts_at END,
                   published_at = now(), published_by = ${adminId}::integer,
                   rev = n.rev + 1, updated_at = now(), updated_by = ${adminId}::integer
              FROM o
             WHERE n.id = o.id AND n.status = 1 AND n.rev = ${baseRev}::integer
            RETURNING n.*
          )
          SELECT (SELECT ${announcementJson('o')} FROM o) AS before, (SELECT ${announcementJson('u')} FROM u) AS after`,
    );
    return changeOf(row);
  },
);

/** A published announcement at `baseRev` ends (final). */
export const adminAnnouncementEnd = defineQuery(
  { name: 'announcements.end', statements: 1 },
  async (tx, id: string, baseRev: number, adminId: number | null): Promise<AnnouncementChange> => {
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH o AS (
            SELECT n.* FROM announcements n WHERE n.id = ${id}::integer FOR UPDATE
          ), u AS (
            UPDATE announcements n
               SET status = 3, ended_at = now(), ended_by = ${adminId}::integer,
                   rev = n.rev + 1, updated_at = now(), updated_by = ${adminId}::integer
              FROM o
             WHERE n.id = o.id AND n.status = 2 AND n.rev = ${baseRev}::integer
            RETURNING n.*
          )
          SELECT (SELECT ${announcementJson('o')} FROM o) AS before, (SELECT ${announcementJson('u')} FROM u) AS after`,
    );
    return changeOf(row);
  },
);

/** Deletes a draft: `deleted` false when the row is missing or not a draft (`before` says which). */
export const adminAnnouncementDelete = defineQuery(
  { name: 'announcements.delete', statements: 1 },
  async (tx, id: string): Promise<{ before: AnnouncementRow | null; deleted: boolean }> => {
    const row = await one<{ before: unknown; deleted: boolean }>(
      tx,
      sql`WITH o AS (
            SELECT n.* FROM announcements n WHERE n.id = ${id}::integer FOR UPDATE
          ), d AS (
            DELETE FROM announcements n USING o WHERE n.id = o.id AND n.status = 1 RETURNING n.id
          )
          SELECT (SELECT ${announcementJson('o')} FROM o) AS before, EXISTS (SELECT 1 FROM d) AS deleted`,
    );
    return { before: row.before === null ? null : parseRow(row.before), deleted: row.deleted };
  },
);
