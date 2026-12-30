import { z } from 'zod';
import { execute, many, maybeOne, one, sql } from '../query.js';
import { adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { adminUserRefRowSchema, type AdminUserRefRow } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * The growth area's statements: push campaigns (the panel's drafts, the
 * worker's walk, send-time checks and results), feature flags and the deck
 * preview's people. Campaign recipients are never stored: the walk reads
 * them in chunks (`campaign_chunk()`, the opted-in index) and the worker
 * counts in Valkey. Every statement is one round trip; nothing counts rows
 * here (the estimate and the flag cap are migration functions).
 */

// ─── Campaigns ────────────────────────────────────────────────────────────

const campaignRow = z.object({
  id: z.string(),
  rev: z.number().int(),
  name: z.string(),
  status: z.number().int(),
  sendMode: z.number().int(),
  segment: z.record(z.string(), z.unknown()),
  message: z.record(z.string(), z.unknown()),
  deeplink: z.string(),
  dailyCap: z.number().int(),
  ttlHours: z.number().int(),
  scheduledAtMs: z.number().int().nullable(),
  localDate: z.string().nullable(),
  localMinute: z.number().int().nullable(),
  startsAtMs: z.number().int().nullable(),
  startedAtMs: z.number().int().nullable(),
  finishedAtMs: z.number().int().nullable(),
  cancelledAtMs: z.number().int().nullable(),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
  createdBy: adminRefRow.nullable(),
  updatedBy: adminRefRow.nullable(),
  cancelledBy: adminRefRow.nullable(),
  stats: z.record(z.string(), z.unknown()),
});
export type CampaignRow = z.infer<typeof campaignRow>;

const campaignJson = sql`jsonb_build_object(
  'id', c.id::text, 'rev', c.rev, 'name', c.name, 'status', c.status, 'sendMode', c.send_mode,
  'segment', c.segment, 'message', c.message, 'deeplink', c.deeplink, 'dailyCap', c.daily_cap, 'ttlHours', c.ttl_hours,
  'scheduledAtMs', ${msOf(sql`c.scheduled_at`)}, 'localDate', c.local_date::text, 'localMinute', c.local_minute,
  'startsAtMs', ${msOf(sql`c.starts_at`)}, 'startedAtMs', ${msOf(sql`c.started_at`)}, 'finishedAtMs', ${msOf(sql`c.finished_at`)},
  'cancelledAtMs', ${msOf(sql`c.cancelled_at`)}, 'createdAtMs', ${msOf(sql`c.created_at`)}, 'updatedAtMs', ${msOf(sql`c.updated_at`)},
  'createdBy', ${adminRefSql(sql`c.created_by`)}, 'updatedBy', ${adminRefSql(sql`c.updated_by`)}, 'cancelledBy', ${adminRefSql(sql`c.cancelled_by`)},
  'stats', c.stats)`;

const parseCampaign = (r: unknown): CampaignRow => campaignRow.parse(r);

const summaryRow = z.object({
  id: z.string(),
  name: z.string(),
  status: z.number().int(),
  sendMode: z.number().int(),
  store: z.number().int(),
  startsAtMs: z.number().int().nullable(),
  localDate: z.string().nullable(),
  localMinute: z.number().int().nullable(),
  updatedAtMs: z.number().int(),
  stats: z.record(z.string(), z.unknown()),
});
export type CampaignSummaryRow = z.infer<typeof summaryRow>;

/** A page of campaigns, newest first (`statuses` null: all), keyset on the id; one more row than `limit` says another page exists. */
export const adminCampaignList = defineQuery(
  { name: 'growth.campaignList', statements: 1 },
  async (db, filter: { statuses: readonly number[] | null; beforeId: string | null; limit: number }): Promise<CampaignSummaryRow[]> => {
    const rows = await many<{ r: unknown }>(
      db,
      sql`SELECT jsonb_build_object('id', c.id::text, 'name', c.name, 'status', c.status, 'sendMode', c.send_mode,
                                    'store', (c.segment ->> 'store')::int, 'startsAtMs', ${msOf(sql`c.starts_at`)},
                                    'localDate', c.local_date::text, 'localMinute', c.local_minute,
                                    'updatedAtMs', ${msOf(sql`c.updated_at`)}, 'stats', c.stats) AS r
            FROM push_campaigns c
           WHERE (${filter.statuses === null ? null : [...filter.statuses]}::smallint[] IS NULL OR c.status = ANY (${filter.statuses === null ? null : [...filter.statuses]}::smallint[]))
             AND (${filter.beforeId}::integer IS NULL OR c.id < ${filter.beforeId}::integer)
           ORDER BY c.id DESC
           LIMIT ${filter.limit + 1}`,
    );
    return rows.map((row) => summaryRow.parse(row.r));
  },
);

export const adminCampaignGet = defineQuery({ name: 'growth.campaignGet', statements: 1 }, async (db, id: string): Promise<CampaignRow | null> => {
  const row = await maybeOne<{ r: unknown }>(db, sql`SELECT ${campaignJson} AS r FROM push_campaigns c WHERE c.id = ${id}::integer`);
  return row ? parseCampaign(row.r) : null;
});

/** The row locked for a change. */
export const adminCampaignForUpdate = defineQuery({ name: 'growth.campaignForUpdate', statements: 1 }, async (tx, id: string): Promise<CampaignRow | null> => {
  const row = await maybeOne<{ r: unknown }>(tx, sql`SELECT ${campaignJson} AS r FROM push_campaigns c WHERE c.id = ${id}::integer FOR UPDATE`);
  return row ? parseCampaign(row.r) : null;
});

/** What a draft stores (the API builds it from the wire). */
export interface CampaignDraft {
  name: string;
  message: Record<string, { title: string; body: string }>;
  segment: Record<string, unknown>;
  deeplink: string;
  sendMode: number;
  scheduledAtMs: number | null;
  localDate: string | null;
  localMinute: number | null;
  dailyCap: number;
  ttlHours: number;
}

const draftValues = (d: CampaignDraft) => ({
  message: JSON.stringify(d.message),
  segment: JSON.stringify(d.segment),
  scheduledAt: d.scheduledAtMs === null ? null : new Date(d.scheduledAtMs).toISOString(),
});

export const adminCampaignInsert = defineQuery(
  { name: 'growth.campaignInsert', statements: 1 },
  async (tx, draft: CampaignDraft, adminId: number | null): Promise<CampaignRow> => {
    const v = draftValues(draft);
    const row = await one<{ r: unknown }>(
      tx,
      sql`WITH c AS (
            INSERT INTO push_campaigns (name, message, segment, deeplink, send_mode, scheduled_at, local_date, local_minute, daily_cap, ttl_hours, created_by, updated_by)
            VALUES (${draft.name}, ${v.message}::jsonb, ${v.segment}::jsonb, ${draft.deeplink}, ${draft.sendMode}::smallint, ${v.scheduledAt}::timestamptz,
                    ${draft.localDate}::date, ${draft.localMinute}::smallint, ${draft.dailyCap}::smallint, ${draft.ttlHours}::smallint,
                    ${adminId}::integer, ${adminId}::integer)
            RETURNING *)
          SELECT ${campaignJson} AS r FROM c`,
    );
    return parseCampaign(row.r);
  },
);

/** Writes a draft's fields (rev + 1); null when the row is not a draft at `baseRev` any more. */
export const adminCampaignUpdate = defineQuery(
  { name: 'growth.campaignUpdate', statements: 1 },
  async (tx, id: string, baseRev: number, draft: CampaignDraft, adminId: number | null): Promise<CampaignRow | null> => {
    const v = draftValues(draft);
    const row = await maybeOne<{ r: unknown }>(
      tx,
      sql`WITH c AS (
            UPDATE push_campaigns
               SET name = ${draft.name}, message = ${v.message}::jsonb, segment = ${v.segment}::jsonb, deeplink = ${draft.deeplink},
                   send_mode = ${draft.sendMode}::smallint, scheduled_at = ${v.scheduledAt}::timestamptz, local_date = ${draft.localDate}::date,
                   local_minute = ${draft.localMinute}::smallint, daily_cap = ${draft.dailyCap}::smallint, ttl_hours = ${draft.ttlHours}::smallint,
                   rev = rev + 1, updated_at = now(), updated_by = ${adminId}::integer
             WHERE id = ${id}::integer AND status = 1 AND rev = ${baseRev}::integer
            RETURNING *)
          SELECT ${campaignJson} AS r FROM c`,
    );
    return row ? parseCampaign(row.r) : null;
  },
);

/** A draft becomes scheduled: its first instant (and, for "now", its instant) is set. */
export const adminCampaignSchedule = defineQuery(
  { name: 'growth.campaignSchedule', statements: 1 },
  async (tx, id: string, baseRev: number, startsAtMs: number, adminId: number | null): Promise<CampaignRow | null> => {
    const row = await maybeOne<{ r: unknown }>(
      tx,
      sql`WITH c AS (
            UPDATE push_campaigns
               SET status = 2, starts_at = ${new Date(startsAtMs).toISOString()}::timestamptz,
                   rev = rev + 1, updated_at = now(), updated_by = ${adminId}::integer
             WHERE id = ${id}::integer AND status = 1 AND rev = ${baseRev}::integer
            RETURNING *)
          SELECT ${campaignJson} AS r FROM c`,
    );
    return row ? parseCampaign(row.r) : null;
  },
);

/** A scheduled or sending campaign is cancelled (final). */
export const adminCampaignCancel = defineQuery(
  { name: 'growth.campaignCancel', statements: 1 },
  async (tx, id: string, baseRev: number, adminId: number | null): Promise<CampaignRow | null> => {
    const row = await maybeOne<{ r: unknown }>(
      tx,
      sql`WITH c AS (
            UPDATE push_campaigns
               SET status = 5, cancelled_at = now(), cancelled_by = ${adminId}::integer,
                   finished_at = CASE WHEN status = 3 THEN now() ELSE finished_at END,
                   rev = rev + 1, updated_at = now(), updated_by = ${adminId}::integer
             WHERE id = ${id}::integer AND status IN (2, 3) AND rev = ${baseRev}::integer
            RETURNING *)
          SELECT ${campaignJson} AS r FROM c`,
    );
    return row ? parseCampaign(row.r) : null;
  },
);

/** The segment as the campaign functions take it (store, then the filters; null: no filter). */
export interface CampaignSegmentArgs {
  store: number;
  countries: readonly string[] | null;
  genders: readonly number[] | null;
  plans: readonly string[] | null;
  inactiveMin: number | null;
  inactiveMax: number | null;
  /** Home cities (`user_locations.home_city_id`). */
  cities: readonly number[] | null;
}

const segmentArgs = (s: CampaignSegmentArgs) =>
  sql`${s.store}::smallint, ${s.countries ? [...s.countries] : null}::text[], ${s.genders ? [...s.genders] : null}::smallint[],
      ${s.plans ? [...s.plans] : null}::text[], ${s.inactiveMin}::integer, ${s.inactiveMax}::integer`;

const citiesArg = (cities: readonly number[] | null) => sql`${cities ? [...cities] : null}::integer[]`;

const estimateRow = z.object({
  exact: z.boolean(),
  matched: z.coerce.number().int(),
  reachable: z.coerce.number().int(),
  fa: z.coerce.number().int(),
  en: z.coerce.number().int(),
  tr: z.coerce.number().int(),
});
export type CampaignEstimateRow = z.infer<typeof estimateRow>;

/** The audience estimate (exact up to `exactMax` opted-in accounts, else sampled). */
export const campaignEstimate = defineQuery(
  { name: 'growth.campaignEstimate', statements: 1 },
  async (db, segment: CampaignSegmentArgs, exactMax: number): Promise<CampaignEstimateRow> => {
    const row = await one<{ r: unknown }>(db, sql`SELECT campaign_estimate(${segmentArgs(segment)}, ${exactMax}::integer, ${citiesArg(segment.cities)}) AS r`);
    return estimateRow.parse(row.r);
  },
);

const chunkRow = z.object({
  lastId: z.string().nullable(),
  scanned: z.coerce.number().int(),
  rows: z.array(
    z.object({
      u: z.string(),
      l: z.string(),
      dl: z.string().nullable(),
      c: z.number().int().nullable(),
      co: z.string().nullable(),
      d: z.boolean(),
    }),
  ),
});
export type CampaignChunk = z.infer<typeof chunkRow>;

/** The next `scan` opted-in accounts after `afterId` and the eligible ones among them. */
export const campaignChunk = defineQuery(
  { name: 'growth.campaignChunk', statements: 1 },
  async (db, segment: CampaignSegmentArgs, afterId: string, scan: number): Promise<CampaignChunk> => {
    const row = await one<{ r: unknown }>(db, sql`SELECT campaign_chunk(${segmentArgs(segment)}, ${afterId}::bigint, ${scan}::integer, ${citiesArg(segment.cities)}) AS r`);
    return chunkRow.parse(row.r);
  },
);

const targetRow = z.object({
  u: z.string(),
  l: z.string(),
  c: z.number().int().nullable(),
  co: z.string().nullable(),
  d: z.array(z.object({ id: z.string(), token: z.string().nullable(), locale: z.string().nullable(), news: z.number().int() })),
});
export type CampaignTarget = z.infer<typeof targetRow>;

/**
 * The people of `ids` still eligible, with their push devices of `store` (null: either): each with its token (null:
 * none) and how it asks for its news; `test`: test accounts only. `cities`: only those whose home city is one of them
 * now (null: any).
 */
export const campaignTargets = defineQuery(
  { name: 'growth.campaignTargets', statements: 1 },
  async (db, ids: readonly string[], store: number | null, test: boolean, cities: readonly number[] | null): Promise<CampaignTarget[]> => {
    if (ids.length === 0) return [];
    const row = await one<{ r: unknown }>(db, sql`SELECT campaign_targets(${[...ids]}::bigint[], ${store}::smallint, ${test}::boolean, ${citiesArg(cities)}) AS r`);
    return z.array(targetRow).parse(row.r);
  },
);

/** A scheduled campaign starts sending (null: it is not scheduled any more). */
export const campaignStart = defineQuery({ name: 'growth.campaignStart', statements: 1 }, async (db, id: string): Promise<CampaignRow | null> => {
  const row = await maybeOne<{ r: unknown }>(
    db,
    sql`WITH c AS (
          UPDATE push_campaigns SET status = 3, started_at = now(), updated_at = now()
           WHERE id = ${id}::integer AND status = 2
          RETURNING *)
        SELECT ${campaignJson} AS r FROM c`,
  );
  return row ? parseCampaign(row.r) : null;
});

/** The campaign as the worker reads it. */
export const campaignRead = defineQuery({ name: 'growth.campaignRead', statements: 1 }, async (db, id: string): Promise<CampaignRow | null> => {
  const row = await maybeOne<{ r: unknown }>(db, sql`SELECT ${campaignJson} AS r FROM push_campaigns c WHERE c.id = ${id}::integer`);
  return row ? parseCampaign(row.r) : null;
});

/** A sending campaign ends (4 done, 6 failed) with its counts; false when it was not sending (cancelled meanwhile). */
export const campaignFinish = defineQuery(
  { name: 'growth.campaignFinish', statements: 1 },
  async (db, id: string, status: 4 | 6, stats: Record<string, unknown>): Promise<boolean> =>
    (await execute(
      db,
      sql`UPDATE push_campaigns SET status = ${status}::smallint, finished_at = now(), updated_at = now(), stats = ${JSON.stringify(stats)}::jsonb
           WHERE id = ${id}::integer AND status = 3`,
    )) === 1,
);

/** The counts kept for good (a finished or cancelled campaign's results). */
export const campaignStats = defineQuery(
  { name: 'growth.campaignStats', statements: 1 },
  async (db, id: string, stats: Record<string, unknown>): Promise<boolean> =>
    (await execute(db, sql`UPDATE push_campaigns SET stats = ${JSON.stringify(stats)}::jsonb WHERE id = ${id}::integer AND status IN (4, 5, 6)`)) === 1,
);

/** Scheduled and sending campaigns whose first instant is before `untilMs` (the hourly sweep; push_campaigns_due_idx). */
export const campaignsDue = defineQuery(
  { name: 'growth.campaignsDue', statements: 1 },
  async (db, untilMs: number): Promise<{ id: string; status: number; startsAtMs: number }[]> => {
    const rows = await many<{ id: string; status: number; starts_ms: string }>(
      db,
      sql`SELECT c.id::text AS id, c.status, ${msOf(sql`c.starts_at`)} AS starts_ms
            FROM push_campaigns c
           WHERE c.status IN (2, 3) AND c.starts_at <= ${new Date(untilMs).toISOString()}::timestamptz
           ORDER BY c.starts_at
           LIMIT 500`,
    );
    return rows.map((r) => ({ id: r.id, status: Number(r.status), startsAtMs: Number(r.starts_ms) }));
  },
);

/** A person a test push may go to: their status and test flag (null: no such account). */
export const campaignTestTarget = defineQuery(
  { name: 'growth.campaignTestTarget', statements: 1 },
  async (db, userId: string): Promise<{ status: number; test: boolean } | null> => {
    const row = await maybeOne<{ status: number; test: boolean }>(db, sql`SELECT u.status, (u.flags & 1) = 1 AS test FROM users u WHERE u.id = ${userId}::bigint`);
    return row ? { status: Number(row.status), test: row.test } : null;
  },
);

// ─── Feature flags ────────────────────────────────────────────────────────

const flagRow = z.object({
  id: z.string(),
  key: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  rolloutPct: z.number().int(),
  rules: z.record(z.string(), z.unknown()),
  rev: z.number().int(),
  updatedAtMs: z.number().int(),
  updatedBy: adminRefRow.nullable(),
});
export type FlagRow = z.infer<typeof flagRow>;

const flagJson = sql`jsonb_build_object('id', g.id::text, 'key', g.key, 'description', g.description, 'enabled', g.is_enabled,
  'rolloutPct', g.rollout_pct, 'rules', g.rules, 'rev', g.rev, 'updatedAtMs', ${msOf(sql`g.updated_at`)}, 'updatedBy', ${adminRefSql(sql`g.updated_by`)})`;

/** Every flag (at most 200: the table's cap), by key. */
export const adminFlagList = defineQuery({ name: 'growth.flagList', statements: 1 }, async (db): Promise<FlagRow[]> => {
  const rows = await many<{ r: unknown }>(db, sql`SELECT ${flagJson} AS r FROM feature_flags g ORDER BY g.key LIMIT 250`);
  return rows.map((row) => flagRow.parse(row.r));
});

export const adminFlagForUpdate = defineQuery({ name: 'growth.flagForUpdate', statements: 1 }, async (tx, key: string): Promise<FlagRow | null> => {
  const row = await maybeOne<{ r: unknown }>(tx, sql`SELECT ${flagJson} AS r FROM feature_flags g WHERE g.key = ${key}::text FOR UPDATE`);
  return row ? flagRow.parse(row.r) : null;
});

export interface FlagWrite {
  description: string;
  enabled: boolean;
  rolloutPct: number;
  rules: Record<string, unknown>;
}

/** A new flag (the cap's trigger refuses the 201st: P0001 `too_many_flags`; a concurrent create: 23505). */
export const adminFlagInsert = defineQuery(
  { name: 'growth.flagInsert', statements: 1 },
  async (tx, key: string, w: FlagWrite, adminId: number | null): Promise<FlagRow> => {
    const row = await one<{ r: unknown }>(
      tx,
      sql`WITH g AS (
            INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules, updated_by)
            VALUES (${key}::text, ${w.description}, ${w.enabled}::boolean, ${w.rolloutPct}::smallint, ${JSON.stringify(w.rules)}::jsonb, ${adminId}::integer)
            RETURNING *)
          SELECT ${flagJson} AS r FROM g`,
    );
    return flagRow.parse(row.r);
  },
);

/** Replaces a flag's values (rev + 1). */
export const adminFlagUpdate = defineQuery(
  { name: 'growth.flagUpdate', statements: 1 },
  async (tx, key: string, w: FlagWrite, adminId: number | null): Promise<FlagRow> => {
    const row = await one<{ r: unknown }>(
      tx,
      sql`WITH g AS (
            UPDATE feature_flags
               SET description = ${w.description}, is_enabled = ${w.enabled}::boolean, rollout_pct = ${w.rolloutPct}::smallint,
                   rules = ${JSON.stringify(w.rules)}::jsonb, rev = rev + 1, updated_at = now(), updated_by = ${adminId}::integer
             WHERE key = ${key}::text
            RETURNING *)
          SELECT ${flagJson} AS r FROM g`,
    );
    return flagRow.parse(row.r);
  },
);

export const adminFlagDelete = defineQuery({ name: 'growth.flagDelete', statements: 1 }, async (tx, key: string): Promise<boolean> => {
  return (await execute(tx, sql`DELETE FROM feature_flags WHERE key = ${key}::text`)) === 1;
});

// ─── Deck preview ─────────────────────────────────────────────────────────

/** People as the panel names them (public id from the raw id, name, status, first photo), in one read. */
export const adminUserRefsByIds = defineQuery(
  { name: 'growth.userRefs', statements: 1 },
  async (db, ids: readonly string[]): Promise<AdminUserRefRow[]> => {
    if (ids.length === 0) return [];
    const rows = await many<{ r: unknown }>(db, sql`SELECT admin_user_ref(u) AS r FROM users u WHERE u.id = ANY (${[...ids]}::bigint[])`);
    return rows.map((row) => adminUserRefRowSchema.parse(row.r));
  },
);

/** A person a deck preview is for: status and the store of their newest device (null: no such account). */
export const deckPreviewSubject = defineQuery(
  { name: 'growth.deckPreviewSubject', statements: 1 },
  async (db, userId: string): Promise<{ status: number; store: number | null } | null> => {
    const row = await maybeOne<{ status: number; store: number | null }>(
      db,
      sql`SELECT u.status, (SELECT d.store FROM devices d WHERE d.user_id = u.id ORDER BY d.updated_at DESC LIMIT 1) AS store
            FROM users u WHERE u.id = ${userId}::bigint`,
    );
    return row ? { status: Number(row.status), store: row.store === null ? null : Number(row.store) } : null;
  },
);
