import { z } from 'zod';
import { many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminIdText, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * Support requests from the app's side (the person's own requests), the
 * daily sweep and the data export. Every route statement is one statement
 * keyed by the person and the request's primary key or the person's
 * (user_id, id) index; lists are keyset pages. Internal notes (kind 2) are
 * never read here: the person's routes, their export and the sweep's
 * realtime never see them.
 */

const id = adminIdText;
const epochMs = adminEpochMs;

/** A request as the app sees it (t: support_tickets). */
const ownTicketSql = (t: SqlFragment) => sql`jsonb_build_object(
  'id', ${t}.id::text, 'category', ${t}.category, 'subject', ${t}.subject, 'status', ${t}.status,
  'createdAtMs', ${msOf(sql`id_time(${t}.id)`)}, 'updatedAtMs', ${msOf(sql`${t}.last_message_at`)},
  'closedAtMs', ${msOf(sql`${t}.closed_at`)}, 'unread', ${t}.unread_by_user)`;

const ownTicketRow = z.object({
  id,
  category: z.number().int(),
  subject: z.string().nullable(),
  status: z.number().int(),
  createdAtMs: epochMs,
  updatedAtMs: epochMs,
  closedAtMs: epochMs.nullable(),
  unread: z.boolean(),
});
export type OwnTicketRow = z.infer<typeof ownTicketRow>;

/** A message the person reads (m: support_messages). */
const ownMessageSql = (m: SqlFragment) => sql`jsonb_build_object(
  'id', ${m}.id::text, 'staff', ${m}.author_admin IS NOT NULL, 'body', ${m}.body, 'atMs', ${msOf(sql`id_time(${m}.id)`)})`;

const ownMessageRow = z.object({ id, staff: z.boolean(), body: z.string(), atMs: epochMs });
export type OwnMessageRow = z.infer<typeof ownMessageRow>;

// ─── Filing ───────────────────────────────────────────────────────────────

export interface SupportFileInput {
  userId: string;
  ticketId: string;
  messageId: string;
  category: number;
  subject: string | null;
  body: string;
  /** devices.store code of the session's build (1, 2), or null. */
  store: number | null;
  locale: string | null;
  /** Hours until the team owes its answer (the category's). */
  dueHours: number;
  /** Most open requests one person may have. */
  maxOpen: number;
  /** Most requests one person may file in 24 hours. */
  perDay: number;
  clientId: string | null;
}

export type SupportFileOutcome =
  | { outcome: 'created'; ticket: OwnTicketRow }
  | { outcome: 'existing'; ticket: OwnTicketRow }
  | { outcome: 'limit'; open: number }
  /** `perDay` filed in the last 24 hours: the oldest of them leaves the window in `retryAfterMs`. */
  | { outcome: 'daily'; retryAfterMs: number }
  /** Another filing with the same client id was being written at the same moment: asking again finds it. */
  | { outcome: 'raced' };

/**
 * Files a request and its first message in one statement: a filing whose
 * client id the person used before answers that request (nothing written);
 * a person who filed `perDay` requests in the last 24 hours gets none
 * (counted up to the cap on support_tickets_user_idx, so a resend, a
 * refusal or a retry never counts), nor one with `maxOpen` requests not
 * closed (counted up to the cap on support_tickets_user_open_idx).
 */
export const supportFile = defineQuery({ name: 'support.file', statements: 1 }, async (db, input: SupportFileInput): Promise<SupportFileOutcome> => {
  const row = await one<{ created: unknown; existing: unknown; open: number; today: number; retry_ms: string | null }>(
    db,
    sql`WITH existing AS (
          SELECT e.* FROM support_tickets e
           WHERE ${input.clientId}::uuid IS NOT NULL AND e.user_id = ${input.userId}::bigint AND e.client_id = ${input.clientId}::uuid),
        today AS (
          SELECT count(d.id)::integer AS n, min(d.id) AS oldest
            FROM (SELECT x.id FROM support_tickets x
                   WHERE x.user_id = ${input.userId}::bigint AND x.id >= id_floor(now() - interval '24 hours')
                   ORDER BY x.id
                   LIMIT ${input.perDay}::integer) d),
        open AS (
          SELECT count(o.one)::integer AS n
            FROM (SELECT 1 AS one FROM support_tickets x WHERE x.user_id = ${input.userId}::bigint AND x.status <> 3 LIMIT ${input.maxOpen}::integer) o),
        t AS (
          INSERT INTO support_tickets (id, user_id, category, subject, store, locale, status, due_at, last_message_at,
                                       unread_by_staff, unread_by_user, client_id)
          SELECT ${input.ticketId}::bigint, ${input.userId}::bigint, ${input.category}::smallint, ${input.subject}::text,
                 ${input.store}::smallint, ${input.locale}::text, 1, now() + make_interval(hours => ${input.dueHours}::integer), now(),
                 true, false, ${input.clientId}::uuid
           WHERE NOT EXISTS (SELECT 1 FROM existing)
             AND (SELECT n FROM today) < ${input.perDay}::integer
             AND (SELECT n FROM open) < ${input.maxOpen}::integer
          ON CONFLICT (user_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
          RETURNING *),
        m AS (
          INSERT INTO support_messages (id, ticket_id, kind, body, client_id)
          SELECT ${input.messageId}::bigint, t.id, 1, ${input.body}::text, ${input.clientId}::uuid FROM t
          RETURNING id)
        SELECT (SELECT ${ownTicketSql(sql`t`)} FROM t) AS created,
               (SELECT ${ownTicketSql(sql`existing`)} FROM existing) AS existing,
               (SELECT n FROM open) AS open,
               (SELECT n FROM today) AS today,
               (SELECT (id_ms(oldest) + 86400000 - floor(extract(epoch FROM now()) * 1000)::bigint)::text FROM today) AS retry_ms`,
  );
  if (row.created) return { outcome: 'created', ticket: ownTicketRow.parse(row.created) };
  if (row.existing) return { outcome: 'existing', ticket: ownTicketRow.parse(row.existing) };
  if (row.today >= input.perDay) return { outcome: 'daily', retryAfterMs: Math.max(1_000, Number(row.retry_ms ?? 0)) };
  if (row.open >= input.maxOpen) return { outcome: 'limit', open: row.open };
  return { outcome: 'raced' };
});

// ─── Reading ──────────────────────────────────────────────────────────────

export interface OwnTicketsPage {
  /** Newest filed first. */
  items: OwnTicketRow[];
  /** First page (`beforeId` null) only: whether any of the person's requests has an unseen answer, past this page too; else null. */
  anyUnread: boolean | null;
}

/**
 * The person's requests, newest filed first (support_tickets_user_idx,
 * backwards). The first page also says, in the same statement (an
 * uncorrelated subquery, run once over the same index), whether any of the
 * person's requests carries an unseen answer.
 */
export const supportOwnTickets = defineQuery(
  { name: 'support.ownTickets', statements: 1 },
  async (db, userId: string, options: { beforeId: string | null; limit: number }): Promise<OwnTicketsPage> => {
    const first = options.beforeId === null;
    const rows = await many<{ t: unknown; any_unread: boolean | null }>(
      db,
      sql`SELECT ${ownTicketSql(sql`t`)} AS t,
                 CASE WHEN ${first}::boolean
                      THEN EXISTS (SELECT 1 FROM support_tickets u WHERE u.user_id = ${userId}::bigint AND u.unread_by_user) END AS any_unread
            FROM support_tickets t
           WHERE t.user_id = ${userId}::bigint
             AND (${options.beforeId}::bigint IS NULL OR t.id < ${options.beforeId}::bigint)
           ORDER BY t.id DESC
           LIMIT ${options.limit}::integer`,
    );
    // No row on the first page: the person has no request, so nothing is unseen.
    return { items: rows.map((r) => ownTicketRow.parse(r.t)), anyUnread: first ? rows[0]?.any_unread === true : null };
  },
);

export interface OwnMessagesPage {
  /** The request as it was read (its unread mark before this read cleared it); first page only. */
  ticket: OwnTicketRow | null;
  /** Newest first, messages only (never a note). */
  items: OwnMessageRow[];
}

/**
 * One page of a request's messages, newest first (support_messages_ticket_idx,
 * backwards); null when the request is not the person's. The first page
 * (`beforeId` null) also carries the request and, in the same statement,
 * clears its unread mark.
 */
export const supportOwnMessages = defineQuery(
  { name: 'support.ownMessages', statements: 1 },
  async (db, userId: string, ticketId: string, options: { beforeId: string | null; limit: number }): Promise<OwnMessagesPage | null> => {
    const first = options.beforeId === null;
    const row = await one<{ found: boolean; ticket: unknown; items: unknown }>(
      db,
      sql`WITH t AS (SELECT s.* FROM support_tickets s WHERE s.id = ${ticketId}::bigint AND s.user_id = ${userId}::bigint),
          -- s.rev = t.rev: an answer saved while this waited for the row is not in this page, so it stays unread.
          seen AS (
            UPDATE support_tickets s SET unread_by_user = false
              FROM t
             WHERE s.id = t.id AND t.unread_by_user AND ${first}::boolean AND s.rev = t.rev
            RETURNING s.id)
          SELECT EXISTS (SELECT 1 FROM t) AS found,
                 CASE WHEN ${first}::boolean THEN (SELECT ${ownTicketSql(sql`t`)} FROM t) END AS ticket,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT m.id, ${ownMessageSql(sql`m`)} AS item
                                     FROM support_messages m
                                    WHERE m.ticket_id = (SELECT t.id FROM t) AND m.kind = 1
                                      AND (${options.beforeId}::bigint IS NULL OR m.id < ${options.beforeId}::bigint)
                                    ORDER BY m.id DESC
                                    LIMIT ${options.limit}::integer) x), '[]'::jsonb) AS items`,
    );
    if (!row.found) return null;
    return {
      ticket: row.ticket ? ownTicketRow.parse(row.ticket) : null,
      items: z.array(ownMessageRow).parse(row.items),
    };
  },
);

// ─── Replying and closing ─────────────────────────────────────────────────

export interface SupportOwnReplyInput {
  userId: string;
  ticketId: string;
  messageId: string;
  body: string;
  clientId: string | null;
  /** Hours by category code (`{"1": 24, "3": 4}`): a request the team answered opens again with its category's hours. */
  hoursByCode: Record<string, number>;
}

export type SupportOwnReplyOutcome =
  | { outcome: 'missing' }
  | { outcome: 'closed' }
  | { outcome: 'sent'; message: OwnMessageRow; ticket: OwnTicketRow }
  /** The message with this client id was sent before: it again, nothing written. */
  | { outcome: 'replay'; message: OwnMessageRow; ticket: OwnTicketRow }
  | { outcome: 'raced' };

/**
 * The person writes on their request: it needs the team again (open, its
 * answer due by its category's hours when it was waiting for the person; an
 * open one keeps its due time), the team's unread mark, a new rev. A closed
 * request is refused; a message whose client id was used on the request
 * before is answered as it is.
 */
export const supportOwnReply = defineQuery({ name: 'support.ownReply', statements: 1 }, async (db, input: SupportOwnReplyInput): Promise<SupportOwnReplyOutcome> => {
  const row = await one<{ found: boolean; status: number | null; dup: unknown; sent: unknown; after: unknown; now: unknown }>(
    db,
    sql`WITH t AS (SELECT s.* FROM support_tickets s WHERE s.id = ${input.ticketId}::bigint AND s.user_id = ${input.userId}::bigint FOR UPDATE),
        dup AS (
          SELECT m.* FROM support_messages m
           WHERE ${input.clientId}::uuid IS NOT NULL AND m.ticket_id = (SELECT t.id FROM t) AND m.client_id = ${input.clientId}::uuid AND m.kind = 1),
        up AS (
          UPDATE support_tickets s
             SET status = 1, last_message_at = now(), unread_by_staff = true, rev = s.rev + 1,
                 due_at = CASE WHEN t.status = 1 THEN s.due_at
                               ELSE now() + make_interval(hours => (${JSON.stringify(input.hoursByCode)}::jsonb ->> s.category::text)::integer) END
            FROM t
           WHERE s.id = t.id AND t.status <> 3 AND NOT EXISTS (SELECT 1 FROM dup)
          RETURNING s.*),
        m AS (
          INSERT INTO support_messages (id, ticket_id, kind, body, client_id)
          SELECT ${input.messageId}::bigint, up.id, 1, ${input.body}::text, ${input.clientId}::uuid FROM up
          ON CONFLICT (ticket_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
          RETURNING *)
        SELECT EXISTS (SELECT 1 FROM t) AS found,
               (SELECT t.status FROM t) AS status,
               (SELECT ${ownMessageSql(sql`dup`)} FROM dup) AS dup,
               (SELECT ${ownMessageSql(sql`m`)} FROM m) AS sent,
               (SELECT ${ownTicketSql(sql`up`)} FROM up) AS after,
               (SELECT ${ownTicketSql(sql`t`)} FROM t) AS now`,
  );
  if (!row.found) return { outcome: 'missing' };
  if (row.dup) return { outcome: 'replay', message: ownMessageRow.parse(row.dup), ticket: ownTicketRow.parse(row.now) };
  if (row.status === 3) return { outcome: 'closed' };
  if (row.sent && row.after) return { outcome: 'sent', message: ownMessageRow.parse(row.sent), ticket: ownTicketRow.parse(row.after) };
  return { outcome: 'raced' };
});

/**
 * The person closes their request (reason `the user`); one already closed is
 * answered as it is, the team's close included when it came while this
 * waited for the row (locked first, so it reads the row as it is then). Null:
 * not theirs.
 */
export const supportCloseOwn = defineQuery(
  { name: 'support.closeOwn', statements: 1 },
  async (db, userId: string, ticketId: string): Promise<{ ticket: OwnTicketRow; closed: boolean } | null> => {
    const row = await one<{ closed: unknown; now: unknown }>(
      db,
      sql`WITH t AS (SELECT s.* FROM support_tickets s WHERE s.id = ${ticketId}::bigint AND s.user_id = ${userId}::bigint FOR UPDATE),
          c AS (
            UPDATE support_tickets s
               SET status = 3, closed_at = now(), closed_reason = 2, due_at = NULL, rev = s.rev + 1
              FROM t
             WHERE s.id = t.id AND s.status <> 3
            RETURNING s.*)
          SELECT (SELECT ${ownTicketSql(sql`c`)} FROM c) AS closed, (SELECT ${ownTicketSql(sql`t`)} FROM t) AS now`,
    );
    if (row.closed) return { ticket: ownTicketRow.parse(row.closed), closed: true };
    if (row.now) return { ticket: ownTicketRow.parse(row.now), closed: false };
    return null;
  },
);

// ─── The daily sweep ──────────────────────────────────────────────────────

/** The seeded values, used when a row is missing (parseAppConfig refuses that at load; the sweep keeps going). */
export const SUPPORT_SWEEP_DEFAULTS = { autoCloseDays: 7, retentionDays: 730 } as const;

const autoCloseDaysSql = sql`coalesce((SELECT (c.value ->> 'auto_close_days')::integer FROM app_config c WHERE c.key = 'support.settings'), ${SUPPORT_SWEEP_DEFAULTS.autoCloseDays}::integer)`;
const retentionDaysSql = sql`coalesce((SELECT c.value::text::integer FROM app_config c WHERE c.key = 'retention.support_closed_days'), ${SUPPORT_SWEEP_DEFAULTS.retentionDays}::integer)`;

export function supportAutoCloseStatement(limit: number): SqlFragment {
  return sql`UPDATE support_tickets t
                SET status = 3, closed_at = now(), closed_reason = 3, due_at = NULL, rev = t.rev + 1
               FROM (SELECT x.id FROM support_tickets x
                      WHERE x.status = 2 AND x.last_message_at < now() - make_interval(days => ${autoCloseDaysSql})
                      ORDER BY x.last_message_at, x.id
                      LIMIT ${limit}::integer
                        FOR UPDATE SKIP LOCKED) d
              WHERE t.id = d.id
          RETURNING t.id::text AS id, t.user_id::text AS user_id`;
}

/**
 * Requests waiting for the person with no word from them for
 * `support.settings.auto_close_days`: closed (reason `no reply`), oldest
 * first (support_tickets_waiting_idx). Answers each with its person.
 */
export const supportAutoClose = defineQuery({ name: 'support.autoClose', statements: 1 }, async (db, limit: number): Promise<{ id: string; userId: string }[]> => {
  const rows = await many<{ id: string; user_id: string }>(db, supportAutoCloseStatement(limit));
  return rows.map((r) => ({ id: r.id, userId: r.user_id }));
});

export function supportClosePurgedStatement(limit: number): SqlFragment {
  return sql`UPDATE support_tickets t
                SET status = 3, closed_at = now(), closed_reason = 4, due_at = NULL, rev = t.rev + 1
               FROM (SELECT x.id FROM support_tickets x JOIN users u ON u.id = x.user_id
                      WHERE x.status <> 3 AND u.status = 8
                      ORDER BY x.id
                      LIMIT ${limit}::integer
                        FOR UPDATE OF x SKIP LOCKED) d
              WHERE t.id = d.id
          RETURNING t.id::text AS id`;
}

/** Requests not closed whose account was erased (status 8): closed (reason `account deleted`); retention then takes them. */
export const supportClosePurged = defineQuery({ name: 'support.closePurged', statements: 1 }, async (db, limit: number): Promise<string[]> => {
  const rows = await many<{ id: string }>(db, supportClosePurgedStatement(limit));
  return rows.map((r) => r.id);
});

export function supportPurgeStatement(limit: number): SqlFragment {
  return sql`DELETE FROM support_tickets t
              USING (SELECT x.id FROM support_tickets x
                      WHERE x.status = 3 AND x.closed_at < now() - make_interval(days => ${retentionDaysSql})
                        AND NOT legal_hold_active(x.user_id, NULL)
                      ORDER BY x.closed_at, x.id
                      LIMIT ${limit}::integer
                        FOR UPDATE SKIP LOCKED) d
              WHERE t.id = d.id
          RETURNING t.id::text AS id`;
}

/**
 * Closed requests past `retention.support_closed_days` (oldest first,
 * support_tickets_closed_idx), with their messages (ON DELETE CASCADE);
 * never those of a person under an active legal hold.
 */
export const supportPurge = defineQuery({ name: 'support.purge', statements: 1 }, async (db, limit: number): Promise<string[]> => {
  const rows = await many<{ id: string }>(db, supportPurgeStatement(limit));
  return rows.map((r) => r.id);
});

// ─── The data export ──────────────────────────────────────────────────────

export const SUPPORT_EXPORT_TICKETS = 500;

const exportTicketRow = z.object({
  id,
  category: z.number().int(),
  subject: z.string().nullable(),
  status: z.number().int(),
  createdAtMs: epochMs,
  closedAtMs: epochMs.nullable(),
  messages: z.array(z.object({ staff: z.boolean(), body: z.string(), atMs: epochMs })),
});
export type ExportTicketRow = z.infer<typeof exportTicketRow>;

/**
 * The person's requests for their data export (newest SUPPORT_EXPORT_TICKETS),
 * each with its messages oldest first: who wrote it (the person or the team,
 * never which admin), the text, when. Internal notes are not read.
 */
export const exportSupport = defineQuery({ name: 'support.export', statements: 1 }, async (db, userId: string): Promise<ExportTicketRow[]> => {
  const row = await maybeOne<{ items: unknown }>(
    db,
    sql`SELECT coalesce(jsonb_agg(x.item ORDER BY x.id DESC), '[]'::jsonb) AS items
          FROM (SELECT t.id, jsonb_build_object(
                         'id', t.id::text, 'category', t.category, 'subject', t.subject, 'status', t.status,
                         'createdAtMs', ${msOf(sql`id_time(t.id)`)}, 'closedAtMs', ${msOf(sql`t.closed_at`)},
                         'messages', coalesce((SELECT jsonb_agg(jsonb_build_object('staff', m.author_admin IS NOT NULL, 'body', m.body,
                                                                                   'atMs', ${msOf(sql`id_time(m.id)`)}) ORDER BY m.id)
                                                 FROM support_messages m WHERE m.ticket_id = t.id AND m.kind = 1), '[]'::jsonb)) AS item
                  FROM support_tickets t
                 WHERE t.user_id = ${userId}::bigint
                 ORDER BY t.id DESC
                 LIMIT ${SUPPORT_EXPORT_TICKETS}::integer) x`,
  );
  return z.array(exportTicketRow).parse(row?.items ?? []);
});
