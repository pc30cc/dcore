import { z } from 'zod';
import { execute, identifier, many, maybeOne, one, sql } from '../query.js';
import { msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * Social mode (0051): a person's social profile, a wave, the waves received,
 * the deck worker's lists and map counts, the sweep, and the panel's reads.
 * Purposes are bit sets (bit id - 1); cells are H3 indexes as decimal text;
 * ids are decimal text, times epoch ms. Every list goes through the
 * visibility rule of 0006 (`can_see`, `hidden_peers`).
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

// ─── The own social profile ───────────────────────────────────────────────

export interface SocialProfileRow {
  purposes: number;
  onMap: boolean;
  line: string | null;
  /** The text reject reason of the panel's last clearing of the line, until another is written. */
  lineRejectReason: number | null;
  updatedAtMs: number;
}

export interface SocialProfileState {
  /** profiles.mode_social. */
  on: boolean;
  /** Null when the person never saved a social profile. */
  profile: SocialProfileRow | null;
}

const profileRow = z.object({
  purposes: z.number().int(),
  onMap: z.boolean(),
  line: z.string().nullable(),
  lineRejectReason: z.number().int().nullable(),
  updatedAtMs: z.coerce.number().int(),
});

const profileJson = (alias: 's' | 'up') => {
  const c = (column: string) => identifier(alias, column);
  return sql`jsonb_build_object('purposes', ${c('purposes')}, 'onMap', ${c('on_map')}, 'line', ${c('line')},
                                'lineRejectReason', ${c('line_reject_reason')}, 'updatedAtMs', ${msOf(c('updated_at'))})`;
};

/** The person's switch and social profile (null: no profile row, so no account to speak of). One statement. */
export const socialProfileOf = defineQuery(
  { name: 'socialMode.profile', statements: 1 },
  async (db, userId: string): Promise<SocialProfileState | null> => {
    const row = await maybeOne<{ on: boolean; profile: unknown }>(
      db,
      sql`SELECT p.mode_social AS on,
                 (SELECT ${profileJson('s')} FROM social_profiles s WHERE s.user_id = p.user_id) AS profile
            FROM profiles p
           WHERE p.user_id = ${userId}::bigint`,
    );
    if (!row) return null;
    return { on: row.on, profile: row.profile === null ? null : profileRow.parse(row.profile) };
  },
);

export interface SocialProfileWrite {
  userId: string;
  on: boolean;
  /** The purposes' bit set; null keeps the stored one (a profile is only written with purposes). */
  purposes: number | null;
  onMap: boolean;
  /** Null clears it. */
  line: string | null;
  /**
   * The line holds contact details: the save is refused (nothing written)
   * when it leaves social mode on and the line differs from the stored one,
   * or the save turns social mode on. A line kept as stored while social mode
   * stays on, and any save that turns it off, are not refused.
   */
  lineContact?: boolean;
}

/**
 * The switch and the social profile in one statement: the row written
 * (a new line forgets the last clearing's reason) and profiles.mode_social
 * set; the triggers bring social_discovery along at its end. Null when the
 * person has no profile row. Without purposes, given or stored, no row is
 * written (the switch alone). `contact` when the line is refused for its
 * contact details ({@link SocialProfileWrite.lineContact}): nothing written.
 */
export const saveSocialProfile = defineQuery(
  { name: 'socialMode.save', statements: 1 },
  async (db, w: SocialProfileWrite): Promise<SocialProfileState | 'contact' | null> => {
    const row = await one<{ found: boolean; refused: boolean; saved: unknown }>(
      db,
      sql`WITH prev AS (
            SELECT s.purposes, s.line_reject_reason, s.line FROM social_profiles s WHERE s.user_id = ${w.userId}::bigint
          ), refused AS (
            SELECT ${w.lineContact ?? false}::boolean AND ${w.on}::boolean
                   AND (${w.line}::text IS DISTINCT FROM (SELECT prev.line FROM prev)
                        OR NOT coalesce((SELECT p.mode_social FROM profiles p WHERE p.user_id = ${w.userId}::bigint), false)) AS refused
          ), up AS (
            INSERT INTO social_profiles AS s (user_id, purposes, on_map, line, line_reject_reason, updated_at)
            SELECT ${w.userId}::bigint, v.purposes, ${w.onMap}::boolean, ${w.line}::text,
                   CASE WHEN ${w.line}::text IS NULL THEN (SELECT prev.line_reject_reason FROM prev) END, now()
              FROM (SELECT coalesce(${w.purposes}::smallint, (SELECT prev.purposes FROM prev)) AS purposes) v
             WHERE v.purposes IS NOT NULL
               AND NOT (SELECT refused.refused FROM refused)
               AND EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = ${w.userId}::bigint)
            ON CONFLICT (user_id) DO UPDATE
               SET purposes = EXCLUDED.purposes, on_map = EXCLUDED.on_map, line = EXCLUDED.line,
                   line_reject_reason = EXCLUDED.line_reject_reason, updated_at = now()
            RETURNING s.purposes, s.on_map, s.line, s.line_reject_reason, s.updated_at
          ), mode AS (
            UPDATE profiles p SET mode_social = ${w.on}::boolean
             WHERE p.user_id = ${w.userId}::bigint AND p.mode_social IS DISTINCT FROM ${w.on}::boolean
               AND NOT (SELECT refused.refused FROM refused)
            RETURNING p.user_id
          )
          SELECT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = ${w.userId}::bigint) AS found,
                 (SELECT refused.refused FROM refused) AS refused,
                 (SELECT ${profileJson('up')} FROM up) AS saved
            FROM (SELECT count(mode.user_id) AS n FROM mode) touched`,
    );
    if (!row.found) return null;
    if (row.refused) return 'contact';
    return { on: w.on, profile: row.saved === null ? null : profileRow.parse(row.saved) };
  },
);

// ─── Waves ────────────────────────────────────────────────────────────────

export interface SocialWaveMatch {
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

export type SocialWaveOutcome =
  | { outcome: 'not_found' }
  | { outcome: 'already' }
  | { outcome: 'chat'; matchId: string }
  | { outcome: 'waved'; notify: boolean }
  | { outcome: 'matched'; match: SocialWaveMatch };

const waveOutcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('not_found') }),
  z.object({ outcome: z.literal('already') }),
  z.object({ outcome: z.literal('chat'), matchId: id }),
  z.object({ outcome: z.literal('waved'), notify: z.boolean() }),
  z.object({
    outcome: z.literal('matched'),
    match: z.object({
      id,
      lo: id,
      hi: id,
      state: z.number().int(),
      flags: z.number().int(),
      source: z.number().int(),
      created: z.boolean(),
      loCard: z.unknown(),
      hiCard: z.unknown(),
    }),
  }),
]);

/** A wave (`social_wave()`, 0051): one statement under the pair's lock; `matchId` is pre-minted for a wave back. */
export const socialWave = defineQuery(
  { name: 'socialMode.wave', statements: 1 },
  async (db, w: { fromId: string; toId: string; matchId: string }): Promise<SocialWaveOutcome> => {
    const row = await one<{ r: unknown }>(db, sql`SELECT social_wave(${w.fromId}::bigint, ${w.toId}::bigint, ${w.matchId}::bigint) AS r`);
    const parsed = waveOutcome.parse(row.r);
    if (parsed.outcome !== 'matched') return parsed;
    const m = parsed.match;
    return { outcome: 'matched', match: { ...m, loCard: m.loCard ?? null, hiCard: m.hiCard ?? null } };
  },
);

export interface ReceivedWaveRow {
  fromId: string;
  atMs: number;
  profileVer: number;
  purposes: number;
  line: string | null;
  /** Between the two cell centres; null when either has no place. */
  distanceM: number | null;
}

/**
 * The waves `userId` received, newest first, after the keyset `before`:
 * senders the person may see (context 1), with no match between them ever,
 * each with their card version, purposes and line (fresh, never cached).
 * One statement; `limit + 1` rows tell whether more follow.
 */
export const receivedWaves = defineQuery(
  { name: 'socialMode.received', statements: 1 },
  async (db, q: { userId: string; before: { atMs: number; fromId: string } | null; limit: number }): Promise<ReceivedWaveRow[]> => {
    const after = q.before
      ? sql`AND (w.created_at, w.from_id) < (to_timestamp(${q.before.atMs}::float8 / 1000), ${q.before.fromId}::bigint)`
      : sql``;
    const rows = await many<{ from_id: string; at_ms: string; profile_ver: number; purposes: number | null; line: string | null; distance_m: number | null }>(
      db,
      sql`SELECT w.from_id::text AS from_id, ${msOf(sql`w.created_at`)} AS at_ms, p.version AS profile_ver,
                 s.purposes, s.line,
                 CASE WHEN ml.user_id IS NULL OR ol.user_id IS NULL THEN NULL
                      ELSE ST_Distance(CASE WHEN ml.travel_until > now() THEN ml.travel_geo ELSE ml.home_geo END,
                                       CASE WHEN ol.travel_until > now() THEN ol.travel_geo ELSE ol.home_geo END, false)::integer END AS distance_m
            FROM social_waves w
            JOIN profiles p ON p.user_id = w.from_id
            LEFT JOIN social_profiles s ON s.user_id = w.from_id
            LEFT JOIN user_locations ol ON ol.user_id = w.from_id
            LEFT JOIN user_locations ml ON ml.user_id = ${q.userId}::bigint
           WHERE w.to_id = ${q.userId}::bigint
             ${after}
             AND can_see(${q.userId}::bigint, w.from_id, 1)
             AND NOT EXISTS (SELECT 1 FROM matches m
                              WHERE m.user_lo = least(w.from_id, w.to_id) AND m.user_hi = greatest(w.from_id, w.to_id))
           ORDER BY w.created_at DESC, w.from_id DESC
           LIMIT ${q.limit + 1}::integer`,
    );
    return rows.map((r) => ({
      fromId: id.parse(r.from_id),
      atMs: Number(r.at_ms),
      profileVer: Number(r.profile_ver),
      purposes: Number(r.purposes ?? 0),
      line: r.line,
      distanceM: r.distance_m === null ? null : Number(r.distance_m),
    }));
  },
);

/** The person waved at hides a wave: the row goes (the sender is not told). True when there was one. */
export const hideReceivedWave = defineQuery(
  { name: 'socialMode.hide', statements: 1 },
  async (db, toId: string, fromId: string): Promise<boolean> =>
    (await execute(db, sql`DELETE FROM social_waves WHERE from_id = ${fromId}::bigint AND to_id = ${toId}::bigint`)) > 0,
);

/** Waves older than `days`, deleted oldest first (social_waves_created_idx), at most `limit` per statement. */
export const sweepSocialWaves = defineQuery(
  { name: 'socialMode.sweep', statements: 1 },
  async (db, days: number, limit: number): Promise<number> =>
    execute(
      db,
      sql`DELETE FROM social_waves w
           USING (SELECT x.from_id, x.to_id FROM social_waves x
                   WHERE x.created_at < now() - make_interval(days => ${days}::integer)
                   ORDER BY x.created_at LIMIT ${limit}::integer) o
           WHERE w.from_id = o.from_id AND w.to_id = o.to_id`,
    ),
);

// ─── The deck worker's lists ──────────────────────────────────────────────

export interface SocialViewer {
  /** The effective resolution-7 cell (travel while it lasts, else home), decimal; null without a place. */
  cell: string | null;
  test: boolean;
  /** profiles.mode_social. */
  on: boolean;
}

/** What a list build needs of its viewer: one statement; null for no account. */
export const socialViewer = defineQuery({ name: 'socialMode.viewer', statements: 1 }, async (db, userId: string): Promise<SocialViewer | null> => {
  const row = await maybeOne<{ cell: string | null; test: boolean; on: boolean | null }>(
    db,
    sql`SELECT (CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END)::text AS cell,
               (u.flags & 1) <> 0 AS test, p.mode_social AS on
          FROM users u
          LEFT JOIN profiles p ON p.user_id = u.id
          LEFT JOIN user_locations l ON l.user_id = u.id
         WHERE u.id = ${userId}::bigint AND u.status <> 8`,
  );
  if (!row) return null;
  return { cell: row.cell, test: row.test, on: row.on === true };
});

export interface SocialSearch {
  viewerId: string;
  /** True: the nearby list (by distance within `radiusM`); false: the people on the map in `cells`. */
  near: boolean;
  /** The resolution of `cells`: 5 or 3 for the nearby list, 7, 5 or 3 for cells. */
  res: 3 | 5 | 7;
  cells: string[];
  center: { lat: number; lng: number } | null;
  radiusM: number | null;
  purpose: number | null;
  limit: number;
}

export interface SocialCandidate {
  userId: string;
  profileVer: number;
  distanceM: number | null;
  activeOn: string;
  purposes: number;
  flags: number;
  /** The person waved at the viewer. */
  waved: boolean;
  line: string | null;
}

/** `social_candidates()` (0051): the worker's list of one viewer, never on a request path. One statement. */
export const socialCandidates = defineQuery(
  { name: 'socialMode.candidates', statements: 1 },
  async (db, s: SocialSearch): Promise<SocialCandidate[]> => {
    const center = s.center ? sql`ST_SetSRID(ST_MakePoint(${s.center.lng}::float8, ${s.center.lat}::float8), 4326)::geography` : sql`NULL::geography`;
    const rows = await many<{
      user_id: string;
      profile_ver: number;
      distance_m: number | null;
      active_on: string;
      purposes: number;
      flags: number;
      waved: boolean;
      line: string | null;
    }>(
      db,
      sql`SELECT c.user_id::text AS user_id, c.profile_ver, c.distance_m, c.active_on::text AS active_on, c.purposes, c.flags, c.waved, c.line
            FROM social_candidates(${s.viewerId}::bigint, ${s.near}::boolean, ${s.res}::integer, ${s.cells}::bigint[], ${center},
                                   ${s.radiusM}::integer, ${s.purpose}::integer, ${s.limit}::integer) c`,
    );
    return rows.map((r) => ({
      userId: id.parse(r.user_id),
      profileVer: Number(r.profile_ver),
      distanceM: r.distance_m === null ? null : Number(r.distance_m),
      activeOn: r.active_on,
      purposes: Number(r.purposes),
      flags: Number(r.flags),
      waved: r.waved === true,
      line: r.line,
    }));
  },
);

export interface SocialMapCount {
  /** Resolution-3 and resolution-7 cells, decimal. */
  r3: string;
  r7: string;
  onMap: number;
  members: number;
}

/** The map's counts: one GROUP BY over social_discovery, test accounts left out (they are counted by nobody). */
export const socialMapCounts = defineQuery({ name: 'socialMode.mapCounts', statements: 1 }, async (db): Promise<SocialMapCount[]> => {
  const rows = await many<{ r3: string; r7: string; on_map: string; members: string }>(
    db,
    sql`SELECT d.h3_r3::text AS r3, d.h3_r7::text AS r7,
               count(d.user_id) FILTER (WHERE (d.flags & 2) <> 0) AS on_map, count(d.user_id) AS members
          FROM social_discovery d
         WHERE (d.flags & 8) = 0
         GROUP BY d.h3_r3, d.h3_r7`,
  );
  return rows.map((r) => ({ r3: r.r3, r7: r.r7, onMap: Number(r.on_map), members: Number(r.members) }));
});

export interface SocialHome {
  /** The effective resolution-7 cell (decimal), or null: where their map opens. */
  cell: string | null;
  /** The resolution-7 cell (decimal) of everyone on the map who has hidden the person's number: one less there for this person. */
  hiderCells: string[];
}

/** What a person's own map needs beside the snapshot everyone shares. One statement. */
export const socialHomeOf = defineQuery({ name: 'socialMode.home', statements: 1 }, async (db, userId: string): Promise<SocialHome> => {
  const row = await one<{ cell: string | null; hiders: string[] }>(
    db,
    sql`SELECT (SELECT (CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END)::text
                  FROM user_locations l WHERE l.user_id = ${userId}::bigint) AS cell,
               -- As the snapshot counts them: on the map, not a test account.
               ARRAY(SELECT d.h3_r7::text FROM social_discovery d
                      WHERE d.user_id IN (SELECT h.id FROM contact_hiders(${userId}::bigint) AS h(id))
                        AND (d.flags & 2) <> 0 AND (d.flags & 8) = 0) AS hiders`,
  );
  return { cell: row.cell, hiderCells: row.hiders };
});

// ─── The panel ────────────────────────────────────────────────────────────

/** A plan a person hosts, as the panel reads it (0055). */
export interface AdminSocialPlanRow {
  id: string;
  purpose: number;
  title: string;
  note: string | null;
  startsAtMs: number;
  createdAtMs: number;
  capacity: number;
  going: number;
  /** The stored status (an open or full plan past its end is still 1 or 2 until the sweep). */
  status: number;
  removeReason: number | null;
  pending: number;
  requests: number;
}

const adminPlanRow = z.object({
  id,
  purpose: z.number().int(),
  title: z.string(),
  note: z.string().nullable(),
  startsAtMs: z.coerce.number().int(),
  createdAtMs: z.coerce.number().int(),
  capacity: z.number().int(),
  going: z.number().int(),
  status: z.number().int(),
  removeReason: z.number().int().nullable(),
  pending: z.number().int(),
  requests: z.number().int(),
});

export interface AdminUserSocialRow {
  on: boolean;
  profile: SocialProfileRow | null;
  listed: boolean;
  wavesSent: number;
  wavesReceived: number;
  /** The plans the person hosts, the latest start first, at most `ADMIN_SOCIAL_PLANS_MAX`. */
  plans: AdminSocialPlanRow[];
}

/** Plans the panel lists on a person's page. */
export const ADMIN_SOCIAL_PLANS_MAX = 50;

/** A person's social mode as the panel reads it; null when the account is unknown or purged. One statement. */
export const adminUserSocial = defineQuery({ name: 'socialMode.adminUser', statements: 1 }, async (db, userId: string): Promise<AdminUserSocialRow | null> => {
  const row = await maybeOne<{ on: boolean | null; profile: unknown; listed: boolean; sent: number; received: number; plans: unknown }>(
    db,
    sql`SELECT p.mode_social AS on,
               (SELECT ${profileJson('s')} FROM social_profiles s WHERE s.user_id = u.id) AS profile,
               EXISTS (SELECT 1 FROM social_discovery d WHERE d.user_id = u.id) AS listed,
               (SELECT count(w.to_id) FROM social_waves w WHERE w.from_id = u.id)::int AS sent,
               (SELECT count(w.from_id) FROM social_waves w WHERE w.to_id = u.id)::int AS received,
               coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'id', x.id::text, 'purpose', x.purpose, 'title', x.title, 'note', x.note,
                                  'startsAtMs', ${msOf(sql`x.starts_at`)}, 'createdAtMs', ${msOf(sql`x.created_at`)},
                                  'capacity', x.capacity, 'going', x.going, 'status', x.status, 'removeReason', x.remove_reason,
                                  'pending', (SELECT count(r.user_id) FROM social_plan_requests r WHERE r.plan_id = x.id AND r.status = 1)::int,
                                  'requests', (SELECT count(r.user_id) FROM social_plan_requests r WHERE r.plan_id = x.id AND r.status IN (1, 2, 3))::int)
                                ORDER BY x.starts_at DESC, x.id DESC)
                           FROM (SELECT * FROM social_plans sp WHERE sp.host_id = u.id
                                  ORDER BY sp.starts_at DESC, sp.id DESC LIMIT ${ADMIN_SOCIAL_PLANS_MAX}::integer) x), '[]'::jsonb) AS plans
          FROM users u
          LEFT JOIN profiles p ON p.user_id = u.id
         WHERE u.id = ${userId}::bigint AND u.status <> 8`,
  );
  if (!row) return null;
  return {
    on: row.on === true,
    profile: row.profile === null ? null : profileRow.parse(row.profile),
    listed: row.listed,
    wavesSent: Number(row.sent),
    wavesReceived: Number(row.received),
    plans: z.array(adminPlanRow).parse(row.plans),
  };
});

export type AdminSocialLineClearOutcome = { outcome: 'missing' } | { outcome: 'unchanged' } | { outcome: 'cleared'; length: number; actionId: string };

/**
 * The panel clears a person's line: the row locked, the line removed with
 * the reason's code kept, and a kind-7 record (note `social_line`) with the
 * reason, in one statement. `unchanged` when there was no line.
 */
export const adminClearSocialLine = defineQuery(
  { name: 'socialMode.adminClearLine', statements: 1 },
  async (
    db,
    input: { userId: string; reasonCode: number; reasonText: string; actionId: string; adminId: number | null },
  ): Promise<AdminSocialLineClearOutcome> => {
    const row = await one<{ found: boolean; length: number | null; cleared: boolean }>(
      db,
      sql`WITH s AS (
            SELECT x.user_id, x.line FROM social_profiles x JOIN users u ON u.id = x.user_id
             WHERE x.user_id = ${input.userId}::bigint AND u.status <> 8
               FOR UPDATE OF x
          ), upd AS (
            UPDATE social_profiles x SET line = NULL, line_reject_reason = ${input.reasonCode}::smallint, updated_at = now()
              FROM s WHERE x.user_id = s.user_id AND s.line IS NOT NULL
            RETURNING x.user_id
          ), ins AS (
            INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
            SELECT ${input.actionId}::bigint, ${input.userId}::bigint, ${input.adminId}::integer, 7, ${input.reasonCode}::smallint,
                   ${input.reasonText}::text, 'social_line'
              FROM upd
            RETURNING id
          )
          SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = ${input.userId}::bigint AND u.status <> 8) AS found,
                 (SELECT char_length(s.line) FROM s) AS length,
                 EXISTS (SELECT 1 FROM ins) AS cleared`,
    );
    if (!row.found) return { outcome: 'missing' };
    if (!row.cleared) return { outcome: 'unchanged' };
    return { outcome: 'cleared', length: Number(row.length ?? 0), actionId: input.actionId };
  },
);
