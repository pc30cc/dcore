import { z } from 'zod';
import { many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, adminUserKept, msOf } from './adminShared.js';
import { adminLastPurchaseRowSchema, adminLastPurchaseSql, adminPersonRowSchema, adminPersonRowSql, adminUserRefRowSchema, type AdminLastPurchaseRow, type AdminPersonRow } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * The admin panel's support area: the inbox views, a request's page, its
 * messages and notes, replies, notes and changes, saved replies, tags, the
 * agents, the user page's tab. Every list is a keyset page of one index of
 * 0041 (no OFFSET, no count); a write is one statement in the caller's
 * transaction, which writes its audit row.
 */

const id = adminIdText;
const epochMs = adminEpochMs;

/** What an inbox row and a reply's answer show of the newest message (characters). */
export const SUPPORT_PREVIEW_CHARS = 160;

/** Time to the microsecond, as text (the keyset cursors of the time-ordered views). */
const exactTime = (column: SqlFragment) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * A request as the inbox shows it (t: support_tickets, u: its users row, lm:
 * the newest message, never a note). `preview` and `staff` may be given
 * instead (a reply written in the same statement, which a lateral read of
 * the same statement does not see). `waitingSinceMs`: of an open request,
 * the person's first message no answer followed.
 */
function summarySql(t: SqlFragment, last?: { preview: SqlFragment; staff: SqlFragment }): SqlFragment {
  const preview = last?.preview ?? sql`(SELECT left(m.body, ${SUPPORT_PREVIEW_CHARS}::integer) FROM support_messages m WHERE m.ticket_id = ${t}.id AND m.kind = 1 ORDER BY m.id DESC LIMIT 1)`;
  const staff = last?.staff ?? sql`(SELECT m.author_admin IS NOT NULL FROM support_messages m WHERE m.ticket_id = ${t}.id AND m.kind = 1 ORDER BY m.id DESC LIMIT 1)`;
  return sql`jsonb_build_object(
    'id', ${t}.id::text, 'user', admin_user_ref(u), 'test', (u.flags & 1) <> 0,
    'category', ${t}.category, 'subject', ${t}.subject,
    'preview', coalesce(${preview}, ''), 'lastFromStaff', coalesce(${staff}, false),
    'status', ${t}.status, 'assignee', ${adminRefSql(sql`${t}.assigned_to`)}, 'tags', to_jsonb(${t}.tags),
    'store', ${t}.store, 'locale', ${t}.locale,
    'createdAtMs', ${msOf(sql`id_time(${t}.id)`)}, 'lastMessageAtMs', ${msOf(sql`${t}.last_message_at`)},
    'dueAtMs', ${msOf(sql`${t}.due_at`)}, 'closedAtMs', ${msOf(sql`${t}.closed_at`)},
    'waitingSinceMs', CASE WHEN ${t}.status = 1 THEN (
      SELECT ${msOf(sql`id_time(m.id)`)} FROM support_messages m
       WHERE m.ticket_id = ${t}.id AND m.kind = 1 AND m.author_admin IS NULL
         AND m.id > coalesce((SELECT a.id FROM support_messages a WHERE a.ticket_id = ${t}.id AND a.kind = 1 AND a.author_admin IS NOT NULL ORDER BY a.id DESC LIMIT 1), 0)
       ORDER BY m.id LIMIT 1) END,
    'closedReason', ${t}.closed_reason, 'rev', ${t}.rev)`;
}

const ticketRow = z.object({
  id,
  user: adminUserRefRowSchema,
  test: z.boolean(),
  category: z.number().int(),
  subject: z.string().nullable(),
  preview: z.string(),
  lastFromStaff: z.boolean(),
  status: z.number().int(),
  assignee: adminRefRow.nullable(),
  tags: z.array(z.number().int()),
  store: z.number().int().nullable(),
  locale: z.string().nullable(),
  createdAtMs: epochMs,
  lastMessageAtMs: epochMs,
  dueAtMs: epochMs.nullable(),
  waitingSinceMs: epochMs.nullable(),
  closedAtMs: epochMs.nullable(),
  closedReason: z.number().int().nullable(),
  rev: z.number().int(),
});
export type AdminTicketRow = z.infer<typeof ticketRow>;

const messageSql = (m: SqlFragment) => sql`jsonb_build_object(
  'id', ${m}.id::text, 'kind', ${m}.kind, 'staff', ${m}.author_admin IS NOT NULL,
  'admin', ${adminRefSql(sql`${m}.author_admin`)}, 'body', ${m}.body, 'atMs', ${msOf(sql`id_time(${m}.id)`)})`;

const messageRow = z.object({ id, kind: z.number().int(), staff: z.boolean(), admin: adminRefRow.nullable(), body: z.string(), atMs: epochMs });
export type AdminTicketMessageRow = z.infer<typeof messageRow>;

// ─── The inbox ────────────────────────────────────────────────────────────

export type AdminTicketListView = 'queue' | 'mine' | 'unassigned' | 'waiting' | 'closed';

/** The cursor of a view: the time its order reads (microseconds, UTC) and the id. */
export interface AdminTicketCursor {
  at: string;
  id: string;
}

export interface AdminTicketListOptions {
  view: AdminTicketListView;
  /** The signed-in admin (`mine`). */
  adminId: number;
  category?: number | null | undefined;
  tag?: number | null | undefined;
  cursor?: AdminTicketCursor | null | undefined;
  limit: number;
}

export interface AdminTicketListRow {
  ticket: AdminTicketRow;
  /** The ordering time to the microsecond (the next cursor). */
  key: string;
}

/** The inbox's statement for one view (exported for the plan checks of the tests). */
export function adminTicketListStatement(options: AdminTicketListOptions): SqlFragment {
  const c = options.cursor ?? null;
  let where: SqlFragment;
  let order: SqlFragment;
  let keyColumn: SqlFragment;
  switch (options.view) {
    case 'queue':
    case 'unassigned':
      // support_tickets_queue_idx / support_tickets_unassigned_idx: most urgent first.
      where = options.view === 'unassigned' ? sql`t.status = 1 AND t.assigned_to IS NULL` : sql`t.status = 1`;
      keyColumn = sql`t.due_at`;
      if (c) where = sql`${where} AND (t.due_at, t.id) > (${c.at}::timestamptz, ${c.id}::bigint)`;
      order = sql`t.due_at, t.id`;
      break;
    case 'mine':
      // support_tickets_assignee_idx, backwards.
      where = sql`t.status <> 3 AND t.assigned_to = ${options.adminId}::integer`;
      keyColumn = sql`t.last_message_at`;
      if (c) where = sql`${where} AND (t.last_message_at, t.id) < (${c.at}::timestamptz, ${c.id}::bigint)`;
      order = sql`t.last_message_at DESC, t.id DESC`;
      break;
    case 'waiting':
      // support_tickets_waiting_idx, backwards.
      where = sql`t.status = 2`;
      keyColumn = sql`t.last_message_at`;
      if (c) where = sql`${where} AND (t.last_message_at, t.id) < (${c.at}::timestamptz, ${c.id}::bigint)`;
      order = sql`t.last_message_at DESC, t.id DESC`;
      break;
    case 'closed':
      // support_tickets_closed_idx, backwards.
      where = sql`t.status = 3`;
      keyColumn = sql`t.closed_at`;
      if (c) where = sql`${where} AND (t.closed_at, t.id) < (${c.at}::timestamptz, ${c.id}::bigint)`;
      order = sql`t.closed_at DESC, t.id DESC`;
      break;
  }
  if (options.category !== undefined && options.category !== null) where = sql`${where} AND t.category = ${options.category}::smallint`;
  // `tags <> '{}'` is support_tickets_tags_idx's predicate: without it the planner cannot use that partial index.
  if (options.tag !== undefined && options.tag !== null) where = sql`${where} AND t.tags @> ARRAY[${options.tag}::smallint] AND t.tags <> '{}'`;
  return sql`SELECT ${exactTime(keyColumn)} AS k, ${summarySql(sql`t`)} AS item
               FROM support_tickets t
               JOIN users u ON u.id = t.user_id
              WHERE ${where}
              ORDER BY ${order}
              LIMIT ${options.limit}::integer`;
}

/** A page of one inbox view (read with `limit + 1` by the caller). */
export const adminTicketList = defineQuery({ name: 'adminSupport.tickets', statements: 1 }, async (db, options: AdminTicketListOptions): Promise<AdminTicketListRow[]> => {
  const rows = await many<{ k: string; item: unknown }>(db, adminTicketListStatement(options));
  return rows.map((r) => ({ ticket: ticketRow.parse(r.item), key: r.k }));
});

/** People looked at for a name, and the newest requests of each: enough for a name many share. */
const SEARCH_PEOPLE = 50;
const SEARCH_EACH = 5;

/**
 * Requests of the people whose name is like `q` (admin_name_search of 0026,
 * nearest first, then each one's newest by support_tickets_user_idx): the
 * open ones first, then by the newest message.
 */
export const adminTicketSearch = defineQuery({ name: 'adminSupport.search', statements: 1 }, async (db, options: { q: string; limit: number }): Promise<AdminTicketRow[]> => {
  const rows = await many<{ item: unknown }>(
    db,
    sql`SELECT ${summarySql(sql`t`)} AS item
          FROM admin_name_search(${options.q}::text, ${SEARCH_PEOPLE}::integer) n
          JOIN users u ON u.id = n.user_id AND u.status <> 8
          CROSS JOIN LATERAL (SELECT s.* FROM support_tickets s WHERE s.user_id = u.id ORDER BY s.id DESC LIMIT ${SEARCH_EACH}::integer) t
         ORDER BY t.status = 1 DESC, t.last_message_at DESC, t.id DESC
         LIMIT ${options.limit}::integer`,
  );
  return rows.map((r) => ticketRow.parse(r.item));
});

/** The user page's tab: the person's requests, newest filed first (support_tickets_user_idx); null for an unknown or erased person. */
export const adminUserTickets = defineQuery(
  { name: 'adminSupport.userTickets', statements: 1 },
  async (db, userId: string, options: { beforeId: string | null; limit: number }): Promise<AdminTicketRow[] | null> => {
    const row = await one<{ kept: boolean; items: unknown }>(
      db,
      sql`SELECT ${adminUserKept(userId)} AS kept,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT t.id, ${summarySql(sql`t`)} AS item
                                     FROM support_tickets t JOIN users u ON u.id = t.user_id
                                    WHERE t.user_id = ${userId}::bigint
                                      AND (${options.beforeId}::bigint IS NULL OR t.id < ${options.beforeId}::bigint)
                                    ORDER BY t.id DESC
                                    LIMIT ${options.limit}::integer) x), '[]'::jsonb) AS items`,
    );
    if (!row.kept) return null;
    return z.array(ticketRow).parse(row.items);
  },
);

// ─── A request ────────────────────────────────────────────────────────────

const otherRow = z.object({ id, category: z.number().int(), subject: z.string().nullable(), status: z.number().int(), lastMessageAtMs: epochMs });

const historyRow = z.object({
  id,
  atMs: epochMs,
  admin: adminRefRow.nullable(),
  action: z.string(),
  changed: z.array(z.string()).nullable(),
  beforeStatus: z.string().nullable(),
  afterStatus: z.string().nullable(),
  assigneeMoved: z.boolean(),
  assignee: adminRefRow.nullable(),
});
export type AdminTicketHistoryRow = z.infer<typeof historyRow>;

export interface AdminTicketDetailRow {
  ticket: AdminTicketRow;
  firstResponseAtMs: number | null;
  /** Newest first, notes included (read with one more than shown: the cursor). */
  messages: AdminTicketMessageRow[];
  others: z.infer<typeof otherRow>[];
  history: AdminTicketHistoryRow[];
  /** Who writes, and what they bought last (null: nothing). */
  person: AdminPersonRow;
  lastPurchase: AdminLastPurchaseRow | null;
}

/**
 * A request's page in one statement: the request and its person, its newest
 * `messages` messages and notes (support_messages_ticket_idx), the person's
 * newest other requests (support_tickets_user_idx), the request's newest
 * audit rows (audit_log_target_idx), and who the person is at a glance with
 * their last purchase (each by key).
 */
export const adminTicketDetail = defineQuery(
  { name: 'adminSupport.ticket', statements: 1 },
  async (db, ticketId: string, options: { messages: number; others: number; history: number }): Promise<AdminTicketDetailRow | null> => {
    const row = await maybeOne<{ ticket: unknown; first: string | null; messages: unknown; others: unknown; history: unknown; person: unknown; last_purchase: unknown }>(
      db,
      sql`SELECT ${summarySql(sql`t`)} AS ticket,
                 ${adminPersonRowSql} AS person,
                 ${adminLastPurchaseSql(sql`t.user_id`)} AS last_purchase,
                 ${msOf(sql`t.first_response_at`)} AS first,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT m.id, ${messageSql(sql`m`)} AS item FROM support_messages m
                                    WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT ${options.messages}::integer) x), '[]'::jsonb) AS messages,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT o.id, jsonb_build_object('id', o.id::text, 'category', o.category, 'subject', o.subject, 'status', o.status,
                                                                   'lastMessageAtMs', ${msOf(sql`o.last_message_at`)}) AS item
                                     FROM support_tickets o
                                    WHERE o.user_id = t.user_id AND o.id <> t.id
                                    ORDER BY o.id DESC LIMIT ${options.others}::integer) x), '[]'::jsonb) AS others,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT l.id, jsonb_build_object(
                                            'id', l.id::text, 'atMs', ${msOf(sql`id_time(l.id)`)}, 'admin', ${adminRefSql(sql`l.admin_id`)},
                                            'action', l.action,
                                            'changed', CASE WHEN jsonb_typeof(l.detail -> 'changed') = 'array' THEN l.detail -> 'changed' END,
                                            'beforeStatus', l.detail -> 'before' ->> 'status',
                                            'afterStatus', l.detail -> 'after' ->> 'status',
                                            'assigneeMoved', coalesce((l.detail -> 'after') ? 'assignee'
                                                                      AND (l.detail -> 'before' -> 'assignee') IS DISTINCT FROM (l.detail -> 'after' -> 'assignee'), false),
                                            'assignee', CASE WHEN (l.detail -> 'after' ->> 'assignee') ~ '^[1-9][0-9]{0,9}$'
                                                             THEN ${adminRefSql(sql`(l.detail -> 'after' ->> 'assignee')::integer`)} END) AS item
                                     FROM audit_log l
                                    WHERE l.target_type = 9 AND l.target_id = t.id
                                    ORDER BY l.id DESC LIMIT ${options.history}::integer) x), '[]'::jsonb) AS history
            FROM support_tickets t
            JOIN users u ON u.id = t.user_id
           WHERE t.id = ${ticketId}::bigint`,
    );
    if (!row) return null;
    return {
      ticket: ticketRow.parse(row.ticket),
      firstResponseAtMs: row.first === null ? null : Number(row.first),
      messages: z.array(messageRow).parse(row.messages),
      others: z.array(otherRow).parse(row.others),
      history: z.array(historyRow).parse(row.history),
      person: adminPersonRowSchema.parse(row.person),
      lastPurchase: adminLastPurchaseRowSchema.nullable().parse(row.last_purchase),
    };
  },
);

/** Older messages and notes of a request, newest first; null for an unknown request. */
export const adminTicketMessages = defineQuery(
  { name: 'adminSupport.messages', statements: 1 },
  async (db, ticketId: string, options: { beforeId: string | null; limit: number }): Promise<AdminTicketMessageRow[] | null> => {
    const row = await one<{ found: boolean; items: unknown }>(
      db,
      sql`SELECT EXISTS (SELECT 1 FROM support_tickets t WHERE t.id = ${ticketId}::bigint) AS found,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT m.id, ${messageSql(sql`m`)} AS item FROM support_messages m
                                    WHERE m.ticket_id = ${ticketId}::bigint
                                      AND (${options.beforeId}::bigint IS NULL OR m.id < ${options.beforeId}::bigint)
                                    ORDER BY m.id DESC LIMIT ${options.limit}::integer) x), '[]'::jsonb) AS items`,
    );
    if (!row.found) return null;
    return z.array(messageRow).parse(row.items);
  },
);

// ─── Replies and notes ────────────────────────────────────────────────────

export interface AdminTicketReplyInput {
  ticketId: string;
  messageId: string;
  adminId: number | null;
  /** 1 a message to the person, 2 an internal note. */
  kind: 1 | 2;
  body: string;
  /** Send and close (a message only). */
  close: boolean;
  /** The rev the close was made from. */
  rev: number | null;
  clientId: string | null;
}

/** The request's state the audit row names (status code, assignee id). */
export interface TicketStateRow {
  status: number;
  assignee: number | null;
}

export type AdminTicketReplyOutcome =
  | { outcome: 'missing' }
  | { outcome: 'closed' }
  | { outcome: 'purged' }
  | { outcome: 'changed' }
  | { outcome: 'raced' }
  /** The message with this client id was written before: it again, with the request as it is. */
  | { outcome: 'replay'; message: AdminTicketMessageRow; ticket: AdminTicketRow; userId: string; userStatus: number }
  | {
      outcome: 'written';
      message: AdminTicketMessageRow;
      ticket: AdminTicketRow;
      userId: string;
      userStatus: number;
      before: TicketStateRow;
      after: TicketStateRow;
    };

const stateRow = z.object({ status: z.number().int(), assignee: z.number().int().nullable() });

/**
 * A reply or an internal note in one statement. A reply (kind 1) answers the
 * request: waiting for the person (or closed with `close`, reason `staff`,
 * when the rev still matches), no answer due, the first answer's time kept,
 * the person's unread mark, the replier as assignee when nobody held it, a
 * new rev. It is refused on a closed request and to an erased account. A
 * note changes nothing on the request and is allowed on both. The request
 * row is locked first; a client id used on the request before answers that
 * message.
 */
export const adminTicketReply = defineQuery({ name: 'adminSupport.reply', statements: 1 }, async (db, input: AdminTicketReplyInput): Promise<AdminTicketReplyOutcome> => {
  const row = await one<Record<string, unknown>>(
    db,
    sql`WITH t AS (
          SELECT s.*, u.status AS user_status
            FROM support_tickets s JOIN users u ON u.id = s.user_id
           WHERE s.id = ${input.ticketId}::bigint
             FOR UPDATE OF s),
        dup AS (
          SELECT m.* FROM support_messages m
           WHERE ${input.clientId}::uuid IS NOT NULL AND m.ticket_id = (SELECT t.id FROM t) AND m.client_id = ${input.clientId}::uuid),
        up AS (
          UPDATE support_tickets s
             SET status = CASE WHEN ${input.close}::boolean THEN 3 ELSE 2 END,
                 due_at = NULL,
                 closed_at = CASE WHEN ${input.close}::boolean THEN now() END,
                 closed_reason = CASE WHEN ${input.close}::boolean THEN 1 END,
                 last_message_at = now(),
                 first_response_at = coalesce(s.first_response_at, now()),
                 unread_by_user = true,
                 unread_by_staff = false,
                 assigned_to = coalesce(s.assigned_to, ${input.adminId}::integer),
                 rev = s.rev + 1
            FROM t
           WHERE s.id = t.id AND ${input.kind}::smallint = 1 AND NOT EXISTS (SELECT 1 FROM dup)
             AND t.status <> 3 AND t.user_status <> 8
             AND (NOT ${input.close}::boolean OR t.rev = ${input.rev}::integer)
          RETURNING s.*),
        m AS (
          INSERT INTO support_messages (id, ticket_id, author_admin, kind, body, client_id)
          SELECT ${input.messageId}::bigint, t.id, ${input.adminId}::integer, ${input.kind}::smallint, ${input.body}::text, ${input.clientId}::uuid
            FROM t
           WHERE NOT EXISTS (SELECT 1 FROM dup) AND (${input.kind}::smallint = 2 OR EXISTS (SELECT 1 FROM up))
          ON CONFLICT (ticket_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
          RETURNING *)
        SELECT EXISTS (SELECT 1 FROM t) AS found,
               (SELECT jsonb_build_object('status', t.status, 'assignee', t.assigned_to) FROM t) AS before,
               (SELECT jsonb_build_object('status', up.status, 'assignee', up.assigned_to) FROM up) AS after,
               (SELECT t.rev FROM t) AS rev,
               (SELECT t.user_id::text FROM t) AS user_id,
               (SELECT t.user_status FROM t) AS user_status,
               (SELECT ${messageSql(sql`dup`)} FROM dup) AS dup,
               (SELECT ${messageSql(sql`m`)} FROM m) AS written,
               (SELECT ${summarySql(sql`up`, { preview: sql`left(${input.body}::text, ${SUPPORT_PREVIEW_CHARS}::integer)`, staff: sql`true` })}
                  FROM up JOIN users u ON u.id = up.user_id) AS updated,
               (SELECT ${summarySql(sql`t`)} FROM t JOIN users u ON u.id = t.user_id) AS current`,
  );
  if (!row['found']) return { outcome: 'missing' };
  const userStatus = Number(row['user_status']);
  if (row['dup']) return { outcome: 'replay', message: messageRow.parse(row['dup']), ticket: ticketRow.parse(row['current']), userId: String(row['user_id']), userStatus };
  const before = stateRow.parse(row['before']);
  if (row['written']) {
    const message = messageRow.parse(row['written']);
    const ticket = ticketRow.parse(row['updated'] ?? row['current']);
    const after = row['after'] ? stateRow.parse(row['after']) : before;
    return { outcome: 'written', message, ticket, userId: String(row['user_id']), userStatus, before, after };
  }
  if (input.kind === 1) {
    if (before.status === 3) return { outcome: 'closed' };
    if (userStatus === 8) return { outcome: 'purged' };
    if (input.close && Number(row['rev']) !== input.rev) return { outcome: 'changed' };
  }
  return { outcome: 'raced' };
});

// ─── The team writes first ────────────────────────────────────────────────

export interface AdminTicketStartInput {
  userId: string;
  ticketId: string;
  messageId: string;
  adminId: number | null;
  category: number;
  /** The request's title by the person's app language ({"fa": …}). */
  subjects: Record<string, string>;
  body: string;
  clientId: string;
}

export type AdminTicketStartOutcome =
  | { outcome: 'missing' }
  /** The account is being deleted or was erased: nothing reaches it. */
  | { outcome: 'leaving' }
  /** A request of theirs is not closed: the team writes there. */
  | { outcome: 'open' }
  | { outcome: 'raced' }
  | { outcome: 'replay' | 'written'; ticket: AdminTicketRow; messageId: string };

/**
 * A request the team begins, with its first message: waiting for the
 * person, unread by them, held by the admin who wrote. One talk at a time
 * (support_tickets_user_open_idx); a client id used for the person before
 * answers that request. Two helpers who write to the same person at once
 * take turns on their row, held by a statement of its own: the later one
 * then sees the request the first opened.
 */
export const adminTicketStart = defineQuery({ name: 'adminSupport.start', statements: 2 }, async (db, input: AdminTicketStartInput): Promise<AdminTicketStartOutcome> => {
  await maybeOne(db, sql`SELECT 1 AS held FROM users u WHERE u.id = ${input.userId}::bigint FOR NO KEY UPDATE`);
  const row = await one<Record<string, unknown>>(
    db,
    sql`WITH u AS (SELECT x.* FROM users x WHERE x.id = ${input.userId}::bigint),
        dup AS (SELECT s.* FROM support_tickets s WHERE s.user_id = ${input.userId}::bigint AND s.client_id = ${input.clientId}::uuid),
        busy AS (SELECT 1 FROM support_tickets s WHERE s.user_id = ${input.userId}::bigint AND s.status <> 3 LIMIT 1),
        t AS (
          INSERT INTO support_tickets (id, user_id, category, subject, locale, status, due_at, last_message_at, unread_by_staff, unread_by_user, assigned_to, client_id)
          SELECT ${input.ticketId}::bigint, u.id, ${input.category}::smallint, said.subject, said.locale, 2, NULL, now(), false, true, ${input.adminId}::integer, ${input.clientId}::uuid
            FROM u CROSS JOIN LATERAL (
              SELECT p.key AS locale, p.value AS subject FROM jsonb_each_text(${JSON.stringify(input.subjects)}::jsonb) p
               ORDER BY p.key = left(u.locale, 2) DESC, p.key = 'en' DESC LIMIT 1) said
           WHERE u.status NOT IN (7, 8) AND NOT EXISTS (SELECT 1 FROM dup) AND NOT EXISTS (SELECT 1 FROM busy)
          ON CONFLICT (user_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
          RETURNING *),
        m AS (
          INSERT INTO support_messages (id, ticket_id, author_admin, kind, body, client_id)
          SELECT ${input.messageId}::bigint, t.id, ${input.adminId}::integer, 1, ${input.body}::text, ${input.clientId}::uuid FROM t
          RETURNING id)
        SELECT (SELECT u.status FROM u) AS status,
               EXISTS (SELECT 1 FROM busy) AS busy,
               (SELECT m.id::text FROM m) AS message_id,
               (SELECT ${summarySql(sql`t`, { preview: sql`left(${input.body}::text, ${SUPPORT_PREVIEW_CHARS}::integer)`, staff: sql`true` })} FROM t JOIN u ON u.id = t.user_id) AS written,
               (SELECT ${summarySql(sql`dup`)} FROM dup JOIN u ON u.id = dup.user_id) AS dup,
               (SELECT x.id::text FROM support_messages x WHERE x.ticket_id = (SELECT dup.id FROM dup) AND x.kind = 1 ORDER BY x.id LIMIT 1) AS dup_message`,
  );
  if (row['written']) return { outcome: 'written', ticket: ticketRow.parse(row['written']), messageId: String(row['message_id']) };
  if (row['dup']) return { outcome: 'replay', ticket: ticketRow.parse(row['dup']), messageId: String(row['dup_message']) };
  const status = row['status'] === null ? null : Number(row['status']);
  if (status === null || status === 8) return { outcome: 'missing' };
  if (status === 7) return { outcome: 'leaving' };
  return { outcome: row['busy'] ? 'open' : 'raced' };
});

// ─── Changes ──────────────────────────────────────────────────────────────

export interface AdminTicketUpdateInput {
  ticketId: string;
  rev: number;
  status: number | null;
  category: number | null;
  /** The assignee is changed (to `assignee`, null: nobody). */
  assigneeGiven: boolean;
  assignee: number | null;
  tags: number[] | null;
  /** Hours by category code: a request opened again owes its answer by its category's hours. */
  hoursByCode: Record<string, number>;
}

export type AdminTicketUpdateOutcome =
  | { outcome: 'missing' }
  | { outcome: 'changed' }
  | { outcome: 'unknown_admin' }
  | { outcome: 'bad_tags'; tags: number[] }
  | { outcome: 'purged' }
  | { outcome: 'unchanged'; ticket: AdminTicketRow }
  | {
      outcome: 'updated';
      ticket: AdminTicketRow;
      before: AdminTicketRow;
      userId: string;
      userStatus: number;
      /** The new assignee's role keys (the route checks they may answer requests). */
      agentRoles: string[] | null;
    };

/**
 * A change of status, category, assignee and tags in one statement, made
 * only when `rev` still matches, something differs, the new assignee is an
 * enabled admin, every tag added exists and is on, and an erased person's
 * request is not opened again. Status: closed sets the closing time and
 * reason `staff` and clears the answer due; open sets the answer due by the
 * category's hours (kept when it was open already); waiting for the person
 * clears both and starts the quiet days of the auto-close from now (as a
 * reply does). Each applied change moves `rev`. A tag already on the
 * request stays even when turned off.
 */
export const adminTicketUpdate = defineQuery({ name: 'adminSupport.update', statements: 1 }, async (db, input: AdminTicketUpdateInput): Promise<AdminTicketUpdateOutcome> => {
  const status = sql`coalesce(${input.status}::smallint, t.status)`;
  const category = sql`coalesce(${input.category}::smallint, t.category)`;
  const assignee = input.assigneeGiven ? sql`${input.assignee}::integer` : sql`t.assigned_to`;
  const tags = sql`coalesce(${input.tags}::smallint[], t.tags)`;
  const row = await one<Record<string, unknown>>(
    db,
    sql`WITH t AS (
          SELECT s.*, u.status AS user_status
            FROM support_tickets s JOIN users u ON u.id = s.user_id
           WHERE s.id = ${input.ticketId}::bigint
             FOR UPDATE OF s),
        agent AS (
          SELECT a.id, a.disabled_at IS NULL AS enabled,
                 coalesce((SELECT array_agg(r.key ORDER BY r.key) FROM admin_user_roles ur JOIN admin_roles r ON r.id = ur.role_id
                            WHERE ur.admin_id = a.id), '{}'::text[]) AS roles
            FROM admin_users a
           WHERE ${input.assigneeGiven}::boolean AND a.id = ${input.assignee}::integer),
        bad AS (
          SELECT x.tag FROM unnest(${input.tags ?? []}::smallint[]) WITH ORDINALITY AS x(tag, n)
            LEFT JOIN support_tags g ON g.id = x.tag
           WHERE NOT EXISTS (SELECT 1 FROM t WHERE x.tag = ANY (t.tags))
             AND (g.id IS NULL OR NOT g.active)),
        next AS (
          SELECT t.id, ${status} AS status, ${category} AS category, ${assignee} AS assigned_to, ${tags} AS tags FROM t),
        up AS (
          UPDATE support_tickets s
             SET status = n.status,
                 category = n.category,
                 assigned_to = n.assigned_to,
                 tags = n.tags,
                 due_at = CASE WHEN n.status <> 1 THEN NULL
                               WHEN t.status = 1 THEN s.due_at
                               ELSE now() + make_interval(hours => (${JSON.stringify(input.hoursByCode)}::jsonb ->> n.category::text)::integer) END,
                 closed_at = CASE WHEN n.status <> 3 THEN NULL WHEN t.status = 3 THEN s.closed_at ELSE now() END,
                 -- Waiting for the person from now: the auto-close counts its quiet days from here, as after a reply.
                 last_message_at = CASE WHEN n.status = 2 AND t.status <> 2 THEN now() ELSE s.last_message_at END,
                 closed_reason = CASE WHEN n.status <> 3 THEN NULL WHEN t.status = 3 THEN s.closed_reason ELSE 1 END,
                 unread_by_staff = CASE WHEN n.status = 3 THEN false ELSE s.unread_by_staff END,
                 rev = s.rev + 1
            FROM t JOIN next n ON n.id = t.id
           WHERE s.id = t.id
             AND t.rev = ${input.rev}::integer
             AND (n.status IS DISTINCT FROM t.status OR n.category IS DISTINCT FROM t.category
                  OR n.assigned_to IS DISTINCT FROM t.assigned_to OR n.tags IS DISTINCT FROM t.tags)
             AND (NOT ${input.assigneeGiven}::boolean OR ${input.assignee}::integer IS NULL OR EXISTS (SELECT 1 FROM agent WHERE agent.enabled))
             AND NOT EXISTS (SELECT 1 FROM bad)
             AND NOT (t.user_status = 8 AND n.status <> 3 AND n.status IS DISTINCT FROM t.status)
          RETURNING s.*)
        SELECT EXISTS (SELECT 1 FROM t) AS found,
               (SELECT t.rev FROM t) AS rev,
               (SELECT t.user_id::text FROM t) AS user_id,
               (SELECT t.user_status FROM t) AS user_status,
               (SELECT n.status IS DISTINCT FROM t.status OR n.category IS DISTINCT FROM t.category
                       OR n.assigned_to IS DISTINCT FROM t.assigned_to OR n.tags IS DISTINCT FROM t.tags
                  FROM t JOIN next n ON n.id = t.id) AS differs,
               (SELECT n.status <> 3 AND n.status IS DISTINCT FROM t.status FROM t JOIN next n ON n.id = t.id) AS reopens,
               (SELECT jsonb_build_object('enabled', agent.enabled, 'roles', to_jsonb(agent.roles)) FROM agent) AS agent,
               coalesce((SELECT jsonb_agg(bad.tag) FROM bad), '[]'::jsonb) AS bad,
               (SELECT ${summarySql(sql`up`)} FROM up JOIN users u ON u.id = up.user_id) AS updated,
               (SELECT ${summarySql(sql`t`)} FROM t JOIN users u ON u.id = t.user_id) AS current`,
  );
  if (!row['found']) return { outcome: 'missing' };
  const current = ticketRow.parse(row['current']);
  if (Number(row['rev']) !== input.rev) return { outcome: 'changed' };
  if (row['updated']) {
    const agent = row['agent'] as { enabled: boolean; roles: string[] } | null;
    return {
      outcome: 'updated',
      ticket: ticketRow.parse(row['updated']),
      before: current,
      userId: String(row['user_id']),
      userStatus: Number(row['user_status']),
      agentRoles: input.assigneeGiven && input.assignee !== null ? (agent?.roles ?? []) : null,
    };
  }
  if (!row['differs']) return { outcome: 'unchanged', ticket: current };
  const agent = row['agent'] as { enabled: boolean } | null;
  if (input.assigneeGiven && input.assignee !== null && !agent?.enabled) return { outcome: 'unknown_admin' };
  const bad = z.array(z.number().int()).parse(row['bad']);
  if (bad.length > 0) return { outcome: 'bad_tags', tags: bad };
  if (row['reopens'] && Number(row['user_status']) === 8) return { outcome: 'purged' };
  return { outcome: 'changed' };
});

// ─── Saved replies ────────────────────────────────────────────────────────

const replySql = (r: SqlFragment) => sql`jsonb_build_object(
  'id', ${r}.id::text, 'title', ${r}.title, 'category', ${r}.category, 'sort', ${r}.sort, 'body', ${r}.body,
  'updatedAtMs', ${msOf(sql`${r}.updated_at`)}, 'updatedBy', ${adminRefSql(sql`${r}.updated_by`)})`;

const replyRow = z.object({
  id,
  title: z.string(),
  category: z.number().int().nullable(),
  sort: z.number().int(),
  body: z.record(z.string(), z.string()),
  updatedAtMs: epochMs,
  updatedBy: adminRefRow.nullable(),
});
export type AdminSupportReplyRow = z.infer<typeof replyRow>;

/** Every saved reply (at most the cap), by order, title and id. */
export const adminSupportReplies = defineQuery({ name: 'adminSupport.replies', statements: 1 }, async (db): Promise<AdminSupportReplyRow[]> => {
  const rows = await many<{ r: unknown }>(db, sql`SELECT ${replySql(sql`r`)} AS r FROM support_replies r ORDER BY r.sort, r.title, r.id`);
  return rows.map((row) => replyRow.parse(row.r));
});

export interface SupportReplyValues {
  title: string;
  category: number | null;
  sort: number;
  body: Record<string, string>;
}

/** A new saved reply, unless the list holds `max` already (null). */
export const adminSupportReplyCreate = defineQuery(
  { name: 'adminSupport.replyCreate', statements: 1 },
  async (db, input: SupportReplyValues & { id: string; adminId: number | null; max: number }): Promise<AdminSupportReplyRow | null> => {
    const row = await maybeOne<{ r: unknown }>(
      db,
      sql`WITH w AS (
            INSERT INTO support_replies (id, updated_at, updated_by, category, sort, title, body)
            SELECT ${input.id}::bigint, now(), ${input.adminId}::integer, ${input.category}::smallint, ${input.sort}::smallint,
                   ${input.title}::text, ${JSON.stringify(input.body)}::jsonb
             WHERE (SELECT count(x.one) FROM (SELECT 1 AS one FROM support_replies LIMIT ${input.max}::integer) x) < ${input.max}::integer
            RETURNING *)
          SELECT ${replySql(sql`w`)} AS r FROM w`,
    );
    return row ? replyRow.parse(row.r) : null;
  },
);

/** One saved reply changed (the fields given); its row before and after, null when unknown. Nothing is written when nothing differs. */
export const adminSupportReplyUpdate = defineQuery(
  { name: 'adminSupport.replyUpdate', statements: 1 },
  async (db, input: Partial<SupportReplyValues> & { id: string; adminId: number | null }): Promise<{ before: AdminSupportReplyRow; after: AdminSupportReplyRow | null } | null> => {
    const body = input.body === undefined ? null : JSON.stringify(input.body);
    const categoryGiven = input.category !== undefined;
    const row = await maybeOne<{ before: unknown; after: unknown }>(
      db,
      sql`WITH b AS (SELECT r.* FROM support_replies r WHERE r.id = ${input.id}::bigint FOR UPDATE),
          n AS (
            SELECT b.id,
                   coalesce(${input.title ?? null}::text, b.title) AS title,
                   CASE WHEN ${categoryGiven}::boolean THEN ${input.category ?? null}::smallint ELSE b.category END AS category,
                   coalesce(${input.sort ?? null}::smallint, b.sort) AS sort,
                   coalesce(${body}::jsonb, b.body) AS body
              FROM b),
          w AS (
            UPDATE support_replies r
               SET title = n.title, category = n.category, sort = n.sort, body = n.body, updated_at = now(), updated_by = ${input.adminId}::integer
              FROM b JOIN n ON n.id = b.id
             WHERE r.id = b.id
               AND (n.title IS DISTINCT FROM b.title OR n.category IS DISTINCT FROM b.category OR n.sort IS DISTINCT FROM b.sort OR n.body IS DISTINCT FROM b.body)
            RETURNING r.*)
          SELECT (SELECT ${replySql(sql`b`)} FROM b) AS before, (SELECT ${replySql(sql`w`)} FROM w) AS after`,
    );
    if (!row?.before) return null;
    return { before: replyRow.parse(row.before), after: row.after ? replyRow.parse(row.after) : null };
  },
);

/**
 * The saved replies in the order given, which names every one of them: each one's place becomes its `sort`. Answers how
 * many moved; null, and nothing is written, when the list holds others by now. The rows are locked by id, so two orders
 * saved at once come one after the other. Who wrote a reply last stays: its words did not change.
 */
export const adminSupportReplyOrder = defineQuery({ name: 'adminSupport.replyOrder', statements: 1 }, async (db, order: readonly string[]): Promise<number | null> => {
  const row = await one<{ same: boolean; moved: number }>(
    db,
    sql`WITH held AS (SELECT r.id, r.sort FROM support_replies r ORDER BY r.id FOR UPDATE),
        wanted AS (SELECT w.id, (w.place - 1)::smallint AS sort FROM unnest(${order}::bigint[]) WITH ORDINALITY AS w(id, place)),
        same AS (SELECT NOT EXISTS (SELECT 1 FROM held h FULL JOIN wanted w ON w.id = h.id WHERE h.id IS NULL OR w.id IS NULL) AS yes),
        moved AS (
          UPDATE support_replies r SET sort = w.sort
            FROM held h JOIN wanted w ON w.id = h.id, same
           WHERE same.yes AND r.id = h.id AND h.sort <> w.sort
          RETURNING r.id)
        SELECT same.yes AS same, (SELECT count(moved.id) FROM moved)::integer AS moved FROM same`,
  );
  return row.same ? Number(row.moved) : null;
});

/** One saved reply removed; its row, null when unknown. */
export const adminSupportReplyDelete = defineQuery({ name: 'adminSupport.replyDelete', statements: 1 }, async (db, replyId: string): Promise<AdminSupportReplyRow | null> => {
  const row = await maybeOne<{ r: unknown }>(db, sql`DELETE FROM support_replies r WHERE r.id = ${replyId}::bigint RETURNING ${replySql(sql`r`)} AS r`);
  return row ? replyRow.parse(row.r) : null;
});

// ─── Tags ─────────────────────────────────────────────────────────────────

const tagRow = z.object({ id: z.number().int(), name: z.string(), active: z.boolean() });
export type AdminSupportTagRow = z.infer<typeof tagRow>;

/** Every tag, by name. */
export const adminSupportTags = defineQuery({ name: 'adminSupport.tags', statements: 1 }, async (db): Promise<AdminSupportTagRow[]> => {
  return many<AdminSupportTagRow>(db, sql`SELECT g.id, g.name, g.active FROM support_tags g ORDER BY lower(g.name), g.id`);
});

/** A new tag, unless there are `max` already (null); a name taken (any case) throws the unique violation. */
export const adminSupportTagCreate = defineQuery({ name: 'adminSupport.tagCreate', statements: 1 }, async (db, name: string, max: number): Promise<AdminSupportTagRow | null> => {
  return maybeOne<AdminSupportTagRow>(
    db,
    sql`INSERT INTO support_tags (name)
        SELECT ${name}::text
         WHERE (SELECT count(x.one) FROM (SELECT 1 AS one FROM support_tags LIMIT ${max}::integer) x) < ${max}::integer
        RETURNING id, name, active`,
  );
});

/** A tag renamed or turned on or off: its row before and after (null after when nothing differs), null when unknown. */
export const adminSupportTagUpdate = defineQuery(
  { name: 'adminSupport.tagUpdate', statements: 1 },
  async (db, tagId: number, input: { name?: string | undefined; active?: boolean | undefined }): Promise<{ before: AdminSupportTagRow; after: AdminSupportTagRow | null } | null> => {
    const row = await maybeOne<{ before: AdminSupportTagRow | null; after: AdminSupportTagRow | null }>(
      db,
      sql`WITH b AS (SELECT g.* FROM support_tags g WHERE g.id = ${tagId}::smallint FOR UPDATE),
          w AS (
            UPDATE support_tags g
               SET name = coalesce(${input.name ?? null}::text, b.name), active = coalesce(${input.active ?? null}::boolean, b.active)
              FROM b
             WHERE g.id = b.id
               AND (coalesce(${input.name ?? null}::text, b.name) IS DISTINCT FROM b.name OR coalesce(${input.active ?? null}::boolean, b.active) IS DISTINCT FROM b.active)
            RETURNING g.*)
          SELECT (SELECT jsonb_build_object('id', b.id, 'name', b.name, 'active', b.active) FROM b) AS before,
                 (SELECT jsonb_build_object('id', w.id, 'name', w.name, 'active', w.active) FROM w) AS after`,
    );
    if (!row?.before) return null;
    return { before: tagRow.parse(row.before), after: row.after ? tagRow.parse(row.after) : null };
  },
);

// ─── Agents ───────────────────────────────────────────────────────────────

/** Enabled admins with their role keys (the caller keeps those whose roles may answer requests). */
export const adminSupportAgentCandidates = defineQuery(
  { name: 'adminSupport.agents', statements: 1 },
  async (db): Promise<{ id: string; displayName: string; roles: string[] }[]> => {
    const rows = await many<{ id: number; display_name: string; roles: string[] }>(
      db,
      sql`SELECT a.id, a.display_name, coalesce(array_agg(r.key ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}'::text[]) AS roles
            FROM admin_users a
            LEFT JOIN admin_user_roles ur ON ur.admin_id = a.id
            LEFT JOIN admin_roles r ON r.id = ur.role_id
           WHERE a.disabled_at IS NULL
           GROUP BY a.id
           ORDER BY a.display_name, a.id
           LIMIT 500`,
    );
    return rows.map((r) => ({ id: String(r.id), displayName: r.display_name, roles: r.roles }));
  },
);
