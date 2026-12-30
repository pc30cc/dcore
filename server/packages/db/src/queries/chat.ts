import { z } from 'zod';
import { execute, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';
import { conversationHeld } from './retention.js';

/**
 * Chat. Sending, receipts and typing cost no statement on the request path
 * (Valkey and the write-behind stream `wb:msg`); PostgreSQL is read for a
 * conversation's eligibility when its cache expired, for history pages, and
 * for the list state after it expired, and written by the stream writer in
 * batches, by the read-pointer flush once a minute, and by the rare
 * settings and clean-up statements here.
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** A `messages` row, ids as decimal strings. */
export interface MessageRow {
  id: string;
  matchId: string;
  senderId: string;
  refId: string | null;
  kind: number;
  flags: number;
  body: string | null;
}

const messageTuple = z.tuple([id, id, id.nullable(), z.number().int(), z.number().int(), z.string().nullable()]);

function rowsOf(matchId: string, raw: unknown): MessageRow[] {
  return z
    .array(messageTuple)
    .parse(raw ?? [])
    .map(([mid, sender, ref, kind, flags, body]) => ({ id: mid, matchId, senderId: sender, refId: ref, kind, flags, body }));
}

// ─── Eligibility ──────────────────────────────────────────────────────────

export interface ChatEligibilityRow {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  /** The visibility rule (context 2) each way: 1 = lo may be seen by hi, 2 = hi may be seen by lo. */
  vis: number;
}

/** A conversation's state and each side's visibility, when its cached copy expired (one primary-key read). */
export const chatEligibility = defineQuery({ name: 'chat.eligibility', statements: 1 }, async (db, matchId: string): Promise<ChatEligibilityRow | null> => {
  const row = await maybeOne<{ id: string; lo: string; hi: string; state: number; flags: number; source: number; vis: number }>(
    db,
    sql`SELECT m.id::text AS id, m.user_lo::text AS lo, m.user_hi::text AS hi, m.state, m.flags, m.source,
               (CASE WHEN can_see(m.user_hi, m.user_lo, 2) THEN 1 ELSE 0 END
                | CASE WHEN can_see(m.user_lo, m.user_hi, 2) THEN 2 ELSE 0 END) AS vis
          FROM matches m WHERE m.id = ${matchId}::bigint`,
  );
  if (!row) return null;
  return { id: row.id, lo: row.lo, hi: row.hi, state: Number(row.state), flags: Number(row.flags), source: Number(row.source), vis: Number(row.vis) };
});

// ─── History ──────────────────────────────────────────────────────────────

export interface HistoryPageInput {
  matchId: string;
  viewerId: string;
  before?: string | undefined;
  after?: string | undefined;
  limit: number;
}

export type HistoryPage =
  | { found: false }
  | {
      found: true;
      lo: string;
      hi: string;
      state: number;
      loReadId: string;
      hiReadId: string;
      /** The peer may be listed (visibility rule, context 2). */
      visible: boolean;
      /** The peer's own "show online" switch. */
      peerShowsOnline: boolean;
      /** Ascending; empty unless the conversation is active and visible. */
      items: MessageRow[];
      hasMore: boolean;
    };

/**
 * One page of a conversation for one of its two people, in one statement:
 * the membership, state and visibility of the conversation, both read
 * pointers, the peer's "show online", and the messages (a keyset range on
 * the primary key, `limit + 1` rows to tell whether more exist): before an
 * id (newest first, returned ascending), after an id, or the newest page.
 * A message its sender took back comes without its body, whether or not the
 * unsend is on the same page (one probe of `messages_unsent_ref_idx` each).
 */
export const historyPage = defineQuery({ name: 'chat.historyPage', statements: 1 }, async (db, q: HistoryPageInput): Promise<HistoryPage> => {
  const n = q.limit + 1;
  const range =
    q.after !== undefined
      ? sql`SELECT y.id, y.sender_id, y.ref_id, y.kind, y.flags, y.body FROM messages y
             WHERE y.match_id = ${q.matchId}::bigint AND y.id > ${q.after}::bigint ORDER BY y.id ASC LIMIT ${n}::integer`
      : q.before !== undefined
        ? sql`SELECT y.id, y.sender_id, y.ref_id, y.kind, y.flags, y.body FROM messages y
               WHERE y.match_id = ${q.matchId}::bigint AND y.id < ${q.before}::bigint ORDER BY y.id DESC LIMIT ${n}::integer`
        : sql`SELECT y.id, y.sender_id, y.ref_id, y.kind, y.flags, y.body FROM messages y
               WHERE y.match_id = ${q.matchId}::bigint ORDER BY y.id DESC LIMIT ${n}::integer`;
  const row = await maybeOne<{
    lo: string;
    hi: string;
    state: number;
    lo_read: string;
    hi_read: string;
    visible: boolean;
    peer_online: boolean;
    rows: unknown;
  }>(
    db,
    sql`WITH m AS (
          SELECT x.id, x.user_lo, x.user_hi, x.state, x.lo_read_id, x.hi_read_id,
                 CASE WHEN x.user_lo = ${q.viewerId}::bigint THEN x.user_hi ELSE x.user_lo END AS peer
            FROM matches x
           WHERE x.id = ${q.matchId}::bigint AND (x.user_lo = ${q.viewerId}::bigint OR x.user_hi = ${q.viewerId}::bigint)
        ), g AS (
          SELECT m.*, can_see(${q.viewerId}::bigint, m.peer, 2) AS visible,
                 coalesce((SELECT p.show_online FROM profiles p WHERE p.user_id = m.peer), false) AS peer_online
            FROM m
        )
        SELECT g.user_lo::text AS lo, g.user_hi::text AS hi, g.state, g.lo_read_id::text AS lo_read, g.hi_read_id::text AS hi_read,
               g.visible, g.peer_online,
               CASE WHEN g.state = 1 AND g.visible THEN
                 (SELECT coalesce(jsonb_agg(jsonb_build_array(r.id::text, r.sender_id::text, r.ref_id::text, r.kind, r.flags,
                           -- A body its sender took back reads as gone on every page, before the clear job removes it.
                           CASE WHEN r.body IS NOT NULL AND r.kind IN (1, 2, 3, 4, 6, 7)
                                     AND EXISTS (SELECT 1 FROM messages u
                                                  WHERE u.match_id = ${q.matchId}::bigint AND u.kind = 8 AND u.ref_id = r.id
                                                    AND u.sender_id = r.sender_id
                                                    -- Minted after its target (a minute of clock slack): older partitions are skipped.
                                                    AND u.id > r.id - (60000::bigint << 22))
                                THEN NULL ELSE r.body END) ORDER BY r.id), '[]'::jsonb)
                    FROM (${range}) r)
               END AS rows
          FROM g`,
  );
  if (!row) return { found: false };
  let items = rowsOf(q.matchId, row.rows);
  const hasMore = items.length > q.limit;
  if (hasMore) items = q.after !== undefined ? items.slice(0, q.limit) : items.slice(items.length - q.limit);
  return {
    found: true,
    lo: row.lo,
    hi: row.hi,
    state: Number(row.state),
    loReadId: row.lo_read,
    hiReadId: row.hi_read,
    visible: row.visible === true,
    peerShowsOnline: row.peer_online === true,
    items,
    hasMore,
  };
});

export interface MessageOrigin {
  senderId: string;
  kind: number;
  refId: string | null;
}

/** Who sent a message, its kind and ref (the unsend check, when the message is durable already); null when there is no such message. */
export const messageSender = defineQuery({ name: 'chat.messageSender', statements: 1 }, async (db, matchId: string, messageId: string): Promise<MessageOrigin | null> => {
  const row = await maybeOne<{ sender: string; kind: number; ref: string | null }>(
    db,
    sql`SELECT y.sender_id::text AS sender, y.kind::integer AS kind, y.ref_id::text AS ref
          FROM messages y WHERE y.match_id = ${matchId}::bigint AND y.id = ${messageId}::bigint`,
  );
  return row ? { senderId: row.sender, kind: Number(row.kind), refId: row.ref ?? null } : null;
});

/** Whether a voice or photo message names this file (the orphan check, once the stream is durable past its send window). */
export const recordingSent = defineQuery({ name: 'chat.recordingSent', statements: 1 }, async (db, matchId: string, mediaId: string): Promise<boolean> => {
  const row = await one<{ yes: boolean }>(
    db,
    sql`SELECT EXISTS (SELECT 1 FROM messages y
                        WHERE y.match_id = ${matchId}::bigint AND y.kind IN (2, 3) AND y.ref_id = ${mediaId}::bigint
                          -- Sent after its upload: older partitions are skipped.
                          AND y.id > ${mediaId}::bigint) AS yes`,
  );
  return row.yes === true;
});

// ─── The write-behind writer ──────────────────────────────────────────────

/**
 * A batch of the stream in one statement: seven arrays, a multi-row INSERT
 * that skips rows already there (a replayed batch, a message written
 * directly), each row routed to its month's partition by id. Returns how
 * many rows it inserted.
 */
export const insertMessages = defineQuery({ name: 'chat.insertMessages', statements: 1 }, async (db, rows: readonly MessageRow[]): Promise<number> => {
  if (rows.length === 0) return 0;
  return execute(
    db,
    sql`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body)
        SELECT * FROM unnest(${rows.map((r) => r.matchId)}::bigint[], ${rows.map((r) => r.id)}::bigint[], ${rows.map((r) => r.senderId)}::bigint[],
                             ${rows.map((r) => r.refId)}::bigint[], ${rows.map((r) => r.kind)}::smallint[], ${rows.map((r) => r.flags)}::smallint[],
                             ${rows.map((r) => r.body)}::text[])
        ON CONFLICT (match_id, id) DO NOTHING`,
  );
});

// ─── Read pointers ────────────────────────────────────────────────────────

/**
 * The read pointers that moved, for every conversation of a flush, in one
 * statement (`matches_flush_read()`: only forward, only rows that move).
 * "0" for a side that did not move. Returns the rows written.
 */
export const flushReadPointers = defineQuery(
  { name: 'chat.flushReadPointers', statements: 1 },
  async (db, pointers: readonly { matchId: string; lo: string; hi: string }[]): Promise<number> => {
    if (pointers.length === 0) return 0;
    const row = await one<{ n: number }>(
      db,
      sql`SELECT matches_flush_read(${pointers.map((p) => p.matchId)}::bigint[], ${pointers.map((p) => p.lo)}::bigint[],
                                    ${pointers.map((p) => p.hi)}::bigint[]) AS n`,
    );
    return Number(row.n);
  },
);

// ─── The list state ───────────────────────────────────────────────────────

export interface ConversationTailRow {
  matchId: string;
  lo: string;
  hi: string;
  loReadId: string;
  hiReadId: string;
  /** The newest message (null: none yet). */
  last: MessageRow | null;
  /** For the viewer asked about: the peer's messages after the viewer's read pointer, counted up to 100. */
  unread: number;
}

/** Messages counted as unread at most (a badge shows 99+). */
export const UNREAD_COUNT_CAP = 100;

/**
 * The newest message as the live list state keeps it (`lm:`, send.lua): the
 * newest row that is news (not a reaction, not an unsend), or the unsend of
 * that very row when its sender took it back. A bounded probe of the primary
 * key from the newest row back to that one.
 */
function lastOf(matchId: SqlFragment): SqlFragment {
  return sql`(SELECT jsonb_build_array(z.id::text, z.sender_id::text, z.ref_id::text, z.kind, z.flags, z.body)
                FROM (SELECT y.id FROM messages y WHERE y.match_id = ${matchId} AND y.kind NOT IN (7, 8) ORDER BY y.id DESC LIMIT 1) n
               CROSS JOIN LATERAL (SELECT w.id, w.sender_id, w.ref_id, w.kind, w.flags, w.body FROM messages w
                                    WHERE w.match_id = ${matchId} AND w.id >= n.id AND (w.id = n.id OR (w.kind = 8 AND w.ref_id = n.id))
                                    ORDER BY w.id DESC LIMIT 1) z)`;
}

/**
 * What counts as unread for the person who did not send it (`u`, as the live
 * counts): not a reaction or an unsend, and a call line only for a call that
 * was missed or cancelled (its caller is the line's sender, so the reader is
 * the callee); a body that is not a call summary counts nothing.
 */
const countedUnread = sql`u.kind NOT IN (7, 8)
  AND (u.kind <> 5 OR (CASE WHEN pg_input_is_valid(u.body, 'jsonb') THEN u.body::jsonb ->> 'o' END) IN ('3', '4'))`;

/**
 * The newest message and both read pointers of each conversation, in one
 * statement (a primary-key probe per conversation): the list state when
 * Valkey's copy expired or was lost. With a viewer, also how many of the
 * peer's messages that viewer has not read (bounded; reactions and
 * unsends are not counted).
 */
export const conversationTails = defineQuery(
  { name: 'chat.conversationTails', statements: 1 },
  async (db, matchIds: readonly string[], viewerId: string | null): Promise<ConversationTailRow[]> => {
    if (matchIds.length === 0) return [];
    const rows = await many<{ id: string; lo: string; hi: string; lo_read: string; hi_read: string; last: unknown; unread: number }>(
      db,
      sql`SELECT m.id::text AS id, m.user_lo::text AS lo, m.user_hi::text AS hi, m.lo_read_id::text AS lo_read, m.hi_read_id::text AS hi_read,
                 ${lastOf(sql`m.id`)} AS last,
                 CASE WHEN ${viewerId}::bigint IS NULL THEN 0 ELSE
                   cardinality(ARRAY(
                     SELECT 1 FROM messages u
                      WHERE u.match_id = m.id
                        AND u.id > CASE WHEN m.user_lo = ${viewerId}::bigint THEN m.lo_read_id ELSE m.hi_read_id END
                        AND u.sender_id <> ${viewerId}::bigint AND ${countedUnread}
                      LIMIT ${UNREAD_COUNT_CAP}::integer))
                 END AS unread
            FROM matches m
           WHERE m.id = ANY (${matchIds}::bigint[])`,
    );
    return rows.map((r) => {
      const last = r.last === null ? [] : rowsOf(r.id, [r.last]);
      return {
        matchId: r.id,
        lo: r.lo,
        hi: r.hi,
        loReadId: r.lo_read,
        hiReadId: r.hi_read,
        last: last[0] ?? null,
        unread: Number(r.unread),
      };
    });
  },
);

// ─── Quiet-turn reminders ─────────────────────────────────────────────────

export interface NudgeCandidate {
  matchId: string;
  /** Whom the reminder is for. */
  userId: string;
  /** Read the conversation's newest message too (Valkey holds no copy of it). */
  withLast: boolean;
}

export interface NudgeFactsRow {
  matchId: string;
  userId: string;
  peerId: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  /** pair_visible() (context 1) both ways: blocks, bans, deletion, snooze and shadowbans; a hidden number changes nothing between two who talk. */
  visible: boolean;
  notifyFlags: number;
  /** Where the person's day is (as campaigns read it). */
  cityId: number | null;
  country: string | null;
  peerName: string | null;
  /** The newest message, as conversationTails reads it: null when there is none, or when it was not asked for. */
  last: MessageRow | null;
}

/**
 * What the reminder sweep checks for each candidate, in one statement: the
 * conversation (a person who is not one of its two gets no row), whether
 * both people may see each other, the person's switches and zone, the
 * peer's display name and, where asked, the newest message.
 */
export const nudgeFacts = defineQuery({ name: 'chat.nudgeFacts', statements: 1 }, async (db, candidates: readonly NudgeCandidate[]): Promise<NudgeFactsRow[]> => {
  if (candidates.length === 0) return [];
  const rows = await many<{
    match_id: string;
    user_id: string;
    peer_id: string;
    lo: string;
    hi: string;
    state: number;
    flags: number;
    visible: boolean;
    notify_flags: number;
    city_id: number | null;
    country: string | null;
    peer_name: string | null;
    last: unknown;
  }>(
    db,
    sql`SELECT m.id::text AS match_id, x.u::text AS user_id, p.peer::text AS peer_id, m.user_lo::text AS lo, m.user_hi::text AS hi,
               m.state, m.flags, (pair_visible(x.u, p.peer, 1) AND pair_visible(p.peer, x.u, 1)) AS visible,
               u.notify_flags, l.home_city_id AS city_id, coalesce(u.country, l.country) AS country,
               pf.display_name AS peer_name,
               CASE WHEN x.w THEN ${lastOf(sql`m.id`)} END AS last
          FROM unnest(${candidates.map((c) => c.matchId)}::bigint[], ${candidates.map((c) => c.userId)}::bigint[],
                      ${candidates.map((c) => c.withLast)}::boolean[]) AS x(m, u, w)
          JOIN matches m ON m.id = x.m AND x.u IN (m.user_lo, m.user_hi)
         CROSS JOIN LATERAL (SELECT CASE WHEN m.user_lo = x.u THEN m.user_hi ELSE m.user_lo END AS peer) p
          JOIN users u ON u.id = x.u
          LEFT JOIN user_locations l ON l.user_id = x.u
          LEFT JOIN profiles pf ON pf.user_id = p.peer`,
  );
  return rows.map((r) => ({
    matchId: r.match_id,
    userId: r.user_id,
    peerId: r.peer_id,
    lo: r.lo,
    hi: r.hi,
    state: Number(r.state),
    flags: Number(r.flags),
    visible: r.visible,
    notifyFlags: Number(r.notify_flags),
    cityId: r.city_id === null ? null : Number(r.city_id),
    country: r.country,
    peerName: r.peer_name,
    last: r.last === null || r.last === undefined ? null : (rowsOf(r.match_id, [r.last])[0] ?? null),
  }));
});

// ─── Conversation settings ────────────────────────────────────────────────

export interface ConversationFlagsWrite {
  matchId: string;
  userId: string;
  allowCalls?: boolean | undefined;
  muted?: boolean | undefined;
}

export interface ConversationFlagsRow {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  /** The flags before the change. */
  before: number;
  loReadId: string;
  hiReadId: string;
  /** The other person's card (null: hidden, gone). */
  peerCard: unknown;
  /** The other person may see the person (visibility rule, context 2): only then are they told of a change. */
  seenByPeer: boolean;
}

/**
 * The person's own call consent and mute of one active conversation
 * (`matches.flags`: 1/2 calls allowed by lo/hi, 4/8 muted by lo/hi), in one
 * statement; written only when one of the person's own bits changes, and
 * computed from the row as it is when written, so a concurrent change of the
 * other person's bits is kept. Null when the person is not in an active
 * conversation of that id.
 */
export const setConversationFlags = defineQuery(
  { name: 'chat.setConversationFlags', statements: 1 },
  async (db, w: ConversationFlagsWrite): Promise<ConversationFlagsRow | null> => {
    const calls = w.allowCalls ?? null;
    const muted = w.muted ?? null;
    const row = await maybeOne<{
      id: string;
      lo: string;
      hi: string;
      state: number;
      flags: number;
      source: number;
      before: number;
      lo_read: string;
      hi_read: string;
      card: unknown;
      seen_by_peer: boolean;
    }>(
      db,
      sql`WITH cur AS (
            SELECT x.id, x.user_lo, x.user_hi, x.flags AS before,
                   CASE WHEN x.user_lo = ${w.userId}::bigint THEN 1 ELSE 2 END AS call_bit,
                   CASE WHEN x.user_lo = ${w.userId}::bigint THEN 4 ELSE 8 END AS mute_bit,
                   CASE WHEN x.user_lo = ${w.userId}::bigint THEN x.user_hi ELSE x.user_lo END AS peer
              FROM matches x
             WHERE x.id = ${w.matchId}::bigint AND x.state = 1
               AND (x.user_lo = ${w.userId}::bigint OR x.user_hi = ${w.userId}::bigint)
          ), next AS (
            SELECT c.*,
                   (CASE WHEN ${calls}::boolean IS NULL THEN c.before & c.call_bit WHEN ${calls}::boolean THEN c.call_bit ELSE 0 END
                    | CASE WHEN ${muted}::boolean IS NULL THEN c.before & c.mute_bit WHEN ${muted}::boolean THEN c.mute_bit ELSE 0 END
                    | (c.before & ~(c.call_bit | c.mute_bit)))::smallint AS flags
              FROM cur c
          ), up AS (
            UPDATE matches m
               SET flags = ((m.flags & ~(n.call_bit | n.mute_bit)) | (n.flags & (n.call_bit | n.mute_bit)))::smallint
              FROM next n
             WHERE m.id = n.id AND (m.flags & (n.call_bit | n.mute_bit)) <> (n.flags & (n.call_bit | n.mute_bit))
            RETURNING m.id, m.flags
          )
          SELECT n.id::text AS id, n.user_lo::text AS lo, n.user_hi::text AS hi, x.state,
                 coalesce((SELECT u.flags FROM up u WHERE u.id = n.id), n.flags) AS flags, x.source, n.before,
                 x.lo_read_id::text AS lo_read, x.hi_read_id::text AS hi_read,
                 CASE WHEN can_see(${w.userId}::bigint, n.peer, 2) THEN profile_card(n.peer) END AS card,
                 can_see(n.peer, ${w.userId}::bigint, 2) AS seen_by_peer
            FROM next n JOIN matches x ON x.id = n.id`,
    );
    if (!row) return null;
    return {
      id: row.id,
      lo: row.lo,
      hi: row.hi,
      state: Number(row.state),
      flags: Number(row.flags),
      source: Number(row.source),
      before: Number(row.before),
      loReadId: row.lo_read,
      hiReadId: row.hi_read,
      peerCard: row.card ?? null,
      seenByPeer: row.seen_by_peer === true,
    };
  },
);

// ─── Unsend and evidence ──────────────────────────────────────────────────

/**
 * The body of a taken-back message, removed once the window in which a
 * report may still copy it is over (flag 8, body NULL); only the sender's
 * own message, only once. Never while a legal hold names the conversation
 * or either of its people (`conversationHeld`, as the purge paths keep it):
 * `held` then, and the caller tries again later. A message hidden by
 * moderation (flag 2) keeps its body and its file for the moderators:
 * `nothing`, as the daily sweep leaves it. `cleared` when it was cleared
 * now, `nothing` when there was nothing to clear. `mediaId` names the file
 * of a voice or photo message of the sender's that is not hidden (cleared
 * now or before), which the caller deletes; null otherwise, and while held.
 * `keptMediaId` names that file when it stays (hidden, or held): the caller
 * keeps it refused to both members for as long as it exists.
 */
export interface UnsentClear {
  outcome: 'cleared' | 'held' | 'nothing';
  mediaId: string | null;
  keptMediaId: string | null;
}

export const clearUnsentBody = defineQuery(
  { name: 'chat.clearUnsentBody', statements: 1 },
  async (db, matchId: string, messageId: string, senderId: string): Promise<UnsentClear> => {
    const row = await one<{ outcome: string; media: string | null; kept: string | null }>(
      db,
      sql`WITH m AS (SELECT x.id, x.user_lo, x.user_hi FROM matches x WHERE x.id = ${matchId}::bigint),
               held AS (SELECT EXISTS (SELECT 1 FROM m WHERE ${conversationHeld(sql`m.id`, sql`m.user_lo`, sql`m.user_hi`)}) AS yes),
               up AS (UPDATE messages SET body = NULL, flags = flags | 8
                       WHERE match_id = ${matchId}::bigint AND id = ${messageId}::bigint AND sender_id = ${senderId}::bigint
                         -- Every kind with a body of its sender's (text, photo, voice, GIF, a like's note, a reaction), as the history hides them.
                         AND kind IN (1, 2, 3, 4, 6, 7) AND (flags & 8) = 0 AND (flags & 2) = 0 AND NOT (SELECT yes FROM held)
                      RETURNING 1),
               media AS (SELECT y.ref_id::text AS ref, ((y.flags & 2) <> 0 OR (SELECT yes FROM held)) AS kept FROM messages y
                          WHERE y.match_id = ${matchId}::bigint AND y.id = ${messageId}::bigint AND y.sender_id = ${senderId}::bigint
                            AND y.kind IN (2, 3) AND y.ref_id IS NOT NULL)
          SELECT CASE WHEN (SELECT yes FROM held) THEN 'held' WHEN EXISTS (SELECT 1 FROM up) THEN 'cleared' ELSE 'nothing' END AS outcome,
                 (SELECT ref FROM media WHERE NOT kept) AS media,
                 (SELECT ref FROM media WHERE kept) AS kept`,
    );
    const outcome = row.outcome === 'held' ? 'held' : row.outcome === 'cleared' ? 'cleared' : 'nothing';
    return { outcome, mediaId: row.media ?? null, keptMediaId: row.kept ?? null };
  },
);

/** A view-once photo the recipient opened: flag 32 (one UPDATE of its row); `nothing` when it is not there or already marked. */
export const markViewOnceOpened = defineQuery(
  { name: 'chat.markViewOnceOpened', statements: 1 },
  async (db, matchId: string, messageId: string): Promise<'marked' | 'nothing'> => {
    const rows = await many<{ ok: number }>(
      db,
      sql`UPDATE messages SET flags = flags | 32
           WHERE match_id = ${matchId}::bigint AND id = ${messageId}::bigint AND kind = 2 AND (flags & 16) <> 0 AND (flags & 32) = 0
          RETURNING 1 AS ok`,
    );
    return rows.length > 0 ? 'marked' : 'nothing';
  },
);

export interface ViewOnceClearItem {
  matchId: string;
  messageId: string;
}

/**
 * View-once photos whose files are to be deleted, in one statement: each
 * row gets `bits` (64, file deleted; with 32 for one that was opened)
 * unless a legal hold names its conversation or either person. The ones
 * held are returned (their files stay); a row already marked is left as
 * it is.
 */
export const clearViewOnce = defineQuery(
  { name: 'chat.clearViewOnce', statements: 1 },
  async (db, items: readonly ViewOnceClearItem[], bits: number): Promise<{ held: ViewOnceClearItem[]; marked: number }> => {
    if (items.length === 0) return { held: [], marked: 0 };
    const rows = await many<{ match_id: string; id: string; held: boolean; marked: boolean }>(
      db,
      sql`WITH items AS (SELECT DISTINCT t.match_id, t.id FROM unnest(${items.map((i) => i.matchId)}::bigint[], ${items.map((i) => i.messageId)}::bigint[]) AS t(match_id, id)),
               held AS (SELECT i.match_id, i.id,
                               EXISTS (SELECT 1 FROM matches x, legal_holds h
                                        WHERE x.id = i.match_id AND h.released_at IS NULL
                                          AND (h.match_id = x.id OR h.user_id = x.user_lo OR h.user_id = x.user_hi)) AS yes
                          FROM items i),
               up AS (UPDATE messages m SET flags = m.flags | ${bits}::smallint
                        FROM held
                       WHERE m.match_id = held.match_id AND m.id = held.id AND NOT held.yes
                         AND m.kind = 2 AND (m.flags & 16) <> 0 AND (m.flags & ${bits}::smallint) <> ${bits}::smallint
                      RETURNING m.match_id, m.id)
          SELECT held.match_id::text AS match_id, held.id::text AS id, held.yes AS held,
                 EXISTS (SELECT 1 FROM up WHERE up.match_id = held.match_id AND up.id = held.id) AS marked
            FROM held`,
    );
    return {
      held: rows.filter((r) => r.held).map((r) => ({ matchId: r.match_id, messageId: r.id })),
      marked: rows.filter((r) => r.marked).length,
    };
  },
);

export interface ChatEvidenceInput {
  reportId: string;
  filingId: string;
  matchId: string | null;
  messageIds: readonly string[];
  /** How many of the conversation's messages before the filing are copied as its context. */
  context: number;
  /** Messages still in the write-behind stream, as evidence rows (after a long wait). */
  pending: readonly Record<string, unknown>[];
}

/** One filing's chat evidence copied into its report (`report_chat_evidence()`); -1 when the report is gone. */
export const writeChatEvidence = defineQuery({ name: 'chat.writeEvidence', statements: 1 }, async (db, e: ChatEvidenceInput): Promise<number> => {
  const row = await one<{ n: number }>(
    db,
    sql`SELECT report_chat_evidence(${e.reportId}::bigint, ${e.filingId}::bigint, ${e.matchId}::bigint, ${[...e.messageIds]}::bigint[],
                                    ${e.context}::integer, ${JSON.stringify(e.pending)}::jsonb) AS n`,
  );
  return Number(row.n);
});

/** A whole-number app_config value (a retention in days), or null when the key is not set. */
export const configNumber = defineQuery({ name: 'chat.configNumber', statements: 1 }, async (db, key: string): Promise<number | null> => {
  const row = await maybeOne<{ n: number | null }>(
    db,
    sql`SELECT CASE WHEN jsonb_typeof(c.value) = 'number' THEN (c.value #>> '{}')::numeric::integer END AS n
          FROM public.app_config c WHERE c.key = ${key}::text`,
  );
  return row?.n ?? null;
});

export interface ConversationListRow {
  id: string;
  lo: string;
  hi: string;
  peerId: string;
  state: number;
  flags: number;
  source: number;
  loReadId: string;
  hiReadId: string;
  /** visible_subset context 2: the peer may be listed. */
  visible: boolean;
  peerCard: unknown;
  /** The newest message (null: none yet, or the peer is not visible). */
  last: MessageRow | null;
  /** The peer's messages after the person's read pointer, counted up to {@link UNREAD_COUNT_CAP}. */
  unread: number;
}

/**
 * Every active conversation of a person with what its list shows, in one
 * statement: both sides of the pair key, the visibility of each peer
 * (context 2: a snoozed peer stays), the peer's card, the newest message
 * (a primary-key probe per conversation) and the unread count (bounded;
 * reactions and unsends are not counted). The rebuild of a conversation
 * list after a cache loss.
 */
export const conversationList = defineQuery({ name: 'chat.conversationList', statements: 1 }, async (db, userId: string): Promise<ConversationListRow[]> => {
  const rows = await many<{
    id: string;
    lo: string;
    hi: string;
    peer: string;
    state: number;
    flags: number;
    source: number;
    lo_read: string;
    hi_read: string;
    visible: boolean;
    card: unknown;
    last: unknown;
    unread: number;
  }>(
    db,
    sql`WITH mine AS (
          SELECT m.id, m.user_lo, m.user_hi, m.user_hi AS peer, m.state, m.flags, m.source, m.lo_read_id, m.hi_read_id, m.lo_read_id AS my_read
            FROM matches m WHERE m.user_lo = ${userId}::bigint AND m.state = 1
          UNION ALL
          SELECT m.id, m.user_lo, m.user_hi, m.user_lo, m.state, m.flags, m.source, m.lo_read_id, m.hi_read_id, m.hi_read_id
            FROM matches m WHERE m.user_hi = ${userId}::bigint AND m.state = 1
        ), seen AS (
          SELECT v.id FROM visible_subset(${userId}::bigint, ARRAY(SELECT peer FROM mine), 2) AS v(id)
        )
        SELECT x.id::text AS id, x.user_lo::text AS lo, x.user_hi::text AS hi, x.peer::text AS peer, x.state, x.flags, x.source,
               x.lo_read_id::text AS lo_read, x.hi_read_id::text AS hi_read, s.visible,
               CASE WHEN s.visible THEN profile_card(x.peer) END AS card,
               CASE WHEN s.visible THEN ${lastOf(sql`x.id`)} END AS last,
               CASE WHEN s.visible THEN
                 cardinality(ARRAY(
                   SELECT 1 FROM messages u
                    WHERE u.match_id = x.id AND u.id > x.my_read AND u.sender_id <> ${userId}::bigint AND ${countedUnread}
                    LIMIT ${UNREAD_COUNT_CAP}::integer))
               ELSE 0 END AS unread
          FROM mine x
          CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM seen z WHERE z.id = x.peer) AS visible) s`,
  );
  return rows.map((r) => ({
    id: r.id,
    lo: r.lo,
    hi: r.hi,
    peerId: r.peer,
    state: Number(r.state),
    flags: Number(r.flags),
    source: Number(r.source),
    loReadId: r.lo_read,
    hiReadId: r.hi_read,
    visible: r.visible === true,
    peerCard: r.card ?? null,
    last: r.last === null ? null : (rowsOf(r.id, [r.last])[0] ?? null),
    unread: Number(r.unread),
  }));
});
