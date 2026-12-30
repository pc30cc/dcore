import { z } from 'zod';
import { execute, many, maybeOne, one, sql } from '../query.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { adminPeopleOf, type AdminPeopleFilter } from './adminUsers.js';
import { creditWallet } from './billing.js';
import { defineQuery } from './define.js';

/**
 * Gifts of the admin panel (migration 0104). {@link giveGift} is the one
 * thing a person is given, whoever they are given it with: so many of a
 * wallet item, or days of a plan that begin when what they have runs out.
 *
 * A gift to a group (`gift_groups`) freezes the people a filter finds
 * (`gift_group_people`) and is given by the worker a person at a time:
 * {@link claimGroupGiftPerson} moves the person's row and the gift's counts
 * in the transaction that gives, so a run that breaks off has given each
 * person all of it or nothing, and the next one goes on with whoever still
 * waits.
 */

/** wallet_ledger.reason of an admin gift. */
const ADMIN_GIFT = 4;
/** What a grant keeps where its reason goes (NOT NULL) when nobody wrote one: the dash a table shows for nothing. */
const NO_WORDS = '\u2014';

// ─── What one person is given ─────────────────────────────────────────────

export interface GiftInput {
  /** The id of the row it leaves: the wallet's ledger, or the grant. */
  id: string;
  userId: string;
  /** A wallet item (its code), or a plan whose days are given. */
  what: { item: number } | { planId: number };
  /** So many of the item, or so many days. */
  amount: number;
  adminId: number | null;
  /** Why, for the team. */
  note: string | null;
  /** The gift to a group it is part of. */
  giftId: string | null;
}

export type GiftGiven = { balanceAfter: number } | { startsAtMs: number; endsAtMs: number };

/**
 * Gives a person one gift, in a transaction (one statement for a wallet
 * item, three for days of a plan). The days begin at the latest end of what
 * the person has of that plan or a better one, bought or given, else now:
 * they never lie under days the person has already. The lock is
 * subscription_recompute()'s own, so two gifts at once follow each other.
 */
export const giveGift = defineQuery({ name: 'gifts.give', statements: 3 }, async (tx, g: GiftInput): Promise<GiftGiven> => {
  if ('item' in g.what) {
    const balanceAfter = await creditWallet(tx, {
      userId: g.userId, item: g.what.item, store: 0, quantity: g.amount, reason: ADMIN_GIFT, ledgerId: g.id, refId: g.giftId, adminId: g.adminId, note: g.note,
    });
    return { balanceAfter };
  }
  const planId = sql`${g.what.planId}::smallint`;
  const asGood = sql`pl.rank >= (SELECT p.rank FROM plans p WHERE p.id = ${planId})`;
  await execute(tx, sql`SELECT pg_advisory_xact_lock(1937008737, hashtext(${g.userId}::text))`);
  const row = await one<{ starts_ms: string; ends_ms: string }>(
    tx,
    sql`INSERT INTO entitlement_grants (id, user_id, starts_at, ends_at, granted_by, plan_id, reason, gift_id)
        SELECT ${g.id}::bigint, ${g.userId}::bigint, f.at, f.at + make_interval(days => ${g.amount}::integer), ${g.adminId}::integer, ${planId},
               ${g.note ?? NO_WORDS}::text, ${g.giftId}::bigint
          FROM (SELECT coalesce(max(x.until), now()) AS at
                  FROM (SELECT s.expires_at AS until FROM subscriptions s JOIN plans pl ON pl.id = s.plan_id
                         WHERE s.user_id = ${g.userId}::bigint AND s.expires_at > now() AND ${asGood}
                        UNION ALL
                        SELECT e.ends_at FROM entitlement_grants e JOIN plans pl ON pl.id = e.plan_id
                         WHERE e.user_id = ${g.userId}::bigint AND e.revoked_at IS NULL AND e.ends_at > now() AND ${asGood}) x) f
        RETURNING ${msOf(sql`starts_at`)}::text AS starts_ms, ${msOf(sql`ends_at`)}::text AS ends_ms`,
  );
  await execute(tx, sql`SELECT subscription_recompute(${g.userId}::bigint, 0::smallint)`);
  return { startsAtMs: Number(row.starts_ms), endsAtMs: Number(row.ends_ms) };
});

// ─── A gift to a group ────────────────────────────────────────────────────

/** Who can be given one: active people, none of them hidden from others and none a test account. */
const fits = sql`(u.status = 3 AND NOT u.is_shadowbanned AND (u.flags & 1) = 0)`;

export interface GroupGiftRules {
  /** One gift reaches at most so many people. */
  max: number;
  /** A person is given at most one in so many days. */
  everyDays: number;
}

/** The people given a group's gift within the last days (the table keeps no older ones for long). */
const givenLately = (days: number) => sql`SELECT DISTINCT p.user_id AS id FROM gift_group_people p WHERE p.given_at > now() - make_interval(days => ${days}::integer)`;
const notLately = (days: number) =>
  sql`(SELECT p.gift_id FROM gift_group_people p WHERE p.user_id = u.id AND p.given_at > now() - make_interval(days => ${days}::integer) LIMIT 1) IS NULL`;

/** How many people a gift by `filter` reaches (counted up to one more than it may), and how many it leaves out because they were given one lately. */
export const countGroupGift = defineQuery(
  { name: 'gifts.count', statements: 1 },
  async (db, filter: AdminPeopleFilter, rules: GroupGiftRules): Promise<{ people: number; lately: number }> => {
    const all = adminPeopleOf(filter);
    const had = adminPeopleOf(filter, { among: givenLately(rules.everyDays) });
    const row = await one<{ people: number; lately: number }>(
      db,
      sql`SELECT (SELECT count(x.id)::integer FROM (SELECT u.id FROM ${all.from} WHERE ${all.where} AND ${fits} AND ${notLately(rules.everyDays)} LIMIT ${rules.max + 1}::integer) x) AS people,
                 (SELECT count(x.id)::integer FROM (SELECT u.id FROM ${had.from} WHERE ${had.where} AND ${fits}) x) AS lately`,
    );
    return { people: Number(row.people), lately: Number(row.lately) };
  },
);

export interface GroupGiftStart extends GroupGiftRules {
  id: string;
  /** The dialog's request id: once, for good (`gift_groups_request_key`). */
  requestId: string;
  adminId: number | null;
  /** gift_groups.what: 1 super like, 2 boost, 3 plan days. */
  what: number;
  amount: number;
  planId: number | null;
  note: string | null;
  filter: AdminPeopleFilter;
  /** The filter as the wire has it, kept with the gift. */
  filterJson: unknown;
  /** The people counted when the total was typed. */
  expected: number;
}

/**
 * Begins a gift with everybody the filter finds now, frozen, in one
 * statement: nothing is written when that is nobody or more people than
 * `expected` (`people` says how many, up to one more than a gift may
 * reach). A second one while one runs violates `gift_groups_running_key`,
 * a request id used before `gift_groups_request_key`.
 */
export const startGroupGift = defineQuery({ name: 'gifts.start', statements: 1 }, async (tx, g: GroupGiftStart): Promise<{ started: boolean; people: number }> => {
  const { from, where } = adminPeopleOf(g.filter);
  const row = await one<{ people: number; started: boolean }>(
    tx,
    sql`WITH people AS MATERIALIZED (
          SELECT u.id FROM ${from} WHERE ${where} AND ${fits} AND ${notLately(g.everyDays)} LIMIT ${g.max + 1}::integer),
        n AS (SELECT count(p.id)::integer AS people FROM people p),
        gift AS (
          INSERT INTO gift_groups (id, request_id, admin_id, total, what, amount, plan_id, filter, note)
          SELECT ${g.id}::bigint, ${g.requestId}::uuid, ${g.adminId}::integer, n.people, ${g.what}::smallint, ${g.amount}::smallint, ${g.planId}::smallint,
                 ${JSON.stringify(g.filterJson)}::jsonb, ${g.note}::text
            FROM n WHERE n.people BETWEEN 1 AND ${Math.min(g.expected, g.max)}::integer
          RETURNING id),
        waiting AS (
          INSERT INTO gift_group_people (gift_id, user_id) SELECT gift.id, p.id FROM gift, people p RETURNING user_id)
        SELECT n.people, EXISTS (SELECT 1 FROM gift) AS started FROM n`,
  );
  return { started: row.started, people: Number(row.people) };
});

export interface GroupGiftStep {
  what: number;
  amount: number;
  planId: number | null;
  adminId: number | null;
  note: string | null;
  /** The next people who wait, by id. */
  people: string[];
}

/** A running gift with the next `limit` people who wait (`gift_group_people_waiting_idx`); null when it is over. */
export const groupGiftStep = defineQuery({ name: 'gifts.step', statements: 1 }, async (db, giftId: string, limit: number): Promise<GroupGiftStep | null> => {
  const row = await maybeOne<{ what: number; amount: number; plan_id: number | null; admin_id: number | null; note: string | null; people: string[] }>(
    db,
    sql`SELECT g.what, g.amount, g.plan_id, g.admin_id, g.note,
               ARRAY(SELECT p.user_id::text FROM gift_group_people p WHERE p.gift_id = g.id AND p.state = 1 ORDER BY p.user_id LIMIT ${limit}::integer) AS people
          FROM gift_groups g WHERE g.id = ${giftId}::bigint AND g.state = 1`,
  );
  return row ? { what: Number(row.what), amount: Number(row.amount), planId: row.plan_id, adminId: row.admin_id, note: row.note, people: row.people } : null;
});

/** What a claim found: the person's turn, a person it leaves out, one who does not wait (any more), or a gift that is over. */
export type GroupGiftClaim = 'give' | 'left_out' | 'gone' | 'over';

/**
 * Takes one person's turn in a running gift: their row moves to given and
 * the gift counts them (`give`: {@link giveGift} them their part in this
 * transaction), or to left out for a person who left, was closed out or
 * hidden since it began. The gift's row stays locked until the transaction
 * ends, so a stop waits for this person and nobody is given anything after
 * it; the person's own row is share-locked, so a purge waits too.
 */
export const claimGroupGiftPerson = defineQuery({ name: 'gifts.claim', statements: 1 }, async (tx, giftId: string, userId: string): Promise<GroupGiftClaim> => {
  const row = await one<{ running: boolean; state: number | null }>(
    tx,
    sql`WITH g AS (SELECT x.id FROM gift_groups x WHERE x.id = ${giftId}::bigint AND x.state = 1 FOR UPDATE),
        who AS (SELECT u.id, ${fits} AS fit FROM g, users u WHERE u.id = ${userId}::bigint FOR SHARE OF u),
        moved AS (
          UPDATE gift_group_people p
             SET state = CASE WHEN who.fit THEN 2 ELSE 3 END, given_at = CASE WHEN who.fit THEN now() END
            FROM who
           WHERE p.gift_id = ${giftId}::bigint AND p.user_id = who.id AND p.state = 1
          RETURNING p.state),
        counted AS (
          UPDATE gift_groups x
             SET given = x.given + (m.state = 2)::integer, left_out = x.left_out + (m.state = 3)::integer
            FROM moved m WHERE x.id = ${giftId}::bigint
          RETURNING x.id)
        SELECT EXISTS (SELECT 1 FROM g) AS running, (SELECT m.state FROM moved m) AS state`,
  );
  if (!row.running) return 'over';
  if (row.state === null) return 'gone';
  return Number(row.state) === 2 ? 'give' : 'left_out';
});

/** Ends a running gift nobody waits in; false when somebody does or it is over. */
export const finishGroupGift = defineQuery({ name: 'gifts.finish', statements: 1 }, async (db, giftId: string): Promise<boolean> => {
  const ended = await execute(
    db,
    sql`UPDATE gift_groups g SET state = 2, ended_at = now()
         WHERE g.id = ${giftId}::bigint AND g.state = 1
           AND NOT EXISTS (SELECT 1 FROM gift_group_people p WHERE p.gift_id = g.id AND p.state = 1)`,
  );
  return ended === 1;
});

export type GroupGiftStop = { outcome: 'missing' } | { outcome: 'ended' } | { outcome: 'stopped'; given: number; total: number };

/** Stops a running gift: whoever has it keeps it, whoever waited is not in it any more (one statement). */
export const stopGroupGift = defineQuery({ name: 'gifts.stop', statements: 1 }, async (tx, giftId: string, adminId: number | null): Promise<GroupGiftStop> => {
  const row = await one<{ found: boolean; given: number | null; total: number | null }>(
    tx,
    sql`WITH stopped AS (
          UPDATE gift_groups g SET state = 3, ended_at = now(), stopped_by = ${adminId}::integer
           WHERE g.id = ${giftId}::bigint AND g.state = 1
          RETURNING g.id, g.given, g.total),
        dropped AS (
          DELETE FROM gift_group_people p USING stopped s WHERE p.gift_id = s.id AND p.state = 1 RETURNING p.user_id)
        SELECT EXISTS (SELECT 1 FROM gift_groups g WHERE g.id = ${giftId}::bigint) AS found, (SELECT s.given FROM stopped s) AS given, (SELECT s.total FROM stopped s) AS total`,
  );
  if (!row.found) return { outcome: 'missing' };
  return row.given === null ? { outcome: 'ended' } : { outcome: 'stopped', given: Number(row.given), total: Number(row.total) };
});

export const groupGiftRowSchema = z.object({
  id: adminIdText,
  atMs: adminEpochMs,
  endedAtMs: adminEpochMs.nullable(),
  state: z.number().int().min(1).max(3),
  admin: adminRefRow.nullable(),
  stoppedBy: adminRefRow.nullable(),
  /** As the route that began it took it. */
  filter: z.record(z.string(), z.unknown()),
  what: z.number().int().min(1).max(3),
  amount: z.number().int(),
  plan: z.string().nullable(),
  total: z.number().int(),
  given: z.number().int(),
  leftOut: z.number().int(),
  note: z.string().nullable(),
});
export type GroupGiftRow = z.infer<typeof groupGiftRowSchema>;

/** Gifts to groups, newest first (the primary key); one of them with `id`. */
export const groupGiftList = defineQuery(
  { name: 'gifts.list', statements: 1 },
  async (db, q: { id?: string; beforeId?: string | null; limit: number }): Promise<GroupGiftRow[]> => {
    const only = q.id ? sql` AND g.id = ${q.id}::bigint` : sql``;
    const before = q.beforeId ? sql` AND g.id < ${q.beforeId}::bigint` : sql``;
    const rows = await many<{ item: unknown }>(
      db,
      sql`SELECT jsonb_build_object(
                   'id', g.id::text, 'atMs', ${msOf(sql`id_time(g.id)`)}, 'endedAtMs', ${msOf(sql`g.ended_at`)}, 'state', g.state,
                   'admin', ${adminRefSql(sql`g.admin_id`)}, 'stoppedBy', ${adminRefSql(sql`g.stopped_by`)}, 'filter', g.filter,
                   'what', g.what, 'amount', g.amount, 'plan', (SELECT pl.key FROM plans pl WHERE pl.id = g.plan_id),
                   'total', g.total, 'given', g.given, 'leftOut', g.left_out, 'note', g.note) AS item
            FROM gift_groups g
           WHERE true${only}${before}
           ORDER BY g.id DESC
           LIMIT ${q.limit}`,
    );
    return rows.map((row) => groupGiftRowSchema.parse(row.item));
  },
);

/** The gift that is being given (at most one), for a worker whose own job for it was lost. */
export const runningGroupGift = defineQuery({ name: 'gifts.running', statements: 1 }, async (db): Promise<string | null> => {
  const row = await maybeOne<{ id: string }>(db, sql`SELECT g.id::text AS id FROM gift_groups g WHERE g.state = 1`);
  return row?.id ?? null;
});

/** Forgets who was in the gifts that ended more than `days` ago: "once in so many days" reads them no longer. The rows deleted. */
export const forgetGroupGiftPeople = defineQuery({ name: 'gifts.forget', statements: 1 }, async (db, days: number): Promise<number> => {
  return execute(
    db,
    sql`DELETE FROM gift_group_people p USING gift_groups g
         WHERE g.id = p.gift_id AND g.state <> 1 AND g.ended_at < now() - make_interval(days => ${days}::integer)`,
  );
});
