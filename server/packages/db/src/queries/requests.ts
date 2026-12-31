import { z } from 'zod';
import { hasSqlState, isDatabaseError, SqlState } from '../errors.js';
import { execute, identifier, many, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';
import { notHiddenFrom } from './hiddenContacts.js';

/**
 * Message requests: a first message to someone not matched yet. One
 * statement per action (the functions of migrations 0018, 0074 and 0078 to 0080
 * for the send, a further text and the accept); the boxes read the requests and the other side's visibility
 * in one statement; a daily sweep expires pending requests after 14 days
 * and deletes decided ones once their retention is over.
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** A text added to a request after its body. */
export interface RequestText {
  id: string;
  body: string;
  flags: number;
}

const requestTextSchema = z.object({ id, body: z.string(), flags: z.number().int().min(0).max(255) });

export interface RequestSend {
  requestId: string;
  fromId: string;
  toId: string;
  body: string;
  resendAfterDays: number;
  /** Pay with the wallet's direct message (the free quota is spent). */
  pay: boolean;
  ledgerId: string;
  /** The session's store (wallet balances are kept per store). */
  store: number;
  crossStore: boolean;
  /** messages.flags bits the body was screened with (0074); the first message of an accept gets them. */
  flags: number;
  /** The sender's id for the text (0079): the same one again writes and pays nothing. */
  clientId?: string | undefined;
}

export type RequestSendOutcome =
  | {
      outcome: 'sent';
      paid: boolean;
      balance?: number | undefined;
      told: boolean;
      toCard: unknown;
      /** Set when it was written before under the same client id: that request as it is now. */
      prior?: { id: string; status: number; texts: RequestText[] } | undefined;
    }
  | { outcome: 'not_found' | 'already_matched' | 'already_requested' | 'no_balance' };

const sendSchema = z.union([
  z.object({
    outcome: z.literal('sent'),
    paid: z.boolean(),
    balance: z.number().int().optional(),
    told: z.boolean(),
    toCard: z.unknown().optional(),
    replayed: z.boolean().default(false),
    id: id.optional(),
    status: z.number().int().default(1),
    texts: z.array(requestTextSchema).default([]),
  }),
  z.object({ outcome: z.enum(['not_found', 'already_matched', 'already_requested', 'no_balance']) }),
]);

/** `message_request_send()`: the request, its checks and the wallet use when it is paid for. */
export const sendMessageRequest = defineQuery({ name: 'requests.send', statements: 1 }, async (db, r: RequestSend): Promise<RequestSendOutcome> => {
  try {
    const row = await one<{ out: unknown }>(
      db,
      sql`SELECT message_request_send(${r.requestId}::bigint, ${r.fromId}::bigint, ${r.toId}::bigint, ${r.body}::text,
                                      ${r.resendAfterDays}::integer, ${r.pay}::boolean, ${r.ledgerId}::bigint,
                                      ${r.store}::smallint, ${r.crossStore}::boolean, ${r.flags}::smallint, ${r.clientId ?? null}::uuid) AS out`,
    );
    const parsed = sendSchema.parse(row.out);
    return parsed.outcome === 'sent'
      ? { outcome: 'sent', paid: parsed.paid, balance: parsed.balance, told: parsed.told, toCard: parsed.toCard ?? null, prior: parsed.replayed && parsed.id ? { id: parsed.id, status: parsed.status, texts: parsed.texts } : undefined }
      : parsed;
  } catch (error) {
    // Two requests of the pair at the same moment: the second finds the first's pending row.
    if (isDatabaseError(error) && error.code === 'P0001' && error.message === 'already_requested') return { outcome: 'already_requested' };
    if (hasSqlState(error, SqlState.uniqueViolation)) return { outcome: 'already_requested' };
    throw error;
  }
});

export interface RequestAdd extends Omit<RequestSend, 'toId' | 'resendAfterDays'> {
  textId: string;
  /** At most this many texts after the request's body. */
  max: number;
}

export type RequestAddOutcome =
  | { outcome: 'added'; /** Written before under the same client id. */ replayed: boolean; status: number; paid: boolean; told: boolean; toId: string; body: string; flags: number; texts: RequestText[]; toCard: unknown }
  | { outcome: 'not_found' | 'already_matched' | 'full' | 'no_balance' };

const addSchema = z.union([
  z.object({
    outcome: z.literal('added'),
    replayed: z.boolean(),
    status: z.number().int(),
    paid: z.boolean(),
    told: z.boolean(),
    toId: id,
    body: z.string(),
    flags: z.number().int(),
    texts: z.array(requestTextSchema),
    toCard: z.unknown().optional(),
  }),
  z.object({ outcome: z.enum(['not_found', 'already_matched', 'full', 'no_balance']) }),
]);

/** `message_request_add()`: one more text in the sender's waiting request. */
export const addRequestText = defineQuery({ name: 'requests.add', statements: 1 }, async (db, r: RequestAdd): Promise<RequestAddOutcome> => {
  const row = await one<{ out: unknown }>(
    db,
    sql`SELECT message_request_add(${r.textId}::bigint, ${r.requestId}::bigint, ${r.fromId}::bigint, ${r.body}::text, ${r.max}::integer,
                                   ${r.pay}::boolean, ${r.ledgerId}::bigint, ${r.store}::smallint, ${r.crossStore}::boolean, ${r.flags}::smallint,
                                   ${r.clientId ?? null}::uuid) AS out`,
  );
  const parsed = addSchema.parse(row.out);
  return parsed.outcome === 'added' ? { ...parsed, toCard: parsed.toCard ?? null } : parsed;
});

export interface RequestAccepted {
  outcome: 'accepted';
  created: boolean;
  match: { id: string; lo: string; hi: string; state: number; flags: number; source: number };
  fromId: string;
  toId: string;
  body: string;
  /** The first message (null: an accept repeated after it worked, whose message is not stored). */
  messageId: string | null;
  /** The first message's flags: the request's, or the stored message's on a repeated accept. */
  flags: number;
  /** The messages the texts added to the request became, oldest first (none on a repeated accept). */
  more: RequestText[];
  loCard: unknown;
  hiCard: unknown;
}

const acceptSchema = z.union([
  z.object({
    outcome: z.literal('accepted'),
    created: z.boolean(),
    match: z.object({ id, lo: id, hi: id, state: z.number().int(), flags: z.number().int(), source: z.number().int() }),
    fromId: id,
    toId: id,
    body: z.string(),
    messageId: id.nullable(),
    flags: z.number().int().min(0).max(255).default(0),
    more: z.array(requestTextSchema).default([]),
    loCard: z.unknown().optional(),
    hiCard: z.unknown().optional(),
  }),
  z.object({ outcome: z.literal('not_found') }),
]);

/** `message_request_accept()`: the conversation, the request accepted, its body as the first message. */
export const acceptMessageRequest = defineQuery(
  { name: 'requests.accept', statements: 1 },
  async (db, requestId: string, userId: string, matchId: string, messageId: string, moreIds: readonly string[] = []): Promise<RequestAccepted | { outcome: 'not_found' }> => {
    const row = await one<{ out: unknown }>(
      db,
      sql`SELECT message_request_accept(${requestId}::bigint, ${userId}::bigint, ${matchId}::bigint, ${messageId}::bigint, ${[...moreIds]}::bigint[]) AS out`,
    );
    const parsed = acceptSchema.parse(row.out);
    if (parsed.outcome === 'not_found') return parsed;
    return { ...parsed, loCard: parsed.loCard ?? null, hiCard: parsed.hiCard ?? null };
  },
);

/** The recipient declines a pending request (the sender is never told). True when it was pending. */
export const declineMessageRequest = defineQuery(
  { name: 'requests.decline', statements: 1 },
  async (db, requestId: string, userId: string): Promise<boolean> =>
    (await execute(
      db,
      sql`UPDATE message_requests SET status = 3, decided_at = now()
           WHERE id = ${requestId}::bigint AND to_id = ${userId}::bigint AND status = 1`,
    )) > 0,
);

/** The sender takes a pending request back. True when it was pending. */
export const withdrawMessageRequest = defineQuery(
  { name: 'requests.withdraw', statements: 1 },
  async (db, requestId: string, userId: string): Promise<boolean> =>
    (await execute(
      db,
      sql`UPDATE message_requests SET status = 5, decided_at = now()
           WHERE id = ${requestId}::bigint AND from_id = ${userId}::bigint AND status = 1`,
    )) > 0,
);

export interface RequestBoxRow {
  id: string;
  peerId: string;
  body: string;
  /** message_requests.flags: the bits the body was screened with. */
  flags: number;
  /** What the sender added after the body, oldest first; empty for a hidden row. */
  texts: RequestText[];
  /** message_requests.status as it may be shown to this side. */
  status: number;
  /** The other side may be listed (context 1); a hidden row is scanned, never shown. */
  visible: boolean;
  /** Null for a hidden row. */
  peerCard: unknown;
  /** Inbox only: metres between the two effective cell centres; null when hidden, in the sent box, or a cell is unknown. */
  distanceM: number | null;
  /** Inbox only: the sender has a pending super like of the person ({@link pendingSuperLike}). */
  superliked: boolean;
}

/** A pending request reads as expired after this many days. */
export const REQUEST_EXPIRY_DAYS = 14;

interface BoxRow {
  id: string;
  peer: string;
  body: string;
  flags: number;
  status: number;
  visible: boolean;
  card: unknown;
  texts: unknown;
  /** Inbox only. */
  distance_m?: number | null;
  /** Inbox only. */
  superliked?: boolean;
}

/** The texts added to a request, as a jsonb array (null: none). */
const textsOf = (request: SqlFragment) =>
  sql`(SELECT jsonb_agg(jsonb_build_object('id', t.id::text, 'body', t.body, 'flags', t.flags) ORDER BY t.id)
         FROM message_request_texts t WHERE t.request_id = ${request})`;

/** The centre of a person's effective cell (travel while it lasts, else home), over user_locations `alias`. */
const effectiveGeo = (alias: string) => {
  const c = (column: string) => identifier(alias, column);
  return sql`CASE WHEN ${c('travel_until')} > now() THEN ${c('travel_geo')} ELSE ${c('home_geo')} END`;
};

/**
 * Whether `actor` super-liked `target` inside the likes window and the two
 * have not matched (either way), as the like buckets hold a pending liker: a
 * probe of the likes key prefix `(target_id, actor_id)` over the window's
 * partitions, and one of the pair's match key. A plain like never counts.
 */
const pendingSuperLike = (target: SqlFragment, actor: SqlFragment, windowDays: number) =>
  sql`(EXISTS (SELECT 1 FROM likes lk
                WHERE lk.target_id = ${target} AND lk.actor_id = ${actor} AND lk.kind = 2
                  AND lk.id >= id_floor(now() - make_interval(days => ${windowDays}::integer)))
       AND NOT EXISTS (SELECT 1 FROM matches m
                        WHERE m.user_lo = least(${target}, ${actor}) AND m.user_hi = greatest(${target}, ${actor})))`;

/**
 * One page of a box, newest first, keyset on the request id, with the
 * other side's visibility (context 1: hidden, banned and blocked people
 * leave both boxes) and card, in one statement. Every row scanned comes
 * back (`limit + 1`, hidden ones flagged and without a card), so the caller
 * pages on what was scanned, not on what may be shown; a request to or from
 * someone who has hidden the person's number is not even scanned, so no
 * short page and no cursor speaks of it. The inbox holds the
 * pending requests to the person (its partial index), and for each sender
 * who may be shown the distance between the two effective cells and whether
 * they have a pending super like of the person inside `likesWindowDays`; the
 * sent box the person's own requests, where a decline reads as pending, and
 * as expired once a pending request would have expired: a decline is never
 * revealed. The sent box ignores `likesWindowDays`.
 */
export const requestBox = defineQuery(
  { name: 'requests.box', statements: 1 },
  async (db, userId: string, box: 'inbox' | 'sent', limit: number, before: string | null, likesWindowDays: number): Promise<RequestBoxRow[]> => {
    const rows =
      box === 'inbox'
        ? await many<BoxRow>(
            db,
            sql`WITH page AS (
                  SELECT r.id, r.from_id AS peer, r.body, r.flags, r.status
                    FROM message_requests r
                   WHERE r.to_id = ${userId}::bigint AND r.status = 1 AND (${before}::bigint IS NULL OR r.id < ${before}::bigint)
                     AND ${notHiddenFrom(sql`${userId}::bigint`, sql`r.from_id`)}
                   ORDER BY r.id DESC
                   LIMIT ${limit + 1}::integer
                ), seen AS (
                  SELECT v.id FROM visible_subset(${userId}::bigint, ARRAY(SELECT peer FROM page), 1) AS v(id) WHERE NOT waits_unseen(v.id)
                ), here AS (
                  SELECT ${effectiveGeo('ml')} AS geo FROM user_locations ml WHERE ml.user_id = ${userId}::bigint
                )
                SELECT p.id::text AS id, p.peer::text AS peer, p.body, p.flags, p.status, (s.id IS NOT NULL) AS visible,
                       CASE WHEN s.id IS NOT NULL THEN profile_card(p.peer) END AS card,
                       CASE WHEN s.id IS NOT NULL THEN ${textsOf(sql`p.id`)} END AS texts,
                       CASE WHEN s.id IS NOT NULL THEN ST_Distance(here.geo, ${effectiveGeo('ol')}, false)::integer END AS distance_m,
                       CASE WHEN s.id IS NOT NULL THEN ${pendingSuperLike(sql`${userId}::bigint`, sql`p.peer`, likesWindowDays)} ELSE false END AS superliked
                  FROM page p
                  LEFT JOIN seen s ON s.id = p.peer
                  LEFT JOIN here ON true
                  LEFT JOIN user_locations ol ON ol.user_id = p.peer
                 ORDER BY p.id DESC`,
          )
        : await many<BoxRow>(
            db,
            sql`WITH page AS (
                  SELECT r.id, r.to_id AS peer, r.body, r.flags,
                         CASE WHEN r.status = 3 OR (r.status = 1 AND id_time(r.id) < now() - make_interval(days => ${REQUEST_EXPIRY_DAYS}::integer))
                              THEN CASE WHEN id_time(r.id) < now() - make_interval(days => ${REQUEST_EXPIRY_DAYS}::integer) THEN 4 ELSE 1 END
                              ELSE r.status END AS status
                    FROM message_requests r
                   WHERE r.from_id = ${userId}::bigint AND (${before}::bigint IS NULL OR r.id < ${before}::bigint)
                     AND ${notHiddenFrom(sql`${userId}::bigint`, sql`r.to_id`)}
                   ORDER BY r.id DESC
                   LIMIT ${limit + 1}::integer
                ), seen AS (
                  SELECT v.id FROM visible_subset(${userId}::bigint, ARRAY(SELECT peer FROM page), 1) AS v(id)
                )
                SELECT p.id::text AS id, p.peer::text AS peer, p.body, p.flags, p.status, (s.id IS NOT NULL) AS visible,
                       CASE WHEN s.id IS NOT NULL THEN profile_card(p.peer) END AS card,
                       CASE WHEN s.id IS NOT NULL THEN ${textsOf(sql`p.id`)} END AS texts
                  FROM page p LEFT JOIN seen s ON s.id = p.peer
                 ORDER BY p.id DESC`,
          );
    return rows.map((r) => ({
      id: r.id,
      peerId: r.peer,
      body: r.body,
      flags: Number(r.flags ?? 0),
      texts: r.texts === null || r.texts === undefined ? [] : z.array(requestTextSchema).parse(r.texts),
      status: Number(r.status),
      visible: r.visible === true,
      peerCard: r.card ?? null,
      distanceM: r.distance_m === null || r.distance_m === undefined ? null : Number(r.distance_m),
      superliked: r.superliked === true,
    }));
  },
);

export interface RequestSenderView {
  /** The recipient may see the sender now (`can_see`, context 1); when not, nothing else is read and the rest is empty. */
  visible: boolean;
  /** The recipient may see them, but the sender's photos are not approved yet (`waits_unseen`): not visible, and told once they are. */
  held: boolean;
  /** The sender's `profile_card()`; null when they have none, or are not visible. */
  card: unknown;
  /** Metres between the two effective cell centres; null when a cell is unknown, or the sender is not visible. */
  distanceM: number | null;
  /** {@link pendingSuperLike} of the recipient by the sender (false when not visible). */
  superliked: boolean;
}

/**
 * A request's sender as the recipient's inbox reads them ({@link requestBox}):
 * whether the recipient may see them (`can_see`, context 1), and only then
 * the card, the distance between the two effective cells and the pending
 * super like, in one statement. Read after the send has committed, so the
 * visibility the send checked may have changed since (a block either way, a
 * ban, a deletion, a snooze, a shadowban, the test-account bit): it is
 * checked again here, in the same statement as what it guards.
 */
export const requestSender = defineQuery(
  { name: 'requests.sender', statements: 1 },
  async (db, fromId: string, toId: string, likesWindowDays: number): Promise<RequestSenderView> => {
    const row = await one<{ visible: boolean; held: boolean; card: unknown; distance_m: number | null; superliked: boolean | null }>(
      db,
      sql`SELECT v.visible, v.held,
                 CASE WHEN v.visible THEN profile_card(${fromId}::bigint) END AS card,
                 CASE WHEN v.visible THEN
                   (SELECT ST_Distance(${effectiveGeo('tl')}, ${effectiveGeo('fl')}, false)::integer
                      FROM user_locations tl, user_locations fl
                     WHERE tl.user_id = ${toId}::bigint AND fl.user_id = ${fromId}::bigint)
                 END AS distance_m,
                 CASE WHEN v.visible THEN ${pendingSuperLike(sql`${toId}::bigint`, sql`${fromId}::bigint`, likesWindowDays)} ELSE false END AS superliked
            FROM (SELECT s.sees AND NOT s.waits AS visible, s.sees AND s.waits AS held
                    FROM (SELECT can_see(${toId}::bigint, ${fromId}::bigint, 1) AS sees, waits_unseen(${fromId}::bigint) AS waits) s) v`,
    );
    if (row.visible !== true) return { visible: false, held: row.held === true, card: null, distanceM: null, superliked: false };
    return { visible: true, held: false, card: row.card ?? null, distanceM: row.distance_m === null ? null : Number(row.distance_m), superliked: row.superliked === true };
  },
);

/** Pending requests older than the expiry become expired (status 4), a chunk at a time. Returns how many. */
export const expireMessageRequests = defineQuery({ name: 'requests.expire', statements: 1 }, async (db, chunk: number): Promise<number> =>
  execute(
    db,
    sql`UPDATE message_requests SET status = 4, decided_at = now()
         WHERE id IN (SELECT r.id FROM message_requests r
                       WHERE r.status = 1 AND r.id < id_floor(now() - make_interval(days => ${REQUEST_EXPIRY_DAYS}::integer))
                       ORDER BY r.id LIMIT ${chunk}::integer)`,
  ),
);

/**
 * Decided requests whose retention is over (`days`, or app_config
 * `retention.message_requests_days`), deleted with their bodies, a chunk at
 * a time (the partial index on decided_at). Returns how many. A decline's
 * retention runs from when the request would have expired had it been left
 * alone (14 days after it was sent), as an ignored request's does: the
 * sender's box, where a decline reads as pending then expired, never loses a
 * declined request sooner than an ignored one.
 */
export const deleteDecidedRequests = defineQuery(
  { name: 'requests.deleteDecided', statements: 1 },
  async (db, chunk: number, days: number | null = null): Promise<number> =>
    execute(
      db,
      sql`WITH cut AS (
            SELECT now() - make_interval(days => coalesce(${days}::integer,
                     (SELECT (c.value #>> '{}')::integer FROM public.app_config c WHERE c.key = 'retention.message_requests_days'), 30)) AS at
          )
          DELETE FROM message_requests
           WHERE id IN (SELECT r.id FROM message_requests r, cut
                         WHERE r.status <> 1
                           AND r.decided_at < cut.at
                           AND (r.status <> 3 OR id_time(r.id) + make_interval(days => ${REQUEST_EXPIRY_DAYS}::integer) < cut.at)
                         ORDER BY r.decided_at LIMIT ${chunk}::integer)`,
    ),
);

/**
 * Of a person's letters kept while their photos were not approved, those
 * still waiting that the recipient may see now. One statement.
 */
export const heldRequestsDue = defineQuery({ name: 'requests.heldDue', statements: 1 }, async (db, fromId: string, ids: readonly string[]): Promise<{ id: string; toId: string }[]> => {
  const rows = await many<{ id: string; to_id: string }>(
    db,
    sql`SELECT r.id::text AS id, r.to_id::text AS to_id FROM message_requests r
         WHERE r.id = ANY (${ids}::bigint[]) AND r.from_id = ${fromId}::bigint AND r.status = 1 AND can_see(r.to_id, r.from_id, 1)
         ORDER BY r.id`,
  );
  return rows.map((r) => ({ id: r.id, toId: r.to_id }));
});
