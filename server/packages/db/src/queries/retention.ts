import { z } from 'zod';
import { execute, many, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';

/**
 * Retention past the partition drop, and the daily sweeps of timers that
 * were never queued (the worker's queue `maint`). Each query is one
 * autocommit statement read through an index.
 *
 * A match is held for its media exactly while `partition_drop_expired()`
 * keeps its rows: an active legal hold names it and its messages were not
 * copied into the evidence yet. Calls, the unmatch purge and the files of a
 * purged conversation are held by any active hold on the match or on either
 * of its members ({@link conversationHeld}).
 */

/**
 * The media rule of a hold (`h`: legal_holds), the same as
 * `partition_drop_expired()`'s for the rows. A hold stops keeping the files
 * once `evidence_copied_at` is set, so whatever comes to set it (a copy of a
 * held conversation into the evidence) must copy the conversation's files
 * too (`m/<matchId>/<mediaId>`, as the report evidence copies its voice and
 * photo messages), or they go with the month.
 */
const mediaHoldActive = sql`h.released_at IS NULL AND h.evidence_copied_at IS NULL`;

function heldMatch(matchId: SqlFragment) {
  return sql`EXISTS (SELECT 1 FROM legal_holds h WHERE h.match_id = ${matchId} AND ${mediaHoldActive})`;
}

/**
 * The hold rule of a conversation's rows outside the partition drop (the
 * unmatch purge, its sweep, the calls past the retention, the files of a
 * purged conversation): an active legal hold names the match or either of
 * its members (legal_holds_match_idx, legal_holds_user_idx).
 */
export function conversationHeld(matchId: SqlFragment, userLo: SqlFragment, userHi: SqlFragment): SqlFragment {
  return sql`EXISTS (SELECT 1 FROM legal_holds h
                      WHERE h.released_at IS NULL
                        AND (h.match_id = ${matchId} OR h.user_id = ${userLo} OR h.user_id = ${userHi}))`;
}

/**
 * Report `r` is one whose chat evidence the evidence job and the daily
 * sweep complete: open (status 1 or 2) with a reporter. A closed report, or
 * one whose reporter is gone, is never completed by them.
 */
export const reportCollectsEvidence = sql`(r.status IN (1, 2) AND r.reporter_id IS NOT NULL)`;

/**
 * Report `r` still waits for its chat evidence: {@link reportCollectsEvidence}
 * and `evidence_at` NULL (the predicate of reports_evidence_wait_idx, 0072).
 * The unmatch purge waits only for these.
 */
export const reportAwaitsEvidence = sql`(${reportCollectsEvidence} AND r.evidence_at IS NULL)`;

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);
/** A bigint as text (the rows' own values, whatever they are: one odd value must not stop a walk). */
const BIGINT = z.string().regex(/^-?[0-9]{1,20}$/);
const objectsSchema = z.array(z.tuple([BIGINT, BIGINT]));
const idsSchema = z.array(BIGINT);

/** One partition of a parent, by its id bounds (`lo` inclusive, `hi` exclusive). */
export interface PartitionBounds {
  name: string;
  lo: string;
  hi: string;
}

/**
 * The partitions of `parent` that `partition_drop_expired()` may drop
 * within `leadMs` from now (the same cut: every id below the upper bound
 * older than the registered retention), oldest first. Empty for a parent
 * without retention.
 */
export const expiringPartitions = defineQuery(
  { name: 'retention.expiringPartitions', statements: 1 },
  async (db, parent: string, leadMs: number): Promise<PartitionBounds[]> => {
    const rows = await many<{ name: string; lo: string; hi: string }>(
      db,
      sql`
SELECT p.name, p.lo::text AS lo, p.hi::text AS hi
  FROM (SELECT c.relname AS name, t.retention,
               (regexp_match(pg_get_expr(c.relpartbound, c.oid), 'FROM \\(''?(-?[0-9]+)''?\\)'))[1]::bigint AS lo,
               (regexp_match(pg_get_expr(c.relpartbound, c.oid), 'TO \\(''?(-?[0-9]+)''?\\)'))[1]::bigint AS hi
          FROM partitioned_tables t
          JOIN pg_inherits i ON i.inhparent = format('public.%I', t.parent)::regclass
          JOIN pg_class c ON c.oid = i.inhrelid
         WHERE t.parent = ${parent}::text AND t.retention IS NOT NULL) p
 WHERE p.hi <= id_floor(now() + ${leadMs}::bigint * interval '1 millisecond' - p.retention)
 ORDER BY p.lo`,
    );
    return rows.map((r) => ({ name: r.name, lo: r.lo, hi: r.hi }));
  },
);

/** Which of these partition names still exist (schema `part`; the catalog, which every role reads). */
export const existingPartitions = defineQuery(
  { name: 'retention.existingPartitions', statements: 1 },
  async (db, names: readonly string[]): Promise<string[]> => {
    const rows = await many<{ name: string }>(
      db,
      sql`
SELECT c.relname AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'part' AND c.relname = ANY (${names}::text[])`,
    );
    return rows.map((r) => r.name);
  },
);

/**
 * The partitions of `parent` that hold these times, one per period (the
 * newest `maxPeriods` periods among them), each made when missing and within
 * range (`partition_ensure_for()`, 0072: `ensure`, `ensure_deferred` or
 * `outside`). One statement; EXECUTE for `app_maint` only.
 */
export const ensurePartitionsFor = defineQuery(
  { name: 'retention.ensurePartitionsFor', statements: 1 },
  async (db, parent: string, times: readonly string[], maxPeriods: number): Promise<{ action: string; partition: string }[]> => {
    const rows = await many<{ action: string; partition_name: string }>(
      db,
      sql`
SELECT f.action, f.partition_name
  FROM (SELECT DISTINCT ON (s.start) s.ts, s.start
          FROM (SELECT u.ts, partition_period_start(t.period, u.ts) AS start
                  FROM partitioned_tables t
                 CROSS JOIN unnest(${times}::timestamptz[]) AS u(ts)
                 WHERE t.parent = ${parent}::text) s
         ORDER BY s.start DESC, s.ts
         LIMIT ${maxPeriods}::integer) d
 CROSS JOIN LATERAL partition_ensure_for(${parent}::text, d.ts) f`,
    );
    return rows.map((r) => ({ action: r.action, partition: r.partition_name }));
  },
);

/**
 * For each of these times, in their order, whether no partition of `parent`
 * will ever hold it (`partition_outside()`, the rule `partition_ensure_for()`
 * goes by: older than the retention, or past the periods made ahead). A read
 * only (nothing is made); false for a parent that is not registered.
 */
export const partitionsOutside = defineQuery(
  { name: 'retention.partitionsOutside', statements: 1 },
  async (db, parent: string, times: readonly string[]): Promise<boolean[]> => {
    const rows = await many<{ outside: boolean }>(
      db,
      sql`
SELECT coalesce(partition_outside(${parent}::text, u.ts), false) AS outside
  FROM unnest(${times}::timestamptz[]) WITH ORDINALITY AS u(ts, n)
 ORDER BY u.n`,
    );
    return rows.map((r) => r.outside);
  },
);

export interface MediaChunk {
  /** The last message id read (the next chunk starts after it); null: nothing left. */
  last: string | null;
  /** Rows read (the chunk was full when this is the limit). */
  rows: number;
  /** `[matchId, mediaId]` of every row whose match is not held. */
  objects: [string, string][];
  /** The held matches among the rows (their files are kept). */
  held: string[];
  /** `[matchId, mediaId]` of the held matches' rows (kept now; deleted once the month is dropped). */
  heldObjects: [string, string][];
}

/**
 * The next `limit` image and voice messages (kinds 2 and 3) of one id range
 * (a partition's bounds) after `after`, in id order (messages_media_id_idx,
 * an index-only scan), with the media ids of the ones whose match is not
 * held, the held matches and their media ids.
 */
export const expiredMediaChunk = defineQuery(
  { name: 'retention.expiredMediaChunk', statements: 1 },
  async (db, input: { lo: string; hi: string; after: string | null; limit: number }): Promise<MediaChunk> => {
    const row = await one<{ last: string | null; rows: number; objects: unknown; held: unknown; held_objects: unknown }>(
      db,
      sql`
WITH chunk AS (
  SELECT x.id, x.match_id, x.ref_id
    FROM messages x
   WHERE x.kind IN (2, 3) AND x.id >= ${input.lo}::bigint AND x.id < ${input.hi}::bigint
     AND x.id > coalesce(${input.after}::bigint, ${input.lo}::bigint - 1)
   ORDER BY x.id
   LIMIT ${input.limit}::integer
), held AS (
  SELECT DISTINCT c.match_id FROM chunk c WHERE ${heldMatch(sql`c.match_id`)}
)
SELECT (SELECT max(c.id) FROM chunk c)::text AS last,
       (SELECT count(c.id) FROM chunk c)::integer AS rows,
       coalesce((SELECT json_agg(json_build_array(c.match_id::text, c.ref_id::text) ORDER BY c.id)
                   FROM chunk c
                  WHERE c.ref_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM held WHERE held.match_id = c.match_id)), '[]'::json) AS objects,
       coalesce((SELECT json_agg(held.match_id::text ORDER BY held.match_id) FROM held), '[]'::json) AS held,
       coalesce((SELECT json_agg(json_build_array(c.match_id::text, c.ref_id::text) ORDER BY c.id)
                   FROM chunk c
                  WHERE c.ref_id IS NOT NULL AND EXISTS (SELECT 1 FROM held WHERE held.match_id = c.match_id)), '[]'::json) AS held_objects`,
    );
    return {
      last: row.last,
      rows: row.rows,
      objects: objectsSchema.parse(row.objects),
      held: idsSchema.parse(row.held),
      heldObjects: objectsSchema.parse(row.held_objects),
    };
  },
);

/** Which of these matches are still held for their media (an active hold, its messages not copied into the evidence). */
export const heldForMedia = defineQuery({ name: 'retention.heldForMedia', statements: 1 }, async (db, matchIds: readonly string[]): Promise<string[]> => {
  const row = await one<{ held: string[] | null }>(
    db,
    sql`
SELECT array_agg(m.id::text ORDER BY m.id) AS held
  FROM unnest(${matchIds}::bigint[]) AS m(id)
 WHERE ${heldMatch(sql`m.id`)}`,
  );
  return row.held ?? [];
});

/**
 * The next `limit` image and voice messages of one match inside one id
 * range after `after` (the primary key), with their media ids: a match whose
 * hold was released after its month was walked.
 */
export const matchMediaChunk = defineQuery(
  { name: 'retention.matchMediaChunk', statements: 1 },
  async (db, input: { matchId: string; lo: string; hi: string; after: string | null; limit: number }): Promise<{ last: string | null; rows: number; media: string[] }> => {
    const row = await one<{ last: string | null; rows: number; media: string[] | null }>(
      db,
      sql`
WITH chunk AS (
  SELECT x.id, x.ref_id
    FROM messages x
   WHERE x.match_id = ${input.matchId}::bigint AND x.kind IN (2, 3)
     AND x.id >= ${input.lo}::bigint AND x.id < ${input.hi}::bigint
     AND x.id > coalesce(${input.after}::bigint, ${input.lo}::bigint - 1)
   ORDER BY x.id
   LIMIT ${input.limit}::integer
)
SELECT (SELECT max(c.id) FROM chunk c)::text AS last,
       (SELECT count(c.id) FROM chunk c)::integer AS rows,
       (SELECT array_agg(c.ref_id::text ORDER BY c.id) FROM chunk c WHERE c.ref_id IS NOT NULL) AS media`,
    );
    return { last: row.last, rows: row.rows, media: row.media ?? [] };
  },
);

/**
 * The matches with image and voice messages (kinds 2 and 3) in one id range
 * (a partition's bounds) that a hold keeps for their media now (the rule of
 * `partition_drop_expired()`), each with the number of distinct media ids
 * among those rows. From the active holds (few), each match's rows by the
 * primary key.
 */
export const heldMediaCounts = defineQuery(
  { name: 'retention.heldMediaCounts', statements: 1 },
  async (db, input: { lo: string; hi: string }): Promise<{ matchId: string; media: number }[]> => {
    const rows = await many<{ match_id: string; media: number }>(
      db,
      sql`
SELECT x.match_id::text AS match_id, count(DISTINCT x.ref_id)::integer AS media
  FROM (SELECT DISTINCT h.match_id FROM legal_holds h WHERE h.match_id IS NOT NULL AND ${mediaHoldActive}) k
  JOIN messages x ON x.match_id = k.match_id
 WHERE x.kind IN (2, 3) AND x.ref_id IS NOT NULL AND x.id >= ${input.lo}::bigint AND x.id < ${input.hi}::bigint
 GROUP BY x.match_id
 ORDER BY x.match_id`,
    );
    return rows.map((r) => ({ matchId: r.match_id, media: r.media }));
  },
);

/** Where a purged conversation's files stand, for the files left by an unmatch purge. */
export type PurgedMediaState = 'purged' | 'held' | 'pending' | 'active' | 'missing';

/**
 * Of these matches: `purged` (its rows purged, `purged_at`, and no hold:
 * its files are to go), `held` (purged, but a hold now names it or a
 * member, {@link conversationHeld}: its files stay), `pending` (not purged:
 * its unmatch purge is still to run), `active` (a live conversation) or
 * `missing`.
 */
export const purgedMediaStates = defineQuery(
  { name: 'retention.purgedMediaStates', statements: 1 },
  async (db, matchIds: readonly string[]): Promise<Map<string, PurgedMediaState>> => {
    const rows = await many<{ id: string; state: PurgedMediaState }>(
      db,
      sql`
SELECT u.id::text AS id,
       CASE WHEN m.id IS NULL THEN 'missing'
            WHEN m.state = 1 THEN 'active'
            WHEN m.purged_at IS NULL THEN 'pending'
            WHEN ${conversationHeld(sql`m.id`, sql`m.user_lo`, sql`m.user_hi`)} THEN 'held'
            ELSE 'purged' END AS state
  FROM unnest(${matchIds}::bigint[]) AS u(id)
  LEFT JOIN matches m ON m.id = u.id`,
    );
    return new Map(rows.map((r) => [r.id, r.state]));
  },
);

/**
 * Deletes up to `limit` calls older than the messages' retention (by their
 * id's time; the calls primary key), oldest first, except those of a match
 * that an active legal hold names, or one of whose members it names
 * ({@link conversationHeld}, the unmatch purge's rule). Returns how many
 * went; nothing while the messages keep every month (no retention).
 */
export const deleteExpiredCalls = defineQuery({ name: 'retention.deleteExpiredCalls', statements: 1 }, async (db, limit: number): Promise<number> => {
  return execute(
    db,
    sql`
DELETE FROM calls k
 WHERE k.id IN (SELECT c.id FROM calls c
                 WHERE c.id < id_floor(now() - (SELECT t.retention FROM partitioned_tables t WHERE t.parent = 'messages'))
                   AND NOT EXISTS (SELECT 1 FROM matches m
                                    WHERE m.id = c.match_id AND ${conversationHeld(sql`m.id`, sql`m.user_lo`, sql`m.user_hi`)})
                 ORDER BY c.id
                 LIMIT ${limit}::integer)`,
  );
});

// ─── The daily sweeps of overdue timers ──────────────────────────────────

/** A configured whole number (`app_config`), or `fallback` when it is missing or not a number. */
function configInteger(key: string, fallback: number) {
  return sql`coalesce((SELECT CASE WHEN jsonb_typeof(c.value) = 'number' THEN (c.value #>> '{}')::numeric::integer END
                         FROM app_config c WHERE c.key = ${key}::text), ${fallback}::integer)`;
}

/**
 * Unmatched and blocked conversations (states 2 and 3) that ended more than
 * `retention.unmatched_messages_days` ago and are not purged yet
 * (`purged_at`, set by the purge): their unmatch purge is overdue, newest
 * first (matches_ended_idx, read backwards; its rows leave it once purged).
 * A conversation the purge would keep for a hold ({@link conversationHeld})
 * is left out: its own job looks again every day. A conversation ended
 * before 0072 shows up once more, and its purge marks it.
 */
export const overdueUnmatchPurges = defineQuery(
  { name: 'retention.overdueUnmatchPurges', statements: 1 },
  async (db, input: { defaultDays: number; limit: number }): Promise<string[]> => {
    const days = configInteger('retention.unmatched_messages_days', input.defaultDays);
    const rows = await many<{ id: string }>(
      db,
      sql`
SELECT m.id::text AS id
  FROM matches m
 WHERE m.state IN (2, 3) AND m.purged_at IS NULL
   AND m.ended_at < now() - make_interval(days => ${days})
   AND NOT ${conversationHeld(sql`m.id`, sql`m.user_lo`, sql`m.user_hi`)}
 ORDER BY m.ended_at DESC
 LIMIT ${input.limit}::integer`,
    );
    return rows.map((r) => r.id);
  },
);

export interface OverdueUnsend {
  matchId: string;
  targetId: string;
  senderId: string;
}

/**
 * The target `t` of unsend `u` still has its body: the sender's own message
 * of a kind with a body, flag 8 (body cleared) not set, and not hidden by
 * moderation (flag 2: the unsend-clear job keeps a hidden message's body for
 * the moderators, so it is not overdue either).
 */
const unsendTargetOwed = sql`t.sender_id = u.sender_id AND t.kind IN (1, 2, 3, 4, 6, 7) AND (t.flags & 8) = 0 AND (t.flags & 2) = 0`;

/**
 * Unsends made more than `retention.unsent_body_hours` ago, at most
 * `lookbackDays` more, whose target still has its body: their clear is
 * overdue (messages_unsend_id_idx, then the target by its primary key).
 */
export const overdueUnsendClears = defineQuery(
  { name: 'retention.overdueUnsendClears', statements: 1 },
  async (db, input: { defaultHours: number; lookbackDays: number; limit: number }): Promise<OverdueUnsend[]> => {
    const hours = configInteger('retention.unsent_body_hours', input.defaultHours);
    const rows = await many<{ match_id: string; target_id: string; sender_id: string }>(
      db,
      sql`
SELECT DISTINCT u.match_id::text AS match_id, u.ref_id::text AS target_id, u.sender_id::text AS sender_id
  FROM messages u
  JOIN messages t ON t.match_id = u.match_id AND t.id = u.ref_id
 WHERE u.kind = 8
   AND u.id < id_floor(now() - make_interval(hours => ${hours}))
   AND u.id >= id_floor(now() - make_interval(hours => ${hours}) - make_interval(days => ${input.lookbackDays}::integer))
   AND ${unsendTargetOwed}
 LIMIT ${input.limit}::integer`,
    );
    return rows.map((r) => ({ matchId: r.match_id, targetId: r.target_id, senderId: r.sender_id }));
  },
);

const unsendSchema = z.array(z.tuple([ID, ID, ID]));

/**
 * One step of the deep unsend read: the next `limit` unsends (kind 8) after
 * `after` in id order (messages_unsend_id_idx, an index-only scan of at
 * most `limit` rows), from the messages' retention on (from the first id
 * without one) up to `retention.unsent_body_hours` ago, with the overdue
 * clears among them (the target by its primary key, as
 * {@link overdueUnsendClears}). `last` is the last unsend read (the next
 * step starts after it); null: none left.
 */
export const unsendClearsStep = defineQuery(
  { name: 'retention.unsendClearsStep', statements: 1 },
  async (db, input: { defaultHours: number; after: string | null; limit: number }): Promise<{ last: string | null; rows: number; due: OverdueUnsend[] }> => {
    const hours = configInteger('retention.unsent_body_hours', input.defaultHours);
    const row = await one<{ last: string | null; rows: number; due: unknown }>(
      db,
      sql`
WITH step AS (
  SELECT u.id, u.match_id, u.ref_id, u.sender_id
    FROM messages u
   WHERE u.kind = 8
     AND u.id < id_floor(now() - make_interval(hours => ${hours}))
     AND u.id > greatest(coalesce(${input.after}::bigint, 0),
                         coalesce(id_floor(now() - (SELECT p.retention FROM partitioned_tables p WHERE p.parent = 'messages')), 0) - 1)
   ORDER BY u.id
   LIMIT ${input.limit}::integer
)
SELECT (SELECT max(s.id) FROM step s)::text AS last,
       (SELECT count(s.id) FROM step s)::integer AS rows,
       coalesce((SELECT json_agg(DISTINCT jsonb_build_array(u.match_id::text, u.ref_id::text, u.sender_id::text))
                   FROM step u
                   JOIN messages t ON t.match_id = u.match_id AND t.id = u.ref_id
                  WHERE ${unsendTargetOwed}), '[]'::json) AS due`,
    );
    return {
      last: row.last,
      rows: row.rows,
      due: unsendSchema.parse(row.due).map(([matchId, targetId, senderId]) => ({ matchId, targetId, senderId })),
    };
  },
);

/** A filing of report `r` (an element `i` of `evidence.items`) that copies chat: context 2, or 5 naming a conversation. */
const chatFiling = sql`((i.value ->> 'context') = '2' OR ((i.value ->> 'context') = '5' AND i.value ? 'conversationId'))`;

/**
 * That filing's evidence is complete: its snapshot is in `evidence.chat` and
 * carries `filesAtMs` (its voice and photo files copied too; set by the
 * evidence job's last step). A snapshot without it was taken by a job that
 * stopped before the files, or before 0072.
 */
const snapshotComplete = sql`EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.evidence -> 'chat', '[]'::jsonb)) s
                                      WHERE s.value ->> 'filingId' = i.value ->> 'reportId' AND s.value ? 'filesAtMs')`;

/** The filing's id (its time), or null for an item without a valid one. */
const filingId = sql`CASE WHEN (i.value ->> 'reportId') ~ '^[1-9][0-9]{0,18}$' THEN (i.value ->> 'reportId')::bigint END`;

/** Report `r` has a chat filing whose evidence is not complete. */
const filingMissing = sql`EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.evidence -> 'items', '[]'::jsonb)) i
                                   WHERE ${chatFiling} AND NOT ${snapshotComplete})`;

/**
 * The evidence job's last step, once the filing's snapshot and its files
 * are copied: the snapshot gets `filesAtMs`, and the report `evidence_at`
 * unless it has it or another chat filing's evidence is not complete yet
 * (that filing's job sets it). True when the report has `evidence_at` now;
 * false when it waits for another filing, or the filing has no snapshot.
 */
export const markReportEvidence = defineQuery(
  { name: 'retention.markReportEvidence', statements: 1 },
  async (db, reportId: string, filing: string): Promise<boolean> => {
    const rows = await many<{ complete: boolean }>(
      db,
      sql`
UPDATE reports r
   SET evidence = jsonb_set(r.evidence, '{chat}',
         (SELECT jsonb_agg(CASE WHEN s.value ->> 'filingId' = ${filing}::text AND NOT s.value ? 'filesAtMs'
                                THEN s.value || jsonb_build_object('filesAtMs', floor(extract(epoch FROM now()) * 1000)::bigint)
                                ELSE s.value END ORDER BY s.n)
            FROM jsonb_array_elements(r.evidence -> 'chat') WITH ORDINALITY AS s(value, n))),
       evidence_at = CASE WHEN r.evidence_at IS NOT NULL THEN r.evidence_at
                          WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.evidence -> 'items', '[]'::jsonb)) i
                                            WHERE ${chatFiling} AND i.value ->> 'reportId' <> ${filing}::text AND NOT ${snapshotComplete})
                          THEN now() END
 WHERE r.id = ${reportId}::bigint
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.evidence -> 'chat', '[]'::jsonb)) s
                WHERE s.value ->> 'filingId' = ${filing}::text)
RETURNING r.evidence_at IS NOT NULL AS complete`,
    );
    return rows[0]?.complete ?? false;
  },
);

const evidenceItemSchema = z.object({
  reportId: ID,
  atMs: z.number().int().nonnegative(),
  conversationId: ID.optional(),
  messageIds: z.array(ID).max(20).optional(),
});

export interface OverdueEvidence {
  reportId: string;
  filingId: string;
  reporterId: string;
  targetId: string;
  conversationId: string | null;
  messageIds: string[];
  /** When the filing was made. */
  atMs: number;
}

/**
 * The chat evidence that is overdue, in one statement:
 *
 * - `due`: the filings of open reports ({@link reportCollectsEvidence}) older
 *   than `ageMs` that copy chat (context 2, or 5 naming a conversation) and
 *   whose evidence is not complete (no snapshot in `evidence.chat`, or one
 *   without its files), whatever `evidence_at` says: their evidence job is
 *   to run again (it takes no second snapshot; it copies the files and
 *   completes it). The open reports are read through their partial index;
 * - `repaired`: reports that wait for their evidence
 *   ({@link reportAwaitsEvidence}) though every chat filing's evidence is
 *   complete and none is younger than `ageMs`, given `evidence_at` now
 *   (reports_evidence_wait_idx).
 */
export const overdueReportEvidence = defineQuery(
  { name: 'retention.overdueReportEvidence', statements: 1 },
  async (db, input: { ageMs: number; limit: number }): Promise<{ due: OverdueEvidence[]; repaired: number }> => {
    const cut = sql`id_floor(now() - ${input.ageMs}::bigint * interval '1 millisecond')`;
    const rows = await many<{ repaired: number; report_id: string | null; reporter_id: string | null; target_id: string | null; item: unknown }>(
      db,
      sql`
WITH fixed AS (
  UPDATE reports r SET evidence_at = now()
   WHERE ${reportAwaitsEvidence}
     AND NOT ${filingMissing}
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.evidence -> 'items', '[]'::jsonb)) i
                      WHERE ${chatFiling} AND coalesce(${filingId} >= ${cut}, true))
  RETURNING r.id
)
SELECT (SELECT count(f.id) FROM fixed f)::integer AS repaired, d.report_id, d.reporter_id, d.target_id, d.item
  FROM (SELECT 1) AS one
  LEFT JOIN LATERAL (
    SELECT r.id::text AS report_id, r.reporter_id::text AS reporter_id, r.target_id::text AS target_id, i.value AS item
      FROM reports r
     CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.evidence -> 'items', '[]'::jsonb)) i
     WHERE ${reportCollectsEvidence}
       AND ${chatFiling}
       AND ${filingId} < ${cut}
       AND NOT ${snapshotComplete}
     LIMIT ${input.limit}::integer) d ON true`,
    );
    const due: OverdueEvidence[] = [];
    for (const row of rows) {
      if (row.report_id === null || row.reporter_id === null || row.target_id === null) continue;
      const item = evidenceItemSchema.safeParse(row.item);
      if (!item.success) continue;
      due.push({
        reportId: row.report_id,
        filingId: item.data.reportId,
        reporterId: row.reporter_id,
        targetId: row.target_id,
        conversationId: item.data.conversationId ?? null,
        messageIds: item.data.messageIds ?? [],
        atMs: item.data.atMs,
      });
    }
    return { due, repaired: rows[0]?.repaired ?? 0 };
  },
);
