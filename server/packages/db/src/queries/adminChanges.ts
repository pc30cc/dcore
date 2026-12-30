import { z } from 'zod';
import { execute, many, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The control centre's rows with who closed what, and its history. The
 * history is the audit log's rows of what was published (each action read
 * from audit_log_action_idx, newest first) with the control rows as they are
 * stored at that moment, so that what can be taken back is judged by the
 * same statement that lists it. Values are read only of the controls' own
 * rows: what another setting held is never handed out here.
 */

// ─── The rows of the controls ─────────────────────────────────────────────

const controlRow = z.object({
  key: z.string(),
  value: z.unknown(),
  updatedAtMs: z.number().int().nullable(),
  updatedBy: adminRefRow.nullable(),
  /** The admin a brake's end names as the one who closed it. */
  endBy: adminRefRow.nullable(),
});
export type ControlRow = z.infer<typeof controlRow>;

/** The rows of `keys` (a key without a row is absent), with who saved each last and whom an end names. */
export const controlRows = defineQuery({ name: 'adminChanges.controlRows', statements: 1 }, async (db, keys: readonly string[]): Promise<ControlRow[]> => {
  const rows = await many<{ r: unknown }>(
    db,
    sql`SELECT jsonb_build_object('key', c.key, 'value', c.value, 'updatedAtMs', ${msOf(sql`c.updated_at`)},
                                  'updatedBy', ${adminRefSql(sql`c.updated_by`)},
                                  'endBy', CASE WHEN c.key LIKE 'until.%' AND jsonb_typeof(c.value) = 'object' AND c.value ->> 'by' ~ '^[1-9][0-9]{0,8}$'
                                                THEN ${adminRefSql(sql`(c.value ->> 'by')::integer`)} END) AS r
          FROM app_config c
         WHERE c.key = ANY(${[...keys]}::text[])`,
  );
  return rows.map((row) => controlRow.parse(row.r));
});

/** One publish of controls at a time (until the transaction ends), so that two people closing or taking back at once each find what the other left. */
export const controlsLock = defineQuery({ name: 'adminChanges.lock', statements: 1 }, async (tx): Promise<void> => {
  await execute(tx, sql`SELECT pg_advisory_xact_lock(hashtextextended('app_config:controls', 0))`);
});

/** Writes several values over whatever is there; for writes under {@link controlsLock}, whose last word counts. */
export const controlRowsPut = defineQuery(
  { name: 'adminChanges.rowsPut', statements: 1 },
  async (tx, values: readonly { key: string; value: unknown }[], adminId: number | null): Promise<void> => {
    await execute(
      tx,
      sql`INSERT INTO app_config AS c (key, value, updated_at, updated_by)
          SELECT x.key, x.value, now(), ${adminId}::integer FROM jsonb_to_recordset(${JSON.stringify(values)}::jsonb) AS x(key text, value jsonb)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    );
  },
);

// ─── The history ──────────────────────────────────────────────────────────

const endMoves = z.record(z.string(), z.object({ before: z.string().nullable().optional(), after: z.string().nullable().optional() }));

const changeRow = z.object({
  id: adminIdText,
  atMs: adminEpochMs,
  admin: adminRefRow.nullable(),
  action: z.string(),
  /** The `app_config` key (null: the row is about something else). */
  key: z.string().nullable(),
  /** The id all rows of one publish share (null: a row by itself). */
  batch: adminIdText.nullable().catch(null),
  note: z.string().nullable().catch(null),
  undoes: adminIdText.nullable().catch(null),
  mended: z.boolean().catch(false),
  /** Of a control's row only. */
  before: z.unknown(),
  after: z.unknown(),
  /** The ends the publish named, by control. */
  ends: endMoves.nullable().catch(null),
});
export type ChangeRow = z.infer<typeof changeRow>;

/** Whether a row (alias `x`) is about one of `keys`: a text or a plan may well be called what a setting is. */
const about = (keys: readonly string[]): SqlFragment => sql`x.action = 'config.update' AND x.detail ->> 'key' = ANY(${[...keys]}::text[])`;

/** One row (alias `x`: id, admin_id, action, detail); values only where it is about `keys`. */
const changeRowSql = (keys: readonly string[]): SqlFragment => sql`jsonb_build_object(
  'id', x.id::text, 'atMs', ${msOf(sql`id_time(x.id)`)}, 'admin', ${adminRefSql(sql`x.admin_id`)}, 'action', x.action,
  'key', x.detail ->> 'key', 'batch', x.detail ->> 'batch', 'note', x.detail ->> 'note', 'undoes', x.detail ->> 'undoes',
  'mended', coalesce(x.detail -> 'mended', 'false'::jsonb), 'ends', x.detail -> 'ends',
  'before', CASE WHEN ${about(keys)} THEN x.detail -> 'before' END,
  'after', CASE WHEN ${about(keys)} THEN x.detail -> 'after' END)`;

/** The rows of `keys` as they are stored, as one object. */
const storedSql = (keys: readonly string[]): SqlFragment =>
  sql`coalesce((SELECT jsonb_object_agg(c.key, c.value) FROM app_config c WHERE c.key = ANY(${[...keys]}::text[])), '{}'::jsonb)`;

export interface ChangesRead {
  rows: ChangeRow[];
  /** The control rows and their ends' as they are stored. */
  stored: Record<string, unknown>;
}

const changesRead = z.object({ rows: z.array(changeRow), stored: z.record(z.string(), z.unknown()) });

export interface ChangesSearch {
  /** The audit actions that are publishes. */
  actions: readonly string[];
  /** The keys whose values are read (the controls' and their ends'). */
  keys: readonly string[];
  beforeId: string | null;
  limit: number;
}

/** The statement of {@link adminChanges}, for the plan checks. */
export function adminChangesStatement({ actions, keys, beforeId, limit }: ChangesSearch): SqlFragment {
  const before = beforeId === null ? sql`` : sql` AND l.id < ${beforeId}::bigint`;
  return sql`SELECT jsonb_build_object(
      'stored', ${storedSql(keys)},
      'rows', coalesce((SELECT jsonb_agg(${changeRowSql(keys)} ORDER BY x.id DESC)
                          FROM (SELECT l.id, l.admin_id, l.action, l.detail
                                  FROM unnest(${[...actions]}::text[]) AS a(action)
                                 CROSS JOIN LATERAL (SELECT l.id, l.admin_id, l.action, l.detail
                                                       FROM audit_log l
                                                      WHERE l.action = a.action${before}
                                                      ORDER BY l.id DESC
                                                      LIMIT ${limit}) l
                                 ORDER BY l.id DESC
                                 LIMIT ${limit}) x), '[]'::jsonb)) AS r`;
}

/** The newest rows of the history before `beforeId`, and what is stored now. */
export const adminChanges = defineQuery({ name: 'adminChanges.list', statements: 1 }, async (db, search: ChangesSearch): Promise<ChangesRead> => {
  const row = await one<{ r: unknown }>(db, adminChangesStatement(search));
  return changesRead.parse(row.r);
});

/** The rows of one publish (its batch, or the one row with that id), and what is stored now; no rows: there is no such publish of settings. */
export const adminChange = defineQuery({ name: 'adminChanges.one', statements: 1 }, async (db, id: string, keys: readonly string[]): Promise<ChangesRead> => {
  // All rows of a publish are made in one transaction, after its id.
  const row = await one<{ r: unknown }>(
    db,
    sql`SELECT jsonb_build_object(
          'stored', ${storedSql(keys)},
          'rows', coalesce((SELECT jsonb_agg(${changeRowSql(keys)} ORDER BY x.id DESC)
                              FROM audit_log x
                             WHERE x.action = 'config.update'
                               AND x.id >= ${id}::bigint AND x.id < id_floor(id_time(${id}::bigint) + interval '10 minutes')
                               AND coalesce(x.detail ->> 'batch', x.id::text) = ${id}::text), '[]'::jsonb)) AS r`,
  );
  return changesRead.parse(row.r);
});

/** The newest rows about `keys` after `afterId`: who changed a part since. */
export const adminChangesSince = defineQuery(
  { name: 'adminChanges.since', statements: 1 },
  async (db, keys: readonly string[], afterId: string, limit: number): Promise<ChangeRow[]> => {
    const rows = await many<{ item: unknown }>(
      db,
      sql`SELECT ${changeRowSql(keys)} AS item
            FROM audit_log x
           WHERE ${about(keys)} AND x.id > ${afterId}::bigint
           ORDER BY x.id DESC
           LIMIT ${limit}`,
    );
    return rows.map((row) => changeRow.parse(row.item));
  },
);
