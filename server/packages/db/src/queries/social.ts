import { z } from 'zod';
import { execute, many, maybeOne, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';
import { notHiddenFrom } from './hiddenContacts.js';
import { conversationHeld, reportAwaitsEvidence } from './retention.js';

/**
 * Likes, matches and conversations. The request paths touch PostgreSQL only
 * where correctness needs it: the match INSERT (with the pre-minted id), the
 * mutual-like look-up of a `check`, a super like paid from the wallet, the
 * likes list's visibility, the conversation list after a cache loss, and the
 * unmatch. The write-behind worker inserts likes in batches, and creates and
 * finishes matches from `wb:match`.
 *
 * Every list goes through the visibility rule of 0006 (`can_see`,
 * `visible_subset`); a pair that is blocked, or where either side is hidden,
 * never gets a match.
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

export interface MatchRow {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  /** The match was created by this statement. */
  created: boolean;
  /** `profile_card()` of each side (null when that person has no card: gone, hidden, not active). */
  loCard: unknown;
  hiCard: unknown;
}

interface MatchRecord {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  created: boolean;
  lo_card: unknown;
  hi_card: unknown;
}

function matchRow(r: MatchRecord): MatchRow {
  return {
    id: id.parse(r.id),
    lo: id.parse(r.lo),
    hi: id.parse(r.hi),
    state: Number(r.state),
    flags: Number(r.flags),
    source: Number(r.source),
    created: r.created === true,
    loCard: r.lo_card ?? null,
    hiCard: r.hi_card ?? null,
  };
}

export interface CreateMatch {
  matchId: string;
  /** Who liked second. */
  actorId: string;
  /** Who liked first. */
  targetId: string;
  /** matches.source: 1 mutual like, 2 super like, 4 like on an item. */
  source: 1 | 2 | 4;
}

/**
 * The match of a mutual like, in one statement (`match_create()`, 0017):
 * INSERT with the pre-minted id unless the pair already has a match (`ON
 * CONFLICT (user_lo, user_hi) DO NOTHING`), only while each may see the
 * other in discovery (no block, both active, neither shadowbanned, the same
 * test-account side) and the first one has not hidden the second's number (a
 * number the second one hides is no bar: this like is their own wish). It
 * runs under the pair's advisory lock (the one
 * `block_apply()` takes) and share locks on both accounts' rows, so a block,
 * a ban or a deletion committing at the same moment is never passed: either
 * it commits first and no match is made, or it waits and then ends the
 * match. It returns the row it created, or the pair's existing row
 * (`created` false; its id is the pre-minted one when the other writer was
 * first), with both people's cards. No row: the pair may not match (or a
 * concurrent writer of the same pair has not committed yet; {@link
 * matchOfPair} reads it again). New matches take the call bits from both
 * profiles' accept_calls.
 */
export const createMatch = defineQuery({ name: 'social.createMatch', statements: 1 }, async (db, m: CreateMatch): Promise<MatchRow | null> => {
  const row = await maybeOne<MatchRecord>(
    db,
    sql`SELECT c.o_id::text AS id, c.o_lo::text AS lo, c.o_hi::text AS hi, c.o_state AS state, c.o_flags AS flags, c.o_source AS source,
               c.o_created AS created, c.o_lo_card AS lo_card, c.o_hi_card AS hi_card
          FROM match_create(${m.matchId}::bigint, ${m.actorId}::bigint, ${m.targetId}::bigint, ${m.source}::smallint) AS c`,
  );
  return row ? matchRow(row) : null;
});

/** The pair's match (any state) with both cards, or null; for the rare race where a concurrent INSERT of the same pair hid it. */
export const matchOfPair = defineQuery({ name: 'social.matchOfPair', statements: 1 }, async (db, a: string, b: string): Promise<MatchRow | null> => {
  const row = await maybeOne<MatchRecord>(
    db,
    sql`SELECT m.id::text AS id, m.user_lo::text AS lo, m.user_hi::text AS hi, m.state, m.flags, m.source, false AS created,
               profile_card(m.user_lo) AS lo_card, profile_card(m.user_hi) AS hi_card
          FROM matches m
         WHERE m.user_lo = least(${a}::bigint, ${b}::bigint) AND m.user_hi = greatest(${a}::bigint, ${b}::bigint)`,
  );
  return row ? matchRow(row) : null;
});

export interface MatchRecordRow {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
}

/** One match by id (the cache miss of `mt:<id>`). */
export const matchById = defineQuery({ name: 'social.matchById', statements: 1 }, async (db, matchId: string): Promise<MatchRecordRow | null> => {
  const row = await maybeOne<{ id: string; lo: string; hi: string; state: number; flags: number; source: number }>(
    db,
    sql`SELECT m.id::text AS id, m.user_lo::text AS lo, m.user_hi::text AS hi, m.state, m.flags, m.source
          FROM matches m WHERE m.id = ${matchId}::bigint`,
  );
  return row ? { id: row.id, lo: row.lo, hi: row.hi, state: Number(row.state), flags: Number(row.flags), source: Number(row.source) } : null;
});

/** Several matches by id, in one statement (the cache misses of a conversation page). */
export const matchesByIds = defineQuery({ name: 'social.matchesByIds', statements: 1 }, async (db, matchIds: readonly string[]): Promise<MatchRecordRow[]> => {
  if (matchIds.length === 0) return [];
  const rows = await many<{ id: string; lo: string; hi: string; state: number; flags: number; source: number }>(
    db,
    sql`SELECT m.id::text AS id, m.user_lo::text AS lo, m.user_hi::text AS hi, m.state, m.flags, m.source
          FROM matches m WHERE m.id = ANY (${matchIds}::bigint[])`,
  );
  return rows.map((r) => ({ id: r.id, lo: r.lo, hi: r.hi, state: Number(r.state), flags: Number(r.flags), source: Number(r.source) }));
});

/**
 * An unmatch by one of its two people: state 2, only while it is active.
 * Returns the pair, or null (not a member, already ended, unknown).
 */
export const unmatch = defineQuery(
  { name: 'social.unmatch', statements: 1 },
  async (db, matchId: string, userId: string): Promise<{ lo: string; hi: string } | null> =>
    maybeOne<{ lo: string; hi: string }>(
      db,
      sql`UPDATE matches m
             SET state = 2, ended_at = now(), ended_by = CASE WHEN m.user_lo = ${userId}::bigint THEN 1 ELSE 2 END
           WHERE m.id = ${matchId}::bigint AND m.state = 1
             AND (m.user_lo = ${userId}::bigint OR m.user_hi = ${userId}::bigint)
         RETURNING m.user_lo::text AS lo, m.user_hi::text AS hi`,
    ),
);

/**
 * The fallback of mutual-like detection while the buckets are incomplete:
 * did `targetId` like `actorId` within the window (a primary-key point
 * look-up over the window's partitions), and may the two still match (no
 * block, no match yet)?
 */
export const mutualLikeExists = defineQuery(
  { name: 'social.mutualLikeExists', statements: 1 },
  async (db, actorId: string, targetId: string, windowDays: number): Promise<boolean> => {
    const row = await maybeOne<{ found: boolean }>(
      db,
      sql`SELECT EXISTS (SELECT 1 FROM likes l
                          WHERE l.target_id = ${actorId}::bigint AND l.actor_id = ${targetId}::bigint
                            AND l.id >= id_floor(now() - make_interval(days => ${windowDays}::integer)))
             AND NOT EXISTS (SELECT 1 FROM blocks b
                              WHERE b.user_lo = least(${actorId}::bigint, ${targetId}::bigint)
                                AND b.user_hi = greatest(${actorId}::bigint, ${targetId}::bigint))
             AND NOT EXISTS (SELECT 1 FROM matches m
                              WHERE m.user_lo = least(${actorId}::bigint, ${targetId}::bigint)
                                AND m.user_hi = greatest(${actorId}::bigint, ${targetId}::bigint)) AS found`,
    );
    return row?.found === true;
  },
);

/**
 * Of the given likes (actor liked target), those whose target liked the actor
 * within the window, and whose pair has no match and no block. A like that
 * came after the given one, from somebody whose number the actor hides, is no
 * answer to it: such a pair matches by the actor's own later like only.
 * `hidden`: the target hides the actor's number, so the given like makes no
 * match (one of the target's that came after it makes it by itself).
 */
export const mutualLikesAmong = defineQuery(
  { name: 'social.mutualLikesAmong', statements: 1 },
  async (db, likes: readonly { id: string; actorId: string; targetId: string }[], windowDays: number): Promise<{ actorId: string; targetId: string; hidden: boolean }[]> => {
    if (likes.length === 0) return [];
    const rows = await many<{ actor: string; target: string; hidden: boolean }>(
      db,
      sql`SELECT DISTINCT p.a::text AS actor, p.t::text AS target, NOT ${notHiddenFrom(sql`p.a`, sql`p.t`)} AS hidden
            FROM unnest(${likes.map((l) => l.actorId)}::bigint[], ${likes.map((l) => l.targetId)}::bigint[], ${likes.map((l) => l.id)}::bigint[]) AS p(a, t, id)
           WHERE EXISTS (SELECT 1 FROM likes l
                          WHERE l.target_id = p.a AND l.actor_id = p.t
                            AND l.id >= id_floor(now() - make_interval(days => ${windowDays}::integer))
                            AND (l.id < p.id OR ${notHiddenFrom(sql`p.t`, sql`p.a`)}))
             AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.user_lo = least(p.a, p.t) AND b.user_hi = greatest(p.a, p.t))
             AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.user_lo = least(p.a, p.t) AND m.user_hi = greatest(p.a, p.t))`,
    );
    return rows.map((r) => ({ actorId: r.actor, targetId: r.target, hidden: r.hidden === true }));
  },
);

export interface LikeRow {
  id: string;
  targetId: string;
  actorId: string;
  kind: 1 | 2;
  itemKind: 0 | 1 | 2;
  itemRef: string | null;
  comment: string | null;
}

export interface BatchLike extends LikeRow {
  /** Already in PostgreSQL (paid from the wallet): not inserted again, but still told. */
  prepaid: boolean;
}

export interface WrittenLike {
  id: string;
  /** Inserted by this statement (false on a replay, and for a prepaid like). */
  inserted: boolean;
  /**
   * The target may be told: the target may see the actor in a discovery
   * list (`can_see(target, actor, 1)`: no block either way, the actor active
   * and not shadowbanned, the same test-account side), the pair never
   * matched (an ex after an unmatch is never told), and no earlier like of
   * the target by the actor is in the window (a like sent again is told
   * once).
   */
  tell: boolean;
  /** The target would be told, but the actor's photos are not approved yet (`waits_unseen`): told once they are. */
  held: boolean;
  /** The actor's `profile_card()`, only for a super like that is told and not from a test account (the event's `from`). */
  actorCard: unknown;
  /** Everyone who has hidden the target's number, for a like that is told: the count it is told with leaves them out. */
  targetHiders: string[];
}

/**
 * A batch of likes from `wb:like` in one statement, whatever its size (eight
 * array parameters, a stable plan): the INSERT with `ON CONFLICT DO
 * NOTHING` on the primary key, so a replayed batch is a no-op (and is told
 * nothing again), and for every like inserted now or paid from the wallet
 * whether its target may be told (see {@link WrittenLike}). The checks are
 * primary-key probes (users, blocks, matches, and the pair's likes in the
 * window) read in the statement's snapshot, so a like of this very batch
 * does not count as an earlier one.
 */
export const insertLikes = defineQuery(
  { name: 'social.insertLikes', statements: 1 },
  async (db, likes: readonly BatchLike[], windowDays: number): Promise<WrittenLike[]> => {
    if (likes.length === 0) return [];
    const rows = await many<{ id: string; inserted: boolean; tell: boolean; held: boolean; card: unknown; hiders: string[] | null }>(
      db,
      sql`WITH batch AS (
            SELECT * FROM unnest(${likes.map((l) => l.targetId)}::bigint[], ${likes.map((l) => l.actorId)}::bigint[],
                                 ${likes.map((l) => l.id)}::bigint[], ${likes.map((l) => l.itemRef)}::bigint[],
                                 ${likes.map((l) => l.kind)}::smallint[], ${likes.map((l) => l.itemKind)}::smallint[],
                                 ${likes.map((l) => l.comment)}::text[], ${likes.map((l) => l.prepaid)}::boolean[])
                   AS b(target_id, actor_id, id, item_ref, kind, item_kind, comment, prepaid)
          ), ins AS (
            INSERT INTO likes (target_id, actor_id, id, item_ref, kind, item_kind, comment)
            SELECT b.target_id, b.actor_id, b.id, b.item_ref, b.kind, b.item_kind, b.comment FROM batch b WHERE NOT b.prepaid
            ON CONFLICT (target_id, actor_id, id) DO NOTHING
            RETURNING target_id, actor_id, id
          ), written AS (
            SELECT b.*, (i.id IS NOT NULL) AS inserted
              FROM batch b LEFT JOIN ins i ON i.target_id = b.target_id AND i.actor_id = b.actor_id AND i.id = b.id
             WHERE i.id IS NOT NULL OR b.prepaid
          ), may AS (
            SELECT w.id, w.inserted, w.kind, w.actor_id, w.target_id,
                   (can_see(w.target_id, w.actor_id, 1)
                    AND NOT EXISTS (SELECT 1 FROM matches m
                                     WHERE m.user_lo = least(w.target_id, w.actor_id) AND m.user_hi = greatest(w.target_id, w.actor_id))
                    AND NOT EXISTS (SELECT 1 FROM likes e
                                     WHERE e.target_id = w.target_id AND e.actor_id = w.actor_id AND e.id < w.id
                                       AND e.id >= id_floor(now() - make_interval(days => ${windowDays}::integer)))) AS tell
              FROM written w
          ), told AS (
            SELECT m.id, m.inserted, m.kind, m.actor_id, m.target_id, m.tell AND NOT o.waits AS tell, m.tell AND o.waits AS held
              FROM may m CROSS JOIN LATERAL (SELECT CASE WHEN m.tell THEN waits_unseen(m.actor_id) ELSE false END AS waits) o
          )
          SELECT t.id::text AS id, t.inserted, t.tell, t.held,
                 CASE WHEN t.tell AND t.kind = 2 AND EXISTS (SELECT 1 FROM users u WHERE u.id = t.actor_id AND (u.flags & 1) = 0)
                      THEN profile_card(t.actor_id) END AS card,
                 CASE WHEN t.tell THEN ARRAY(SELECT h.id::text FROM contact_hiders(t.target_id) AS h(id)) END AS hiders
            FROM told t`,
    );
    return rows.map((r) => ({ id: r.id, inserted: r.inserted === true, tell: r.tell === true, held: r.held === true, actorCard: r.card ?? null, targetHiders: r.hiders ?? [] }));
  },
);

export interface WalletSuperLike {
  userId: string;
  /** The session's store (its balance is spent first, then store 0). */
  store: number;
  /** billing.cross_store_entitlements: any store's balance may be spent. */
  crossStore: boolean;
  ledgerId: string;
  like: LikeRow;
}

/**
 * A super like beyond the weekly quota, paid from the wallet: inside the
 * caller's transaction, the debit (`balance >= 1`, the session store's
 * balance first, then gifts), its ledger row, and the like row itself with
 * the pre-minted id, so a paid like is never only in Valkey. Returns the
 * balance left, or null when there was none to spend (the caller rolls
 * back; only the first statement ran).
 */
export const spendSuperLike = defineQuery(
  { name: 'social.spendSuperLike', statements: 3 },
  async (tx, w: WalletSuperLike): Promise<{ store: number; balance: number } | null> => {
    const debit = await maybeOne<{ store: number; balance: number }>(
      tx,
      sql`UPDATE wallet_balances b
             SET balance = b.balance - 1, updated_at = now()
            FROM (SELECT s.store FROM wallet_balances s
                   WHERE s.user_id = ${w.userId}::bigint AND s.item = 1 AND s.balance >= 1
                     AND (${w.crossStore}::boolean OR s.store = 0 OR s.store = ${w.store}::smallint)
                   ORDER BY (s.store = ${w.store}::smallint) DESC, s.store DESC
                   LIMIT 1
                   FOR UPDATE) pick
           WHERE b.user_id = ${w.userId}::bigint AND b.item = 1 AND b.store = pick.store AND b.balance >= 1
         RETURNING b.store, b.balance`,
    );
    if (!debit) return null;
    await execute(
      tx,
      sql`INSERT INTO wallet_ledger (id, user_id, ref_id, delta, balance_after, item, store, reason)
          VALUES (${w.ledgerId}::bigint, ${w.userId}::bigint, ${w.like.id}::bigint, -1, ${debit.balance}::integer, 1, ${debit.store}::smallint, 2)`,
    );
    const l = w.like;
    await execute(
      tx,
      sql`INSERT INTO likes (target_id, actor_id, id, item_ref, kind, item_kind, comment)
          VALUES (${l.targetId}::bigint, ${l.actorId}::bigint, ${l.id}::bigint, ${l.itemRef}::bigint, ${l.kind}::smallint,
                  ${l.itemKind}::smallint, ${l.comment}::text)
          ON CONFLICT (target_id, actor_id, id) DO NOTHING`,
    );
    return { store: Number(debit.store), balance: Number(debit.balance) };
  },
);

export interface SuperLikeRefund {
  userId: string;
  /** The balance the wallet super like was paid from (`spendSuperLike`'s answer). */
  store: number;
  ledgerId: string;
  likeId: string;
  targetId: string;
}

/**
 * Gives back a wallet super like that turned out to change nothing (the
 * like script answered `duplicate` after the payment): its like row goes,
 * the balance it came from gets one back, with a ledger row (reason 9,
 * restored, ref = the like). One statement, so all or nothing; a second
 * call finds no like row and changes nothing. True when it gave one back.
 */
export const refundSuperLike = defineQuery({ name: 'social.refundSuperLike', statements: 1 }, async (db, r: SuperLikeRefund): Promise<boolean> => {
  const restored = await execute(
    db,
    sql`WITH gone AS (
          DELETE FROM likes l
           WHERE l.target_id = ${r.targetId}::bigint AND l.actor_id = ${r.userId}::bigint AND l.id = ${r.likeId}::bigint AND l.kind = 2
          RETURNING l.id
        ), back AS (
          UPDATE wallet_balances b SET balance = b.balance + 1, updated_at = now()
           WHERE b.user_id = ${r.userId}::bigint AND b.item = 1 AND b.store = ${r.store}::smallint AND EXISTS (SELECT 1 FROM gone)
          RETURNING b.balance
        )
        INSERT INTO wallet_ledger (id, user_id, ref_id, delta, balance_after, item, store, reason)
        SELECT ${r.ledgerId}::bigint, ${r.userId}::bigint, ${r.likeId}::bigint, 1, back.balance, 1, ${r.store}::smallint, 9 FROM back`,
  );
  return restored === 1;
});

export interface VisibleLiker {
  id: string;
  /** `profile_card()` (null when the person has no card). */
  card: unknown;
}

/** A page of a list kept in Valkey, as its one statement answers it. */
export interface PeopleRead {
  /** Of the page's people, those the viewer may see, with their cards. */
  people: VisibleLiker[];
  /** Everyone who has hidden the viewer's number, and who of the page waits for their photos' approval: the caller leaves them out of its count, its page and its cursor. */
  hiders: string[];
}

/**
 * The page itself: the first `limit` of `ids` (in the list's order) after
 * the people who have hidden the viewer's number, and those whose photos the
 * team has not looked at yet (`waits_unseen`), are left out, so a page is
 * never one short because of them.
 */
const pageWithoutHiders = (viewerId: string, ids: readonly string[], limit: number) =>
  sql`hiding AS MATERIALIZED (
            SELECT h.id FROM contact_hiders(${viewerId}::bigint) AS h(id)
            UNION
            SELECT w.id FROM unnest(${ids}::bigint[]) AS w(id) WHERE waits_unseen(w.id)
          ), page AS (
            SELECT x.id FROM unnest(${ids}::bigint[]) WITH ORDINALITY AS x(id, n)
             WHERE NOT EXISTS (SELECT 1 FROM hiding h WHERE h.id = x.id)
             ORDER BY x.n
             LIMIT ${limit}::integer
          )`;

const peopleRead = (rows: readonly { id: string; card: unknown; hides: boolean }[]): PeopleRead => ({
  people: rows.filter((r) => r.hides !== true).map((r) => ({ id: r.id, card: r.card ?? null })),
  hiders: rows.filter((r) => r.hides === true).map((r) => r.id),
});

/**
 * Of the given pending likers (the first `limit` in their order, without the
 * people who have hidden the viewer's number), those the viewer may see in a
 * discovery list (`visible_subset`, context 1) and has not matched, with
 * their cards: the one statement of a likes page.
 */
export const visibleLikers = defineQuery(
  { name: 'social.visibleLikers', statements: 1 },
  async (db, viewerId: string, likerIds: readonly string[], limit: number = likerIds.length): Promise<PeopleRead> =>
    peopleRead(
      await many(
        db,
        sql`WITH ${pageWithoutHiders(viewerId, likerIds, limit)}
          SELECT v.id::text AS id, profile_card(v.id) AS card, false AS hides
            FROM visible_subset(${viewerId}::bigint, ARRAY(SELECT p.id FROM page p), 1) AS v(id)
           WHERE NOT EXISTS (SELECT 1 FROM matches m
                              WHERE m.user_lo = least(${viewerId}::bigint, v.id) AND m.user_hi = greatest(${viewerId}::bigint, v.id))
          UNION ALL
          SELECT h.id::text, NULL, true FROM hiding h`,
      ),
    ),
);

/**
 * Of the people who viewed `viewedId` (the first `limit` in their order,
 * without the people who have hidden the viewed person's number), those the
 * viewed person may see in a list (`visible_subset`, context 1), with their
 * cards; a viewer in incognito only when they liked the viewed person within
 * the window (a primary-key probe of `likes`). The one statement of a views
 * page.
 */
export const visibleViewers = defineQuery(
  { name: 'social.visibleViewers', statements: 1 },
  async (db, viewedId: string, viewerIds: readonly string[], windowDays: number, limit: number = viewerIds.length): Promise<PeopleRead> =>
    peopleRead(
      await many(
        db,
        sql`WITH ${pageWithoutHiders(viewedId, viewerIds, limit)}
          SELECT v.id::text AS id, profile_card(v.id) AS card, false AS hides
            FROM visible_subset(${viewedId}::bigint, ARRAY(SELECT p.id FROM page p), 1) AS v(id)
           WHERE NOT coalesce((SELECT p.incognito FROM profiles p WHERE p.user_id = v.id), false)
              OR EXISTS (SELECT 1 FROM likes l
                          WHERE l.target_id = ${viewedId}::bigint AND l.actor_id = v.id
                            AND l.id >= id_floor(now() - make_interval(days => ${windowDays}::integer)))
          UNION ALL
          SELECT h.id::text, NULL, true FROM hiding h`,
      ),
    ),
);

export interface LikeDetail {
  actorId: string;
  kind: 1 | 2;
  itemKind: 0 | 1 | 2;
  itemRef: string | null;
  comment: string | null;
}

/**
 * The newest like of each of the given people for `targetId` within the
 * window: the liked item and the comment (see-likes). A primary-key prefix
 * scan (`target_id`, then `actor_id`).
 */
export const likeDetails = defineQuery(
  { name: 'social.likeDetails', statements: 1 },
  async (db, targetId: string, actorIds: readonly string[], windowDays: number): Promise<LikeDetail[]> => {
    if (actorIds.length === 0) return [];
    const rows = await many<{ actor: string; kind: number; item_kind: number; item_ref: string | null; comment: string | null }>(
      db,
      sql`SELECT DISTINCT ON (l.actor_id) l.actor_id::text AS actor, l.kind, l.item_kind, l.item_ref::text AS item_ref, l.comment
            FROM likes l
           WHERE l.target_id = ${targetId}::bigint AND l.actor_id = ANY (${actorIds}::bigint[])
             AND l.id >= id_floor(now() - make_interval(days => ${windowDays}::integer))
           ORDER BY l.actor_id, l.id DESC`,
    );
    return rows.map((r) => ({
      actorId: r.actor,
      kind: Number(r.kind) as 1 | 2,
      itemKind: Number(r.item_kind) as 0 | 1 | 2,
      itemRef: r.item_ref,
      comment: r.comment,
    }));
  },
);

export interface ProfileView {
  /** May the viewer open this profile (context 2 while they share an active conversation, else 1)? */
  visible: boolean;
  card: unknown;
  /**
   * profiles.instagram and profiles.spotify, each only when `links` asks for
   * it, and only while the pair's conversation is active (matches.state 1,
   * any source); null otherwise or when neither is set.
   */
  links: { instagram?: string; spotify?: string } | null;
}

/** Which of the stored links {@link profileFor} may read (both off: none). */
export interface ProfileLinksShown {
  instagram: boolean;
  spotify: boolean;
}

const NO_LINKS: ProfileLinksShown = { instagram: false, spotify: false };

/** The CTEs {@link mayOpenProfile} reads: the pair's row, and whether their conversation is active. */
export function pairCtes(viewerId: string, targetId: string): SqlFragment {
  return sql`pair AS (
            SELECT m.state FROM matches m
             WHERE m.user_lo = least(${viewerId}::bigint, ${targetId}::bigint)
               AND m.user_hi = greatest(${viewerId}::bigint, ${targetId}::bigint)
          ), active AS (
            SELECT EXISTS (SELECT 1 FROM pair WHERE pair.state = 1) AS yes
          )`;
}

/**
 * Whether the viewer may open the person's profile (a condition over
 * {@link pairCtes}). A pair whose conversation ended (an unmatch, a block, a
 * ban) no longer sees each other's profile, so a block reads exactly like an
 * unmatch to the person blocked. Outside an active conversation, a person in
 * incognito is seen only by the people they reached out to: whom they liked
 * within the window (a primary-key probe of `likes`) or sent a request that
 * is still pending.
 */
export function mayOpenProfile(viewerId: string, targetId: string, windowDays: number): SqlFragment {
  return sql`NOT EXISTS (SELECT 1 FROM pair WHERE pair.state <> 1)
                 AND can_see(${viewerId}::bigint, ${targetId}::bigint, CASE WHEN (SELECT yes FROM active) THEN 2 ELSE 1 END)
                 AND ((SELECT yes FROM active)
                      OR NOT coalesce((SELECT p.incognito FROM profiles p WHERE p.user_id = ${targetId}::bigint), false)
                      OR EXISTS (SELECT 1 FROM likes l
                                  WHERE l.target_id = ${viewerId}::bigint AND l.actor_id = ${targetId}::bigint
                                    AND l.id >= id_floor(now() - make_interval(days => ${windowDays}::integer)))
                      OR EXISTS (SELECT 1 FROM message_requests r
                                  WHERE r.from_id = ${targetId}::bigint AND r.to_id = ${viewerId}::bigint AND r.status = 1))`;
}

/** A profile opened from chat, likes or requests: the rule ({@link mayOpenProfile}) and the card, in one statement. */
export const profileFor = defineQuery(
  { name: 'social.profileFor', statements: 1 },
  async (db, viewerId: string, targetId: string, windowDays: number, links: ProfileLinksShown = NO_LINKS): Promise<ProfileView> => {
    const row = await maybeOne<{ visible: boolean; card: unknown; links: { instagram?: string; spotify?: string } | null }>(
      db,
      sql`WITH ${pairCtes(viewerId, targetId)}
          SELECT ${mayOpenProfile(viewerId, targetId, windowDays)} AS visible,
                 profile_card(${targetId}::bigint) AS card,
                 CASE WHEN (SELECT yes FROM active) AND (${links.instagram}::boolean OR ${links.spotify}::boolean) THEN (
                   SELECT jsonb_strip_nulls(jsonb_build_object(
                            'instagram', CASE WHEN ${links.instagram}::boolean THEN p.instagram END,
                            'spotify', CASE WHEN ${links.spotify}::boolean THEN p.spotify END))
                     FROM profiles p WHERE p.user_id = ${targetId}::bigint) END AS links`,
    );
    const found = row?.links ?? null;
    const shown = found && (found.instagram !== undefined || found.spotify !== undefined) ? found : null;
    return { visible: row?.visible === true, card: row?.card ?? null, links: shown };
  },
);

export interface ConversationRow {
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
}

/**
 * Every active conversation of a person (both sides of the pair key), the
 * visibility of each peer (context 2: a snoozed peer stays) and the peer's
 * card: the rebuild of a conversation list after a cache loss, in one statement.
 */
export const conversationsOf = defineQuery({ name: 'social.conversationsOf', statements: 1 }, async (db, userId: string): Promise<ConversationRow[]> => {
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
  }>(
    db,
    sql`WITH mine AS (
          SELECT m.id, m.user_lo, m.user_hi, m.user_hi AS peer, m.state, m.flags, m.source, m.lo_read_id, m.hi_read_id
            FROM matches m WHERE m.user_lo = ${userId}::bigint AND m.state = 1
          UNION ALL
          SELECT m.id, m.user_lo, m.user_hi, m.user_lo, m.state, m.flags, m.source, m.lo_read_id, m.hi_read_id
            FROM matches m WHERE m.user_hi = ${userId}::bigint AND m.state = 1
        ), seen AS (
          SELECT v.id FROM visible_subset(${userId}::bigint, ARRAY(SELECT peer FROM mine), 2) AS v(id)
        )
        SELECT x.id::text AS id, x.user_lo::text AS lo, x.user_hi::text AS hi, x.peer::text AS peer, x.state, x.flags, x.source,
               x.lo_read_id::text AS lo_read, x.hi_read_id::text AS hi_read,
               EXISTS (SELECT 1 FROM seen s WHERE s.id = x.peer) AS visible,
               CASE WHEN EXISTS (SELECT 1 FROM seen s WHERE s.id = x.peer) THEN profile_card(x.peer) END AS card
          FROM mine x`,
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
  }));
});

/** The people of `ids` the viewer may list in context `ctx` (1 discovery, 2 relationships). */
export const visiblePeers = defineQuery(
  { name: 'social.visiblePeers', statements: 1 },
  async (db, viewerId: string, ids: readonly string[], ctx: 1 | 2): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await many<{ id: string }>(db, sql`SELECT v.id::text AS id FROM visible_subset(${viewerId}::bigint, ${ids}::bigint[], ${ctx}::integer) AS v(id)`);
    return new Set(rows.map((r) => r.id));
  },
);

export interface LikeNotesInput {
  matchId: string;
  /** Who liked second (their like is in the match entry). */
  actorId: string;
  /** Who liked first (their like is read from `likes`). */
  targetId: string;
  /**
   * The first like's note, then the second's: minted by the caller right
   * before this write (an id minted earlier could fall below a sync cursor
   * a client was handed meanwhile, and the client would never fetch it).
   */
  noteIds: readonly [string, string];
  /** The second like's item and comment. */
  itemRef: string | null;
  comment: string | null;
  windowDays: number;
}

export interface LikeNote {
  id: string;
  senderId: string;
  refId: string | null;
  body: string;
}

export interface LikeNotesWrite {
  notes: LikeNote[];
  /** True: written now. False: the notes the conversation already had (an earlier run wrote them), or none. */
  written: boolean;
}

/**
 * The first lines of a new conversation: each like's comment as a like note
 * (messages kind 6, ref = the liked item), run inside a transaction of two
 * statements. The first takes the conversation's note lock, so a second run
 * of the same job (a retry whose first try committed, a stalled job run
 * again) waits for the first and then finds its notes: the notes are written
 * once whatever ids each run minted. The second statement reads the earlier
 * like from `likes` (a primary-key point look-up; the caller waits until
 * `wb:like` is durable past the second like), takes the second from the
 * match entry, and inserts both unless the conversation has like notes
 * already; it returns the notes written now, else the ones it found. Nothing
 * once the conversation has ended (an unmatch or a block before the job ran).
 */
export const writeLikeNotes = defineQuery({ name: 'social.writeLikeNotes', statements: 2 }, async (tx, n: LikeNotesInput): Promise<LikeNotesWrite> => {
  await execute(tx, sql`SELECT pg_advisory_xact_lock(hashtextextended('like-notes:' || ${n.matchId}::text, 0))`);
  const rows = await many<{ id: string; sender: string; ref: string | null; body: string; written: boolean }>(
    tx,
    sql`WITH earlier AS (
          SELECT l.item_ref, l.comment
            FROM likes l
           WHERE l.target_id = ${n.actorId}::bigint AND l.actor_id = ${n.targetId}::bigint
             AND l.id >= id_floor(now() - make_interval(days => ${n.windowDays}::integer))
           ORDER BY l.id DESC
           LIMIT 1
        ), kept AS (
          -- Notes are written after the match: an hour before its id bounds the scan.
          SELECT x.id, x.sender_id, x.ref_id, x.body
            FROM messages x
           WHERE x.match_id = ${n.matchId}::bigint AND x.kind = 6
             AND x.id >= ${n.matchId}::bigint - (3600000::bigint << 22)
        ), notes AS (
          SELECT ${n.noteIds[0]}::bigint AS id, ${n.targetId}::bigint AS sender, e.item_ref AS ref, e.comment AS body
            FROM earlier e WHERE e.comment IS NOT NULL
          UNION ALL
          SELECT ${n.noteIds[1]}::bigint, ${n.actorId}::bigint, ${n.itemRef}::bigint, ${n.comment}::text
           WHERE ${n.comment}::text IS NOT NULL
        ), ins AS (
          INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags, body)
          SELECT ${n.matchId}::bigint, x.id, x.sender, x.ref, 6, 0, x.body FROM notes x
           WHERE EXISTS (SELECT 1 FROM matches m WHERE m.id = ${n.matchId}::bigint AND m.state = 1)
             AND NOT EXISTS (SELECT 1 FROM kept)
          ON CONFLICT (match_id, id) DO NOTHING
          RETURNING id, sender_id, ref_id, body
        )
        SELECT i.id::text AS id, i.sender_id::text AS sender, i.ref_id::text AS ref, i.body, true AS written FROM ins i
        UNION ALL
        SELECT k.id::text, k.sender_id::text, k.ref_id::text, k.body, false FROM kept k
          WHERE EXISTS (SELECT 1 FROM matches m WHERE m.id = ${n.matchId}::bigint AND m.state = 1)`,
  );
  const notes = rows.map((r) => ({ id: r.id, senderId: r.sender, refId: r.ref, body: r.body }));
  return { notes, written: rows.some((r) => r.written) };
});

/** A device a push goes to: its FCM token (null: none), its language and how it asks for its news (devices.news). */
export interface PushTargetDevice {
  id: string;
  token: string | null;
  locale: string | null;
  news: number;
}

export interface PushTarget {
  notifyFlags: number;
  locale: string;
  devices: PushTargetDevice[];
  /** Everyone who has hidden the person's number, when asked for (the like push: its count leaves them out); else empty. */
  hiders: string[];
}

/**
 * Where a push to a person goes: their push switches and language, and the
 * devices that may show it (a token or a way of asking of their own,
 * notifications on, a live session on that device). One statement; null for
 * an account that cannot get pushes (not active or snoozed).
 */
export const pushTargetsOf = defineQuery({ name: 'social.pushTargetsOf', statements: 1 }, async (db, userId: string, withHiders = false): Promise<PushTarget | null> => {
  const row = await maybeOne<{ notify_flags: number; locale: string; devices: PushTargetDevice[] | null; hiders: string[] | null }>(
    db,
    sql`SELECT u.notify_flags, u.locale,
               (SELECT jsonb_agg(jsonb_build_object('id', d.id::text, 'token', d.push_token, 'locale', d.locale, 'news', d.news) ORDER BY d.id)
                  FROM devices d
                 WHERE d.user_id = u.id AND (d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL
                   -- The account's sessions (sessions_user_idx), never a scan of all of them.
                   AND EXISTS (SELECT 1 FROM sessions s
                                WHERE s.user_id = u.id AND s.device_id = d.id AND s.revoked_at IS NULL AND s.expires_at > now())) AS devices,
               CASE WHEN ${withHiders}::boolean THEN ARRAY(SELECT h.id::text FROM contact_hiders(u.id) AS h(id)) END AS hiders
          FROM users u
         WHERE u.id = ${userId}::bigint AND u.status IN (3, 4)`,
  );
  if (!row) return null;
  return { notifyFlags: Number(row.notify_flags), locale: row.locale, devices: row.devices ?? [], hiders: row.hiders ?? [] };
});

/** A device whose push token FCM no longer knows: its token cleared (one statement). */
export const clearDeadPushToken = defineQuery(
  { name: 'social.clearDeadPushToken', statements: 1 },
  async (db, deviceId: string, token: string): Promise<boolean> =>
    (await execute(
      db,
      sql`UPDATE devices SET push_token = NULL, push_token_hash = NULL, updated_at = now()
           WHERE id = ${deviceId}::bigint AND push_token = ${token}::text`,
    )) === 1,
);

/**
 * The unmatch purge: a match's messages and calls (the match row stays: it
 * keeps the pair out of each other's deck), unless the conversation is
 * active again, a legal hold names it or one of its members (`held`,
 * `conversationHeld`), or a report about it still waits for its chat
 * evidence to be copied (`evidence`: `reportAwaitsEvidence`, an open report
 * with a reporter whose `evidence_at` is NULL, the reports the evidence job
 * and the daily sweep complete; reports_evidence_wait_idx). A closed report,
 * or one without a reporter, never keeps it. A purge marks the match
 * (`purged_at`), which takes it out of the daily sweep's index
 * (matches_ended_idx). The deletes and the mark are data-modifying CTEs,
 * which run whether or not the result reads them.
 */
export type UnmatchPurgeOutcome = 'purged' | 'held' | 'evidence' | 'active' | 'missing';

export const purgeUnmatched = defineQuery(
  { name: 'social.purgeUnmatched', statements: 1 },
  async (db, matchId: string): Promise<UnmatchPurgeOutcome> => {
    const row = await maybeOne<{ outcome: string }>(
      db,
      sql`WITH m AS (SELECT x.id, x.user_lo, x.user_hi, x.state FROM matches x WHERE x.id = ${matchId}::bigint),
               held AS (SELECT EXISTS (SELECT 1 FROM m WHERE ${conversationHeld(sql`m.id`, sql`m.user_lo`, sql`m.user_hi`)}) AS yes),
               wait AS (SELECT EXISTS (SELECT 1 FROM reports r, m WHERE r.match_id = m.id AND ${reportAwaitsEvidence}) AS yes),
               go AS (SELECT m.id FROM m, held, wait WHERE m.state <> 1 AND NOT held.yes AND NOT wait.yes),
               msgs AS (DELETE FROM messages WHERE match_id = (SELECT id FROM go) RETURNING 1),
               gone AS (DELETE FROM calls WHERE match_id = (SELECT id FROM go) RETURNING 1),
               mark AS (UPDATE matches SET purged_at = now() WHERE id = (SELECT id FROM go) RETURNING 1)
          SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM m) THEN 'missing'
                      WHEN (SELECT state FROM m) = 1 THEN 'active'
                      WHEN (SELECT yes FROM held) THEN 'held'
                      WHEN (SELECT yes FROM wait) THEN 'evidence'
                      ELSE 'purged' END AS outcome`,
    );
    return (row?.outcome ?? 'missing') as UnmatchPurgeOutcome;
  },
);
