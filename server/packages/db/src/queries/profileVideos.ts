import { z } from 'zod';
import { many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, adminUserKept, msOf } from './adminShared.js';
import { adminUserRefRowSchema } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * The profile video (migration 0075): at most one row per account. The
 * upload's completion replaces the account's row (any state) with a new one
 * in status 1; the worker finishes it (2, 3 or 4) only while it is still
 * that row and processing; the panel decides one waiting (2) or approved
 * (3). Statement triggers bump the profile version on every change, so
 * nothing here repeats that.
 */

const id = adminIdText;

/** profile_videos.status. */
export const PROFILE_VIDEO_STATUS = { processing: 1, review: 2, approved: 3, rejected: 4 } as const;

const videoRow = z.object({
  id,
  status: z.number().int().min(1).max(4),
  rejectReason: z.number().int().nullable(),
  modFlags: z.number().int(),
  durationMs: z.number().int().nullable(),
  w: z.number().int().nullable(),
  h: z.number().int().nullable(),
  bytes: z.number().int().nullable(),
  blurhash: z.string().nullable(),
});
export type ProfileVideoRow = z.infer<typeof videoRow>;

const videoColumns = (v: SqlFragment) =>
  sql`${v}.id::text AS id, ${v}.status, ${v}.reject_reason AS "rejectReason", ${v}.mod_flags AS "modFlags",
      ${v}.duration_ms AS "durationMs", ${v}.w, ${v}.h, ${v}.bytes, ${v}.blurhash`;

const v = sql`v`;

/**
 * The completion of an upload: the account's other video (any state) is
 * deleted and this one inserted in status 1. Two statements, in the
 * caller's transaction. A repeat for the same id deletes nothing and answers
 * the row as it is (`created` false); null when a concurrent completion of
 * another id took the account's place first.
 */
export const replaceProfileVideo = defineQuery(
  { name: 'profileVideos.replace', statements: 2 },
  async (db, userId: string, videoId: string): Promise<{ video: ProfileVideoRow; created: boolean; replaced: string[] } | null> => {
    const gone = await one<{ ids: string[] }>(
      db,
      sql`WITH gone AS (DELETE FROM profile_videos WHERE user_id = ${userId}::bigint AND id <> ${videoId}::bigint RETURNING id)
          SELECT coalesce(array_agg(gone.id::text ORDER BY gone.id), '{}') AS ids FROM gone`,
    );
    const row = await maybeOne<ProfileVideoRow & { created: boolean }>(
      db,
      sql`WITH ins AS (
            INSERT INTO profile_videos (id, user_id, status) VALUES (${videoId}::bigint, ${userId}::bigint, 1)
            ON CONFLICT DO NOTHING
            RETURNING *
          )
          SELECT ${videoColumns(v)}, true AS created FROM ins v
          UNION ALL
          SELECT ${videoColumns(v)}, false AS created FROM profile_videos v
           WHERE v.id = ${videoId}::bigint AND v.user_id = ${userId}::bigint AND NOT EXISTS (SELECT 1 FROM ins)`,
    );
    if (!row) return null;
    const { created, ...video } = row;
    return { video: videoRow.parse(video), created, replaced: gone.ids };
  },
);

/** One of the account's videos by id; null when the account has no such row. */
export const profileVideoOf = defineQuery({ name: 'profileVideos.of', statements: 1 }, async (db, userId: string, videoId: string) => {
  const row = await maybeOne<ProfileVideoRow>(
    db,
    sql`SELECT ${videoColumns(v)} FROM profile_videos v WHERE v.id = ${videoId}::bigint AND v.user_id = ${userId}::bigint`,
  );
  return row ? videoRow.parse(row) : null;
});

/** Deletes the account's video, whatever its state; the row deleted, or null when there was none. One statement. */
export const deleteProfileVideo = defineQuery({ name: 'profileVideos.delete', statements: 1 }, async (db, userId: string) => {
  const row = await maybeOne<ProfileVideoRow>(db, sql`DELETE FROM profile_videos v WHERE v.user_id = ${userId}::bigint RETURNING ${videoColumns(v)}`);
  return row ? videoRow.parse(row) : null;
});

// ─── The worker ───────────────────────────────────────────────────────────

/** The video a `video/process` job works on: its account and status, or null once it is gone. */
export const profileVideoToProcess = defineQuery({ name: 'profileVideos.toProcess', statements: 1 }, async (db, videoId: string) => {
  return maybeOne<{ userId: string; status: number }>(
    db,
    sql`SELECT v.user_id::text AS "userId", v.status FROM profile_videos v WHERE v.id = ${videoId}::bigint`,
  );
});

export interface ProfileVideoOutcome {
  /** 2 waiting for a human, 3 approved, 4 rejected. */
  status: 2 | 3 | 4;
  rejectReason: number | null;
  modFlags: number;
  durationMs: number | null;
  w: number | null;
  h: number | null;
  bytes: number | null;
  blurhash: string | null;
}

/**
 * Writes the worker's outcome to a video that is still this account's row
 * and still processing. Null when it is not (deleted, replaced, or finished
 * by another run): the caller deletes what it wrote.
 */
export const finishProfileVideo = defineQuery(
  { name: 'profileVideos.finish', statements: 1 },
  async (db, videoId: string, userId: string, outcome: ProfileVideoOutcome): Promise<{ status: number } | null> => {
    return maybeOne<{ status: number }>(
      db,
      sql`UPDATE profile_videos
             SET status = ${outcome.status}::smallint,
                 reject_reason = ${outcome.rejectReason}::smallint,
                 mod_flags = ${outcome.modFlags}::integer,
                 duration_ms = ${outcome.durationMs}::integer,
                 w = ${outcome.w}::smallint,
                 h = ${outcome.h}::smallint,
                 bytes = ${outcome.bytes}::integer,
                 blurhash = ${outcome.blurhash}::text,
                 decided_at = CASE WHEN ${outcome.status}::smallint IN (3, 4) THEN now() END
           WHERE id = ${videoId}::bigint AND user_id = ${userId}::bigint AND status = 1
          RETURNING status`,
    );
  },
);

/**
 * Before a video's files are deleted: the status of the row naming it (null
 * when none does) and whether a legal hold names the account (everything
 * is then kept). One statement.
 */
export const profileVideoFileState = defineQuery({ name: 'profileVideos.fileState', statements: 1 }, async (db, userId: string, videoId: string) => {
  return one<{ status: number | null; held: boolean }>(
    db,
    sql`SELECT (SELECT v.status FROM profile_videos v WHERE v.id = ${videoId}::bigint AND v.user_id = ${userId}::bigint) AS status,
               legal_hold_active(${userId}::bigint, NULL) AS held`,
  );
});

// ─── The panel ────────────────────────────────────────────────────────────

const queueVideoRow = z.object({
  id,
  modFlags: z.number().int(),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAtMs: adminEpochMs,
  user: adminUserRefRowSchema.extend({
    age: z.number().int().nullable(),
    gender: z.number().int().nullable(),
    country: z.string().nullable(),
    verified: z.boolean(),
  }),
});
export type AdminQueueVideoRow = z.infer<typeof queueVideoRow>;

/** The video queue's statement (exported for the plan checks of the tests). */
export function adminVideoQueueStatement(options: { afterId?: string | null | undefined; limit: number }): SqlFragment {
  const after = options.afterId ? sql` AND v.id > ${options.afterId}::bigint` : sql``;
  return sql`SELECT jsonb_build_object(
                'id', v.id::text, 'modFlags', v.mod_flags, 'durationMs', v.duration_ms, 'width', v.w, 'height', v.h,
                'uploadedAtMs', ${msOf(sql`v.created_at`)},
                'user', admin_user_ref(u) || jsonb_build_object(
                          'age', CASE WHEN u.birth_date IS NULL THEN NULL ELSE extract(year FROM age(u.birth_date))::integer END,
                          'gender', u.gender, 'country', u.country, 'verified', u.is_verified)) AS item
               FROM profile_videos v JOIN users u ON u.id = v.user_id
              WHERE v.status = 2 AND u.status NOT IN (7, 8)${after}
              ORDER BY v.id
              LIMIT ${options.limit}`;
}

/** Videos waiting for a human, oldest first (profile_videos_review_idx); deleted accounts left out. */
export const adminVideoQueue = defineQuery(
  { name: 'profileVideos.queue', statements: 1 },
  async (db, options: { afterId?: string | null | undefined; limit: number }): Promise<AdminQueueVideoRow[]> => {
    const rows = await many<{ item: unknown }>(db, adminVideoQueueStatement(options));
    return rows.map((r) => queueVideoRow.parse(r.item));
  },
);

/** How many videos wait for a human, counted up to `cap` (profile_videos_review_idx); deleted accounts left out. */
export const adminVideosWaiting = defineQuery({ name: 'profileVideos.waiting', statements: 1 }, async (db, cap: number): Promise<number> => {
  const row = await one<{ waiting: number }>(
    db,
    sql`SELECT count(w.id)::integer AS waiting
          FROM (SELECT v.id FROM profile_videos v JOIN users u ON u.id = v.user_id
                 WHERE v.status = 2 AND u.status NOT IN (7, 8) LIMIT ${cap}::integer) w`,
  );
  return row.waiting;
});

const videoDecisionSchema = z.union([
  z.object({ outcome: z.enum(['missing', 'processing']) }),
  // Already as asked, decided otherwise than the admin saw, or rejected (its files are gone: never approved again).
  z.object({
    outcome: z.enum(['unchanged', 'decided_elsewhere', 'rejected']),
    videoId: id,
    userId: id,
    status: z.number().int(),
    rejectReason: z.number().int().optional(),
    locale: z.string(),
  }),
  z.object({
    outcome: z.literal('decided'),
    videoId: id,
    userId: id,
    locale: z.string(),
    before: z.object({ status: z.number().int(), rejectReason: z.number().int().optional() }),
    after: z.object({ status: z.number().int(), rejectReason: z.number().int().optional() }),
  }),
]);
export type VideoDecisionOutcome = z.infer<typeof videoDecisionSchema>;

export interface VideoDecisionInput {
  videoId: string;
  adminId: number | null;
  approve: boolean;
  /** A rejection's photoRejectReason code. */
  reasonCode: number | null;
  /** The status the admin saw; null: decide whatever it is. */
  expect: number | null;
}

/**
 * Approves or rejects one video (waiting or approved; a rejected one is
 * never approved again, its files are swept). One statement: the row is
 * locked, the verdict read and the update made only when it is `decided`.
 */
export const adminDecideVideo = defineQuery({ name: 'profileVideos.decide', statements: 1 }, async (db, input: VideoDecisionInput): Promise<VideoDecisionOutcome> => {
  if (!input.approve && input.reasonCode === null) throw new Error('adminDecideVideo: a rejection needs a reason');
  const newStatus = input.approve ? 3 : 4;
  const row = await maybeOne<{ out: unknown }>(
    db,
    sql`WITH cur AS (
          SELECT v.id, v.user_id, v.status, v.reject_reason, u.locale
            FROM profile_videos v JOIN users u ON u.id = v.user_id
           WHERE v.id = ${input.videoId}::bigint AND u.status <> 8
             FOR UPDATE OF v
        ), verdict AS (
          SELECT c.*,
                 CASE
                   WHEN c.status = 1 THEN 'processing'
                   WHEN (${input.approve}::boolean AND c.status = 3)
                     OR (NOT ${input.approve}::boolean AND c.status = 4 AND c.reject_reason = ${input.reasonCode}::smallint) THEN 'unchanged'
                   WHEN ${input.expect}::smallint IS NOT NULL AND c.status <> ${input.expect}::smallint THEN 'decided_elsewhere'
                   WHEN ${input.approve}::boolean AND c.status = 4 THEN 'rejected'
                   ELSE 'decided'
                 END AS outcome
            FROM cur c
        ), up AS (
          UPDATE profile_videos p
             SET status = ${newStatus}::smallint,
                 reject_reason = CASE WHEN ${input.approve}::boolean THEN NULL ELSE ${input.reasonCode}::smallint END,
                 decided_at = now(),
                 decided_by = ${input.adminId}::integer
            FROM verdict x
           WHERE p.id = x.id AND x.outcome = 'decided'
          RETURNING p.status, p.reject_reason
        )
        SELECT CASE
                 WHEN x.outcome = 'processing' THEN jsonb_build_object('outcome', x.outcome)
                 WHEN x.outcome = 'decided' THEN jsonb_build_object(
                   'outcome', x.outcome, 'videoId', x.id::text, 'userId', x.user_id::text, 'locale', x.locale,
                   'before', jsonb_strip_nulls(jsonb_build_object('status', x.status, 'rejectReason', x.reject_reason)),
                   'after', (SELECT jsonb_strip_nulls(jsonb_build_object('status', up.status, 'rejectReason', up.reject_reason)) FROM up))
                 ELSE jsonb_strip_nulls(jsonb_build_object(
                   'outcome', x.outcome, 'videoId', x.id::text, 'userId', x.user_id::text,
                   'status', x.status, 'rejectReason', x.reject_reason, 'locale', x.locale))
               END AS out
          FROM verdict x`,
  );
  return videoDecisionSchema.parse(row?.out ?? { outcome: 'missing' });
});

const userVideoRow = z.object({
  id,
  status: z.number().int().min(1).max(4),
  rejectReason: z.number().int().nullable(),
  modFlags: z.number().int(),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAtMs: adminEpochMs,
  decidedAtMs: adminEpochMs.nullable(),
  decidedBy: adminRefRow.nullable(),
});
export type AdminUserVideoRow = z.infer<typeof userVideoRow>;

/** The person's video in any state (null: none); `found` false for an account that does not exist or is purged. */
export const adminUserVideo = defineQuery({ name: 'profileVideos.ofUser', statements: 1 }, async (db, userId: string) => {
  const row = await one<{ found: boolean; video: unknown }>(
    db,
    sql`SELECT ${adminUserKept(userId)} AS found,
               (SELECT jsonb_build_object(
                         'id', v.id::text, 'status', v.status, 'rejectReason', v.reject_reason, 'modFlags', v.mod_flags,
                         'durationMs', v.duration_ms, 'width', v.w, 'height', v.h,
                         'uploadedAtMs', ${msOf(sql`v.created_at`)},
                         'decidedAtMs', ${msOf(sql`v.decided_at`)}, 'decidedBy', ${adminRefSql(sql`v.decided_by`)})
                  FROM profile_videos v WHERE v.user_id = ${userId}::bigint) AS video`,
  );
  return { found: row.found, value: row.video === null ? null : userVideoRow.parse(row.video) };
});
