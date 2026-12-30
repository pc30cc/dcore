import { z } from 'zod';
import { execute, identifier, many, one, sql } from '../query.js';
import { msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * Social plans (0055): posting, asking to join, the host's answer, the
 * cancel, withdrawing, a viewer's own plans and a plan's requests, the deck
 * worker's list, the sweep and the panel's removal. Ids are decimal text,
 * times epoch ms, statuses the codes of 0055. A plan is read as ended 6 h
 * after its start whether or not the sweep wrote it. Every list goes through
 * the visibility rule of 0006 (`can_see`, `blocked_peers`).
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);
/** Hours after its start a plan ends (the sweep writes status 4 then). */
const END_HOURS = 6;

/** The centre of a person's effective cell (travel while it lasts, else home), over user_locations `alias`. */
const effectiveGeo = (alias: string) => {
  const c = (column: string) => identifier(alias, column);
  return sql`CASE WHEN ${c('travel_until')} > now() THEN ${c('travel_geo')} ELSE ${c('home_geo')} END`;
};

// ─── Posting ──────────────────────────────────────────────────────────────

export interface SocialPlanPost {
  id: string;
  hostId: string;
  purpose: number;
  title: string;
  note: string | null;
  startsAtMs: number;
  capacity: number;
  /** Open plans the host may have at once; null: no limit (test accounts). */
  maxOpen: number | null;
}

export type SocialPlanPostOutcome =
  | { outcome: 'posted'; cityId: number | null; hostVer: number; purposes: number; line: string | null }
  | { outcome: 'quota'; resetsAtMs: number }
  | { outcome: 'no_place' }
  | { outcome: 'no_profile' };

const postOutcome = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('posted'),
    cityId: z.number().int().nullable(),
    hostVer: z.number().int(),
    purposes: z.number().int(),
    line: z.string().nullable(),
  }),
  z.object({ outcome: z.literal('quota'), resetsAtMs: z.coerce.number().int() }),
  z.object({ outcome: z.literal('no_place') }),
  z.object({ outcome: z.literal('no_profile') }),
]);

/** A plan posted (`social_plan_post()`, 0055): one statement under the host's social profile row. */
export const postSocialPlan = defineQuery(
  { name: 'socialPlans.post', statements: 1 },
  async (db, p: SocialPlanPost): Promise<SocialPlanPostOutcome> => {
    const row = await one<{ r: unknown }>(
      db,
      sql`SELECT social_plan_post(${p.id}::bigint, ${p.hostId}::bigint, ${p.purpose}::smallint, ${p.title}::text, ${p.note}::text,
                                  to_timestamp(${p.startsAtMs}::float8 / 1000), ${p.capacity}::smallint, ${p.maxOpen}::integer) AS r`,
    );
    return postOutcome.parse(row.r);
  },
);

// ─── Asking to join ───────────────────────────────────────────────────────

export type SocialPlanRequestOutcome =
  | { outcome: 'requested'; hostId: string; startsAtMs: number; notify: boolean }
  | { outcome: 'already'; status: number }
  | { outcome: 'full' }
  | { outcome: 'not_found' };

const requestOutcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('requested'), hostId: id, startsAtMs: z.coerce.number().int(), notify: z.boolean() }),
  z.object({ outcome: z.literal('already'), status: z.number().int() }),
  z.object({ outcome: z.literal('full') }),
  z.object({ outcome: z.literal('not_found') }),
]);

/** A request to join (`social_plan_request()`, 0055): one statement under the plan's row lock. */
export const requestSocialPlan = defineQuery(
  { name: 'socialPlans.request', statements: 1 },
  async (db, r: { planId: string; userId: string; message: string | null }): Promise<SocialPlanRequestOutcome> => {
    const row = await one<{ r: unknown }>(db, sql`SELECT social_plan_request(${r.planId}::bigint, ${r.userId}::bigint, ${r.message}::text) AS r`);
    return requestOutcome.parse(row.r);
  },
);

export type SocialPlanWithdrawOutcome = { outcome: 'withdrawn'; startsAtMs: number } | { outcome: 'none' } | { outcome: 'answered' };

/** The person withdraws a pending request: `none` when there is none (or it was withdrawn), `answered` once the host answered. One statement. */
export const withdrawSocialPlanRequest = defineQuery(
  { name: 'socialPlans.withdraw', statements: 1 },
  async (db, planId: string, userId: string): Promise<SocialPlanWithdrawOutcome> => {
    const row = await one<{ before: number | null; starts_ms: string | null; done: boolean }>(
      db,
      sql`WITH cur AS (
            SELECT r.status FROM social_plan_requests r WHERE r.plan_id = ${planId}::bigint AND r.user_id = ${userId}::bigint
          ), upd AS (
            UPDATE social_plan_requests r SET status = 4
             WHERE r.plan_id = ${planId}::bigint AND r.user_id = ${userId}::bigint AND r.status = 1
            RETURNING r.plan_id
          )
          SELECT (SELECT cur.status FROM cur)::int AS before,
                 (SELECT ${msOf(sql`p.starts_at`)} FROM social_plans p WHERE p.id = ${planId}::bigint) AS starts_ms,
                 EXISTS (SELECT 1 FROM upd) AS done`,
    );
    if (row.done) return { outcome: 'withdrawn', startsAtMs: Number(row.starts_ms ?? 0) };
    return row.before === 2 || row.before === 3 ? { outcome: 'answered' } : { outcome: 'none' };
  },
);

// ─── The host's answer ────────────────────────────────────────────────────

export interface SocialPlanMatch {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  created: boolean;
  loCard: unknown;
  hiCard: unknown;
}

export type SocialPlanDecideOutcome =
  | { outcome: 'accepted'; chatId: string; match: SocialPlanMatch | null; going: number; status: number; startsAtMs: number }
  | { outcome: 'again'; chatId: string }
  | { outcome: 'declined'; startsAtMs: number }
  | { outcome: 'conflict' }
  | { outcome: 'full' }
  | { outcome: 'not_found' };

const matchRow = z.object({
  id,
  lo: id,
  hi: id,
  state: z.number().int(),
  flags: z.number().int(),
  source: z.number().int(),
  created: z.boolean(),
  loCard: z.unknown(),
  hiCard: z.unknown(),
});

const decideOutcome = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('accepted'),
    chatId: id,
    match: matchRow.nullable(),
    going: z.number().int(),
    status: z.number().int(),
    startsAtMs: z.coerce.number().int(),
  }),
  z.object({ outcome: z.literal('again'), chatId: id }),
  z.object({ outcome: z.literal('declined'), startsAtMs: z.coerce.number().int() }),
  z.object({ outcome: z.literal('conflict') }),
  z.object({ outcome: z.literal('full') }),
  z.object({ outcome: z.literal('not_found') }),
]);

/** The host's answer (`social_plan_decide()`, 0055): one statement; `matchId` is pre-minted for a new conversation. */
export const decideSocialPlanRequest = defineQuery(
  { name: 'socialPlans.decide', statements: 1 },
  async (db, d: { planId: string; hostId: string; userId: string; accept: boolean; matchId: string }): Promise<SocialPlanDecideOutcome> => {
    const row = await one<{ r: unknown }>(
      db,
      sql`SELECT social_plan_decide(${d.planId}::bigint, ${d.hostId}::bigint, ${d.userId}::bigint, ${d.accept}::boolean, ${d.matchId}::bigint) AS r`,
    );
    const parsed = decideOutcome.parse(row.r);
    if (parsed.outcome === 'accepted' && parsed.match) {
      const m = parsed.match;
      return { ...parsed, match: { ...m, loCard: m.loCard ?? null, hiCard: m.hiCard ?? null } };
    }
    if (parsed.outcome === 'accepted') return { ...parsed, match: null };
    return parsed;
  },
);

// ─── The host's cancel ────────────────────────────────────────────────────

export type SocialPlanCancelOutcome = { outcome: 'missing' } | { outcome: 'unchanged' } | { outcome: 'cancelled'; guests: string[]; startsAtMs: number };

/**
 * The host cancels a plan open or full and not ended: status 3, and the
 * people whose request was accepted (to be told; not one whose number the
 * host has hidden and who has no conversation with the host any more).
 * Pending requests stay as they are (the plan's status answers them). `unchanged` for a plan already
 * cancelled, removed or ended; `missing` for none of the host's. One statement.
 */
export const cancelSocialPlan = defineQuery(
  { name: 'socialPlans.cancel', statements: 1 },
  async (db, planId: string, hostId: string): Promise<SocialPlanCancelOutcome> => {
    const row = await one<{ found: boolean; starts_ms: string | null; cancelled: boolean; guests: string[] }>(
      db,
      sql`WITH p AS (
            SELECT x.id, x.status, x.starts_at FROM social_plans x
             WHERE x.id = ${planId}::bigint AND x.host_id = ${hostId}::bigint
               FOR UPDATE
          ), upd AS (
            UPDATE social_plans x SET status = 3
              FROM p
             WHERE x.id = p.id AND p.status IN (1, 2) AND p.starts_at > now() - make_interval(hours => ${END_HOURS}::integer)
            RETURNING x.id
          )
          SELECT EXISTS (SELECT 1 FROM p) AS found,
                 (SELECT ${msOf(sql`p.starts_at`)} FROM p) AS starts_ms,
                 EXISTS (SELECT 1 FROM upd) AS cancelled,
                 ARRAY(SELECT r.user_id::text FROM social_plan_requests r
                        WHERE r.plan_id = ${planId}::bigint AND r.status = 2 AND EXISTS (SELECT 1 FROM upd)
                          AND NOT hidden_without_chat(r.user_id, ${hostId}::bigint)
                        ORDER BY r.user_id) AS guests`,
    );
    if (!row.found) return { outcome: 'missing' };
    if (!row.cancelled) return { outcome: 'unchanged' };
    return { outcome: 'cancelled', guests: row.guests.map((g) => id.parse(g)), startsAtMs: Number(row.starts_ms ?? 0) };
  },
);

// ─── Reads ────────────────────────────────────────────────────────────────

export interface SocialPlanRow {
  id: string;
  hostId: string;
  /** The host's card version (profiles.version). */
  hostVer: number;
  /** The host's purposes' bit set and line (social_profiles). */
  hostPurposes: number;
  hostLine: string | null;
  /** Between the viewer's and the host's effective cell centres; null without a place on either side. */
  hostDistanceM: number | null;
  purpose: number;
  title: string;
  note: string | null;
  startsAtMs: number;
  cityId: number | null;
  /** Between the viewer's effective cell centre and the plan's; null when the viewer has no place. */
  distanceM: number | null;
  capacity: number;
  going: number;
  status: number;
  /** The viewer's own request status (1-3); null for none or the host's own plan. */
  myRequest: number | null;
  /** The host's own plan: pending requests of people the host may see. */
  pending: number;
}

const planRow = z.object({
  id,
  hostId: id,
  hostVer: z.number().int(),
  hostPurposes: z.number().int(),
  hostLine: z.string().nullable(),
  hostDistanceM: z.number().int().nullable(),
  purpose: z.number().int(),
  title: z.string(),
  note: z.string().nullable(),
  startsAtMs: z.coerce.number().int(),
  cityId: z.number().int().nullable(),
  distanceM: z.number().int().nullable(),
  capacity: z.number().int(),
  going: z.number().int(),
  status: z.number().int(),
  myRequest: z.number().int().nullable(),
  pending: z.number().int(),
});

export interface MySocialPlans {
  hosting: SocialPlanRow[];
  joined: SocialPlanRow[];
}

/**
 * A person's own plans not ended, soonest first, at most `limit` a side:
 * the ones they host (open, full, cancelled or removed, with the pending
 * requests of people they may see) and the ones they asked to join (a
 * request pending, accepted or declined, the host one they may see in a
 * relationship list, context 2). Someone who has hidden the person's number
 * is in neither, unless the two have a conversation. One statement.
 */
export const mySocialPlans = defineQuery(
  { name: 'socialPlans.mine', statements: 1 },
  async (db, userId: string, limit: number): Promise<MySocialPlans> => {
    const ended = sql`now() - make_interval(hours => ${END_HOURS}::integer)`;
    const row = await one<{ hosting: unknown; joined: unknown }>(
      db,
      sql`WITH me AS (
            SELECT ${effectiveGeo('l')} AS geo FROM user_locations l WHERE l.user_id = ${userId}::bigint
          ), hosted AS (
            SELECT p.id, p.host_id, p.purpose, p.title, p.note, p.starts_at, p.city_id, p.geo, p.capacity, p.going, p.status,
                   NULL::smallint AS my_request,
                   (SELECT count(r.user_id) FROM social_plan_requests r
                     WHERE r.plan_id = p.id AND r.status = 1 AND can_see(${userId}::bigint, r.user_id, 2)
                       AND NOT hidden_without_chat(${userId}::bigint, r.user_id))::int AS pending
              FROM social_plans p
             WHERE p.host_id = ${userId}::bigint AND p.status IN (1, 2, 3, 5) AND p.starts_at > ${ended}
             ORDER BY p.starts_at, p.id
             LIMIT ${limit}::integer
          ), asked AS (
            SELECT p.id, p.host_id, p.purpose, p.title, p.note, p.starts_at, p.city_id, p.geo, p.capacity, p.going, p.status,
                   r.status AS my_request, 0 AS pending
              FROM social_plan_requests r
              JOIN social_plans p ON p.id = r.plan_id
             WHERE r.user_id = ${userId}::bigint AND r.status IN (1, 2, 3)
               AND p.status IN (1, 2, 3, 5) AND p.starts_at > ${ended}
               AND can_see(${userId}::bigint, p.host_id, 2) AND NOT hidden_without_chat(${userId}::bigint, p.host_id)
             ORDER BY p.starts_at, p.id
             LIMIT ${limit}::integer
          ), shown AS (
            SELECT x.*, true AS hosting FROM hosted x
            UNION ALL
            SELECT y.*, false FROM asked y
          ), rows AS (
            SELECT x.hosting, x.starts_at, x.id,
                   jsonb_build_object(
                     'id', x.id::text, 'hostId', x.host_id::text, 'hostVer', coalesce(hp.version, 0),
                     'hostPurposes', coalesce(s.purposes, 0), 'hostLine', s.line,
                     'hostDistanceM', CASE WHEN me.geo IS NULL OR hl.user_id IS NULL THEN NULL
                                           ELSE ST_Distance(me.geo, ${effectiveGeo('hl')}, false)::integer END,
                     'purpose', x.purpose, 'title', x.title, 'note', x.note, 'startsAtMs', ${msOf(sql`x.starts_at`)},
                     'cityId', x.city_id,
                     'distanceM', CASE WHEN me.geo IS NULL THEN NULL ELSE ST_Distance(me.geo, x.geo, false)::integer END,
                     'capacity', x.capacity, 'going', x.going, 'status', x.status, 'myRequest', x.my_request,
                     'pending', x.pending) AS j
              FROM shown x
              LEFT JOIN profiles hp ON hp.user_id = x.host_id
              LEFT JOIN social_profiles s ON s.user_id = x.host_id
              LEFT JOIN user_locations hl ON hl.user_id = x.host_id
              LEFT JOIN me ON true
          )
          SELECT coalesce((SELECT jsonb_agg(r.j ORDER BY r.starts_at, r.id) FROM rows r WHERE r.hosting), '[]'::jsonb) AS hosting,
                 coalesce((SELECT jsonb_agg(r.j ORDER BY r.starts_at, r.id) FROM rows r WHERE NOT r.hosting), '[]'::jsonb) AS joined`,
    );
    return { hosting: z.array(planRow).parse(row.hosting), joined: z.array(planRow).parse(row.joined) };
  },
);

export interface SocialPlanRequestRow {
  userId: string;
  profileVer: number;
  purposes: number;
  line: string | null;
  /** Between the host's and the person's effective cell centres; null without a place on either side. */
  distanceM: number | null;
  message: string | null;
  status: number;
  createdAtMs: number;
}

const requestRow = z.object({
  userId: id,
  profileVer: z.number().int(),
  purposes: z.number().int(),
  line: z.string().nullable(),
  distanceM: z.number().int().nullable(),
  message: z.string().nullable(),
  status: z.number().int(),
  createdAtMs: z.coerce.number().int(),
});

/**
 * A plan's requests as its host reads them: pending first, then the newest,
 * withdrawn ones left out, people the host may not see (context 2) left out,
 * and so is someone who has hidden the host's number, unless the two have a
 * conversation; at most `limit`. Null when the plan is not the host's. One
 * statement.
 */
export const socialPlanRequests = defineQuery(
  { name: 'socialPlans.requests', statements: 1 },
  async (db, planId: string, hostId: string, limit: number): Promise<SocialPlanRequestRow[] | null> => {
    const row = await one<{ found: boolean; rows: unknown }>(
      db,
      sql`WITH plan AS (
            SELECT p.id FROM social_plans p WHERE p.id = ${planId}::bigint AND p.host_id = ${hostId}::bigint
          ), me AS (
            SELECT ${effectiveGeo('l')} AS geo FROM user_locations l WHERE l.user_id = ${hostId}::bigint
          ), shown AS (
            SELECT r.user_id, r.message, r.status, r.created_at
              FROM social_plan_requests r
              JOIN plan ON plan.id = r.plan_id
             WHERE r.status IN (1, 2, 3) AND can_see(${hostId}::bigint, r.user_id, 2)
               AND NOT hidden_without_chat(${hostId}::bigint, r.user_id)
             ORDER BY (r.status = 1) DESC, r.created_at DESC, r.user_id DESC
             LIMIT ${limit}::integer
          )
          SELECT EXISTS (SELECT 1 FROM plan) AS found,
                 coalesce((SELECT jsonb_agg(jsonb_build_object(
                             'userId', x.user_id::text, 'profileVer', coalesce(up.version, 0), 'purposes', coalesce(s.purposes, 0),
                             'line', s.line,
                             'distanceM', CASE WHEN me.geo IS NULL OR ul.user_id IS NULL THEN NULL
                                               ELSE ST_Distance(me.geo, ${effectiveGeo('ul')}, false)::integer END,
                             'message', x.message, 'status', x.status, 'createdAtMs', ${msOf(sql`x.created_at`)})
                           ORDER BY (x.status = 1) DESC, x.created_at DESC, x.user_id DESC)
                             FROM shown x
                             LEFT JOIN profiles up ON up.user_id = x.user_id
                             LEFT JOIN social_profiles s ON s.user_id = x.user_id
                             LEFT JOIN user_locations ul ON ul.user_id = x.user_id
                             LEFT JOIN me ON true), '[]'::jsonb) AS rows`,
    );
    if (!row.found) return null;
    return z.array(requestRow).parse(row.rows);
  },
);

// ─── The deck worker's list ───────────────────────────────────────────────

export interface SocialPlanSearch {
  viewerId: string;
  /** The resolution of `cells`: 5 or 3. */
  res: 3 | 5;
  cells: string[];
  center: { lat: number; lng: number };
  radiusM: number;
  purpose: number | null;
  limit: number;
}

/** `social_plan_candidates()` (0055): a viewer's plans list, never on a request path. One statement. */
export const socialPlanCandidates = defineQuery(
  { name: 'socialPlans.candidates', statements: 1 },
  async (db, s: SocialPlanSearch): Promise<SocialPlanRow[]> => {
    const rows = await many<{
      plan_id: string;
      host_id: string;
      profile_ver: number;
      host_distance_m: number | null;
      host_purposes: number;
      host_line: string | null;
      purpose: number;
      title: string;
      note: string | null;
      starts_ms: string;
      city_id: number | null;
      distance_m: number | null;
      capacity: number;
      going: number;
      status: number;
      my_request: number | null;
    }>(
      db,
      sql`SELECT c.plan_id::text AS plan_id, c.host_id::text AS host_id, c.profile_ver, c.host_distance_m, c.host_purposes, c.host_line,
                 c.purpose, c.title, c.note, ${msOf(sql`c.starts_at`)} AS starts_ms, c.city_id, c.distance_m, c.capacity, c.going,
                 c.status, c.my_request
            FROM social_plan_candidates(${s.viewerId}::bigint, ${s.res}::integer, ${s.cells}::bigint[],
                                        ST_SetSRID(ST_MakePoint(${s.center.lng}::float8, ${s.center.lat}::float8), 4326)::geography,
                                        ${s.radiusM}::integer, ${s.purpose}::integer, ${s.limit}::integer) c`,
    );
    return rows.map((r) => ({
      id: id.parse(r.plan_id),
      hostId: id.parse(r.host_id),
      hostVer: Number(r.profile_ver),
      hostPurposes: Number(r.host_purposes),
      hostLine: r.host_line,
      hostDistanceM: r.host_distance_m === null ? null : Number(r.host_distance_m),
      purpose: Number(r.purpose),
      title: r.title,
      note: r.note,
      startsAtMs: Number(r.starts_ms),
      cityId: r.city_id === null ? null : Number(r.city_id),
      distanceM: r.distance_m === null ? null : Number(r.distance_m),
      capacity: Number(r.capacity),
      going: Number(r.going),
      status: Number(r.status),
      myRequest: r.my_request === null ? null : Number(r.my_request),
      pending: 0,
    }));
  },
);

// ─── The sweep ────────────────────────────────────────────────────────────

/** Plans open or full more than `hours` after their start, ended (status 4), soonest first, at most `limit` per statement. */
export const endSocialPlans = defineQuery(
  { name: 'socialPlans.end', statements: 1 },
  async (db, hours: number, limit: number): Promise<number> =>
    execute(
      db,
      sql`UPDATE social_plans p SET status = 4
            FROM (SELECT x.id FROM social_plans x
                   WHERE x.status IN (1, 2) AND x.starts_at < now() - make_interval(hours => ${hours}::integer)
                   ORDER BY x.starts_at LIMIT ${limit}::integer) o
           WHERE p.id = o.id`,
    ),
);

/** Plans whose end (`hours` after the start) is more than `days` old, deleted with their requests, oldest first, at most `limit` per statement. */
export const deleteSocialPlans = defineQuery(
  { name: 'socialPlans.delete', statements: 1 },
  async (db, hours: number, days: number, limit: number): Promise<number> =>
    execute(
      db,
      sql`DELETE FROM social_plans p
           USING (SELECT x.id FROM social_plans x
                   WHERE x.starts_at < now() - make_interval(days => ${days}::integer, hours => ${hours}::integer)
                   ORDER BY x.starts_at LIMIT ${limit}::integer) o
           WHERE p.id = o.id`,
    ),
);

// ─── The panel ────────────────────────────────────────────────────────────

export type AdminSocialPlanRemoveOutcome =
  | { outcome: 'missing_user' }
  | { outcome: 'missing' }
  | { outcome: 'unchanged' }
  | { outcome: 'removed'; before: number; guests: string[]; startsAtMs: number; actionId: string };

/**
 * The panel removes a plan of `userId`: status 5 with the reason's code, a
 * kind-7 record (note `social_plan`) with the reason, and the people whose
 * request was accepted while it was open or full and not ended (to be
 * told, as {@link cancelSocialPlan} tells them). `unchanged` for a plan
 * removed before. One statement.
 */
export const adminRemoveSocialPlan = defineQuery(
  { name: 'socialPlans.adminRemove', statements: 1 },
  async (
    db,
    input: { userId: string; planId: string; reasonCode: number; reasonText: string; actionId: string; adminId: number | null },
  ): Promise<AdminSocialPlanRemoveOutcome> => {
    const row = await one<{ user_found: boolean; before: number | null; starts_ms: string | null; removed: boolean; guests: string[] }>(
      db,
      sql`WITH p AS (
            SELECT x.id, x.status, x.starts_at FROM social_plans x JOIN users u ON u.id = x.host_id
             WHERE x.id = ${input.planId}::bigint AND x.host_id = ${input.userId}::bigint AND u.status <> 8
               FOR UPDATE OF x
          ), upd AS (
            UPDATE social_plans x SET status = 5, remove_reason = ${input.reasonCode}::smallint
              FROM p WHERE x.id = p.id AND p.status <> 5
            RETURNING x.id
          ), ins AS (
            INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
            SELECT ${input.actionId}::bigint, ${input.userId}::bigint, ${input.adminId}::integer, 7, ${input.reasonCode}::smallint,
                   ${input.reasonText}::text, 'social_plan'
              FROM upd
            RETURNING id
          )
          SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = ${input.userId}::bigint AND u.status <> 8) AS user_found,
                 (SELECT p.status FROM p)::int AS before,
                 (SELECT ${msOf(sql`p.starts_at`)} FROM p) AS starts_ms,
                 EXISTS (SELECT 1 FROM ins) AS removed,
                 ARRAY(SELECT r.user_id::text FROM social_plan_requests r JOIN p ON p.id = r.plan_id
                        WHERE r.status = 2 AND p.status IN (1, 2) AND p.starts_at > now() - make_interval(hours => ${END_HOURS}::integer)
                          AND EXISTS (SELECT 1 FROM upd) AND NOT hidden_without_chat(r.user_id, ${input.userId}::bigint)
                        ORDER BY r.user_id) AS guests`,
    );
    if (!row.user_found) return { outcome: 'missing_user' };
    if (row.before === null) return { outcome: 'missing' };
    if (!row.removed) return { outcome: 'unchanged' };
    return {
      outcome: 'removed',
      before: Number(row.before),
      guests: row.guests.map((g) => id.parse(g)),
      startsAtMs: Number(row.starts_ms ?? 0),
      actionId: input.actionId,
    };
  },
);
