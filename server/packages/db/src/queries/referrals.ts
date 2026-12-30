import { z } from 'zod';
import { execute, many, maybeOne, one, sql } from '../query.js';
import { msOf } from './adminShared.js';
import { adminUserRefRowSchema, type AdminUserRefRow } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * Invites (0050): an account's code and counts, a claim, the decision of a
 * pending claim, the daily sweep and the panel's reads. Codes stay codes
 * (referrals.status 1 pending, 2 rewarded, 3 refused, 4 expired;
 * refuse_reason 1-6 as the table comment lists them); ids are decimal text,
 * times epoch ms.
 */

/** The longest a claim waits after sign-up (claim_days) plus the longest it stays pending, with the sweep's lag: bounds the panel's reads on the primary key. */
const CLAIM_SPAN_DAYS = 30;
const DECIDED_SPAN_DAYS = 30 + 90 + 5;

// ─── The account's own invite ─────────────────────────────────────────────

export interface ReferralView {
  /** Null until the account first reads its invite. */
  code: string | null;
  invited: number;
  rewarded: number;
  /** Claims that may still bring the reward, as far as the account is told. */
  waiting: number;
  /** Rewards given within the cap's window. */
  recent: number;
  /** Once `cap` rewards lie in the window: when it has room for the next; else null. */
  roomAtMs: number | null;
  /** Whether this account claimed someone's code (once ever). */
  claimed: boolean;
}

/** What the view counts by: the days a claim may wait, and the most rewards in a window of days (`referral.settings`, REFERRAL_LIMITS.capWindowDays). */
export interface ReferralViewRules {
  pendingDays: number;
  cap: number;
  windowDays: number;
}

/**
 * The account's code, its counts (referrals_inviter_idx) and whether it was
 * invited itself: one statement. A claim by someone who had hidden the
 * account's number before they made it is counted nowhere (the account is
 * not told that they joined); a number hidden after the claim changes no
 * count (a count that falls would tell). For the same reason a refused claim
 * goes on waiting until it would have expired, unless the cap refused it:
 * the account sees its cap.
 */
export const referralView = defineQuery({ name: 'referrals.view', statements: 1 }, async (db, userId: string, rules: ReferralViewRules): Promise<ReferralView> => {
  const row = await one<{ code: string | null; invited: number; rewarded: number; waiting: number; recent: number; room_ms: string | null; claimed: boolean }>(
    db,
    sql`SELECT (SELECT c.code FROM referral_codes c WHERE c.user_id = ${userId}::bigint) AS code,
               n.invited, n.rewarded, n.waiting, cardinality(n.given)::int AS recent,
               ${msOf(sql`n.given[${rules.cap}::integer] + make_interval(days => ${rules.windowDays}::integer)`)} AS room_ms,
               EXISTS (SELECT 1 FROM referrals r WHERE r.invitee_id = ${userId}::bigint) AS claimed
          FROM (SELECT count(r.invitee_id)::int AS invited, (count(r.invitee_id) FILTER (WHERE r.status = 2))::int AS rewarded,
                       (count(r.invitee_id) FILTER (WHERE (r.status = 1 OR (r.status = 3 AND r.refuse_reason <> 4))
                                                      AND r.created_at > now() - make_interval(days => ${rules.pendingDays}::integer)))::int AS waiting,
                       coalesce(array_agg(r.decided_at ORDER BY r.decided_at DESC)
                                  FILTER (WHERE r.status = 2 AND r.decided_at > now() - make_interval(days => ${rules.windowDays}::integer)), '{}') AS given
                  FROM referrals r
                 WHERE r.inviter_id = ${userId}::bigint
                   AND NOT EXISTS (SELECT 1 FROM hidden_contacts h
                                    WHERE h.viewer_id = r.inviter_id AND h.owner_id = r.invitee_id AND h.created_at <= r.created_at)) n`,
  );
  return {
    code: row.code,
    invited: Number(row.invited),
    rewarded: Number(row.rewarded),
    waiting: Number(row.waiting),
    recent: Number(row.recent),
    roomAtMs: row.room_ms === null ? null : Number(row.room_ms),
    claimed: row.claimed,
  };
});

/**
 * The account's code made: the first candidate no account holds (the API
 * draws several). An account that got one meanwhile keeps it (returned as
 * it is). Null when every candidate is taken; a candidate taken by another
 * account at the same moment raises 23505 (the caller draws again).
 */
export const referralCodeCreate = defineQuery(
  { name: 'referrals.codeCreate', statements: 1 },
  async (db, userId: string, candidates: readonly string[]): Promise<string | null> => {
    const row = await maybeOne<{ code: string }>(
      db,
      sql`INSERT INTO referral_codes AS rc (user_id, code)
          SELECT ${userId}::bigint, t.c
            FROM unnest(${[...candidates]}::text[]) WITH ORDINALITY AS t(c, n)
           WHERE NOT EXISTS (SELECT 1 FROM referral_codes x WHERE x.code = t.c)
           ORDER BY t.n
           LIMIT 1
          ON CONFLICT (user_id) DO UPDATE SET code = rc.code
          RETURNING rc.code`,
    );
    return row?.code ?? null;
  },
);

// ─── A claim ──────────────────────────────────────────────────────────────

export type ReferralClaimOutcome = 'unknown' | 'self' | 'claimed' | 'too_late' | 'same_device' | 'pending';

export interface ReferralClaim {
  inviteeId: string;
  code: string;
  /** referral.settings.claim_days: the days after sign-up a code may be claimed. */
  claimDays: number;
  /** A device of the invitee's that the inviter used within these days makes the claim a refused one (reason 2). */
  sameDeviceDays: number;
}

/**
 * One claim in one statement: the code's account (unknown, or erased:
 * `unknown`), the account's own code (`self`, nothing stored), a claim
 * before (`claimed`; also when another claim wins the same moment), the
 * days after sign-up (`too_late`), then the row: refused with reason 2 when
 * one of the invitee's devices is one the inviter used in the last
 * `sameDeviceDays` days (`same_device`), else pending.
 */
export const referralClaim = defineQuery({ name: 'referrals.claim', statements: 1 }, async (db, c: ReferralClaim): Promise<ReferralClaimOutcome> => {
  const row = await one<{ verdict: ReferralClaimOutcome; inserted: boolean }>(
    db,
    sql`WITH inviter AS (
          SELECT rc.user_id FROM referral_codes rc JOIN users u ON u.id = rc.user_id
           WHERE rc.code = ${c.code}::text AND u.status NOT IN (7, 8)
        ), me AS (
          SELECT id_time(u.id) + make_interval(days => ${c.claimDays}::integer) > now() AS in_time
            FROM users u WHERE u.id = ${c.inviteeId}::bigint
        ), shared AS (
          SELECT 1 FROM devices mine
            JOIN devices theirs ON theirs.fingerprint_hash = mine.fingerprint_hash
            JOIN inviter i ON i.user_id = theirs.user_id
           WHERE mine.user_id = ${c.inviteeId}::bigint AND mine.fingerprint_hash IS NOT NULL
             AND (theirs.updated_at > now() - make_interval(days => ${c.sameDeviceDays}::integer)
                  OR id_time(theirs.id) > now() - make_interval(days => ${c.sameDeviceDays}::integer)
                  OR EXISTS (SELECT 1 FROM sessions s
                              WHERE s.device_id = theirs.id AND s.refreshed_at > now() - make_interval(days => ${c.sameDeviceDays}::integer)))
           LIMIT 1
        ), verdict AS (
          SELECT CASE
                   WHEN NOT EXISTS (SELECT 1 FROM inviter) THEN 'unknown'
                   WHEN (SELECT i.user_id FROM inviter i) = ${c.inviteeId}::bigint THEN 'self'
                   WHEN EXISTS (SELECT 1 FROM referrals r WHERE r.invitee_id = ${c.inviteeId}::bigint) THEN 'claimed'
                   WHEN NOT coalesce((SELECT m.in_time FROM me m), false) THEN 'too_late'
                   WHEN EXISTS (SELECT 1 FROM shared) THEN 'same_device'
                   ELSE 'pending'
                 END AS v
        ), ins AS (
          INSERT INTO referrals (invitee_id, inviter_id, status, refuse_reason, decided_at)
          SELECT ${c.inviteeId}::bigint, i.user_id,
                 CASE WHEN v.v = 'pending' THEN 1 ELSE 3 END,
                 CASE WHEN v.v = 'pending' THEN NULL ELSE 2 END,
                 CASE WHEN v.v = 'pending' THEN NULL ELSE now() END
            FROM inviter i, verdict v
           WHERE v.v IN ('pending', 'same_device')
          ON CONFLICT (invitee_id) DO NOTHING
          RETURNING 1
        )
        SELECT v.v AS verdict, EXISTS (SELECT 1 FROM ins) AS inserted FROM verdict v`,
  );
  if ((row.verdict === 'pending' || row.verdict === 'same_device') && !row.inserted) return 'claimed';
  return row.verdict;
});

// ─── The decision ─────────────────────────────────────────────────────────

/** A pending claim and what decides it, read under the claim's and the inviter's code row's locks. */
export interface PendingReferral {
  inviteeId: string;
  inviterId: string;
  createdAtMs: number;
  inviteeStatus: number;
  inviteeShadowbanned: boolean;
  inviteeVerified: boolean;
  /** The invitee has an approved photo. */
  inviteeApprovedPhoto: boolean;
  inviterStatus: number;
  inviterShadowbanned: boolean;
  /** The invitee has hidden the inviter's number: the inviter gets nothing and hears nothing. */
  inviterHidden: boolean;
}

const pendingRow = z.object({
  invitee_id: z.string(),
  inviter_id: z.string(),
  created_ms: z.coerce.number(),
  invitee_status: z.number().int(),
  invitee_shadow: z.boolean(),
  invitee_verified: z.boolean(),
  invitee_photo: z.boolean(),
  inviter_status: z.number().int(),
  inviter_shadow: z.boolean(),
  inviter_hidden: z.boolean(),
});

/**
 * The invitee's pending claim, locked with the inviter's code row (one
 * inviter's claims are decided one at a time, so the 30-day cap counts
 * what the one before rewarded). Null when there is none. Run it in the
 * deciding transaction.
 */
export const referralPendingLock = defineQuery({ name: 'referrals.pendingLock', statements: 1 }, async (tx, inviteeId: string): Promise<PendingReferral | null> => {
  const row = await maybeOne(
    tx,
    sql`SELECT r.invitee_id::text, r.inviter_id::text, ${msOf(sql`r.created_at`)} AS created_ms,
               iu.status AS invitee_status, iu.is_shadowbanned AS invitee_shadow, iu.is_verified AS invitee_verified,
               EXISTS (SELECT 1 FROM photos p WHERE p.user_id = r.invitee_id AND p.status = 3) AS invitee_photo,
               vu.status AS inviter_status, vu.is_shadowbanned AS inviter_shadow,
               EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.viewer_id = r.inviter_id AND h.owner_id = r.invitee_id) AS inviter_hidden
          FROM referrals r
          JOIN referral_codes c ON c.user_id = r.inviter_id
          JOIN users iu ON iu.id = r.invitee_id
          JOIN users vu ON vu.id = r.inviter_id
         WHERE r.invitee_id = ${inviteeId}::bigint AND r.status = 1
           FOR UPDATE OF r, c`,
  );
  if (!row) return null;
  const r = pendingRow.parse(row);
  return {
    inviteeId: r.invitee_id,
    inviterId: r.inviter_id,
    createdAtMs: r.created_ms,
    inviteeStatus: r.invitee_status,
    inviteeShadowbanned: r.invitee_shadow,
    inviteeVerified: r.invitee_verified,
    inviteeApprovedPhoto: r.invitee_photo,
    inviterStatus: r.inviter_status,
    inviterShadowbanned: r.inviter_shadow,
    inviterHidden: r.inviter_hidden,
  };
});

/**
 * Rewards the inviter got in the last `windowDays` days (decided then; the
 * claims are read from referrals_inviter_idx back to the longest a claim
 * can wait). Read after {@link referralPendingLock}, in the same
 * transaction, so it sees what the inviter's previous decision committed.
 */
export const referralRecentRewards = defineQuery(
  { name: 'referrals.recentRewards', statements: 1 },
  async (tx, inviterId: string, windowDays: number): Promise<number> => {
    const row = await one<{ n: number }>(
      tx,
      sql`SELECT count(r.invitee_id)::int AS n FROM referrals r
           WHERE r.inviter_id = ${inviterId}::bigint
             AND r.created_at > now() - make_interval(days => ${windowDays + DECIDED_SPAN_DAYS}::integer)
             AND r.status = 2 AND r.decided_at > now() - make_interval(days => ${windowDays}::integer)`,
    );
    return Number(row.n);
  },
);

/** A pending claim decided: 2 rewarded, 3 refused (with its reason), 4 expired. False when it was no longer pending. */
export const referralDecide = defineQuery(
  { name: 'referrals.decide', statements: 1 },
  async (tx, inviteeId: string, status: 2 | 3 | 4, refuseReason: number | null): Promise<boolean> => {
    const n = await execute(
      tx,
      sql`UPDATE referrals SET status = ${status}::smallint, refuse_reason = ${refuseReason}::smallint, decided_at = now()
           WHERE invitee_id = ${inviteeId}::bigint AND status = 1`,
    );
    return n === 1;
  },
);

// ─── The sweep ────────────────────────────────────────────────────────────

/** Pending claims of accounts that were deleted or erased (status 7, 8): refused with reason 5. Answers the invitees. */
export const referralRefuseLeft = defineQuery({ name: 'referrals.refuseLeft', statements: 1 }, async (db, limit: number): Promise<string[]> => {
  const rows = await many<{ id: string }>(
    db,
    sql`UPDATE referrals r SET status = 3, refuse_reason = 5, decided_at = now()
          FROM (SELECT x.invitee_id FROM referrals x JOIN users u ON u.id = x.invitee_id
                 WHERE x.status = 1 AND u.status IN (7, 8)
                 ORDER BY x.created_at
                 LIMIT ${limit}::integer
                   FOR UPDATE OF x SKIP LOCKED) d
         WHERE r.invitee_id = d.invitee_id AND r.status = 1
     RETURNING r.invitee_id::text AS id`,
  );
  return rows.map((r) => r.id);
});

/** Pending claims made more than `pendingDays` days ago (referrals_pending_idx): expired. Answers the invitees. */
export const referralExpire = defineQuery({ name: 'referrals.expire', statements: 1 }, async (db, pendingDays: number, limit: number): Promise<string[]> => {
  const rows = await many<{ id: string }>(
    db,
    sql`UPDATE referrals r SET status = 4, decided_at = now()
          FROM (SELECT x.invitee_id FROM referrals x
                 WHERE x.status = 1 AND x.created_at < now() - make_interval(days => ${pendingDays}::integer)
                 ORDER BY x.created_at
                 LIMIT ${limit}::integer
                   FOR UPDATE SKIP LOCKED) d
         WHERE r.invitee_id = d.invitee_id AND r.status = 1
     RETURNING r.invitee_id::text AS id`,
  );
  return rows.map((r) => r.id);
});

/** Where a page of pending claims ended: the claim's time as PostgreSQL wrote it (microseconds kept) and the invitee. */
export interface ReferralCursor {
  at: string;
  id: string;
}

/**
 * Pending claims whose invitee looks qualified now (active or paused, not
 * shadowbanned, an approved photo; verified too when `verified`), oldest
 * first after `afterMs`/`afterId` (keyset): the sweep queues a check of
 * each, which decides it under the locks.
 */
export const referralQualifiedPending = defineQuery(
  { name: 'referrals.qualifiedPending', statements: 1 },
  async (db, opts: { verified: boolean; after: ReferralCursor | null; limit: number }): Promise<{ inviteeId: string; cursor: ReferralCursor }[]> => {
    const after = opts.after;
    const rows = await many<{ id: string; at: string }>(
      db,
      sql`SELECT r.invitee_id::text AS id, r.created_at::text AS at
            FROM referrals r JOIN users u ON u.id = r.invitee_id
           WHERE r.status = 1
             AND ${after === null ? sql`true` : sql`(r.created_at, r.invitee_id) > (${after.at}::timestamptz, ${after.id}::bigint)`}
             AND u.status IN (3, 4) AND NOT u.is_shadowbanned
             AND (NOT ${opts.verified}::boolean OR u.is_verified)
             AND EXISTS (SELECT 1 FROM photos p WHERE p.user_id = r.invitee_id AND p.status = 3)
           ORDER BY r.created_at, r.invitee_id
           LIMIT ${opts.limit}::integer`,
    );
    return rows.map((r) => ({ inviteeId: r.id, cursor: { at: r.at, id: r.id } }));
  },
);

// ─── The panel ────────────────────────────────────────────────────────────

export interface ReferralDayCount {
  /** `YYYY-MM-DD` (UTC). */
  day: string;
  /** `claimed`: made that day; `decided`: decided that day with `status` (and `reason` when refused). */
  kind: 'claimed' | 'decided';
  status: number | null;
  reason: number | null;
  n: number;
}

/**
 * The claims made and decided on each UTC day of `[fromMs, toMs)`, by
 * status and reason. Bounded on the primary key: an invitee signs up at most
 * 30 days before its claim, and a claim is decided within 125 days of it.
 */
export const referralDailyCounts = defineQuery(
  { name: 'referrals.dailyCounts', statements: 1 },
  async (db, fromMs: number, toMs: number): Promise<ReferralDayCount[]> => {
    const rows = await many<{ day: string; kind: 'claimed' | 'decided'; status: number | null; reason: number | null; n: number }>(
      db,
      sql`WITH b AS (
            SELECT to_timestamp(${fromMs}::double precision / 1000) AS lo, to_timestamp(${toMs}::double precision / 1000) AS hi
          ), r AS (
            SELECT x.created_at, x.decided_at, x.status, x.refuse_reason
              FROM referrals x, b
             WHERE x.invitee_id >= id_floor(b.lo - make_interval(days => ${CLAIM_SPAN_DAYS + DECIDED_SPAN_DAYS}::integer))
               AND x.invitee_id < id_floor(b.hi)
          )
          SELECT to_char((r.created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, 'claimed' AS kind,
                 NULL::smallint AS status, NULL::smallint AS reason, count(r.status)::int AS n
            FROM r, b WHERE r.created_at >= b.lo AND r.created_at < b.hi
           GROUP BY 1
          UNION ALL
          SELECT to_char((r.decided_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD'), 'decided', r.status, r.refuse_reason, count(r.status)::int
            FROM r, b WHERE r.decided_at >= b.lo AND r.decided_at < b.hi
           GROUP BY 1, 3, 4
           ORDER BY 1, 2`,
    );
    return rows.map((r) => ({ day: r.day, kind: r.kind, status: r.status === null ? null : Number(r.status), reason: r.reason === null ? null : Number(r.reason), n: Number(r.n) }));
  },
);

export interface TopInviterRow {
  user: AdminUserRefRow;
  invited: number;
  rewarded: number;
}

/** The inviters whose codes were claimed most in `[fromMs, toMs)` (then rewarded most), with how many of those claims were rewarded. */
export const referralTopInviters = defineQuery(
  { name: 'referrals.topInviters', statements: 1 },
  async (db, fromMs: number, toMs: number, limit: number): Promise<TopInviterRow[]> => {
    const rows = await many<{ r: unknown; invited: number; rewarded: number }>(
      db,
      sql`WITH b AS (
            SELECT to_timestamp(${fromMs}::double precision / 1000) AS lo, to_timestamp(${toMs}::double precision / 1000) AS hi
          ), t AS (
            SELECT x.inviter_id, count(x.invitee_id)::int AS invited, (count(x.invitee_id) FILTER (WHERE x.status = 2))::int AS rewarded
              FROM referrals x, b
             WHERE x.invitee_id >= id_floor(b.lo - make_interval(days => ${CLAIM_SPAN_DAYS + 1}::integer))
               AND x.invitee_id < id_floor(b.hi)
               AND x.created_at >= b.lo AND x.created_at < b.hi
             GROUP BY x.inviter_id
             ORDER BY invited DESC, rewarded DESC, x.inviter_id
             LIMIT ${limit}::integer
          )
          SELECT admin_user_ref(u) AS r, t.invited, t.rewarded
            FROM t JOIN users u ON u.id = t.inviter_id
           ORDER BY t.invited DESC, t.rewarded DESC, t.inviter_id`,
    );
    return rows.map((row) => ({ user: adminUserRefRowSchema.parse(row.r), invited: Number(row.invited), rewarded: Number(row.rewarded) }));
  },
);

export interface UserReferralRow {
  /** False for an account that does not exist or is erased. */
  found: boolean;
  code: string | null;
  invitedBy: { user: AdminUserRefRow; status: number; reason: number | null; claimedAtMs: number; decidedAtMs: number | null } | null;
  invited: number;
  rewarded: number;
}

const invitedByRow = z.object({
  user: adminUserRefRowSchema,
  status: z.number().int(),
  reason: z.number().int().nullable(),
  claimedAtMs: z.number(),
  decidedAtMs: z.number().nullable(),
});

/** A person's invite as the panel's user page shows it: their code, whose code they claimed, and their counts. */
export const adminUserReferral = defineQuery({ name: 'referrals.adminUser', statements: 1 }, async (db, userId: string): Promise<UserReferralRow> => {
  const row = await one<{ found: boolean; code: string | null; invited_by: unknown; invited: number; rewarded: number }>(
    db,
    sql`SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId}::bigint AND u.status <> 8) AS found,
               (SELECT c.code FROM referral_codes c WHERE c.user_id = ${userId}::bigint) AS code,
               (SELECT jsonb_build_object('user', admin_user_ref(u), 'status', r.status, 'reason', r.refuse_reason,
                                          'claimedAtMs', ${msOf(sql`r.created_at`)}, 'decidedAtMs', ${msOf(sql`r.decided_at`)})
                  FROM referrals r JOIN users u ON u.id = r.inviter_id
                 WHERE r.invitee_id = ${userId}::bigint) AS invited_by,
               n.invited, n.rewarded
          FROM (SELECT count(r.invitee_id)::int AS invited, (count(r.invitee_id) FILTER (WHERE r.status = 2))::int AS rewarded
                  FROM referrals r WHERE r.inviter_id = ${userId}::bigint) n`,
  );
  return {
    found: row.found,
    code: row.code,
    invitedBy: row.invited_by === null ? null : invitedByRow.parse(row.invited_by),
    invited: Number(row.invited),
    rewarded: Number(row.rewarded),
  };
});
