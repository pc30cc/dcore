import { z } from 'zod';
import { maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The app's crash reports, kept by fault (0086). A report is one statement
 * (`app_crash_note()`); the panel's list is a keyset page of one index, a
 * fault's page one statement, and marking one solved a locked write that
 * returns it before and after.
 */

// ─── A report ─────────────────────────────────────────────────────────────

export interface CrashNoteInput {
  /** 16 bytes (`crashFingerprint`). */
  fingerprint: Buffer;
  /** app_faults.kind (codes: crashKind). */
  kind: number;
  error: string | null;
  place: string | null;
  build: number;
  buildName: string;
  store: number;
  atMs: number;
  phone: string | null;
  android: string | null;
  screen: string | null;
  freeMb: number | null;
  lowMemory: boolean;
  openSeconds: number | null;
  stack: string;
}

/**
 * Counts one report: its fault, whether that is new (or back) within the week, and whether this report added it. Null:
 * the fault is not known, and the hour's new ones are used up or `mayAdd` is false (its sender added enough of them).
 */
export const crashNote = defineQuery({ name: 'crash.note', statements: 1 }, async (db, input: CrashNoteInput, mayAdd = true): Promise<{ faultId: string; isNew: boolean; isAdded: boolean } | null> => {
  const row = await maybeOne<{ id: string; is_new: boolean; is_added: boolean }>(
    db,
    sql`SELECT n.noted_id::text AS id, n.noted_new AS is_new, n.noted_added AS is_added
          FROM app_crash_note(
            ${input.fingerprint}::bytea, ${input.kind}::smallint, ${input.error}::text, ${input.place}::text,
            ${input.build}::integer, ${input.buildName}::text, ${input.store}::smallint, to_timestamp(${input.atMs}::float8 / 1000),
            ${input.phone}::text, ${input.android}::text, ${input.screen}::text,
            ${input.freeMb}::integer, ${input.lowMemory}::boolean, ${input.openSeconds}::integer, ${input.stack}::text, ${mayAdd}::boolean) n`,
  );
  return row === null ? null : { faultId: row.id, isNew: row.is_new, isAdded: row.is_added };
});

// ─── The panel's list ─────────────────────────────────────────────────────

const faultRow = z.object({
  id: adminIdText,
  kind: z.number().int(),
  error: z.string().nullable(),
  place: z.string().nullable(),
  reports: z.number().int(),
  days: z.number().int(),
  phones: z.number().int(),
  firstSeenAtMs: adminEpochMs,
  lastSeenAtMs: adminEpochMs,
  firstBuild: z.number().int(),
  lastBuild: z.number().int(),
  lastBuildReports: z.number().int(),
  solvedBuild: z.number().int().nullable(),
  returned: z.boolean(),
});
export type CrashFaultRow = z.infer<typeof faultRow>;

/** A fault as the list shows it (`f`: its app_faults row; `reports`: which count it carries). */
const faultJson = (f: SqlFragment, reports: SqlFragment = sql`${f}.reports`) => sql`jsonb_build_object(
  'id', ${f}.id::text, 'kind', ${f}.kind, 'error', ${f}.error, 'place', ${f}.place, 'reports', ${reports},
  'days', (SELECT count(d.day) FROM app_fault_days d WHERE d.fault_id = ${f}.id),
  'phones', (SELECT count(x.value) FROM app_fault_facets x WHERE x.fault_id = ${f}.id AND x.facet = 1),
  'firstSeenAtMs', ${msOf(sql`${f}.first_seen_at`)}, 'lastSeenAtMs', ${msOf(sql`${f}.last_seen_at`)},
  'firstBuild', ${f}.first_build, 'lastBuild', ${f}.last_build, 'lastBuildReports', ${f}.last_build_reports,
  'solvedBuild', ${f}.solved_build, 'returned', ${f}.returned_at IS NOT NULL)`;

const overviewRow = z.object({
  builds: z.array(z.object({ build: z.number().int(), name: z.string(), faults: z.number().int(), reports: z.number().int() })),
  days: z.array(z.object({ day: z.string(), reports: z.number().int() })),
});
/** The newest builds that reported anything, and the days that have reports (the others are missing). */
export type CrashOverviewRow = z.infer<typeof overviewRow>;

export interface CrashListOptions {
  /** `open` holds the returned ones too. */
  state: 'open' | 'solved' | 'all';
  kind: number | null;
  /** The faults this build reported, by its own reports; null: every fault, the newest build's first. */
  build: number | null;
  /** The last row's build (null with `build`), reports and id. */
  cursor: { build: number; reports: number; id: string } | null;
  limit: number;
  /** The figures beside the first page: builds and days at most; null leaves them out. */
  overview: { builds: number; days: number } | null;
}

/** The list's statement (exported for the plan checks of the tests). */
export function crashListStatement(options: CrashListOptions): SqlFragment {
  const { cursor, build } = options;
  const kept = sql`${options.state === 'open' ? sql`(f.solved_build IS NULL OR f.returned_at IS NOT NULL)` : options.state === 'solved' ? sql`f.solved_build IS NOT NULL AND f.returned_at IS NULL` : sql`true`}${
    options.kind === null ? sql`` : sql` AND f.kind = ${options.kind}::smallint`
  }`;
  const rows =
    build === null
      ? sql`SELECT ${faultJson(sql`f`)} AS fault, row_number() OVER (ORDER BY f.last_build DESC, f.last_build_reports DESC, f.id DESC) AS place
              FROM (SELECT f.* FROM app_faults f
                     WHERE ${kept}${cursor === null ? sql`` : sql` AND (f.last_build, f.last_build_reports, f.id) < (${cursor.build}::integer, ${cursor.reports}::bigint, ${cursor.id}::bigint)`}
                     ORDER BY f.last_build DESC, f.last_build_reports DESC, f.id DESC
                     LIMIT ${options.limit}::integer) f`
      : sql`SELECT ${faultJson(sql`f`, sql`b.reports`)} AS fault, row_number() OVER (ORDER BY b.reports DESC, b.fault_id DESC) AS place
              FROM (SELECT b.fault_id, b.reports
                      FROM app_fault_builds b JOIN app_faults f ON f.id = b.fault_id
                     WHERE b.build = ${build}::integer AND ${kept}${cursor === null ? sql`` : sql` AND (b.reports, b.fault_id) < (${cursor.reports}::bigint, ${cursor.id}::bigint)`}
                     ORDER BY b.reports DESC, b.fault_id DESC
                     LIMIT ${options.limit}::integer) b
              JOIN app_faults f ON f.id = b.fault_id`;
  const overview =
    options.overview === null
      ? sql`NULL::jsonb`
      : sql`jsonb_build_object(
          'builds', coalesce((SELECT jsonb_agg(jsonb_build_object('build', g.build, 'name', g.name, 'faults', g.faults, 'reports', g.reports) ORDER BY g.build DESC)
                                FROM (SELECT b.build, max(b.name) AS name, count(b.fault_id) AS faults, sum(b.reports)::bigint AS reports
                                        FROM app_fault_builds b GROUP BY b.build ORDER BY b.build DESC LIMIT ${options.overview.builds}::integer) g), '[]'),
          'days', coalesce((SELECT jsonb_agg(jsonb_build_object('day', g.day::text, 'reports', g.reports) ORDER BY g.day)
                              FROM (SELECT d.day, sum(d.reports)::bigint AS reports
                                      FROM app_fault_days d
                                     WHERE d.day > (now() AT TIME ZONE 'UTC')::date - ${options.overview.days}::integer GROUP BY d.day) g), '[]'))`;
  return sql`SELECT coalesce((SELECT jsonb_agg(r.fault ORDER BY r.place) FROM (${rows}) r), '[]') AS faults, ${overview} AS overview`;
}

export const crashList = defineQuery({ name: 'crash.list', statements: 1 }, async (db, options: CrashListOptions): Promise<{ faults: CrashFaultRow[]; overview: CrashOverviewRow | null }> => {
  const row = await one<{ faults: unknown; overview: unknown }>(db, crashListStatement(options));
  return { faults: z.array(faultRow).parse(row.faults), overview: row.overview === null ? null : overviewRow.parse(row.overview) };
});

// ─── A fault's page ───────────────────────────────────────────────────────

const counted = z.array(z.object({ value: z.string(), reports: z.number().int() }));
const detailRow = faultRow.extend({
  lowMemory: z.number().int(),
  solvedAtMs: adminEpochMs.nullable(),
  solvedBy: adminRefRow.nullable(),
  returnedAtMs: adminEpochMs.nullable(),
  builds: z.array(z.object({ build: z.number().int(), name: z.string(), reports: z.number().int(), lastSeenAtMs: adminEpochMs })),
  dayReports: z.array(z.object({ day: z.string(), reports: z.number().int() })),
  byPhone: counted,
  byAndroid: counted,
  byScreen: counted,
  byStore: counted,
  samples: z.array(
    z.object({
      id: adminIdText,
      happenedAtMs: adminEpochMs,
      build: z.number().int(),
      buildName: z.string(),
      store: z.number().int(),
      phone: z.string().nullable(),
      android: z.string().nullable(),
      screen: z.string().nullable(),
      freeMb: z.number().int().nullable(),
      lowMemory: z.boolean(),
      openSeconds: z.number().int().nullable(),
      stack: z.string(),
    }),
  ),
});
export type CrashDetailRow = z.infer<typeof detailRow>;

/** The values of one facet (codes: crashFacet), the most reported first; the empty one (past the 100 kept) last. */
const facetJson = (facet: number, limit: number) => sql`coalesce((
  SELECT jsonb_agg(jsonb_build_object('value', x.value, 'reports', x.reports) ORDER BY x.value = '', x.reports DESC, x.value)
    FROM (SELECT v.value, v.reports FROM app_fault_facets v WHERE v.fault_id = f.id AND v.facet = ${facet}::smallint
           ORDER BY v.value = '', v.reports DESC, v.value LIMIT ${limit}::integer) x), '[]')`;

export const crashGet = defineQuery(
  { name: 'crash.get', statements: 1 },
  async (db, id: string, limits: { builds: number; days: number; values: number }): Promise<CrashDetailRow | null> => {
    const row = await maybeOne<{ fault: unknown }>(
      db,
      sql`SELECT ${faultJson(sql`f`)} || jsonb_build_object(
            'lowMemory', f.low_memory, 'solvedAtMs', ${msOf(sql`f.solved_at`)}, 'solvedBy', ${adminRefSql(sql`f.solved_by`)}, 'returnedAtMs', ${msOf(sql`f.returned_at`)},
            'builds', coalesce((SELECT jsonb_agg(jsonb_build_object('build', b.build, 'name', b.name, 'reports', b.reports, 'lastSeenAtMs', ${msOf(sql`b.last_seen_at`)}) ORDER BY b.build DESC)
                                  FROM (SELECT v.* FROM app_fault_builds v WHERE v.fault_id = f.id ORDER BY v.build DESC LIMIT ${limits.builds}::integer) b), '[]'),
            'dayReports', coalesce((SELECT jsonb_agg(jsonb_build_object('day', d.day::text, 'reports', d.reports) ORDER BY d.day)
                                      FROM app_fault_days d
                                     WHERE d.fault_id = f.id AND d.day > (now() AT TIME ZONE 'UTC')::date - ${limits.days}::integer), '[]'),
            'byPhone', ${facetJson(1, limits.values)}, 'byAndroid', ${facetJson(2, limits.values)}, 'byScreen', ${facetJson(3, limits.values)}, 'byStore', ${facetJson(4, limits.values)},
            'samples', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', s.id::text, 'happenedAtMs', ${msOf(sql`s.happened_at`)}, 'build', s.build, 'buildName', s.build_name, 'store', s.store,
                'phone', s.phone, 'android', s.android, 'screen', s.screen, 'freeMb', s.free_mb, 'lowMemory', s.low_memory,
                'openSeconds', s.open_seconds, 'stack', s.stack) ORDER BY s.id DESC)
              FROM app_fault_samples s WHERE s.fault_id = f.id), '[]')) AS fault
            FROM app_faults f WHERE f.id = ${id}::bigint`,
    );
    return row === null ? null : detailRow.parse(row.fault);
  },
);

/**
 * Says a fault is solved in `build`, or open again (null). `after` is null
 * when nothing was written: no such fault (`before` null too), nothing to
 * change, or a build that is not newer than the last one that reported it.
 */
export const crashSolve = defineQuery(
  { name: 'crash.solve', statements: 1 },
  async (tx, id: string, build: number | null, adminId: number | null): Promise<{ before: CrashFaultRow | null; after: CrashFaultRow | null }> => {
    const row = await one<{ before: unknown; after: unknown }>(
      tx,
      sql`WITH o AS (
            SELECT f.* FROM app_faults f WHERE f.id = ${id}::bigint FOR UPDATE
          ), u AS (
            UPDATE app_faults f
               SET solved_build = ${build}::integer,
                   solved_at = CASE WHEN ${build}::integer IS NULL THEN NULL ELSE now() END,
                   solved_by = CASE WHEN ${build}::integer IS NULL THEN NULL ELSE ${adminId}::integer END,
                   returned_at = NULL
              FROM o
             WHERE f.id = o.id
               AND (${build}::integer IS NULL OR ${build}::integer > o.last_build)
               AND (o.solved_build IS DISTINCT FROM ${build}::integer OR o.returned_at IS NOT NULL)
            RETURNING f.*
          )
          SELECT (SELECT ${faultJson(sql`o`)} FROM o) AS before, (SELECT ${faultJson(sql`u`)} FROM u) AS after`,
    );
    return { before: row.before === null ? null : faultRow.parse(row.before), after: row.after === null ? null : faultRow.parse(row.after) };
  },
);

// ─── The daily sweep ──────────────────────────────────────────────────────

export interface CrashPruned {
  /** Faults nothing reported since the cutoff (their other rows go with them). */
  faults: number;
  days: number;
  stacks: number;
}

/** Deletes the faults last seen before the cutoff, and of the others the days, builds, values and stacks older than it. */
export const crashPrune = defineQuery({ name: 'crash.prune', statements: 1 }, async (db, beforeMs: number): Promise<CrashPruned> => {
  const row = await one<{ faults: number; days: number; stacks: number }>(
    db,
    sql`WITH cutoff AS (SELECT to_timestamp(${beforeMs}::float8 / 1000) AS at),
         f AS (DELETE FROM app_faults f USING cutoff c WHERE f.last_seen_at < c.at RETURNING f.id),
         d AS (DELETE FROM app_fault_days d USING cutoff c WHERE d.day < (c.at AT TIME ZONE 'UTC')::date AND NOT EXISTS (SELECT 1 FROM f WHERE f.id = d.fault_id) RETURNING d.day),
         b AS (DELETE FROM app_fault_builds b USING cutoff c WHERE b.last_seen_at < c.at AND NOT EXISTS (SELECT 1 FROM f WHERE f.id = b.fault_id)),
         x AS (DELETE FROM app_fault_facets x USING cutoff c WHERE x.last_seen_at < c.at AND NOT EXISTS (SELECT 1 FROM f WHERE f.id = x.fault_id)),
         s AS (DELETE FROM app_fault_samples s USING cutoff c WHERE s.happened_at < c.at AND NOT EXISTS (SELECT 1 FROM f WHERE f.id = s.fault_id) RETURNING s.id)
        SELECT (SELECT count(f.id) FROM f)::integer AS faults, (SELECT count(d.day) FROM d)::integer AS days, (SELECT count(s.id) FROM s)::integer AS stacks`,
  );
  return row;
});
