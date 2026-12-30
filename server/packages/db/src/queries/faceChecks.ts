import { z } from 'zod';
import { execute, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, msOf } from './adminShared.js';
import { adminUserRefRowSchema } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * The face check (`verifications`, method 2; migration 0082). A check is
 * started (status 1), its clip sent (`submitted_at`), prepared by the worker
 * (2, or 4 for a file that cannot be read) and decided by a member of the
 * team (3 or 4). It lapses (6) when the main photo it was sent with changes,
 * which a trigger on `photos` writes, and expires (5) when it is never sent
 * or nobody looks in time. `media_purge_at` is when its files are due to be
 * deleted; no row says where they are.
 */

const id = adminIdText;

/** verifications.status. */
export const FACE_CHECK_STATUS = { started: 1, review: 2, approved: 3, rejected: 4, expired: 5, lapsed: 6 } as const;

/** What counts as a start of the day: all but a clip that could not be read and one nobody looked at (face_check_start counts the same). */
const COUNTED = sql`v.reject_reason IS DISTINCT FROM 5 AND NOT (v.status = 5 AND v.submitted_at IS NOT NULL)`;

// ─── The person ───────────────────────────────────────────────────────────

const startSchema = z.union([
  z.object({ outcome: z.enum(['missing', 'verified', 'open', 'no_photo']) }),
  z.object({ outcome: z.literal('limit'), nextAtMs: adminEpochMs }),
  /** Until when its clip may be sent. */
  z.object({ outcome: z.literal('started'), untilMs: adminEpochMs }),
]);
export type FaceCheckStart = z.infer<typeof startSchema>;

export interface FaceCheckStartInput {
  userId: string;
  checkId: string;
  /** Two different verifications.prompts codes, in the order asked. */
  prompts: readonly number[];
  /** At most this many starts … */
  starts: number;
  /** … within this many hours. */
  windowHours: number;
  /** Until when, from now, the clip may be sent. */
  sendSeconds: number;
}

/** Starts a check in place of one whose clip was not sent (`face_check_start`). */
export const startFaceCheck = defineQuery({ name: 'faceChecks.start', statements: 1 }, async (db, input: FaceCheckStartInput): Promise<FaceCheckStart> => {
  const row = await one<{ out: unknown }>(
    db,
    sql`SELECT face_check_start(${input.userId}::bigint, ${input.checkId}::bigint, ${[...input.prompts]}::smallint[],
                                ${input.starts}::integer, ${input.windowHours}::integer, ${input.sendSeconds}::integer) AS out`,
  );
  return startSchema.parse(row.out);
});

/** Until when the clip of this started check may be sent; null when it was sent, is over or replaced, or is not theirs. */
export const faceCheckSendUntil = defineQuery({ name: 'faceChecks.sendUntil', statements: 1 }, async (db, userId: string, checkId: string): Promise<number | null> => {
  const row = await maybeOne<{ untilMs: string }>(
    db,
    sql`SELECT ${msOf(sql`v.media_purge_at`)} AS "untilMs"
          FROM verifications v
         WHERE v.id = ${checkId}::bigint AND v.user_id = ${userId}::bigint
           AND v.status = 1 AND v.submitted_at IS NULL AND v.media_purge_at > now()`,
  );
  return row ? Number(row.untilMs) : null;
});

/** Whether this check of the account still waits for its clip (`false`) or was sent (`true`); null when it is not theirs, over or replaced. */
export const faceCheckSent = defineQuery({ name: 'faceChecks.sent', statements: 1 }, async (db, userId: string, checkId: string): Promise<boolean | null> => {
  const row = await maybeOne<{ sent: boolean }>(
    db,
    sql`SELECT v.submitted_at IS NOT NULL AS sent
          FROM verifications v
         WHERE v.id = ${checkId}::bigint AND v.user_id = ${userId}::bigint
           AND (v.submitted_at IS NOT NULL OR (v.status = 1 AND v.media_purge_at > now()))`,
  );
  return row ? row.sent : null;
});

const sendSchema = z.object({ outcome: z.enum(['missing', 'sent_already', 'no_photo', 'sent']) });
export type FaceCheckSend = z.infer<typeof sendSchema>['outcome'];

/** Hands a started check to the team, with the main photo of this moment (`face_check_send`). */
export const sendFaceCheck = defineQuery(
  { name: 'faceChecks.send', statements: 1 },
  async (db, input: { userId: string; checkId: string; keepDays: number }): Promise<FaceCheckSend> => {
    const row = await one<{ out: unknown }>(
      db,
      sql`SELECT face_check_send(${input.userId}::bigint, ${input.checkId}::bigint, ${input.keepDays}::integer) AS out`,
    );
    return sendSchema.parse(row.out).outcome;
  },
);

const viewSchema = z.object({
  verified: z.boolean(),
  /** The account had its super like (wallet_ledger reason 10). */
  gifted: z.boolean(),
  /** When the next start is allowed; null: now. */
  nextStartAtMs: adminEpochMs.nullable(),
  /** The newest check that was sent, or the started one while its clip may still be sent. */
  check: z
    .object({
      id,
      status: z.number().int().min(1).max(6),
      rejectReason: z.number().int().nullable(),
      sentAtMs: adminEpochMs.nullable(),
      decidedAtMs: adminEpochMs.nullable(),
      /** A started one: until when its clip may be sent. */
      purgeAtMs: adminEpochMs.nullable(),
    })
    .nullable(),
});
export type FaceCheckView = z.infer<typeof viewSchema>;

/** Where the account stands with its face check, in one statement; null for an account that is gone. */
export const faceCheckView = defineQuery(
  { name: 'faceChecks.view', statements: 1 },
  async (db, userId: string, limits: { starts: number; windowHours: number }): Promise<FaceCheckView | null> => {
    const row = await maybeOne<{ out: unknown }>(
      db,
      sql`SELECT jsonb_build_object(
                   'verified', u.is_verified,
                   'gifted', EXISTS (SELECT 1 FROM wallet_ledger l WHERE l.user_id = u.id AND l.reason = 10),
                   'nextStartAtMs', (SELECT CASE WHEN count(s.id) = ${limits.starts}::integer
                                                 THEN ${msOf(sql`id_time(min(s.id)) + make_interval(hours => ${limits.windowHours}::integer)`)} END
                                       FROM (SELECT v.id FROM verifications v
                                              WHERE v.user_id = u.id AND v.id >= id_floor(now() - make_interval(hours => ${limits.windowHours}::integer))
                                                AND ${COUNTED}
                                              ORDER BY v.id DESC LIMIT ${limits.starts}::integer) s),
                   'check', (SELECT jsonb_build_object('id', v.id::text, 'status', v.status, 'rejectReason', v.reject_reason,
                                                       'sentAtMs', ${msOf(sql`v.submitted_at`)}, 'decidedAtMs', ${msOf(sql`v.decided_at`)},
                                                       'purgeAtMs', ${msOf(sql`v.media_purge_at`)})
                               FROM verifications v
                              WHERE v.user_id = u.id AND (v.submitted_at IS NOT NULL OR (v.status = 1 AND v.media_purge_at > now()))
                              ORDER BY v.id DESC LIMIT 1)) AS out
            FROM users u
           WHERE u.id = ${userId}::bigint`,
    );
    return row ? viewSchema.parse(row.out) : null;
  },
);

// ─── The worker ───────────────────────────────────────────────────────────

/** The sent check a `video/face-process` job works on: its account and status, or null once it is gone. */
export const faceCheckToPrepare = defineQuery({ name: 'faceChecks.toPrepare', statements: 1 }, async (db, checkId: string) => {
  return maybeOne<{ userId: string; status: number }>(
    db,
    sql`SELECT v.user_id::text AS "userId", v.status FROM verifications v WHERE v.id = ${checkId}::bigint AND v.submitted_at IS NOT NULL`,
  );
});

/**
 * Writes the worker's outcome to a check that is still sent and not
 * prepared: `durationMs` puts it in the queue, null refuses it as unreadable
 * (which costs no start). False when it is not (deleted, lapsed, expired or
 * finished by another run): the caller deletes what it wrote.
 */
export const finishFaceCheck = defineQuery(
  { name: 'faceChecks.finish', statements: 1 },
  async (db, checkId: string, userId: string, durationMs: number | null): Promise<boolean> => {
    const readable = durationMs !== null;
    const done = await execute(
      db,
      sql`UPDATE verifications v
             SET status = ${readable ? FACE_CHECK_STATUS.review : FACE_CHECK_STATUS.rejected}::smallint,
                 reject_reason = ${readable ? null : 5}::smallint,
                 duration_ms = ${durationMs}::integer,
                 decided_at = CASE WHEN ${readable}::boolean THEN NULL ELSE now() END,
                 media_purge_at = CASE WHEN ${readable}::boolean THEN v.media_purge_at ELSE face_check_purge_at(v.submitted_at) END
           WHERE v.id = ${checkId}::bigint AND v.user_id = ${userId}::bigint AND v.status = 1 AND v.submitted_at IS NOT NULL`,
    );
    return done === 1;
  },
);

/**
 * Before a check's files are deleted: the status of the row naming it (null
 * when none does) and whether a legal hold names the account (everything is
 * then kept). One statement.
 */
export const faceCheckFileState = defineQuery({ name: 'faceChecks.fileState', statements: 1 }, async (db, userId: string, checkId: string) => {
  return one<{ status: number | null; held: boolean }>(
    db,
    sql`SELECT (SELECT v.status FROM verifications v WHERE v.id = ${checkId}::bigint AND v.user_id = ${userId}::bigint) AS status,
               legal_hold_active(${userId}::bigint, NULL) AS held`,
  );
});

export interface FaceCheckRef {
  id: string;
  userId: string;
}

/**
 * One batch of open checks past their time, now expired: never sent, or sent
 * and never looked at (`sent`; the person may start again at once).
 */
export const expireFaceChecks = defineQuery({ name: 'faceChecks.expire', statements: 1 }, async (db, limit: number): Promise<(FaceCheckRef & { sent: boolean })[]> => {
  return many<FaceCheckRef & { sent: boolean }>(
    db,
    sql`WITH due AS (
          SELECT v.id FROM verifications v
           WHERE v.status IN (1, 2) AND v.media_purge_at <= now()
           ORDER BY v.media_purge_at, v.id
           LIMIT ${limit}::integer
             FOR UPDATE SKIP LOCKED
        )
        UPDATE verifications v
           SET status = ${FACE_CHECK_STATUS.expired}::smallint, decided_at = CASE WHEN v.submitted_at IS NOT NULL THEN now() END
          FROM due
         WHERE v.id = due.id
        RETURNING v.id::text AS id, v.user_id::text AS "userId", v.submitted_at IS NOT NULL AS sent`,
  );
});

/** One batch of checks that are over and whose files are due to be deleted, but those a legal hold keeps. */
export const faceCheckFilesDue = defineQuery({ name: 'faceChecks.filesDue', statements: 1 }, async (db, limit: number): Promise<FaceCheckRef[]> => {
  return many<FaceCheckRef>(
    db,
    sql`SELECT v.id::text AS id, v.user_id::text AS "userId"
          FROM verifications v
         WHERE v.media_purge_at <= now() AND v.status NOT IN (1, 2) AND NOT legal_hold_active(v.user_id, NULL)
         ORDER BY v.media_purge_at, v.id
         LIMIT ${limit}::integer`,
  );
});

/**
 * The files of these checks are deleted. One started within the last day is due once more a day after its start: an
 * upload begun in its link's last second may land after the first delete. Of the others nothing is due any more.
 */
export const faceCheckFilesGone = defineQuery({ name: 'faceChecks.filesGone', statements: 1 }, async (db, ids: readonly string[]): Promise<number> => {
  if (ids.length === 0) return 0;
  return execute(
    db,
    sql`UPDATE verifications v
           SET media_purge_at = CASE WHEN id_time(v.id) > now() - interval '1 day' THEN id_time(v.id) + interval '1 day' END
         WHERE v.id = ANY (${[...ids]}::bigint[]) AND v.status NOT IN (1, 2) AND v.media_purge_at <= now()`,
  );
});

/** Sent checks not prepared after `waitMs`, whose job may be lost, oldest first. */
export const faceChecksToPrepare = defineQuery({ name: 'faceChecks.unprepared', statements: 1 }, async (db, waitMs: number, limit: number): Promise<FaceCheckRef[]> => {
  return many<FaceCheckRef>(
    db,
    sql`SELECT v.id::text AS id, v.user_id::text AS "userId"
          FROM verifications v
         WHERE v.status = 1 AND v.submitted_at < now() - make_interval(secs => ${waitMs}::double precision / 1000)
         ORDER BY v.submitted_at, v.id
         LIMIT ${limit}::integer`,
  );
});

/**
 * One batch of old rows, their files gone: checks decided, lapsed or given
 * up more than `days` ago, and starts whose clip never came after `unsentDays`.
 * The standing yes and everything a legal hold names stay. The rows deleted.
 */
export const deleteOldFaceChecks = defineQuery(
  { name: 'faceChecks.deleteOld', statements: 1 },
  async (db, options: { days: number; unsentDays: number; limit: number }): Promise<number> =>
    execute(
      db,
      sql`DELETE FROM verifications d
           WHERE d.id IN (
                   (SELECT v.id FROM verifications v
                     WHERE v.status IN (4, 5, 6) AND v.decided_at < now() - make_interval(days => ${options.days}::integer)
                       AND v.media_purge_at IS NULL AND NOT legal_hold_active(v.user_id, NULL)
                     ORDER BY v.decided_at LIMIT ${options.limit}::integer)
                   UNION ALL
                   (SELECT v.id FROM verifications v
                     WHERE v.status = 5 AND v.submitted_at IS NULL AND v.id < id_floor(now() - make_interval(days => ${options.unsentDays}::integer))
                       AND v.media_purge_at IS NULL AND NOT legal_hold_active(v.user_id, NULL)
                     ORDER BY v.id LIMIT ${options.limit}::integer))`,
    ),
);

// ─── The panel ────────────────────────────────────────────────────────────

const queueFaceRow = z.object({
  id,
  prompts: z.array(z.number().int()),
  durationMs: z.number().int().nullable(),
  sentAtMs: adminEpochMs,
  /** When the clip is deleted and the check given up, looked at or not. */
  expiresAtMs: adminEpochMs,
  photos: z.array(
    z.object({ id, position: z.number().int(), width: z.number().int().nullable(), height: z.number().int().nullable(), blobVer: z.number().int().positive() }),
  ),
  earlier: z.array(
    z.object({ id, status: z.number().int(), rejectReason: z.number().int().nullable(), sentAtMs: adminEpochMs.nullable(), decidedAtMs: adminEpochMs.nullable() }),
  ),
  user: adminUserRefRowSchema.extend({
    age: z.number().int().nullable(),
    gender: z.number().int().nullable(),
    country: z.string().nullable(),
    verified: z.boolean(),
  }),
});
export type AdminQueueFaceRow = z.infer<typeof queueFaceRow>;

/** The checks a member of the team may decide: prepared, of an account that is there. */
const WAITING = sql`v.status = 2 AND u.status NOT IN (7, 8)`;

/** The face check queue's statement (exported for the plan checks of the tests). */
export function adminFaceQueueStatement(options: { afterId?: string | null | undefined; limit: number; earlier: number }): SqlFragment {
  const after = options.afterId ? sql` AND v.id > ${options.afterId}::bigint` : sql``;
  return sql`SELECT jsonb_build_object(
                'id', v.id::text, 'prompts', to_jsonb(v.prompts), 'durationMs', v.duration_ms,
                'sentAtMs', ${msOf(sql`v.submitted_at`)}, 'expiresAtMs', ${msOf(sql`v.media_purge_at`)},
                'photos', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id::text, 'position', p.position, 'width', p.width, 'height', p.height, 'blobVer', p.blob_ver)
                                                     ORDER BY p.position)
                                      FROM photos p WHERE p.user_id = v.user_id AND p.status = 3), '[]'::jsonb),
                'earlier', coalesce((SELECT jsonb_agg(e.item ORDER BY e.id DESC)
                                       FROM (SELECT o.id, jsonb_build_object('id', o.id::text, 'status', o.status, 'rejectReason', o.reject_reason,
                                                                             'sentAtMs', ${msOf(sql`o.submitted_at`)}, 'decidedAtMs', ${msOf(sql`o.decided_at`)}) AS item
                                               FROM verifications o
                                              WHERE o.user_id = v.user_id AND o.id < v.id AND o.submitted_at IS NOT NULL
                                              ORDER BY o.id DESC LIMIT ${options.earlier}::integer) e), '[]'::jsonb),
                'user', admin_user_ref(u) || jsonb_build_object(
                          'age', CASE WHEN u.birth_date IS NULL THEN NULL ELSE extract(year FROM age(u.birth_date))::integer END,
                          'gender', u.gender, 'country', u.country, 'verified', u.is_verified)) AS item
               FROM verifications v JOIN users u ON u.id = v.user_id
              WHERE ${WAITING}${after}
              ORDER BY v.id
              LIMIT ${options.limit}::integer`;
}

/**
 * Face checks waiting for a human, oldest first (verifications_review_queue_idx),
 * each with the person's approved photos and their last earlier checks. Also
 * how many wait in all (counted up to `cap`) and since when the longest has.
 * One statement; deleted accounts left out.
 */
export const adminFaceQueue = defineQuery(
  { name: 'faceChecks.queue', statements: 1 },
  async (
    db,
    options: { afterId?: string | null | undefined; limit: number; earlier: number; cap: number },
  ): Promise<{ rows: AdminQueueFaceRow[]; waiting: number; oldestAtMs: number | null }> => {
    const row = await one<{ items: unknown; waiting: number; oldest: string | null }>(
      db,
      sql`SELECT coalesce((SELECT jsonb_agg(q.item ORDER BY (q.item ->> 'id')::bigint) FROM (${adminFaceQueueStatement(options)}) q), '[]'::jsonb) AS items,
                 w.waiting, w.oldest
            FROM (SELECT count(s.sent)::integer AS waiting, ${msOf(sql`min(s.sent)`)} AS oldest
                    FROM (SELECT v.submitted_at AS sent FROM verifications v JOIN users u ON u.id = v.user_id
                           WHERE ${WAITING} ORDER BY v.id LIMIT ${options.cap}::integer) s) w`,
    );
    return { rows: z.array(queueFaceRow).parse(row.items), waiting: row.waiting, oldestAtMs: row.oldest === null ? null : Number(row.oldest) };
  },
);

/** The check whose clip the panel asks for: the account it belongs to and its status; null when it was never sent or the account is deleted. */
export const adminFaceClipOwner = defineQuery({ name: 'faceChecks.clipOwner', statements: 1 }, async (db, checkId: string) => {
  return maybeOne<{ userId: string; status: number }>(
    db,
    sql`SELECT v.user_id::text AS "userId", v.status
          FROM verifications v JOIN users u ON u.id = v.user_id
         WHERE v.id = ${checkId}::bigint AND v.submitted_at IS NOT NULL AND u.status NOT IN (7, 8)`,
  );
});

const decisionSchema = z.union([
  z.object({ outcome: z.enum(['missing', 'preparing', 'decided', 'expired', 'lapsed']) }),
  z.object({
    outcome: z.literal('done'),
    userId: id,
    /** The super like came with this yes. */
    gift: z.boolean(),
    /** A legal hold names the account: its files stay. */
    held: z.boolean(),
  }),
]);
export type FaceDecisionOutcome = z.infer<typeof decisionSchema>;

export interface FaceDecisionInput {
  checkId: string;
  adminId: number | null;
  /** The verifications.reject_reason code of a no; null: yes. */
  reason: number | null;
  /** A yes also brings the account's one super like, when it had none. */
  gift: boolean;
  /** The id of that super like's ledger row. */
  ledgerId: string;
}

/**
 * Decides a waiting check, once (`face_check_decide`). A yes gives the badge
 * only while the photo the clip was compared with is still the approved
 * main photo; otherwise the check lapses.
 */
export const adminDecideFaceCheck = defineQuery({ name: 'faceChecks.decide', statements: 1 }, async (db, input: FaceDecisionInput): Promise<FaceDecisionOutcome> => {
  const row = await one<{ out: unknown }>(
    db,
    sql`SELECT face_check_decide(${input.checkId}::bigint, ${input.adminId}::integer, ${input.reason}::smallint, ${input.gift}::boolean, ${input.ledgerId}::bigint) AS out`,
  );
  return decisionSchema.parse(row.out);
});
