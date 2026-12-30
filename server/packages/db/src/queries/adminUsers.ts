import { z } from 'zod';
import { joinSql, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, adminUserKept, msOf } from './adminShared.js';
import { accountViewSchema } from './account.js';
import { openerRowSchema } from './openers.js';
import { reportAwaitsEvidence } from './retention.js';
import { moderationEffectSchema, revokeOutcomeSchema, type ModerationInput } from './safety.js';

/**
 * The admin panel's reads and writes of one person (`/v1/admin/users*`).
 * People are raw ids here; the API turns them into public ids. Codes stay
 * codes and times are epoch ms (ids as text); the shapes come from the SQL
 * views of 0026 (`admin_user_summary`, `admin_user_view`,
 * `admin_action_json`, `admin_text_view`).
 *
 * Every list is keyset-paged by id from an index (newest first) with
 * `LIMIT n + 1`; nothing is counted. A tab answers `found: false` for an
 * account that does not exist or is purged (status 8, a tombstone): the
 * API answers 404, as for the user page.
 */

const id = adminIdText;
const epochMs = adminEpochMs;
const adminRef = adminRefRow;
const ms = msOf;
const adminRefOf = adminRefSql;

export const adminUserRefRowSchema = z.object({
  id,
  status: z.number().int().min(1).max(8),
  name: z.string().nullable(),
  /** The first approved photo. */
  photo: z.object({ id, blobVer: z.number().int().positive() }).nullable(),
});
export type AdminUserRefRow = z.infer<typeof adminUserRefRowSchema>;

export const adminUserSummaryRowSchema = adminUserRefRowSchema.extend({
  shadowbanned: z.boolean(),
  test: z.boolean(),
  verified: z.boolean(),
  country: z.string().nullable(),
  createdAtMs: epochMs,
  lastActiveOn: z.string().nullable(),
  locale: z.string(),
});
export type AdminUserSummaryRow = z.infer<typeof adminUserSummaryRowSchema>;

/** The best plan of a person that runs now, bought or given. */
const planNowSchema = z.object({ key: z.string(), names: z.record(z.string(), z.string()), endsAtMs: epochMs, renews: z.boolean() });

/** The summary with what the list says of a person at a glance. */
export const adminPersonRowSchema = adminUserSummaryRowSchema.extend({
  birthDate: z.string().nullable(),
  gender: z.number().int().nullable(),
  /** The home city (GeoNames id; the API knows its names). */
  cityId: z.number().int().nullable(),
  /** Null: the free one. */
  plan: planNowSchema.nullable(),
});
export type AdminPersonRow = z.infer<typeof adminPersonRowSchema>;

export const adminActionRowSchema = z.object({
  id,
  kind: z.number().int().min(1).max(10),
  reasonCode: z.number().int(),
  reasonText: z.string(),
  note: z.string().nullable(),
  startsAtMs: epochMs,
  endsAtMs: epochMs.nullable(),
  revokedAtMs: epochMs.nullable(),
  admin: adminRef.nullable(),
  revokedBy: adminRef.nullable(),
  reportId: id.nullable(),
  standing: z.boolean(),
  appeal: z
    .object({
      id,
      status: z.number().int().min(1).max(3),
      body: z.string(),
      decisionText: z.string().nullable(),
      decidedAtMs: epochMs.nullable(),
      decidedBy: adminRef.nullable(),
    })
    .nullable(),
});
export type AdminActionRow = z.infer<typeof adminActionRowSchema>;

const promptRow = z.object({
  position: z.number().int().min(0).max(2),
  promptId: z.number().int(),
  answer: z.string().nullable(),
  status: z.number().int().min(1).max(3),
  rejectReason: z.number().int().nullable(),
  /** A voice prompt's recording and its length (0047). */
  audioId: z.string().nullable().optional(),
  audioMs: z.number().int().nullable().optional(),
});
export type AdminPromptRow = z.infer<typeof promptRow>;

export const adminUserDetailRowSchema = adminUserSummaryRowSchema.extend({
  gender: z.number().int().nullable(),
  birthDate: z.string().nullable(),
  deletedAtMs: epochMs.nullable(),
  /** When a deleted account is purged (the end of its restore grace). */
  purgeAtMs: epochMs.nullable(),
  deletedVia: z.number().int().nullable(),
  restoreStatus: z.number().int().nullable(),
  onboardingStep: z.number().int(),
  /** The home city and the best plan running now: read for the page, absent from a write's answer. */
  cityId: z.number().int().nullable().optional(),
  plan: planNowSchema.nullable().optional(),
  /** users.install_source and users.install_campaign (0064); absent from a view that predates them. */
  installSource: z.number().int().nullable().optional(),
  installCampaign: z.string().nullable().optional(),
  phoneOnFile: z.boolean(),
  googleOnFile: z.boolean(),
  heldNow: z.boolean(),
  profile: z
    .object({
      name: z.string(),
      about: z.string().nullable(),
      job: z.string().nullable(),
      textState: z.number().int().min(1).max(3),
      textRejectReason: z.number().int().nullable(),
      intention: z.number().int().nullable(),
      completeness: z.number().int(),
      version: z.number().int().positive(),
      /** profiles.instagram and profiles.spotify (0057); absent from a view that predates them. */
      instagram: z.string().nullable().optional(),
      spotify: z.string().nullable().optional(),
      prompts: z.array(promptRow),
      /** The opening question (0084; null: none); absent from a view that predates it. */
      opener: openerRowSchema.nullable().optional(),
    })
    .nullable(),
  standing: z.array(adminActionRowSchema),
  /** Open reports against the person, counted up to 21. */
  openReports: z.number().int().min(0).max(21),
});
export type AdminUserDetailRow = z.infer<typeof adminUserDetailRowSchema>;

export const adminTextRowSchema = z.object({
  user: adminUserRefRowSchema,
  version: z.number().int().positive(),
  about: z.string().nullable(),
  job: z.string().nullable(),
  textState: z.number().int().min(1).max(3),
  textRejectReason: z.number().int().nullable(),
  prompts: z.array(promptRow),
  /** The opening question (0084; null: none); absent from a view that predates it. */
  opener: openerRowSchema.nullable().optional(),
});
export type AdminTextRow = z.infer<typeof adminTextRowSchema>;

const viewOrNull = adminUserDetailRowSchema.nullable();

/** Whether the account exists and is not purged (a tab's 404). */
const exists = adminUserKept;

// ─── The list and search ──────────────────────────────────────────────────

/** The best plan of the person `u` that runs now (subscriptions' key; at most one row per store). */
const planNow = (user: SqlFragment) => sql`(SELECT jsonb_build_object('key', pl.key, 'names', pl.names, 'endsAtMs', ${ms(sql`s.expires_at`)}, 'renews', s.auto_renew)
     FROM subscriptions s JOIN plans pl ON pl.id = s.plan_id
    WHERE s.user_id = ${user} AND s.expires_at > now()
    ORDER BY pl.rank DESC, s.expires_at DESC
    LIMIT 1)`;

/** The home city of a person (user_locations' key). */
const homeCity = (user: SqlFragment) => sql`(SELECT l.home_city_id FROM user_locations l WHERE l.user_id = ${user})`;

/** {@link adminPersonRowSchema} of `u` (users): the summary and three lookups by key. */
export const adminPersonRowSql = sql`admin_user_summary(u) || jsonb_build_object(
  'birthDate', u.birth_date, 'gender', u.gender, 'cityId', ${homeCity(sql`u.id`)}, 'plan', ${planNow(sql`u.id`)})`;

export type AdminUserListFilter = 'pending_review' | 'suspended' | 'banned' | 'shadowbanned' | 'test';

/** "New": accounts of the last week. */
export const ADMIN_NEWCOMER_DAYS = 7;
/** "Nobody's like yet" looks at accounts this young: likes are kept 37 days (0005), so for these none kept is none ever. */
export const ADMIN_UNLIKED_DAYS = 35;

/** What the list may be narrowed to, each part alone or with the others. */
export interface AdminPeopleFilter {
  /** One state of the account. */
  filter?: AdminUserListFilter | undefined;
  /** The home city (GeoNames id). */
  cityId?: number | undefined;
  /** users.gender. */
  gender?: number | undefined;
  /** Joined within {@link ADMIN_NEWCOMER_DAYS} days. */
  newcomers?: boolean | undefined;
  /** A plan runs now, bought or given. */
  withPlan?: boolean | undefined;
  /** An open complaint is about the person. */
  complaint?: boolean | undefined;
  /** Active, joined within {@link ADMIN_UNLIKED_DAYS} days, and nobody has liked them. */
  unliked?: boolean | undefined;
}

/**
 * The people a filter finds, as a FROM and a WHERE over `u` (users); with
 * `among` (a SELECT of `id`), only of those people.
 *
 * The narrowest part drives: `among`, then the people complained about,
 * then those with a plan, then a state of the account, then a city, then
 * users itself. The bounds on the id stand on the driver's own key, and
 * every other part is looked up by key for each of its rows (a scalar
 * subquery, which the planner never turns into a join over a whole table).
 * So each part reads its own index newest first, and parts together never
 * read more than the narrowest one holds.
 */
export function adminPeopleOf(filter: AdminPeopleFilter, options: { beforeId?: string | null; among?: SqlFragment } = {}): { from: SqlFragment; where: SqlFragment } {
  const youngest = [...(filter.newcomers ? [ADMIN_NEWCOMER_DAYS] : []), ...(filter.unliked ? [ADMIN_UNLIKED_DAYS] : [])];
  const within = (key: SqlFragment): SqlFragment => {
    const before = options.beforeId ? sql` AND ${key} < ${options.beforeId}::bigint` : sql``;
    return youngest.length === 0 ? before : sql`${before} AND ${key} >= id_floor(now() - make_interval(days => ${Math.min(...youngest)}::integer))`;
  };
  const kept = filterOf(filter.filter);
  const driver = options.among ? 'among' : filter.complaint ? 'complaint' : filter.withPlan ? 'plan' : filter.cityId !== undefined && filter.filter === undefined ? 'city' : 'users';
  const parts: SqlFragment[] = [];
  let from: SqlFragment;
  switch (driver) {
    case 'among':
      from = sql`(${options.among}) d JOIN users u ON u.id = d.id`;
      parts.push(sql`${kept}${within(sql`u.id`)}`);
      break;
    case 'complaint':
      from = sql`(SELECT DISTINCT r.target_id AS id FROM reports r WHERE r.status IN (1, 2)${within(sql`r.target_id`)} ORDER BY 1 DESC) d JOIN users u ON u.id = d.id`;
      parts.push(kept);
      break;
    case 'plan':
      // A plan bought and one given are two rows of a person: the one of the lower store stands for them.
      from = sql`subscriptions s JOIN users u ON u.id = s.user_id`;
      parts.push(
        sql`s.expires_at > now()${within(sql`s.user_id`)}`,
        sql`NOT EXISTS (SELECT 1 FROM subscriptions x WHERE x.user_id = s.user_id AND x.store < s.store AND x.expires_at > now())`,
        kept,
      );
      break;
    case 'city':
      from = sql`user_locations l JOIN users u ON u.id = l.user_id`;
      parts.push(sql`l.home_city_id = ${filter.cityId}::integer${within(sql`l.user_id`)}`, kept);
      break;
    case 'users':
      from = sql`users u`;
      parts.push(sql`${kept}${within(sql`u.id`)}`);
      break;
  }
  if (filter.gender !== undefined) parts.push(sql`u.gender = ${filter.gender}::smallint`);
  if (filter.cityId !== undefined && driver !== 'city') parts.push(sql`${homeCity(sql`u.id`)} = ${filter.cityId}::integer`);
  if (filter.withPlan && driver !== 'plan') parts.push(sql`(SELECT s.user_id FROM subscriptions s WHERE s.user_id = u.id AND s.expires_at > now() LIMIT 1) IS NOT NULL`);
  if (filter.complaint && driver !== 'complaint') parts.push(sql`(SELECT r.id FROM reports r WHERE r.target_id = u.id AND r.status IN (1, 2) LIMIT 1) IS NOT NULL`);
  if (filter.unliked) parts.push(sql`u.status = 3 AND (SELECT k.actor_id FROM likes k WHERE k.target_id = u.id LIMIT 1) IS NULL`);
  return { from, where: joinSql(parts, sql` AND `) };
}

/**
 * The predicate of each filter, with constants the planner proves the
 * partial indexes of 0026 from: no filter walks the primary key.
 */
function filterOf(filter: AdminUserListFilter | undefined): SqlFragment {
  switch (filter) {
    case 'pending_review':
      return sql`u.status = 2`;
    case 'suspended':
      return sql`u.status = 5`;
    case 'banned':
      return sql`u.status = 6`;
    case 'shadowbanned':
      return sql`u.is_shadowbanned AND u.status <> 8`;
    case 'test':
      return sql`(u.flags & 1) <> 0 AND u.status <> 8`;
    case undefined:
      return sql`u.status <> 8`;
  }
}

export interface AdminUserListOptions extends AdminPeopleFilter {
  beforeId?: string | null | undefined;
  limit: number;
}

/** The list's statement (exported for the plan checks of the tests). */
export function adminUserListStatement(options: AdminUserListOptions): SqlFragment {
  const { from, where } = adminPeopleOf(options, { beforeId: options.beforeId ?? null });
  return sql`SELECT ${adminPersonRowSql} AS s FROM ${from} WHERE ${where} ORDER BY u.id DESC LIMIT ${options.limit}`;
}

/** Newest first, `limit` rows after `beforeId` (pass the page size + 1). */
export const adminUserList = defineQuery({ name: 'adminUsers.list', statements: 1 }, async (db, options: AdminUserListOptions): Promise<AdminPersonRow[]> => {
  const rows = await many<{ s: unknown }>(db, adminUserListStatement(options));
  return rows.map((r) => adminPersonRowSchema.parse(r.s));
});

export interface AdminCityCount {
  cityId: number;
  people: number;
}

/** The cities people live in, the fullest first (user_locations_home_city_idx, its keys only). */
export const adminPeopleCities = defineQuery({ name: 'adminUsers.cities', statements: 1 }, async (db, limit: number): Promise<AdminCityCount[]> => {
  const rows = await many<{ city_id: number; people: number }>(
    db,
    sql`SELECT l.home_city_id AS city_id, count(l.user_id)::integer AS people
          FROM user_locations l
         WHERE l.home_city_id IS NOT NULL
         GROUP BY l.home_city_id
         ORDER BY people DESC, city_id
         LIMIT ${limit}`,
  );
  return rows.map((r) => ({ cityId: Number(r.city_id), people: Number(r.people) }));
});

export type AdminUserMatch = 'id' | 'phone' | 'order' | 'token' | 'name' | 'device';
export interface AdminUserHit {
  summary: AdminPersonRow;
  matchedBy: AdminUserMatch;
}

/** Accounts signing in with this phone number (its keyed hash under each pepper; auth_identities_subject_key). */
export const adminUserSearchByPhone = defineQuery(
  { name: 'adminUsers.searchByPhone', statements: 1 },
  async (db, hashes: readonly Buffer[]): Promise<AdminUserHit[]> => {
    const rows = await many<{ s: unknown }>(
      db,
      sql`SELECT ${adminPersonRowSql} AS s
            FROM auth_identities ai JOIN users u ON u.id = ai.user_id
           WHERE ai.provider = 1 AND ai.subject_hash = ANY(${[...hashes]}::bytea[]) AND u.status <> 8
           ORDER BY u.id DESC
           LIMIT 50`,
    );
    return rows.map((r) => ({ summary: adminPersonRowSchema.parse(r.s), matchedBy: 'phone' }));
  },
);

/**
 * An account id (the primary key; a public id typed in the search), a store
 * order id (store_purchases_order_idx), a purchase token's hash
 * (store_purchases_token_key) and names by word similarity (at least 0.3,
 * nearest 50: admin_name_search of 0026, from its GIN index), in one statement: the id
 * first, then exact store hits, then names nearest first. A 13-letter word
 * that happens to decode as a public id still finds names.
 */
export const adminUserSearchByText = defineQuery(
  { name: 'adminUsers.searchByText', statements: 1 },
  async (db, options: { q: string; userId: string | null; tokenHash: Buffer | null; names: boolean }): Promise<AdminUserHit[]> => {
    const branches: SqlFragment[] = [
      sql`SELECT sp.user_id, 1 AS rank, 0::real AS d, 'order'::text AS by
            FROM store_purchases sp WHERE sp.store IN (1, 2) AND sp.order_id = ${options.q}::text AND sp.user_id IS NOT NULL`,
    ];
    if (options.userId) branches.push(sql`SELECT ${options.userId}::bigint, 0, 0::real, 'id'::text`);
    if (options.tokenHash) {
      branches.push(sql`SELECT sp.user_id, 1, 0::real, 'token'::text
                          FROM store_purchases sp WHERE sp.store IN (1, 2) AND sp.token_hash = ${options.tokenHash}::bytea AND sp.user_id IS NOT NULL`);
    }
    if (options.names) {
      branches.push(sql`SELECT n.user_id, 2, n.d, 'name'::text FROM admin_name_search(${options.q}::text, 50) n`);
    }
    let union = branches[0]!;
    for (const branch of branches.slice(1)) union = sql`${union} UNION ALL ${branch}`;
    const rows = await many<{ s: unknown; by: AdminUserMatch }>(
      db,
      sql`WITH m AS (${union}),
          best AS (SELECT DISTINCT ON (m.user_id) m.user_id, m.rank, m.d, m.by FROM m ORDER BY m.user_id, m.rank, m.d)
          SELECT ${adminPersonRowSql} AS s, b.by
            FROM best b JOIN users u ON u.id = b.user_id
           WHERE u.status <> 8
           ORDER BY b.rank, b.d, u.id DESC
           LIMIT 50`,
    );
    return rows.map((r) => ({ summary: adminPersonRowSchema.parse(r.s), matchedBy: r.by }));
  },
);

const deviceUse = z.object({ id, lastUsedAtMs: epochMs });
export interface AdminDeviceHit extends AdminUserHit {
  device: z.infer<typeof deviceUse>;
}

/**
 * A device id (the primary key): its account, and every account with a
 * device of the same key (devices_fingerprint_idx, the newest 200 devices
 * kept: the index holds the key only, so every device of that key is read
 * and sorted, bounded by the size of the group), each with its device of
 * that key last used. A device's last use
 * is the later of its own last write and its sessions' last refresh
 * (sessions_user_idx). The device's own account comes first (with the
 * device asked for), then the others by last use; purged accounts are left
 * out. One statement.
 */
export const adminUserSearchByDevice = defineQuery(
  { name: 'adminUsers.searchByDevice', statements: 1 },
  async (db, deviceId: string): Promise<AdminDeviceHit[]> => {
    const rows = await many<{ s: unknown; device: unknown }>(
      db,
      sql`WITH target AS (
            SELECT d.id, d.user_id, d.fingerprint_hash FROM devices d WHERE d.id = ${deviceId}::bigint),
          seen AS (
            SELECT t.id, 0 AS rank FROM target t
            UNION ALL
            (SELECT o.id, 1
               FROM target t JOIN devices o ON o.fingerprint_hash = t.fingerprint_hash
              WHERE t.fingerprint_hash IS NOT NULL AND o.fingerprint_hash IS NOT NULL AND o.id <> t.id
              ORDER BY o.id DESC
              LIMIT 200)),
          used AS (
            SELECT d.user_id, d.id, s.rank,
                   greatest(d.updated_at, (SELECT max(se.refreshed_at) FROM sessions se WHERE se.user_id = d.user_id AND se.device_id = d.id)) AS last_used
              FROM seen s JOIN devices d ON d.id = s.id),
          best AS (
            SELECT DISTINCT ON (x.user_id) x.user_id, x.id, x.rank, x.last_used
              FROM used x
             ORDER BY x.user_id, x.rank, x.last_used DESC, x.id DESC)
          SELECT ${adminPersonRowSql} AS s,
                 jsonb_build_object('id', b.id::text, 'lastUsedAtMs', ${ms(sql`b.last_used`)}) AS device
            FROM best b JOIN users u ON u.id = b.user_id
           WHERE u.status <> 8
           ORDER BY b.rank, b.last_used DESC, u.id DESC
           LIMIT 50`,
    );
    return rows.map((r) => ({ summary: adminPersonRowSchema.parse(r.s), matchedBy: 'device', device: deviceUse.parse(r.device) }));
  },
);

// ─── The user page ────────────────────────────────────────────────────────

/** The user page's header (with the home city and the plan running now) and profile; null for no account or a purged one. */
export const adminUserView = defineQuery({ name: 'adminUsers.view', statements: 1 }, async (db, userId: string): Promise<AdminUserDetailRow | null> => {
  const user = sql`${userId}::bigint`;
  const row = await one<{ v: unknown }>(db, sql`SELECT admin_user_view(${user}) || jsonb_build_object('cityId', ${homeCity(user)}, 'plan', ${planNow(user)}) AS v`);
  return viewOrNull.parse(row.v);
});

const photoRow = z.object({
  id,
  position: z.number().int(),
  status: z.number().int().min(1).max(4),
  rejectReason: z.number().int().nullable(),
  modFlags: z.number().int(),
  hasFace: z.boolean().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  blobVer: z.number().int().positive(),
  uploadedAtMs: epochMs,
  decidedAtMs: epochMs.nullable(),
  decidedBy: adminRef.nullable(),
});
export type AdminPhotoRow = z.infer<typeof photoRow>;

export interface Found<T> {
  found: boolean;
  value: T;
}

/** Every photo of the person, by position (photos_user_position_key; at most 9). */
export const adminUserPhotos = defineQuery({ name: 'adminUsers.photos', statements: 1 }, async (db, userId: string): Promise<Found<AdminPhotoRow[]>> => {
  const row = await one<{ found: boolean; items: unknown }>(
    db,
    sql`SELECT ${exists(userId)} AS found,
               coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'id', ph.id::text, 'position', ph.position, 'status', ph.status, 'rejectReason', ph.reject_reason,
                                  'modFlags', ph.mod_flags, 'hasFace', ph.has_face, 'width', ph.width, 'height', ph.height,
                                  'blobVer', ph.blob_ver, 'uploadedAtMs', ${ms(sql`id_time(ph.id)`)},
                                  'decidedAtMs', ${ms(sql`ph.decided_at`)}, 'decidedBy', ${adminRefOf(sql`ph.decided_by`)})
                                ORDER BY ph.position)
                           FROM photos ph WHERE ph.user_id = ${userId}::bigint), '[]'::jsonb) AS items`,
  );
  return { found: row.found, value: z.array(photoRow).parse(row.items) };
});

const reportRow = z.object({
  id,
  priority: z.number().int(),
  reason: z.number().int(),
  context: z.number().int(),
  status: z.number().int(),
  filedAtMs: epochMs,
  reported: adminUserRefRowSchema,
  reporter: adminUserRefRowSchema.nullable(),
  assignee: adminRef.nullable(),
  collecting: z.boolean(),
  resolution: z.number().int().nullable(),
  resolvedAtMs: epochMs.nullable(),
  filed: z.boolean(),
  reporterNotified: z.boolean(),
  /** The automatic detector that filed it (`evidence.detector`; reporter NULL), while its evidence is kept. */
  detector: z.string().nullable(),
});
export type AdminReportRow = z.infer<typeof reportRow>;

/** A report as the lists show it (r: reports, tu: the target's users row, ru: the reporter's). */
export const adminReportRowSql = sql`jsonb_build_object(
  'id', r.id::text, 'priority', r.priority, 'reason', r.reason, 'context', r.context, 'status', r.status,
  'filedAtMs', ${ms(sql`id_time(r.id)`)},
  'reported', admin_user_ref(tu),
  'reporter', CASE WHEN ru.id IS NULL THEN NULL ELSE admin_user_ref(ru) END,
  'assignee', ${adminRefOf(sql`r.assigned_to`)},
  'collecting', ${reportAwaitsEvidence},
  'resolution', r.resolution,
  'resolvedAtMs', ${ms(sql`r.resolved_at`)},
  'filed', EXISTS (SELECT 1 FROM report_filings f WHERE f.report_id = r.id),
  'reporterNotified', r.reporter_notified,
  'detector', CASE WHEN r.reporter_id IS NULL THEN r.evidence ->> 'detector' END)`;

export function parseAdminReportRow(value: unknown): AdminReportRow {
  return reportRow.parse(value);
}

/** Reports against the person (reports_target_idx) or filed by them (reports_reporter_idx), newest first. */
export const adminUserReports = defineQuery(
  { name: 'adminUsers.reports', statements: 1 },
  async (db, userId: string, options: { side: 'received' | 'filed'; beforeId?: string | null | undefined; limit: number }): Promise<Found<AdminReportRow[]>> => {
    const column = options.side === 'received' ? sql`r.target_id` : sql`r.reporter_id`;
    const after = options.beforeId ? sql` AND r.id < ${options.beforeId}::bigint` : sql``;
    const row = await one<{ found: boolean; items: unknown }>(
      db,
      sql`SELECT ${exists(userId)} AS found,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT r.id, ${adminReportRowSql} AS item
                                     FROM reports r
                                     JOIN users tu ON tu.id = r.target_id
                                     LEFT JOIN users ru ON ru.id = r.reporter_id
                                    WHERE ${column} = ${userId}::bigint${after}
                                    ORDER BY r.id DESC
                                    LIMIT ${options.limit}) x), '[]'::jsonb) AS items`,
    );
    return { found: row.found, value: z.array(reportRow).parse(row.items) };
  },
);

/** Every moderation record of the person, newest first (moderation_actions_user_idx). */
export const adminUserActions = defineQuery(
  { name: 'adminUsers.actions', statements: 1 },
  async (db, userId: string, options: { beforeId?: string | null | undefined; limit: number; withShadowbans?: boolean | undefined }): Promise<Found<AdminActionRow[]>> => {
    const after = options.beforeId ? sql` AND m.id < ${options.beforeId}::bigint` : sql``;
    // A caller who may not see shadowbans pages over the other records (a residual filter on the same index scan).
    const kinds = options.withShadowbans === false ? sql` AND m.kind <> 4` : sql``;
    const row = await one<{ found: boolean; items: unknown }>(
      db,
      sql`SELECT ${exists(userId)} AS found,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT m.id, admin_action_json(m) AS item
                                     FROM moderation_actions m
                                    WHERE m.user_id = ${userId}::bigint${after}${kinds}
                                    ORDER BY m.id DESC
                                    LIMIT ${options.limit}) x), '[]'::jsonb) AS items`,
    );
    return { found: row.found, value: z.array(adminActionRowSchema).parse(row.items) };
  },
);

/** Money of one currency in micros (text, never a float); `estimated`: the catalogue's price is among it. */
const moneyRow = z.object({ micros: z.string().regex(/^-?[0-9]{1,19}$/), currency: z.string(), estimated: z.boolean() });
export type AdminMoneyRow = z.infer<typeof moneyRow>;

/** What a purchase was for: its product's plan and period, or its item and how many of it one gives. */
const purchaseGives = z.object({ plan: z.object({ key: z.string(), names: z.record(z.string(), z.string()) }).nullable(), period: z.string().nullable(), item: z.number().int().nullable(), each: z.number().int().nullable() });

export const adminLastPurchaseRowSchema = z.object({
  id,
  atMs: epochMs,
  store: z.number().int(),
  state: z.number().int(),
  quantity: z.number().int(),
  isTest: z.boolean(),
  gives: purchaseGives,
  paid: moneyRow.nullable(),
});
export type AdminLastPurchaseRow = z.infer<typeof adminLastPurchaseRowSchema>;

/** {@link purchaseGives} of the product `pr`. */
const givesSql = (pr: SqlFragment) => sql`jsonb_build_object('plan', (SELECT jsonb_build_object('key', gp.key, 'names', gp.names) FROM plans gp WHERE gp.id = ${pr}.plan_id), 'period', ${pr}.period, 'item', ${pr}.grant_item, 'each', ${pr}.grant_qty)`;

/** Per currency: what the events of `where` paid, less what they gave back (event 10), the largest first. */
const paidSql = (where: SqlFragment) => sql`SELECT e.currency, sum(CASE WHEN e.event = 10 THEN -e.amount_micros ELSE e.amount_micros END) AS micros, bool_or(e.amount_estimated) AS estimated
     FROM store_events e WHERE ${where} AND e.amount_micros IS NOT NULL
    GROUP BY e.currency ORDER BY micros DESC, e.currency`;
const moneyJson = sql`jsonb_build_object('micros', y.micros::text, 'currency', y.currency, 'estimated', y.estimated)`;

/** {@link adminLastPurchaseRowSchema} of a person's newest purchase (store_purchases_user_idx, store_events_purchase_idx); null without one. */
export const adminLastPurchaseSql = (user: SqlFragment) => sql`(SELECT jsonb_build_object(
      'id', sp.id::text, 'atMs', ${ms(sql`sp.purchased_at`)}, 'store', sp.store, 'state', sp.state, 'quantity', sp.quantity, 'isTest', sp.is_test,
      'gives', ${givesSql(sql`pr`)}, 'paid', (SELECT ${moneyJson} FROM (${paidSql(sql`e.purchase_id = sp.id`)} LIMIT 1) y))
     FROM store_purchases sp JOIN store_products pr ON pr.id = sp.product_ref
    WHERE sp.user_id = ${user}
    ORDER BY sp.id DESC
    LIMIT 1)`;

const purchasesRow = z.object({
  subscriptions: z.array(
    z.object({
      store: z.number().int(),
      plan: z.string(),
      status: z.number().int(),
      startedAtMs: epochMs,
      expiresAtMs: epochMs,
      autoRenew: z.boolean(),
    }),
  ),
  items: z.array(
    z.object({
      id,
      store: z.number().int(),
      productId: z.string(),
      kind: z.number().int(),
      state: z.number().int(),
      quantity: z.number().int(),
      purchasedAtMs: epochMs,
      expiresAtMs: epochMs.nullable(),
      orderId: z.string().nullable(),
      autoRenew: z.boolean().nullable(),
      isTest: z.boolean(),
      region: z.string().nullable(),
      gives: purchaseGives,
      paid: moneyRow.nullable(),
    }),
  ),
  spent: z.array(moneyRow),
});
export type AdminPurchasesRow = z.infer<typeof purchasesRow>;

/**
 * The person's subscriptions (one per source), newest 50 purchases
 * (store_purchases_user_idx) with what each was for and what was paid for
 * it, and what they paid in all, test purchases left out; never a token.
 */
export const adminUserPurchases = defineQuery({ name: 'adminUsers.purchases', statements: 1 }, async (db, userId: string): Promise<Found<AdminPurchasesRow>> => {
  const row = await one<{ found: boolean; subscriptions: unknown; items: unknown; spent: unknown }>(
    db,
    sql`SELECT ${exists(userId)} AS found,
               coalesce((SELECT jsonb_agg(${moneyJson})
                           FROM (${paidSql(sql`e.purchase_id IN (SELECT sp.id FROM store_purchases sp WHERE sp.user_id = ${userId}::bigint AND NOT sp.is_test)`)}) y), '[]'::jsonb) AS spent,
               coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'store', s.store, 'plan', pl.key, 'status', s.status,
                                  'startedAtMs', ${ms(sql`s.started_at`)}, 'expiresAtMs', ${ms(sql`s.expires_at`)}, 'autoRenew', s.auto_renew)
                                ORDER BY s.store)
                           FROM subscriptions s JOIN plans pl ON pl.id = s.plan_id
                          WHERE s.user_id = ${userId}::bigint), '[]'::jsonb) AS subscriptions,
               coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                           FROM (SELECT sp.id, jsonb_build_object(
                                          'id', sp.id::text, 'store', sp.store, 'productId', pr.product_id, 'kind', sp.kind,
                                          'state', sp.state, 'quantity', sp.quantity, 'purchasedAtMs', ${ms(sql`sp.purchased_at`)},
                                          'expiresAtMs', ${ms(sql`sp.expires_at`)}, 'orderId', sp.order_id, 'autoRenew', sp.auto_renew,
                                          'isTest', sp.is_test, 'region', sp.region, 'gives', ${givesSql(sql`pr`)},
                                          'paid', (SELECT ${moneyJson} FROM (${paidSql(sql`e.purchase_id = sp.id`)} LIMIT 1) y)) AS item
                                   FROM store_purchases sp JOIN store_products pr ON pr.id = sp.product_ref
                                  WHERE sp.user_id = ${userId}::bigint
                                  ORDER BY sp.id DESC
                                  LIMIT 50) x), '[]'::jsonb) AS items`,
  );
  return { found: row.found, value: purchasesRow.parse({ subscriptions: row.subscriptions, items: row.items, spent: row.spent }) };
});

const walletRow = z.object({
  balances: z.array(z.object({ item: z.number().int(), store: z.number().int(), balance: z.number().int() })),
  ledger: z.array(
    z.object({
      id,
      atMs: epochMs,
      item: z.number().int(),
      store: z.number().int(),
      delta: z.number().int(),
      balanceAfter: z.number().int(),
      reason: z.number().int(),
      admin: adminRef.nullable(),
      /** An admin's note on a gift or a correction. */
      note: z.string().nullable(),
    }),
  ),
});
export type AdminWalletRow = z.infer<typeof walletRow>;

/** Balances (wallet_balances' key) and a page of the ledger, newest first (wallet_ledger_user_idx). */
export const adminUserWallet = defineQuery(
  { name: 'adminUsers.wallet', statements: 1 },
  async (db, userId: string, options: { beforeId?: string | null | undefined; limit: number }): Promise<Found<AdminWalletRow>> => {
    const after = options.beforeId ? sql` AND l.id < ${options.beforeId}::bigint` : sql``;
    const row = await one<{ found: boolean; balances: unknown; ledger: unknown }>(
      db,
      sql`SELECT ${exists(userId)} AS found,
                 coalesce((SELECT jsonb_agg(jsonb_build_object('item', b.item, 'store', b.store, 'balance', b.balance) ORDER BY b.item, b.store)
                             FROM wallet_balances b WHERE b.user_id = ${userId}::bigint), '[]'::jsonb) AS balances,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT l.id, jsonb_build_object(
                                            'id', l.id::text, 'atMs', ${ms(sql`id_time(l.id)`)}, 'item', l.item, 'store', l.store,
                                            'delta', l.delta, 'balanceAfter', l.balance_after, 'reason', l.reason,
                                            'admin', ${adminRefOf(sql`l.admin_id`)}, 'note', l.note) AS item
                                     FROM wallet_ledger l
                                    WHERE l.user_id = ${userId}::bigint${after}
                                    ORDER BY l.id DESC
                                    LIMIT ${options.limit}) x), '[]'::jsonb) AS ledger`,
    );
    return { found: row.found, value: walletRow.parse({ balances: row.balances, ledger: row.ledger }) };
  },
);

const deviceRow = z.object({
  id,
  platform: z.number().int(),
  store: z.number().int(),
  appVersion: z.number().int(),
  integrity: z.number().int(),
  locale: z.string().nullable(),
  updatedAtMs: epochMs,
  disabledAtMs: epochMs.nullable(),
  push: z.boolean(),
  linked: z.array(adminUserRefRowSchema),
});
export type AdminDeviceRow = z.infer<typeof deviceRow>;

/**
 * The person's devices (devices_user_idx) and, for each, up to 10 other
 * accounts seen with the same device key (devices_fingerprint_idx); never a
 * token or a hash.
 */
export const adminUserDevices = defineQuery({ name: 'adminUsers.devices', statements: 1 }, async (db, userId: string): Promise<Found<AdminDeviceRow[]>> => {
  const row = await one<{ found: boolean; items: unknown }>(
    db,
    sql`SELECT ${exists(userId)} AS found,
               coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'id', d.id::text, 'platform', d.platform, 'store', d.store, 'appVersion', d.app_version,
                                  'integrity', d.integrity, 'locale', d.locale, 'updatedAtMs', ${ms(sql`d.updated_at`)},
                                  'disabledAtMs', ${ms(sql`d.disabled_at`)}, 'push', d.push_token_hash IS NOT NULL OR d.news > 0,
                                  'linked', coalesce((SELECT jsonb_agg(admin_user_ref(o) ORDER BY o.id DESC)
                                                        FROM (SELECT DISTINCT d2.user_id FROM devices d2
                                                               WHERE d.fingerprint_hash IS NOT NULL AND d2.fingerprint_hash = d.fingerprint_hash
                                                                 AND d2.user_id <> d.user_id
                                                               LIMIT 10) x
                                                        JOIN users o ON o.id = x.user_id AND o.status <> 8), '[]'::jsonb))
                                ORDER BY d.updated_at DESC, d.id DESC)
                           FROM devices d WHERE d.user_id = ${userId}::bigint), '[]'::jsonb) AS items`,
  );
  return { found: row.found, value: z.array(deviceRow).parse(row.items) };
});

const sessionRow = z.object({
  id,
  createdAtMs: epochMs,
  refreshedAtMs: epochMs,
  expiresAtMs: epochMs,
  revokedAtMs: epochMs.nullable(),
  revokeReason: z.number().int().nullable(),
  store: z.number().int(),
  appVersion: z.number().int().nullable(),
  deviceId: id.nullable(),
  /** sessions.integrity; null: no tier (not a phone sign-in, or older). */
  integrity: z.number().int().nullable(),
});
export type AdminUserSessionRow = z.infer<typeof sessionRow>;

/** The newest 50 sessions (sessions_user_idx). */
export const adminUserSessions = defineQuery({ name: 'adminUsers.sessions', statements: 1 }, async (db, userId: string): Promise<Found<AdminUserSessionRow[]>> => {
  const row = await one<{ found: boolean; items: unknown }>(
    db,
    sql`SELECT ${exists(userId)} AS found,
               coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                           FROM (SELECT s.id, jsonb_build_object(
                                          'id', s.id::text, 'createdAtMs', ${ms(sql`id_time(s.id)`)}, 'refreshedAtMs', ${ms(sql`s.refreshed_at`)},
                                          'expiresAtMs', ${ms(sql`s.expires_at`)}, 'revokedAtMs', ${ms(sql`s.revoked_at`)},
                                          'revokeReason', s.revoke_reason, 'store', s.store, 'appVersion', s.app_version,
                                          'deviceId', s.device_id::text, 'integrity', s.integrity) AS item
                                   FROM sessions s WHERE s.user_id = ${userId}::bigint
                                  ORDER BY s.id DESC
                                  LIMIT 50) x), '[]'::jsonb) AS items`,
  );
  return { found: row.found, value: z.array(sessionRow).parse(row.items) };
});

const consentRow = z.object({
  kind: z.number().int(),
  version: z.number().int(),
  acceptedAtMs: epochMs,
  withdrawnAtMs: epochMs.nullable(),
  store: z.number().int().nullable(),
});
export type AdminConsentRow = z.infer<typeof consentRow>;

/** Every consent record, with the build it was given in (user_consents' key). */
export const adminUserConsents = defineQuery({ name: 'adminUsers.consents', statements: 1 }, async (db, userId: string): Promise<Found<AdminConsentRow[]>> => {
  const row = await one<{ found: boolean; items: unknown }>(
    db,
    sql`SELECT ${exists(userId)} AS found,
               coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'kind', c.kind, 'version', c.version, 'acceptedAtMs', ${ms(sql`c.accepted_at`)},
                                  'withdrawnAtMs', ${ms(sql`c.withdrawn_at`)}, 'store', c.store)
                                ORDER BY c.kind, c.version)
                           FROM user_consents c WHERE c.user_id = ${userId}::bigint), '[]'::jsonb) AS items`,
  );
  return { found: row.found, value: z.array(consentRow).parse(row.items) };
});

// ─── The details tab ──────────────────────────────────────────────────────

const detailsRow = z.object({
  status: z.number().int().min(1).max(7),
  locale: z.string(),
  country: z.string().optional(),
  notifyFlags: z.number().int(),
  /** The profile's switches; absent before onboarding created the profile. */
  profile: z
    .object({
      incognito: z.boolean(),
      hideAge: z.boolean(),
      hideDistance: z.boolean(),
      showOnline: z.boolean(),
      showBirthday: z.boolean(),
      acceptCalls: z.boolean(),
      modeMatch: z.boolean(),
      uiTemplate: z.number().int().optional(),
    })
    .optional(),
  preferences: accountViewSchema.shape.preferences,
  location: accountViewSchema.shape.location,
  fields: accountViewSchema.shape.fields,
  /** How many phone numbers the person hides from: the count alone (never whose, never who hides from them). */
  hiddenContacts: z.number().int().nonnegative(),
});
export type AdminUserDetailsRow = z.infer<typeof detailsRow>;

/**
 * The details tab: the settings, discovery preferences, place and profile
 * answers as account_view() reads them (any status but purged: null then,
 * or for no account), in one statement. The place is the stored city and
 * country (the travel stay only while it runs), never a cell or a point:
 * neither is read here.
 */
export const adminUserDetails = defineQuery({ name: 'adminUsers.details', statements: 1 }, async (db, userId: string): Promise<AdminUserDetailsRow | null> => {
  const row = await maybeOne<{ v: unknown }>(
    db,
    sql`SELECT jsonb_strip_nulls(jsonb_build_object(
               'status', u.status,
               'locale', u.locale,
               'country', u.country,
               'notifyFlags', u.notify_flags,
               'profile', (
                 SELECT jsonb_build_object(
                          'incognito', p.incognito, 'hideAge', p.hide_age, 'hideDistance', p.hide_distance,
                          'showOnline', p.show_online, 'showBirthday', p.show_birthday, 'acceptCalls', p.accept_calls, 'modeMatch', p.mode_match,
                          'uiTemplate', p.ui_template)
                   FROM profiles p WHERE p.user_id = u.id),
               'preferences', (
                 SELECT jsonb_build_object(
                          'interestedIn', pr.interested_in, 'ageMin', pr.age_min, 'ageMax', pr.age_max,
                          'maxDistanceKm', pr.max_distance_km, 'intents', pr.intents, 'flags', pr.flags,
                          'filters', pr.filters, 'activeWithin', pr.active_within)
                   FROM preferences pr WHERE pr.user_id = u.id),
               'location', (
                 SELECT jsonb_build_object(
                          'cityId', l.home_city_id, 'country', l.country, 'source', l.source,
                          'travel', CASE WHEN l.travel_until > now() THEN jsonb_build_object(
                                      'cityId', l.travel_city_id, 'country', l.travel_country,
                                      'untilMs', ${ms(sql`l.travel_until`)}) END)
                   FROM user_locations l WHERE l.user_id = u.id),
               'fields', coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'fieldId', v.field_id, 'option', v.opt, 'options', v.opts, 'number', v.num, 'text', v.txt)
                        ORDER BY v.field_id)
                   FROM profile_field_values v WHERE v.user_id = u.id), '[]'::jsonb),
               'hiddenContacts', cardinality(ARRAY(SELECT h.id FROM hidden_contacts h WHERE h.owner_id = u.id)))) AS v
          FROM users u
         WHERE u.id = ${userId}::bigint AND u.status <> 8`,
  );
  return row ? detailsRow.parse(row.v) : null;
});

const count = z.number().int().nonnegative();
/** Rows per code of one column (only the codes that have rows). */
const codeCounts = z.array(z.object({ code: z.number().int(), n: count }));

const statsRow = z.object({
  likes: z.object({ received: count, superReceived: count }),
  matches: z.object({
    total: count,
    active: count,
    sources: codeCounts,
    /** Unmatched by the person, or by the other side (state 2, by `ended_by` against the person's side). */
    endedByThem: count,
    endedByOther: count,
    /** States 3, 4 and 5. */
    endedByBlock: count,
    endedByAccount: count,
    endedByAdmin: count,
  }),
  requests: z.object({ sent: codeCounts, received: codeCounts }),
  conversations: z.object({
    /** The matches looked at. */
    matches: count,
    withMessages: count,
    bothWrote: count,
    startedByThem: count,
    /** Of the matches the other side wrote in first, the share the person wrote in too; null when there is none. */
    replyRate: z.number().min(0).max(1).nullable(),
  }),
});
export type AdminUserStatsRow = z.infer<typeof statsRow>;

export interface AdminUserStatsWindows {
  /** Likes received from `id_floor(now() - days)` on. */
  likesDays: number;
  /** The conversations: the newest `conversationMatches` matches made from `id_floor(now() - conversationDays)` on. */
  conversationDays: number;
  conversationMatches: number;
}

/** The message kinds a conversation figure counts: text, image, voice, GIF and the like note. */
const SPOKEN_KINDS = sql`(1, 2, 3, 4, 6)`;

/**
 * A person's activity in figures, in one statement:
 *
 * - likes received within the window, from `likes` by `target_id` (the
 *   primary key's prefix; partitions before the window pruned);
 * - every match of the person, both sides (`matches_pair_key`,
 *   `matches_hi_idx`), by state, source and who ended it;
 * - message requests sent (`message_requests_from_idx`) and received
 *   (`message_requests_to_idx`) by status, among the rows still stored;
 * - over the newest matches of the window: who wrote first (the first
 *   message of a counted kind) and whether the other side wrote too. Each
 *   match's messages are read by `(match_id, id)` from the match's id on,
 *   so partitions older than the match are pruned at run time, and the scan
 *   stops at the first row that answers.
 *
 * Stored rows only: messages still in the write-behind stream are not here.
 */
export function adminUserStatsStatement(userId: string, windows: AdminUserStatsWindows): SqlFragment {
  return sql`WITH mine AS (
        SELECT m.id, m.state, m.source, m.ended_by, 1 AS side FROM matches m WHERE m.user_lo = ${userId}::bigint
        UNION ALL
        SELECT m.id, m.state, m.source, m.ended_by, 2 AS side FROM matches m WHERE m.user_hi = ${userId}::bigint
      ), recent AS (
        SELECT r.id FROM mine r
         WHERE r.id >= id_floor(now() - make_interval(days => ${windows.conversationDays}::integer))
         ORDER BY r.id DESC
         LIMIT ${windows.conversationMatches}::integer
      ), talk AS MATERIALIZED (
        SELECT r.id, f.sender_id AS first_sender,
               f.sender_id IS NOT NULL AND EXISTS (SELECT 1 FROM messages y
                                                    WHERE y.match_id = r.id AND y.id >= r.id AND y.kind IN ${SPOKEN_KINDS}
                                                      AND y.sender_id <> f.sender_id) AS both_wrote
          FROM recent r
          LEFT JOIN LATERAL (SELECT x.sender_id FROM messages x
                              WHERE x.match_id = r.id AND x.id >= r.id AND x.kind IN ${SPOKEN_KINDS}
                              ORDER BY x.id
                              LIMIT 1) f ON true
      )
      SELECT ${exists(userId)} AS found,
             jsonb_build_object(
               'likes', (SELECT jsonb_build_object('received', count(l.id), 'superReceived', count(l.id) FILTER (WHERE l.kind = 2))
                           FROM likes l
                          WHERE l.target_id = ${userId}::bigint
                            AND l.id >= id_floor(now() - make_interval(days => ${windows.likesDays}::integer))),
               'matches', (SELECT jsonb_build_object(
                                    'total', count(x.id), 'active', count(x.id) FILTER (WHERE x.state = 1),
                                    'endedByThem', count(x.id) FILTER (WHERE x.state = 2 AND x.ended_by = x.side),
                                    'endedByOther', count(x.id) FILTER (WHERE x.state = 2 AND x.ended_by <> x.side),
                                    'endedByBlock', count(x.id) FILTER (WHERE x.state = 3),
                                    'endedByAccount', count(x.id) FILTER (WHERE x.state = 4),
                                    'endedByAdmin', count(x.id) FILTER (WHERE x.state = 5))
                             FROM mine x)
                          || jsonb_build_object('sources', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', s.source, 'n', s.n) ORDER BY s.source), '[]'::jsonb)
                                                              FROM (SELECT x.source, count(x.id) AS n FROM mine x GROUP BY x.source) s)),
               'requests', jsonb_build_object(
                             'sent', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', s.status, 'n', s.n) ORDER BY s.status), '[]'::jsonb)
                                        FROM (SELECT q.status, count(q.id) AS n FROM message_requests q
                                               WHERE q.from_id = ${userId}::bigint GROUP BY q.status) s),
                             'received', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', s.status, 'n', s.n) ORDER BY s.status), '[]'::jsonb)
                                            FROM (SELECT q.status, count(q.id) AS n FROM message_requests q
                                                   WHERE q.to_id = ${userId}::bigint GROUP BY q.status) s)),
               'conversations', (SELECT jsonb_build_object(
                                          'matches', count(t.id), 'withMessages', count(t.first_sender),
                                          'bothWrote', count(t.id) FILTER (WHERE t.both_wrote),
                                          'startedByThem', count(t.id) FILTER (WHERE t.first_sender = ${userId}::bigint),
                                          'replyRate', (count(t.id) FILTER (WHERE t.first_sender <> ${userId}::bigint AND t.both_wrote))::float8
                                                       / nullif(count(t.id) FILTER (WHERE t.first_sender <> ${userId}::bigint), 0))
                                   FROM talk t)) AS stats`;
}

export const adminUserStats = defineQuery(
  { name: 'adminUsers.stats', statements: 1 },
  async (db, userId: string, windows: AdminUserStatsWindows): Promise<Found<AdminUserStatsRow>> => {
    const row = await one<{ found: boolean; stats: unknown }>(db, adminUserStatsStatement(userId, windows));
    return { found: row.found, value: statsRow.parse(row.stats) };
  },
);

/** An audit row's target: an id, or 0 (the storage pool's deployment store is member 0). */
const auditTargetId = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);

const auditRow = z.object({
  id,
  atMs: epochMs,
  admin: adminRef.nullable(),
  action: z.string(),
  targetType: z.number().int(),
  targetId: auditTargetId.nullable(),
  ip: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});
export type AdminAuditRow = z.infer<typeof auditRow>;

/** An audit row as the panel shows it (alias `l`). */
export const adminAuditRowSql = sql`jsonb_build_object(
  'id', l.id::text, 'atMs', ${ms(sql`id_time(l.id)`)}, 'admin', ${adminRefOf(sql`l.admin_id`)}, 'action', l.action,
  'targetType', l.target_type, 'targetId', l.target_id::text, 'ip', host(l.ip), 'detail', l.detail)`;

export function parseAdminAuditRow(value: unknown): AdminAuditRow {
  return auditRow.parse(value);
}

/**
 * The audit rows (alias `l`) a caller who may not see shadowbans reads: not a
 * shadowban, not the lift of one, not a bulk shadowban's summary, not an
 * export filtered on shadowbans. In the statement, so a page and an export's
 * row count hold only rows it shows.
 */
export const auditWithoutShadowbansSql = sql`l.action <> 'user.shadowban'
  AND NOT (l.action = 'user.lift' AND l.detail ->> 'kind' IS NOT DISTINCT FROM 'shadowban')
  AND NOT (l.action = 'user.bulk' AND l.detail ->> 'kind' IS NOT DISTINCT FROM 'shadowban')
  AND NOT (l.action = 'audit.export' AND l.detail #>> '{filters,action}' IS NOT DISTINCT FROM 'user.shadowban')`;

/** The audit rows about the person (target user; audit_log_target_idx), newest first; `withShadowbans` false: {@link auditWithoutShadowbansSql}. */
export const adminUserAudit = defineQuery(
  { name: 'adminUsers.audit', statements: 1 },
  async (db, userId: string, options: { beforeId?: string | null | undefined; limit: number; withShadowbans: boolean }): Promise<Found<AdminAuditRow[]>> => {
    const after = options.beforeId ? sql` AND l.id < ${options.beforeId}::bigint` : sql``;
    const shown = options.withShadowbans ? sql`` : sql` AND ${auditWithoutShadowbansSql}`;
    const row = await one<{ found: boolean; items: unknown }>(
      db,
      sql`SELECT ${exists(userId)} AS found,
                 coalesce((SELECT jsonb_agg(x.item ORDER BY x.id DESC)
                             FROM (SELECT l.id, ${adminAuditRowSql} AS item
                                     FROM audit_log l
                                    WHERE l.target_type = 1 AND l.target_id = ${userId}::bigint${after}${shown}
                                    ORDER BY l.id DESC
                                    LIMIT ${options.limit}) x), '[]'::jsonb) AS items`,
    );
    return { found: row.found, value: z.array(auditRow).parse(row.items) };
  },
);

// ─── Sensitive views and writes ───────────────────────────────────────────

/** The sealed phone number of the person's phone identity; null when there is none (or the account is purged). */
export const adminSealedPhone = defineQuery({ name: 'adminUsers.sealedPhone', statements: 1 }, async (db, userId: string): Promise<Buffer | null> => {
  const row = await maybeOne<{ enc: Buffer | null }>(
    db,
    sql`SELECT ai.subject_enc AS enc
          FROM auth_identities ai JOIN users u ON u.id = ai.user_id
         WHERE ai.user_id = ${userId}::bigint AND ai.provider = 1 AND u.status <> 8 AND ai.subject_enc IS NOT NULL
         ORDER BY ai.id
         LIMIT 1`,
  );
  return row?.enc ?? null;
});

export interface TestAccountOutcome {
  found: boolean;
  /** The flag before the write. */
  before: boolean;
  changed: boolean;
  /** Peers in active conversations (their lists re-check the person). */
  peers: string[];
  /** The page's view as of the statement's start (the flag is the caller's to set). */
  view: AdminUserDetailRow | null;
}

/** Sets or clears the test-account flag (users.flags 1) under the row lock; discovery re-syncs by trigger. */
export const adminSetTestAccount = defineQuery(
  { name: 'adminUsers.setTestAccount', statements: 1 },
  async (db, userId: string, test: boolean): Promise<TestAccountOutcome> => {
    const row = await one<{ found: boolean; before: boolean | null; changed: boolean; peers: unknown; view: unknown }>(
      db,
      sql`WITH u AS (SELECT x.id, x.flags FROM users x WHERE x.id = ${userId}::bigint AND x.status <> 8 FOR UPDATE),
               upd AS (
                 UPDATE users x
                    SET flags = (CASE WHEN ${test}::boolean THEN x.flags | 1 ELSE x.flags & ~1 END)::smallint
                   FROM u
                  WHERE x.id = u.id AND ((u.flags & 1) <> 0) IS DISTINCT FROM ${test}::boolean
                 RETURNING x.id)
          SELECT EXISTS (SELECT 1 FROM u) AS found,
                 (SELECT (u.flags & 1) <> 0 FROM u) AS before,
                 EXISTS (SELECT 1 FROM upd) AS changed,
                 moderation_peers(${userId}::bigint) AS peers,
                 admin_user_view(${userId}::bigint) AS view`,
    );
    return {
      found: row.found,
      before: row.before ?? false,
      changed: row.changed,
      peers: z.array(id).parse(row.peers),
      view: viewOrNull.parse(row.view),
    };
  },
);

/** A person as one step of a bulk action reads them: their reference, state and language. */
export interface AdminBulkStateRow {
  ref: AdminUserRefRow;
  status: number;
  shadowbanned: boolean;
  locale: string;
}

/**
 * The person a step of a bulk action is about, read in that step's
 * transaction with the row locked (the write that follows takes the same
 * lock), so the state it decides on holds until the commit; null when there
 * is no such account.
 */
export const adminBulkState = defineQuery({ name: 'adminUsers.bulkState', statements: 1 }, async (db, userId: string): Promise<AdminBulkStateRow | null> => {
  const row = await maybeOne<{ ref: unknown; status: number; shadowbanned: boolean; locale: string }>(
    db,
    sql`SELECT admin_user_ref(u) AS ref, u.status, u.is_shadowbanned AS shadowbanned, u.locale
          FROM users u
         WHERE u.id = ${userId}::bigint
           FOR UPDATE`,
  );
  if (!row) return null;
  return { ref: adminUserRefRowSchema.parse(row.ref), status: row.status, shadowbanned: row.shadowbanned, locale: row.locale };
});

/** The person a report is about; null when there is no such report. */
export const adminReportTarget = defineQuery({ name: 'adminUsers.reportTarget', statements: 1 }, async (db, reportId: string): Promise<string | null> => {
  const row = await maybeOne<{ target: string }>(db, sql`SELECT r.target_id::text AS target FROM reports r WHERE r.id = ${reportId}::bigint`);
  return row?.target ?? null;
});

const applySchema = z.union([
  z.object({ outcome: z.literal('missing') }),
  moderationEffectSchema.extend({ outcome: z.literal('applied'), actionId: id, kind: z.number().int().min(1).max(4) }),
]);
export type AdminApplyOutcome = z.infer<typeof applySchema>;

export interface AdminModerationWrite<O> {
  outcome: O;
  /** The page's view after the write (null when the account is missing). */
  view: AdminUserDetailRow | null;
  /** The record the write made or lifted, after it. */
  action: AdminActionRow | null;
}

/**
 * A warning, suspension, ban or shadowban (moderation_apply of 0016) and,
 * in the same statement, the page's view and the new record after it.
 */
export const adminApplyModeration = defineQuery(
  { name: 'adminUsers.applyModeration', statements: 1 },
  async (db, m: ModerationInput): Promise<AdminModerationWrite<AdminApplyOutcome>> => {
    const row = await one<{ out: unknown; view: unknown; action: unknown }>(
      db,
      sql`WITH a AS MATERIALIZED (
            SELECT moderation_apply(${m.actionId}::bigint, ${m.userId}::bigint, ${m.kind}::smallint, ${m.reasonCode}::smallint,
                                    ${m.reasonText}::text, ${m.endsAt ? m.endsAt.toISOString() : null}::timestamptz,
                                    ${m.adminId ?? null}::integer, ${m.reportId ?? null}::bigint, ${m.note ?? null}::text) AS out)
          SELECT a.out, admin_user_view(${m.userId}::bigint) AS view, admin_action_view(${m.actionId}::bigint) AS action FROM a`,
    );
    return { outcome: applySchema.parse(row.out), view: viewOrNull.parse(row.view), action: adminActionRowSchema.nullable().parse(row.action) };
  },
);

const revokeSchema = revokeOutcomeSchema;
export type AdminRevokeOutcome = z.infer<typeof revokeSchema>;

/** Lifts a record (moderation_revoke of 0030) and reads the page's view and the record after it, in one statement. */
export const adminRevokeModeration = defineQuery(
  { name: 'adminUsers.revokeModeration', statements: 1 },
  async (db, actionId: string, liftId: string, options: { adminId: number | null; reasonText?: string | undefined }): Promise<AdminModerationWrite<AdminRevokeOutcome>> => {
    const row = await one<{ out: unknown; view: unknown; action: unknown }>(
      db,
      sql`WITH a AS MATERIALIZED (
            SELECT moderation_revoke(${actionId}::bigint, ${options.adminId}::integer, ${liftId}::bigint, ${options.reasonText ?? null}::text) AS out)
          SELECT a.out,
                 CASE WHEN a.out ->> 'userId' IS NULL THEN NULL ELSE admin_user_view((a.out ->> 'userId')::bigint) END AS view,
                 admin_action_view(${actionId}::bigint) AS action
            FROM a`,
    );
    return { outcome: revokeSchema.parse(row.out), view: viewOrNull.parse(row.view), action: adminActionRowSchema.nullable().parse(row.action) };
  },
);

/**
 * Signs the person out everywhere: every live session revoked (reason 4,
 * admin) and a kind-10 record, in one statement (a data-modifying CTE runs
 * to completion whether or not the main query reads it). `found` false: no such
 * account (or purged), nothing written.
 */
export const adminRevokeUserSessions = defineQuery(
  { name: 'adminUsers.revokeSessions', statements: 1 },
  async (db, input: { userId: string; actionId: string; adminId: number | null; note: string | null }): Promise<{ found: boolean; sessionIds: string[] }> => {
    const row = await one<{ found: boolean; sessions: string[] }>(
      db,
      sql`WITH u AS (SELECT x.id FROM users x WHERE x.id = ${input.userId}::bigint AND x.status <> 8),
               s AS (
                 UPDATE sessions SET revoked_at = now(), revoke_reason = 4
                  WHERE user_id = ${input.userId}::bigint AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM u)
                 RETURNING id),
               a AS (
                 INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
                 SELECT ${input.actionId}::bigint, u.id, ${input.adminId}::integer, 10, 99, 'Signed out by an admin.', ${input.note}::text FROM u
                 RETURNING id)
          SELECT EXISTS (SELECT 1 FROM u) AS found, ARRAY(SELECT s.id::text FROM s ORDER BY s.id) AS sessions`,
    );
    return { found: row.found, sessionIds: row.sessions };
  },
);

export type AdminRenameOutcome =
  | { outcome: 'missing' }
  | { outcome: 'stale'; version: number }
  | { outcome: 'unchanged'; view: AdminUserDetailRow }
  | { outcome: 'renamed'; before: string; version: number; actionId: string; view: AdminUserDetailRow };

/**
 * An admin's new display name for the person (a name that breaks the
 * rules): the profile row locked, its version compared, the name written
 * and a kind-7 record with the text reason's code, in one statement. The
 * view is read in the same statement (its name and version are the
 * caller's to set from the outcome).
 */
export const adminRenameUser = defineQuery(
  { name: 'adminUsers.rename', statements: 1 },
  async (
    db,
    input: { userId: string; version: number; displayName: string; reasonCode: number; reasonText: string; actionId: string; adminId: number | null },
  ): Promise<AdminRenameOutcome> => {
    const row = await one<{ found: boolean; version: number | null; before: string | null; renamed: number | null; view: unknown }>(
      db,
      sql`WITH p AS (
            SELECT x.user_id, x.version, x.display_name
              FROM profiles x JOIN users u ON u.id = x.user_id
             WHERE x.user_id = ${input.userId}::bigint AND u.status <> 8
               FOR UPDATE OF x),
          upd AS (
            UPDATE profiles x SET display_name = ${input.displayName}::text, name_reject_reason = ${input.reasonCode}::smallint
              FROM p
             WHERE x.user_id = p.user_id AND p.version = ${input.version}::integer AND p.display_name <> ${input.displayName}::text
            RETURNING x.version),
          ins AS (
            INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
            SELECT ${input.actionId}::bigint, ${input.userId}::bigint, ${input.adminId}::integer, 7, ${input.reasonCode}::smallint,
                   ${input.reasonText}::text, 'name'
              FROM upd
            RETURNING id)
          SELECT EXISTS (SELECT 1 FROM p) AS found, (SELECT p.version FROM p) AS version, (SELECT p.display_name FROM p) AS before,
                 (SELECT upd.version FROM upd) AS renamed,
                 admin_user_view(${input.userId}::bigint) AS view`,
    );
    const view = viewOrNull.parse(row.view);
    if (!row.found || row.version === null || view === null) return { outcome: 'missing' };
    if (row.renamed !== null) return { outcome: 'renamed', before: row.before ?? '', version: row.renamed, actionId: input.actionId, view };
    if (row.version !== input.version) return { outcome: 'stale', version: row.version };
    return { outcome: 'unchanged', view };
  },
);

export type AdminLinksClearOutcome =
  | { outcome: 'missing' }
  | { outcome: 'unchanged'; view: AdminUserDetailRow }
  | { outcome: 'cleared'; before: { instagram: boolean; spotify: boolean }; actionId: string; view: AdminUserDetailRow };

/**
 * An admin's removal of both profile links (profiles.instagram and
 * profiles.spotify): the profile row locked, both set to NULL and a kind-7
 * record (note `profile_links`) with the text reason's code, in one
 * statement; nothing is written when neither is set. `before` says which
 * were set (never their values). The view is read in the same statement
 * (the caller sets the links on it from the outcome).
 */
export const adminClearProfileLinks = defineQuery(
  { name: 'adminUsers.clearLinks', statements: 1 },
  async (
    db,
    input: { userId: string; reasonCode: number; reasonText: string; actionId: string; adminId: number | null },
  ): Promise<AdminLinksClearOutcome> => {
    const row = await one<{ found: boolean; instagram: boolean | null; spotify: boolean | null; cleared: boolean; view: unknown }>(
      db,
      sql`WITH p AS (
            SELECT x.user_id, x.instagram IS NOT NULL AS instagram, x.spotify IS NOT NULL AS spotify
              FROM profiles x JOIN users u ON u.id = x.user_id
             WHERE x.user_id = ${input.userId}::bigint AND u.status <> 8
               FOR UPDATE OF x),
          upd AS (
            UPDATE profiles x SET instagram = NULL, spotify = NULL
              FROM p
             WHERE x.user_id = p.user_id AND (p.instagram OR p.spotify)
            RETURNING x.user_id),
          ins AS (
            INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
            SELECT ${input.actionId}::bigint, ${input.userId}::bigint, ${input.adminId}::integer, 7, ${input.reasonCode}::smallint,
                   ${input.reasonText}::text, 'profile_links'
              FROM upd
            RETURNING id)
          SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = ${input.userId}::bigint AND u.status <> 8) AS found,
                 (SELECT p.instagram FROM p) AS instagram, (SELECT p.spotify FROM p) AS spotify,
                 EXISTS (SELECT 1 FROM ins) AS cleared,
                 admin_user_view(${input.userId}::bigint) AS view`,
    );
    const view = viewOrNull.parse(row.view);
    if (!row.found || view === null) return { outcome: 'missing' };
    if (!row.cleared) return { outcome: 'unchanged', view };
    return { outcome: 'cleared', before: { instagram: row.instagram === true, spotify: row.spotify === true }, actionId: input.actionId, view };
  },
);

export type AdminVerifiedMarkOutcome =
  | { outcome: 'missing' }
  /** No mark to take back (nothing written). */
  | { outcome: 'not_verified' }
  | { outcome: 'taken'; view: AdminUserDetailRow };

/** moderation_actions of a mark taken back: kind 8, with the reason's words (its code is "other"). */
const MARK_TAKEN = { kind: 8, reasonCode: 99 } as const;

/**
 * Takes the verified mark back: users.is_verified off (its triggers carry
 * that to discovery and the card) and the record that says why, in one
 * statement. The check behind the mark stays as it was decided, so the
 * person may send a new one at once. The view is read before the write:
 * the mark is off on it here.
 */
export const adminTakeVerifiedMark = defineQuery(
  { name: 'adminUsers.takeVerifiedMark', statements: 1 },
  async (db, input: { userId: string; actionId: string; adminId: number | null; reasonText: string }): Promise<AdminVerifiedMarkOutcome> => {
    const row = await one<{ found: boolean; taken: boolean; view: unknown }>(
      db,
      sql`WITH u0 AS (
            SELECT u.id, u.is_verified FROM users u WHERE u.id = ${input.userId}::bigint AND u.status <> 8 FOR NO KEY UPDATE),
          upd AS (
            UPDATE users u SET is_verified = false FROM u0 WHERE u.id = u0.id AND u0.is_verified RETURNING u.id),
          ins AS (
            INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text)
            SELECT ${input.actionId}::bigint, upd.id, ${input.adminId}::integer, ${MARK_TAKEN.kind}::smallint, ${MARK_TAKEN.reasonCode}::smallint, ${input.reasonText}::text
              FROM upd
            RETURNING id)
          SELECT EXISTS (SELECT 1 FROM u0) AS found, EXISTS (SELECT 1 FROM ins) AS taken, admin_user_view(${input.userId}::bigint) AS view`,
    );
    const view = viewOrNull.parse(row.view);
    if (!row.found || view === null) return { outcome: 'missing' };
    return row.taken ? { outcome: 'taken', view: { ...view, verified: false } } : { outcome: 'not_verified' };
  },
);

export type AdminBasicsOutcome =
  | { outcome: 'missing' }
  | { outcome: 'not_editable'; status: number }
  | { outcome: 'not_their_ticket' }
  | { outcome: 'unchanged'; view: AdminUserDetailRow }
  | { outcome: 'changed'; before: { birthDate: string | null; gender: number | null }; view: AdminUserDetailRow };

/**
 * An admin's correction of the birth date or the gender (null: kept): the
 * users row locked and written while the account is in status 2-6 and the
 * support request named (if any) is the person's, in one statement. The
 * triggers on users carry the values to discovery and social_discovery and
 * move the profile's version. The view is read in the same statement,
 * before those triggers run: the caller sets the new values on it and the
 * profile's version one up. A purged account is `not_editable` (its
 * tombstone row is there).
 */
export const adminUserBasics = defineQuery(
  { name: 'adminUsers.basics', statements: 1 },
  async (db, input: { userId: string; birthDate: string | null; gender: number | null; ticketId: string | null }): Promise<AdminBasicsOutcome> => {
    const row = await one<{ status: number | null; birth_date: string | null; gender: number | null; ticket_ok: boolean; changed: boolean; view: unknown }>(
      db,
      sql`WITH u0 AS (
            SELECT u.id, u.status, u.birth_date, u.gender FROM users u WHERE u.id = ${input.userId}::bigint FOR UPDATE),
          ok AS (
            SELECT ${input.ticketId}::bigint IS NULL
                   OR EXISTS (SELECT 1 FROM support_tickets st
                               WHERE st.id = ${input.ticketId}::bigint AND st.user_id = ${input.userId}::bigint) AS ticket),
          upd AS (
            UPDATE users x
               SET birth_date = coalesce(${input.birthDate}::date, x.birth_date),
                   gender = coalesce(${input.gender}::smallint, x.gender)
              FROM u0, ok
             WHERE x.id = u0.id AND u0.status BETWEEN 2 AND 6 AND ok.ticket
               AND (coalesce(${input.birthDate}::date, x.birth_date), coalesce(${input.gender}::smallint, x.gender))
                   IS DISTINCT FROM (x.birth_date, x.gender)
            RETURNING x.id)
          SELECT (SELECT u0.status FROM u0) AS status,
                 (SELECT to_char(u0.birth_date, 'YYYY-MM-DD') FROM u0) AS birth_date,
                 (SELECT u0.gender FROM u0) AS gender,
                 (SELECT ok.ticket FROM ok) AS ticket_ok,
                 EXISTS (SELECT 1 FROM upd) AS changed,
                 admin_user_view(${input.userId}::bigint) AS view`,
    );
    if (row.status === null) return { outcome: 'missing' };
    if (row.status < 2 || row.status > 6) return { outcome: 'not_editable', status: row.status };
    if (!row.ticket_ok) return { outcome: 'not_their_ticket' };
    const view = viewOrNull.parse(row.view);
    if (view === null) return { outcome: 'missing' };
    if (!row.changed) return { outcome: 'unchanged', view };
    return { outcome: 'changed', before: { birthDate: row.birth_date, gender: row.gender }, view };
  },
);

const stateSnapshot = z.object({
  textState: z.number().int(),
  textRejectReason: z.number().int().optional(),
  prompts: z.array(z.object({ position: z.number().int(), status: z.number().int(), rejectReason: z.number().int().optional() })),
  /** Absent: no opening question. */
  opener: z.object({ status: z.number().int(), rejectReason: z.number().int().optional() }).optional(),
});
export type TextStateSnapshot = z.infer<typeof stateSnapshot>;

const decideSchema = z.union([
  z.object({ outcome: z.literal('missing') }),
  z.object({ outcome: z.literal('stale'), version: z.number().int() }),
  z.object({ outcome: z.literal('invalid_part'), part: z.enum(['profile', 'prompts', 'opener']), positions: z.array(z.number().int()).optional() }),
  z.object({ outcome: z.literal('unchanged'), version: z.number().int(), locale: z.string() }),
  z.object({
    outcome: z.literal('decided'),
    userId: id,
    locale: z.string(),
    before: stateSnapshot,
    after: stateSnapshot,
    version: z.number().int(),
    /** The parts rejected (what the caller named, or every part that waited). */
    rejected: z.object({ profile: z.boolean(), prompts: z.array(z.number().int()), opener: z.boolean() }),
    actionId: id.nullable(),
  }),
]);
export type TextDecideOutcome = z.infer<typeof decideSchema>;

export interface TextDecisionInput {
  userId: string;
  version: number;
  adminId: number | null;
  /** All three null: every part that waits is rejected. */
  rejectProfile: boolean | null;
  rejectPrompts: readonly number[] | null;
  rejectOpener: boolean | null;
  reasonCode: number | null;
  actionId: string;
  reasonText: string | null;
}

/** profile_text_decide (0084) and the texts after it, in one statement. */
export const adminDecideTexts = defineQuery(
  { name: 'adminUsers.decideTexts', statements: 1 },
  async (db, input: TextDecisionInput): Promise<{ outcome: TextDecideOutcome; texts: AdminTextRow | null }> => {
    const row = await one<{ out: unknown; texts: unknown }>(
      db,
      sql`WITH d AS MATERIALIZED (
            SELECT profile_text_decide(${input.userId}::bigint, ${input.version}::integer, ${input.adminId}::integer,
                                       ${input.rejectProfile}::boolean, ${input.rejectPrompts === null ? null : [...input.rejectPrompts]}::smallint[],
                                       ${input.reasonCode}::smallint, ${input.actionId}::bigint, ${input.reasonText}::text,
                                       ${input.rejectOpener}::boolean) AS out)
          SELECT d.out, admin_text_view(${input.userId}::bigint) AS texts FROM d`,
    );
    return { outcome: decideSchema.parse(row.out), texts: adminTextRowSchema.nullable().parse(row.texts) };
  },
);
