import { z } from 'zod';
import { maybeOne, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';
import { adminEpochMs, adminIdText, adminUserKept, msOf } from './adminShared.js';
import { adminUserRefRowSchema, type Found } from './adminUsers.js';

/**
 * A person's conversations in the admin panel (`/v1/admin/users/{id}/chats*`):
 * every match the person is in, in any state, newest first, and a page of
 * one conversation's stored messages. Both are pure reads, one statement
 * each; the API adds the messages still in the write-behind stream, and
 * answers either only to an admin with a pass ({@link adminChatPassUntil}).
 *
 * - The list reads the person's matches from `matches_pair_key` (user_lo)
 *   and `matches_hi_idx` (user_hi), keyset-paged by the match id; per row
 *   of the page only: the newest message id, a count of messages bounded at
 *   101, the stored ids at or above `since` (the oldest message the API
 *   read from the stream: which of those are stored already), the holds,
 *   the visibility rule each way and the other person.
 * - The page is a keyset range on the messages primary key (`limit + 1`
 *   rows, newest first, returned ascending), each message with the id of
 *   the unsend that took it back (`messages_unsent_ref_idx`), and the
 *   shadowban records of both people (`moderation_actions_user_idx`); the
 *   conversation's summary on the newest page only.
 *
 * People are raw ids here; the API names them by public id.
 */

const id = adminIdText;
const epochMs = adminEpochMs;

export const adminChatRowSchema = z.object({
  id,
  other: adminUserRefRowSchema,
  /** The person's side of the match: 1 user_lo, 2 user_hi. */
  side: z.union([z.literal(1), z.literal(2)]),
  state: z.number().int().min(1).max(5),
  source: z.number().int().min(1).max(4),
  endedAtMs: epochMs.nullable(),
  /** matches.ended_by: 1 user_lo, 2 user_hi, 3 system. */
  endedBy: z.number().int().min(1).max(3).nullable(),
  /** The newest stored message of any kind. */
  lastId: id.nullable(),
  /** Stored messages other than reactions and unsends, counted up to 101. */
  count: z.number().int().min(0).max(101),
  /** The stored ones (of those counted) at or above `since`, newest first, up to 101; empty without `since`. */
  storedSince: z.array(id).max(101),
  /** An active hold on the match or on either person. */
  held: z.boolean(),
  /** A complaint of one of the two about the other names the match. */
  reported: z.boolean(),
  subjectSeesOther: z.boolean(),
  otherSeesSubject: z.boolean(),
});
export type AdminChatRow = z.infer<typeof adminChatRowSchema>;

/** Messages counted per conversation before the count stops. */
export const ADMIN_CHAT_COUNT_CAP = 100;

/**
 * One conversation as the chats list shows it (p: the match with other_id;
 * o: the other person's users row). `since`: the oldest id of the messages
 * the API read from the write-behind stream, or null when it read none.
 */
const chatSummarySql = (subject: string, since: string | null) => sql`jsonb_build_object(
  'id', p.id::text,
  'other', admin_user_ref(o),
  'side', CASE WHEN p.user_lo = ${subject}::bigint THEN 1 ELSE 2 END,
  'state', p.state,
  'source', p.source,
  'endedAtMs', ${msOf(sql`p.ended_at`)},
  'endedBy', p.ended_by,
  'lastId', (SELECT y.id::text FROM messages y WHERE y.match_id = p.id ORDER BY y.id DESC LIMIT 1),
  'count', cardinality(ARRAY(SELECT 1 FROM messages y WHERE y.match_id = p.id AND y.kind NOT IN (7, 8) LIMIT ${ADMIN_CHAT_COUNT_CAP + 1}::integer)),
  'storedSince', ${
    since === null
      ? sql`'[]'::jsonb`
      : sql`to_jsonb(ARRAY(SELECT y.id::text FROM messages y
                            WHERE y.match_id = p.id AND y.id >= ${since}::bigint AND y.kind NOT IN (7, 8)
                            ORDER BY y.id DESC LIMIT ${ADMIN_CHAT_COUNT_CAP + 1}::integer))`
  },
  'held', legal_hold_active(p.user_lo, p.id) OR legal_hold_active(p.user_hi, NULL),
  'reported', EXISTS (SELECT 1 FROM reports r WHERE r.target_id IN (p.user_lo, p.user_hi) AND r.match_id = p.id),
  'subjectSeesOther', can_see(${subject}::bigint, o.id, 2),
  'otherSeesSubject', can_see(o.id, ${subject}::bigint, 2))`;

const matchColumns = sql`m.id, m.user_lo, m.user_hi, m.state, m.source, m.ended_at, m.ended_by`;

export interface AdminUserChatsOptions {
  beforeId: string | null;
  /** The page size + 1. */
  limit: number;
  /** The oldest message id read from the write-behind stream (null: none). */
  since?: string | null;
}

/** The list's statement (exported for the plan checks of the tests). */
export function adminUserChatsStatement(userId: string, options: AdminUserChatsOptions): SqlFragment {
  const before = options.beforeId ? sql` AND m.id < ${options.beforeId}::bigint` : sql``;
  return sql`SELECT ${adminUserKept(userId)} AS found,
                    coalesce((SELECT jsonb_agg(${chatSummarySql(userId, options.since ?? null)} ORDER BY p.id DESC)
                                FROM (SELECT ${matchColumns}, m.user_hi AS other_id
                                        FROM matches m WHERE m.user_lo = ${userId}::bigint${before}
                                      UNION ALL
                                      SELECT ${matchColumns}, m.user_lo
                                        FROM matches m WHERE m.user_hi = ${userId}::bigint${before}
                                       ORDER BY id DESC
                                       LIMIT ${options.limit}::integer) p
                                JOIN users o ON o.id = p.other_id), '[]'::jsonb) AS items`;
}

/** Every conversation of the person, newest first, `limit` rows before `beforeId`; `found` false for no account or a purged one. */
export const adminUserChats = defineQuery(
  { name: 'adminChats.list', statements: 1 },
  async (db, userId: string, options: AdminUserChatsOptions): Promise<Found<AdminChatRow[]>> => {
    const row = await one<{ found: boolean; items: unknown }>(db, adminUserChatsStatement(userId, options));
    return { found: row.found, value: z.array(adminChatRowSchema).parse(row.items) };
  },
);

/** A stored message as the page reads it, with the id of the unsend that took it back. */
export interface AdminChatStoredRow {
  id: string;
  senderId: string;
  refId: string | null;
  kind: number;
  flags: number;
  body: string | null;
  unsendId: string | null;
}

/** A shadowban record of either person: from when, until when (null: still standing). */
export interface AdminChatShadowRow {
  userId: string;
  startsAtMs: number;
  endsAtMs: number | null;
}

const storedTuple = z.tuple([id, id, id.nullable(), z.number().int().min(1).max(8), z.number().int(), z.string().nullable(), id.nullable()]);
const shadowTuple = z.tuple([id, epochMs, epochMs.nullable()]);

export interface AdminUserChatPageInput {
  userId: string;
  conversationId: string;
  beforeId: string | null;
  /** The page size + 1. */
  limit: number;
  /** The oldest of the conversation's messages read from the write-behind stream (null: none). */
  since?: string | null;
}

export interface AdminUserChatPage {
  found: boolean;
  /** The person is in the match. */
  matched: boolean;
  /** The newest page's (no `beforeId`) only; null on an older page and for a match the person is not in. */
  conversation: AdminChatRow | null;
  /** Newest first is how they were read; returned oldest first. */
  rows: AdminChatStoredRow[];
  shadows: AdminChatShadowRow[];
}

/** The page's statement (exported for the plan checks of the tests). */
export function adminUserChatPageStatement(q: AdminUserChatPageInput): SqlFragment {
  const before = q.beforeId ? sql` AND y.id < ${q.beforeId}::bigint` : sql``;
  return sql`WITH p AS (
               SELECT ${matchColumns},
                      CASE WHEN m.user_lo = ${q.userId}::bigint THEN m.user_hi ELSE m.user_lo END AS other_id
                 FROM matches m
                WHERE m.id = ${q.conversationId}::bigint AND (m.user_lo = ${q.userId}::bigint OR m.user_hi = ${q.userId}::bigint)
             )
             SELECT ${adminUserKept(q.userId)} AS found,
                    EXISTS (SELECT 1 FROM p) AS matched,
                    ${q.beforeId ? sql`NULL::jsonb` : sql`(SELECT ${chatSummarySql(q.userId, q.since ?? null)} FROM p JOIN users o ON o.id = p.other_id)`} AS conversation,
                    CASE WHEN EXISTS (SELECT 1 FROM p) THEN
                      (SELECT coalesce(jsonb_agg(jsonb_build_array(
                                r.id::text, r.sender_id::text, r.ref_id::text, r.kind, r.flags, r.body,
                                CASE WHEN r.kind <> 8 THEN
                                  (SELECT u.id::text FROM messages u
                                    WHERE u.match_id = ${q.conversationId}::bigint AND u.kind = 8 AND u.ref_id = r.id AND u.sender_id = r.sender_id
                                      -- Minted after its target (a minute of clock slack): older partitions are skipped.
                                      AND u.id > r.id - (60000::bigint << 22)
                                    ORDER BY u.id LIMIT 1)
                                END) ORDER BY r.id), '[]'::jsonb)
                         FROM (SELECT y.id, y.sender_id, y.ref_id, y.kind, y.flags, y.body
                                 FROM messages y
                                WHERE y.match_id = ${q.conversationId}::bigint${before}
                                ORDER BY y.id DESC
                                LIMIT ${q.limit}::integer) r)
                    END AS rows,
                    (SELECT coalesce(jsonb_agg(jsonb_build_array(a.user_id::text, ${msOf(sql`a.starts_at`)}, ${msOf(sql`least(a.revoked_at, a.ends_at)`)}) ORDER BY a.id), '[]'::jsonb)
                       FROM p, moderation_actions a
                      WHERE a.user_id IN (p.user_lo, p.user_hi) AND a.kind = 4) AS shadows`;
}

/** One page of a conversation of the person, for the admin; nothing is written. */
export const adminUserChatPage = defineQuery({ name: 'adminChats.page', statements: 1 }, async (db, q: AdminUserChatPageInput): Promise<AdminUserChatPage> => {
  const row = await one<{ found: boolean; matched: boolean; conversation: unknown; rows: unknown; shadows: unknown }>(db, adminUserChatPageStatement(q));
  const conversation = row.conversation === null ? null : adminChatRowSchema.parse(row.conversation);
  const rows = z
    .array(storedTuple)
    .parse(row.rows ?? [])
    .map(([mid, senderId, refId, kind, flags, body, unsendId]) => ({ id: mid, senderId, refId, kind, flags, body, unsendId }));
  const shadows = z
    .array(shadowTuple)
    .parse(row.shadows ?? [])
    .map(([userId, startsAtMs, endsAtMs]) => ({ userId, startsAtMs, endsAtMs }));
  return { found: row.found, matched: row.matched, conversation, rows, shadows };
});

/** A photo or voice message of a conversation the person is in, for its file (one statement). */
export const adminUserChatMedia = defineQuery(
  { name: 'adminChats.media', statements: 1 },
  async (db, q: { userId: string; conversationId: string; messageId: string }): Promise<{ matched: boolean; stored: Pick<AdminChatStoredRow, 'refId' | 'kind' | 'flags' | 'body'> | null }> => {
    const row = await one<{ matched: boolean; stored: unknown }>(
      db,
      sql`WITH p AS (
            SELECT m.id FROM matches m
             WHERE m.id = ${q.conversationId}::bigint AND (m.user_lo = ${q.userId}::bigint OR m.user_hi = ${q.userId}::bigint)
          )
          SELECT EXISTS (SELECT 1 FROM p) AS matched,
                 (SELECT jsonb_build_object('refId', y.ref_id::text, 'kind', y.kind, 'flags', y.flags, 'body', y.body)
                    FROM p JOIN messages y ON y.match_id = p.id
                   WHERE y.match_id = ${q.conversationId}::bigint AND y.id = ${q.messageId}::bigint) AS stored`,
    );
    return { matched: row.matched, stored: row.stored === null ? null : z.object({ refId: id.nullable(), kind: z.number().int(), flags: z.number().int(), body: z.string().nullable() }).parse(row.stored) };
  },
);

// ─── Message requests ─────────────────────────────────────────────────────

export const adminChatRequestRowSchema = z.object({
  id,
  /** 1: the person sent it; 2: the person received it. */
  direction: z.union([z.literal(1), z.literal(2)]),
  other: adminUserRefRowSchema,
  /** message_requests.status: 1 pending, 2 accepted, 3 declined, 4 expired, 5 withdrawn. */
  status: z.number().int().min(1).max(5),
  decidedAtMs: epochMs.nullable(),
  /** The conversation an accepted request opened (null once that match is gone). */
  matchId: id.nullable(),
  body: z.string(),
});
export type AdminChatRequestRow = z.infer<typeof adminChatRequestRowSchema>;

export interface AdminUserChatRequestsOptions {
  beforeId: string | null;
  /** The page size + 1. */
  limit: number;
}

/**
 * The person's message requests both ways, newest first (one statement):
 * the sent ones from `message_requests_from_idx` (from_id, id), the received
 * ones from `message_requests_to_idx` (to_id), each side `limit` rows below
 * `beforeId`, then the newest `limit` of both. Exported for the plan checks.
 */
export function adminUserChatRequestsStatement(userId: string, options: AdminUserChatRequestsOptions): SqlFragment {
  const before = options.beforeId ? sql` AND x.id < ${options.beforeId}::bigint` : sql``;
  const columns = sql`x.id, x.status, x.decided_at, x.match_id, x.body`;
  return sql`SELECT ${adminUserKept(userId)} AS found,
                    coalesce((SELECT jsonb_agg(jsonb_build_object(
                                'id', r.id::text,
                                'direction', r.direction,
                                'other', admin_user_ref(o),
                                'status', r.status,
                                'decidedAtMs', ${msOf(sql`r.decided_at`)},
                                'matchId', r.match_id::text,
                                'body', message_request_text(r.id, r.body)) ORDER BY r.id DESC)
                                FROM (SELECT * FROM (
                                        (SELECT ${columns}, 1 AS direction, x.to_id AS other_id
                                           FROM message_requests x WHERE x.from_id = ${userId}::bigint${before}
                                          ORDER BY x.id DESC LIMIT ${options.limit}::integer)
                                        UNION ALL
                                        (SELECT ${columns}, 2, x.from_id
                                           FROM message_requests x WHERE x.to_id = ${userId}::bigint${before}
                                          ORDER BY x.id DESC LIMIT ${options.limit}::integer)) b
                                       ORDER BY b.id DESC
                                       LIMIT ${options.limit}::integer) r
                                JOIN users o ON o.id = r.other_id), '[]'::jsonb) AS items`;
}

/** Every message request the person sent or received, newest first, `limit` rows before `beforeId`; nothing is written. */
export const adminUserChatRequests = defineQuery(
  { name: 'adminChats.requests', statements: 1 },
  async (db, userId: string, options: AdminUserChatRequestsOptions): Promise<Found<AdminChatRequestRow[]>> => {
    const row = await one<{ found: boolean; items: unknown }>(db, adminUserChatRequestsStatement(userId, options));
    return { found: row.found, value: z.array(adminChatRequestRowSchema).parse(row.items) };
  },
);

// ─── The pass ─────────────────────────────────────────────────────────────

/** audit_log.action of the row that opens a person's chats to the admin who wrote it. */
const VIEW_CHATS = 'user.view_chats';

/**
 * Until when an admin may read a person's chats (null: closed): `minutes`
 * from their own newest `user.view_chats` row about that person. The row is
 * the pass, so nobody reads without leaving it (audit_log_target_idx, the
 * newest partition only).
 */
export const adminChatPassUntil = defineQuery(
  { name: 'adminChats.passUntil', statements: 1 },
  async (db, adminId: number, userId: string, minutes: number): Promise<number | null> => {
    const row = await one<{ until_ms: string | null }>(
      db,
      sql`SELECT ${msOf(sql`id_time(max(a.id)) + make_interval(mins => ${minutes}::integer)`)}::text AS until_ms
            FROM audit_log a
           WHERE a.target_type = 1 AND a.target_id = ${userId}::bigint AND a.admin_id = ${adminId}::integer AND a.action = ${VIEW_CHATS}
             AND a.id > id_floor(now() - make_interval(mins => ${minutes}::integer))`,
    );
    return row.until_ms === null ? null : Number(row.until_ms);
  },
);

const passSource = z.object({
  id,
  /** reports.reason, or support_tickets.category. */
  code: z.number().int(),
  atMs: epochMs,
  open: z.boolean(),
});
export type AdminChatPassSource = z.infer<typeof passSource>;

/** A complaint or a support request that is open, or closed within the last `days`. */
const reportOpens = (days: number) => sql`(r.status IN (1, 2) OR r.resolved_at > now() - make_interval(days => ${days}::integer))`;
const ticketOpens = (days: number) => sql`(t.status <> 3 OR t.closed_at > now() - make_interval(days => ${days}::integer))`;

/** A request the person began themselves. One the team began opens nothing: writing to somebody must not be a way into their chats. */
const theirTicket = sql`NOT coalesce((SELECT m.author_admin IS NOT NULL FROM support_messages m WHERE m.ticket_id = t.id AND m.kind = 1 ORDER BY m.id LIMIT 1), false)`;

/** What opens a person's chats: complaints about them and requests of theirs, newest first, up to `limit` each (`reports_target_idx`, `support_tickets_user_idx`). */
export const adminChatPassSources = defineQuery(
  { name: 'adminChats.passSources', statements: 1 },
  async (db, userId: string, options: { closedDays: number; limit: number }): Promise<Found<{ reports: AdminChatPassSource[]; tickets: AdminChatPassSource[] }>> => {
    const row = await one<{ found: boolean; reports: unknown; tickets: unknown }>(
      db,
      sql`SELECT ${adminUserKept(userId)} AS found,
                 coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id::text, 'code', x.reason, 'atMs', ${msOf(sql`id_time(x.id)`)}, 'open', x.open) ORDER BY x.id DESC)
                             FROM (SELECT r.id, r.reason, r.status IN (1, 2) AS open FROM reports r
                                    WHERE r.target_id = ${userId}::bigint AND ${reportOpens(options.closedDays)}
                                    ORDER BY r.id DESC LIMIT ${options.limit}::integer) x), '[]'::jsonb) AS reports,
                 coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id::text, 'code', x.category, 'atMs', ${msOf(sql`id_time(x.id)`)}, 'open', x.open) ORDER BY x.id DESC)
                             FROM (SELECT t.id, t.category, t.status <> 3 AS open FROM support_tickets t
                                    WHERE t.user_id = ${userId}::bigint AND ${ticketOpens(options.closedDays)} AND ${theirTicket}
                                    ORDER BY t.id DESC LIMIT ${options.limit}::integer) x), '[]'::jsonb) AS tickets`,
    );
    return { found: row.found, value: { reports: z.array(passSource).parse(row.reports), tickets: z.array(passSource).parse(row.tickets) } };
  },
);

/** Whether one complaint is about this person, or one support request theirs, and still opens their chats. */
export const adminChatPassSourceFits = defineQuery(
  { name: 'adminChats.passSourceFits', statements: 1 },
  async (db, userId: string, source: { kind: 'report' | 'ticket'; id: string }, closedDays: number): Promise<'missing' | 'closed' | 'fits'> => {
    const row = await maybeOne<{ fits: boolean }>(
      db,
      source.kind === 'report'
        ? sql`SELECT ${reportOpens(closedDays)} AS fits FROM reports r WHERE r.id = ${source.id}::bigint AND r.target_id = ${userId}::bigint`
        : sql`SELECT ${ticketOpens(closedDays)} AS fits FROM support_tickets t WHERE t.id = ${source.id}::bigint AND t.user_id = ${userId}::bigint AND ${theirTicket}`,
    );
    if (!row) return 'missing';
    return row.fits ? 'fits' : 'closed';
  },
);
