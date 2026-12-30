import { z } from 'zod';
import { many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The panel's pictures for the app (0100). `GET /v1/pictures/<hash>.webp`
 * reads one by its hash (one statement, when no process and no cache in
 * front holds it); the panel lists, adds, renames and deletes them. A
 * setting names a picture by its path: a save that names one takes its row
 * `FOR KEY SHARE` and a delete looks for the settings that do under the
 * row's lock, so no setting is left naming a picture that is gone.
 */

const pictureRow = z.object({
  id: z.string(),
  hash: z.string(),
  name: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  bytes: z.number().int(),
  blurhash: z.string(),
  createdAtMs: z.number().int(),
  createdBy: adminRefRow.nullable(),
  /** The settings (`app_config` keys) that name it, in order. */
  usedBy: z.array(z.string()),
});
export type AppPictureRow = z.infer<typeof pictureRow>;

/** The settings whose value names the picture of `hash` anywhere in it. */
const usedBySql = (hash: SqlFragment): SqlFragment =>
  sql`coalesce((SELECT jsonb_agg(c.key ORDER BY c.key) FROM app_config c WHERE position(${hash} IN c.value::text) > 0), '[]'::jsonb)`;

/** The row of alias `p`, without its bytes. */
const pictureJson = sql`jsonb_build_object(
    'id', p.id::text, 'hash', p.hash, 'name', p.name, 'width', p.width, 'height', p.height, 'bytes', p.bytes,
    'blurhash', p.blurhash, 'createdAtMs', ${msOf(sql`p.created_at`)}, 'createdBy', ${adminRefSql(sql`p.created_by`)},
    'usedBy', ${usedBySql(sql`p.hash`)})`;

/** The bytes of one picture; null: no such picture. */
export const pictureData = defineQuery({ name: 'pictures.data', statements: 1 }, async (db, hash: string): Promise<Buffer | null> => {
  const row = await maybeOne<{ data: Buffer }>(db, sql`SELECT p.data FROM app_pictures p WHERE p.hash = ${hash}::text`);
  return row?.data ?? null;
});

/** Every picture, the newest first. */
export const pictureList = defineQuery({ name: 'pictures.list', statements: 1 }, async (db, limit: number): Promise<AppPictureRow[]> => {
  const rows = await many<{ r: unknown }>(db, sql`SELECT ${pictureJson} AS r FROM app_pictures p ORDER BY p.id DESC LIMIT ${limit}`);
  return rows.map((row) => pictureRow.parse(row.r));
});

export interface AppPictureValues {
  hash: string;
  name: string;
  width: number;
  height: number;
  blurhash: string;
  data: Buffer;
}

/**
 * Adds a picture while fewer than `max` are kept. `outcome`: `added`; `known`
 * when the same picture is there already (its row, as it was); `full`.
 */
export const pictureInsert = defineQuery(
  { name: 'pictures.insert', statements: 2 },
  async (tx, v: AppPictureValues, adminId: number | null, max: number): Promise<{ outcome: 'added' | 'known' | 'full'; row: AppPictureRow | null }> => {
    const made = await one<{ added: boolean }>(
      tx,
      sql`WITH n AS (
            INSERT INTO app_pictures (hash, name, width, height, bytes, blurhash, data, created_by)
            SELECT ${v.hash}::text, ${v.name}::text, ${v.width}::integer, ${v.height}::integer, ${v.data.length}::integer,
                   ${v.blurhash}::text, ${v.data}::bytea, ${adminId}::integer
             WHERE (SELECT count(q.id) FROM (SELECT p.id FROM app_pictures p LIMIT ${max}::integer) q) < ${max}::integer
            ON CONFLICT (hash) DO NOTHING
            RETURNING id)
          SELECT EXISTS (SELECT 1 FROM n) AS added`,
    );
    const row = await maybeOne<{ r: unknown }>(tx, sql`SELECT ${pictureJson} AS r FROM app_pictures p WHERE p.hash = ${v.hash}::text`);
    return { outcome: made.added ? 'added' : row ? 'known' : 'full', row: row ? pictureRow.parse(row.r) : null };
  },
);

/** One picture locked for a change; null: no such picture. */
export const pictureForUpdate = defineQuery({ name: 'pictures.forUpdate', statements: 1 }, async (tx, id: string): Promise<AppPictureRow | null> => {
  const row = await maybeOne<{ r: unknown }>(tx, sql`SELECT ${pictureJson} AS r FROM app_pictures p WHERE p.id = ${id}::integer FOR UPDATE OF p`);
  return row ? pictureRow.parse(row.r) : null;
});

export const pictureRename = defineQuery({ name: 'pictures.rename', statements: 1 }, async (tx, id: string, name: string): Promise<void> => {
  await one<{ id: number }>(tx, sql`UPDATE app_pictures SET name = ${name}::text WHERE id = ${id}::integer RETURNING id`);
});

/** Deletes the picture while no setting names it; the settings that do otherwise (empty: it went). */
export const pictureDelete = defineQuery({ name: 'pictures.delete', statements: 1 }, async (tx, id: string): Promise<string[]> => {
  const row = await one<{ used: unknown }>(
    tx,
    sql`WITH p AS (SELECT a.id, ${usedBySql(sql`a.hash`)} AS used FROM app_pictures a WHERE a.id = ${id}::integer),
             d AS (DELETE FROM app_pictures x USING p WHERE x.id = p.id AND p.used = '[]'::jsonb)
        SELECT p.used FROM p`,
  );
  return z.array(z.string()).parse(row.used);
});

/** Those of `hashes` the library has, kept from being deleted until the caller's transaction ends. */
export const picturesForSetting = defineQuery({ name: 'pictures.forSetting', statements: 1 }, async (tx, hashes: readonly string[]): Promise<string[]> => {
  const rows = await many<{ hash: string }>(tx, sql`SELECT p.hash FROM app_pictures p WHERE p.hash = ANY(${[...hashes]}::text[]) ORDER BY p.id FOR KEY SHARE`);
  return rows.map((row) => row.hash);
});
