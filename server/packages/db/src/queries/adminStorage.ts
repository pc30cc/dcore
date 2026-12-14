import { z } from 'zod';
import { hasSqlState, isDatabaseError, SqlState } from '../errors.js';
import { many, one, sql, type SqlFragment } from '../query.js';
import { adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The storage pool's admin routes (`/v1/admin/storage*`, the owner only):
 * the page's two statements (members with their worker state, then the
 * open delete targets per member), the locked read of a member every write
 * starts with, and one statement per write (each also moves
 * `storage_pool.rev`, which the configuration snapshot carries).
 *
 * Codes stay codes (kind, preset, status, copies; `@app/shared` codes.ts);
 * times are epoch ms. Sealed secrets leave the database only for a save of
 * the member's own keys (`withSecrets`), never for a read of the page.
 */

const msNull = z.coerce.number().int().nullable();
const jsonObject = z.record(z.string(), z.unknown());

const memberRow = z.object({
  id: z.number().int().nonnegative(),
  kind: z.number().int(),
  preset: z.number().int(),
  status: z.number().int(),
  ever_on: z.boolean(),
  name: z.string(),
  location: jsonObject,
  encrypt: z.boolean(),
  copies: z.number().int(),
  settings: jsonObject,
  fingerprints: jsonObject,
  secrets: z.instanceof(Buffer).nullable(),
  has_secrets: z.boolean(),
  has_data_key: z.boolean(),
  copies_until_ms: msNull,
  updated_at_ms: z.coerce.number().int(),
  updated_by: adminRefRow.nullable(),
  has_mark: z.boolean(),
  mark_seen_version: z.string().nullable(),
  tested_version: z.string().nullable(),
  on_rev: z.coerce.number().int().nullable(),
  synced_at_ms: msNull,
  synced_from: z.number().int().nullable(),
  walk_started_at_ms: msNull,
  dirty_at_ms: msNull,
  dirty_reason: z.number().int().nullable(),
  walk_needed_at_ms: msNull,
  walk_reason: z.number().int().nullable(),
  failing_since_ms: msNull,
  last_ok_at_ms: msNull,
  ok_settings_version: z.string().nullable(),
  bucket_verdict: z.unknown(),
  walk: z.unknown(),
  last_test: z.unknown(),
  last_check: z.unknown(),
  last_sweep: z.unknown(),
  notice: z.unknown(),
  backups: z.boolean(),
  backup_copies: z.coerce.number().int(),
  backup_newest: z.object({ file: z.string(), size: z.coerce.number().int() }).nullable(),
  backup_runs: z.array(z.object({ s: z.coerce.number().int(), f: z.coerce.number().int() })),
  primary_id: z.number().int().nonnegative(),
  rev: z.coerce.number().int(),
});

/** What a member holds of the database backups, and the done backup runs it is measured against. */
export interface AdminStorageBackupRow {
  /** storage_members.backups: new backup files are copied to it while it is on. */
  on: boolean;
  /** Its storage_backup_copies rows. */
  copies: number;
  /** The copy of the newest file (by its stamp), or null without one. */
  newest: { file: string; sizeBytes: number } | null;
  /** The done backup runs (outcome 0) that finished in the last 26 hours, newest first (epoch ms). */
  doneRuns: { startedMs: number; finishedMs: number }[];
}

/** A member with its worker state, as the admin routes read it (codes as numbers). */
export interface AdminStorageMemberRow {
  id: number;
  kind: number;
  preset: number;
  status: number;
  everOn: boolean;
  name: string;
  location: Record<string, unknown>;
  encrypt: boolean;
  copies: number;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  /** The sealed secret fields (only when asked for: a save of the member's keys). */
  secrets: Buffer | null;
  hasSecrets: boolean;
  hasDataKey: boolean;
  copiesUntilMs: number | null;
  updatedAtMs: number;
  updatedBy: { id: string; displayName: string } | null;
  backup: AdminStorageBackupRow;
  state: {
    hasMark: boolean;
    markSeenVersion: string | null;
    testedVersion: string | null;
    onRev: number | null;
    syncedAtMs: number | null;
    syncedFrom: number | null;
    walkStartedAtMs: number | null;
    dirtyAtMs: number | null;
    dirtyReason: number | null;
    walkNeededAtMs: number | null;
    walkReason: number | null;
    failingSinceMs: number | null;
    lastOkAtMs: number | null;
    okSettingsVersion: string | null;
    bucketVerdict: unknown;
    walk: unknown;
    lastTest: unknown;
    lastCheck: unknown;
    lastSweep: unknown;
    notice: unknown;
  };
}

export interface AdminStoragePoolRow {
  primaryId: number;
  rev: number;
}

function memberOf(raw: unknown): { member: AdminStorageMemberRow; pool: AdminStoragePoolRow } {
  const r = memberRow.parse(raw);
  return {
    member: {
      id: r.id,
      kind: r.kind,
      preset: r.preset,
      status: r.status,
      everOn: r.ever_on,
      name: r.name,
      location: r.location,
      encrypt: r.encrypt,
      copies: r.copies,
      settings: r.settings,
      fingerprints: r.fingerprints,
      secrets: r.secrets,
      hasSecrets: r.has_secrets,
      hasDataKey: r.has_data_key,
      copiesUntilMs: r.copies_until_ms,
      updatedAtMs: r.updated_at_ms,
      updatedBy: r.updated_by,
      backup: {
        on: r.backups,
        copies: r.backup_copies,
        newest: r.backup_newest === null ? null : { file: r.backup_newest.file, sizeBytes: r.backup_newest.size },
        doneRuns: r.backup_runs.map((run) => ({ startedMs: run.s, finishedMs: run.f })),
      },
      state: {
        hasMark: r.has_mark,
        markSeenVersion: r.mark_seen_version,
        testedVersion: r.tested_version,
        onRev: r.on_rev,
        syncedAtMs: r.synced_at_ms,
        syncedFrom: r.synced_from,
        walkStartedAtMs: r.walk_started_at_ms,
        dirtyAtMs: r.dirty_at_ms,
        dirtyReason: r.dirty_reason,
        walkNeededAtMs: r.walk_needed_at_ms,
        walkReason: r.walk_reason,
        failingSinceMs: r.failing_since_ms,
        lastOkAtMs: r.last_ok_at_ms,
        okSettingsVersion: r.ok_settings_version,
        bucketVerdict: r.bucket_verdict,
        walk: r.walk,
        lastTest: r.last_test,
        lastCheck: r.last_check,
        lastSweep: r.last_sweep,
        notice: r.notice,
      },
    },
    pool: { primaryId: r.primary_id, rev: r.rev },
  };
}

/** The member columns (`m`), its state (`s`) and the pool (`p`); sealed secrets only when asked for. */
function memberColumns(withSecrets: boolean): SqlFragment {
  return sql`m.id, m.kind, m.preset, m.status, m.ever_on, m.name, m.location, m.encrypt, m.copies, m.settings, m.fingerprints,
       ${withSecrets ? sql`m.secrets` : sql`NULL::bytea`} AS secrets, m.secrets IS NOT NULL AS has_secrets, m.data_key IS NOT NULL AS has_data_key,
       ${msOf(sql`m.copies_until`)} AS copies_until_ms, ${msOf(sql`m.updated_at`)} AS updated_at_ms, ${adminRefSql(sql`m.updated_by`)} AS updated_by,
       s.mark IS NOT NULL AS has_mark, s.mark_seen_version, s.tested_version, s.on_rev,
       ${msOf(sql`s.synced_at`)} AS synced_at_ms, s.synced_from, ${msOf(sql`s.walk_started_at`)} AS walk_started_at_ms,
       ${msOf(sql`s.dirty_at`)} AS dirty_at_ms, s.dirty_reason, ${msOf(sql`s.walk_needed_at`)} AS walk_needed_at_ms, s.walk_reason,
       ${msOf(sql`s.failing_since`)} AS failing_since_ms, ${msOf(sql`s.last_ok_at`)} AS last_ok_at_ms, s.ok_settings_version,
       s.bucket_verdict, s.walk, s.last_test, s.last_check, s.last_sweep, s.notice,
       m.backups,
       (SELECT count(c.file) FROM storage_backup_copies c WHERE c.member_id = m.id) AS backup_copies,
       (SELECT jsonb_build_object('file', c.file, 'size', c.size_bytes) FROM storage_backup_copies c WHERE c.member_id = m.id
         ORDER BY substring(c.file FROM '[0-9]{8}T[0-9]{6}Z') DESC, c.file DESC LIMIT 1) AS backup_newest,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('s', ${msOf(sql`r.started_at`)}, 'f', ${msOf(sql`r.finished_at`)}) ORDER BY r.finished_at DESC), '[]'::jsonb)
          FROM backup_runs r WHERE r.outcome = 0 AND r.finished_at > now() - interval '26 hours') AS backup_runs,
       p.primary_id, p.rev`;
}

// ─── The page ─────────────────────────────────────────────────────────────

export interface AdminStoragePoolView extends AdminStoragePoolRow {
  members: AdminStorageMemberRow[];
  /** The planner's estimate of the photos table's rows (a first-copy time is a range anyway). */
  photoEstimate: number;
}

/** `GET /v1/admin/storage`, statement 1: the pool and every member that is not removed, with its worker state. */
export const adminStoragePoolView = defineQuery({ name: 'adminStorage.pool', statements: 1 }, async (db): Promise<AdminStoragePoolView> => {
  const rows = await many<Record<string, unknown>>(
    db,
    sql`
SELECT ${memberColumns(false)},
       (SELECT greatest(c.reltuples, 0)::bigint FROM pg_class c WHERE c.oid = 'photos'::regclass) AS photo_estimate
  FROM storage_pool p
  JOIN storage_members m ON m.status <> 4
  LEFT JOIN storage_member_state s ON s.member_id = m.id
 WHERE p.id = 1
 ORDER BY m.id`,
  );
  const first = rows[0];
  if (!first) throw new Error('adminStorage.pool: the pool row or member 0 is missing');
  const parsed = rows.map(memberOf);
  return {
    ...parsed[0]!.pool,
    members: parsed.map((p) => p.member),
    photoEstimate: Number(first['photo_estimate'] ?? 0),
  };
});

/** Open delete targets per member: counted up to this many (an index-only scan per member). */
export const ADMIN_STORAGE_PENDING_CAP = 100_000;

export interface AdminStoragePending {
  memberId: number;
  open: number;
  capped: boolean;
  /** Targets of heads whose person an active legal hold names. */
  held: number;
}

/**
 * `GET /v1/admin/storage`, statement 2: each member's open delete targets
 * (capped, by its `(member_id, not_before)` index) and the held ones apart
 * (from the active holds' partial index, through the heads' user index).
 * The oldest open target's age comes from `st:alert`, which the delete chain
 * and the tick keep.
 */
export const adminStoragePending = defineQuery({ name: 'adminStorage.pending', statements: 1 }, async (db): Promise<AdminStoragePending[]> => {
  const rows = await many<{ id: number; open: string; held: string }>(
    db,
    sql`
WITH held_users AS (
  SELECT DISTINCT h.user_id FROM legal_holds h WHERE h.released_at IS NULL AND h.user_id IS NOT NULL
), held AS (
  SELECT t.member_id, count(t.photo_id) AS n
    FROM held_users hu
    JOIN storage_deletes d ON d.user_id = hu.user_id
    JOIN storage_delete_targets t ON t.photo_id = d.photo_id
   GROUP BY t.member_id
)
SELECT m.id,
       (SELECT count(x.photo_id) FROM (SELECT t.photo_id FROM storage_delete_targets t WHERE t.member_id = m.id
                                        LIMIT ${ADMIN_STORAGE_PENDING_CAP + 1}::integer) x) AS open,
       coalesce(h.n, 0) AS held
  FROM storage_members m
  LEFT JOIN held h ON h.member_id = m.id
 WHERE m.status <> 4
 ORDER BY m.id`,
  );
  return rows.map((r) => {
    const open = Number(r.open);
    return { memberId: r.id, open: Math.min(open, ADMIN_STORAGE_PENDING_CAP), capped: open > ADMIN_STORAGE_PENDING_CAP, held: Number(r.held) };
  });
});

// ─── One member ───────────────────────────────────────────────────────────

export interface AdminStorageMemberFacts {
  member: AdminStorageMemberRow;
  pool: AdminStoragePoolRow;
  /** Only with `facts`: this member's open targets and the held ones among them. */
  open: number;
  held: number;
  /** Only with `facts`: any member's state holds an open `held_missing` notice. */
  heldMissing: boolean;
  /** Only with `facts`: the primary's last check (its `heldCheckedAt` is the held check of D15). */
  primaryCheck: unknown;
  /** The member's place hashes (D5: none may be the deployment store's). */
  places: string[];
  /**
   * The primary's state holds an open `location_conflict` notice that names this member, or names none (a foreign
   * deployment's mark or a mark no member carries: D5, no member is turned on or emptied meanwhile).
   */
  primaryConflict: boolean;
}

/**
 * A member (not removed) with its state and the pool, locked for the write
 * that follows (`lock`); `withSecrets` adds the sealed secret fields (a save
 * of its keys keeps the fields not typed again); `facts` adds what a remove
 * decides on (its open and held targets, an open `held_missing` notice
 * anywhere, the primary's last check). Null when there is no such member.
 */
export const adminStorageMember = defineQuery(
  { name: 'adminStorage.member', statements: 1 },
  async (db, id: number, options: { lock?: boolean; withSecrets?: boolean; facts?: boolean } = {}): Promise<AdminStorageMemberFacts | null> => {
    const facts = options.facts
      ? sql`,
       (SELECT count(t.photo_id) FROM storage_delete_targets t WHERE t.member_id = m.id) AS open_targets,
       (SELECT count(t.photo_id)
          FROM (SELECT DISTINCT h.user_id FROM legal_holds h WHERE h.released_at IS NULL AND h.user_id IS NOT NULL) hu
          JOIN storage_deletes d ON d.user_id = hu.user_id
          JOIN storage_delete_targets t ON t.photo_id = d.photo_id AND t.member_id = m.id) AS held_targets,
       EXISTS (SELECT 1 FROM storage_member_state x
                WHERE x.notice @> '{"code": "held_missing"}'::jsonb OR x.notice @> '[{"code": "held_missing"}]'::jsonb) AS held_missing,
       (SELECT x.last_check FROM storage_member_state x WHERE x.member_id = p.primary_id) AS primary_check`
      : sql``;
    const rows = await many<Record<string, unknown>>(
      db,
      sql`
SELECT ${memberColumns(options.withSecrets === true)}${facts},
       (SELECT coalesce(jsonb_agg(pl.place), '[]'::jsonb) FROM storage_places pl WHERE pl.member_id = m.id) AS member_places,
       EXISTS (SELECT 1
                 FROM storage_member_state x,
                      jsonb_array_elements(CASE jsonb_typeof(x.notice) WHEN 'array' THEN x.notice WHEN 'object' THEN jsonb_build_array(x.notice) ELSE '[]'::jsonb END) n
                WHERE x.member_id = p.primary_id AND n->>'code' = 'location_conflict'
                  AND (jsonb_typeof(n->'members') IS DISTINCT FROM 'array' OR n->'members' @> to_jsonb(m.id::integer))) AS primary_conflict
  FROM storage_pool p
  JOIN storage_members m ON m.id = ${id}::smallint AND m.status <> 4
  LEFT JOIN storage_member_state s ON s.member_id = m.id
 WHERE p.id = 1${options.lock ? sql`
   FOR UPDATE OF m` : sql``}`,
    );
    const raw = rows[0];
    if (!raw) return null;
    const { member, pool } = memberOf(raw);
    return {
      member,
      pool,
      open: Number(raw['open_targets'] ?? 0),
      held: Number(raw['held_targets'] ?? 0),
      heldMissing: raw['held_missing'] === true,
      primaryCheck: raw['primary_check'] ?? null,
      places: Array.isArray(raw['member_places']) ? (raw['member_places'] as unknown[]).filter((p): p is string => typeof p === 'string') : [],
      primaryConflict: raw['primary_conflict'] === true,
    };
  },
);

// ─── Create ───────────────────────────────────────────────────────────────

export interface AdminStorageCreateFacts {
  rev: number;
  primaryId: number;
  /** max(id) + 1 over every member, removed ones included (ids are never reused: audit rows name them). */
  nextId: number;
  /** Members that are not removed. */
  members: number;
  nameTaken: boolean;
  /** The members already holding one of the places: their status and whether they are an old deployment store. */
  taken: { status: number; retired: boolean }[];
  /** The canonical places of the FTP members that are not removed (nested folders are refused). */
  ftpCanons: string[];
}

/**
 * Statement 1 of a create: the pool row locked (every create waits for the
 * one before it), the next id, the member count, whether the name or a place
 * is taken, and the FTP members' canonical places.
 */
export const adminStorageCreateFacts = defineQuery(
  { name: 'adminStorage.createFacts', statements: 1 },
  async (db, input: { name: string; placeHashes: readonly string[] }): Promise<AdminStorageCreateFacts> => {
    const row = await one<{ rev: string; primary_id: number; next_id: number; members: string; name_taken: boolean; taken: unknown; ftp_canons: unknown }>(
      db,
      sql`
SELECT p.rev, p.primary_id,
       (SELECT coalesce(max(m.id), 0) + 1 FROM storage_members m)::integer AS next_id,
       (SELECT count(m.id) FROM storage_members m WHERE m.status <> 4) AS members,
       EXISTS (SELECT 1 FROM storage_members m WHERE m.status <> 4 AND lower(m.name) = lower(${input.name})) AS name_taken,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('status', m.status, 'retired', coalesce(m.location->>'source' = 'env-old', false))), '[]'::jsonb)
          FROM storage_places pl JOIN storage_members m ON m.id = pl.member_id
         WHERE pl.place = ANY (${[...input.placeHashes]}::text[])) AS taken,
       (SELECT coalesce(jsonb_agg(m.location->>'canon'), '[]'::jsonb)
          FROM storage_members m WHERE m.status <> 4 AND m.kind = 2 AND m.location ? 'canon') AS ftp_canons
  FROM storage_pool p
 WHERE p.id = 1
   FOR UPDATE OF p`,
    );
    return {
      rev: Number(row.rev),
      primaryId: row.primary_id,
      nextId: row.next_id,
      members: Number(row.members),
      nameTaken: row.name_taken,
      taken: z.array(z.object({ status: z.number().int(), retired: z.boolean() })).parse(row.taken),
      ftpCanons: z.array(z.string()).parse(row.ftp_canons),
    };
  },
);

export interface AdminStorageInsert {
  id: number;
  kind: number;
  preset: number;
  copies: number;
  name: string;
  location: Record<string, unknown>;
  encrypt: boolean;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  secrets: Buffer;
  dataKey: Buffer | null;
  places: readonly { hash: string; role: number }[];
  adminId: number | null;
}

/** Why an insert or a rename was refused by a unique index (the name, or a place another member took meanwhile). */
export type AdminStorageUniqueClash = 'name' | 'place';

export class AdminStorageClashError extends Error {
  constructor(readonly clash: AdminStorageUniqueClash) {
    super(`storage: the ${clash} is taken`);
    this.name = 'AdminStorageClashError';
  }
}

function clashOf(error: unknown): never {
  if (hasSqlState(error, SqlState.uniqueViolation) && isDatabaseError(error)) {
    if (error.constraint === 'storage_members_name_key') throw new AdminStorageClashError('name');
    if (error.constraint === 'storage_places_pkey') throw new AdminStorageClashError('place');
  }
  throw error;
}

/**
 * Statement 2 of a create: the member (off), its state row and places, and
 * the pool's rev, in one statement. Returns the new rev and the row's time.
 */
export const adminStorageInsert = defineQuery(
  { name: 'adminStorage.insert', statements: 1 },
  async (db, input: AdminStorageInsert): Promise<{ rev: number; updatedAtMs: number }> => {
    try {
      const row = await one<{ rev: string; updated_at_ms: string }>(
        db,
        sql`
WITH m AS (
  INSERT INTO storage_members (id, kind, preset, status, ever_on, name, location, encrypt, copies, settings, fingerprints, secrets, data_key, updated_by)
  VALUES (${input.id}::smallint, ${input.kind}::smallint, ${input.preset}::smallint, 1, false, ${input.name},
          ${JSON.stringify(input.location)}::jsonb, ${input.encrypt}, ${input.copies}::smallint,
          ${JSON.stringify(input.settings)}::jsonb, ${JSON.stringify(input.fingerprints)}::jsonb,
          ${input.secrets}::bytea, ${input.dataKey}::bytea, ${input.adminId}::integer)
  RETURNING id, updated_at
), s AS (
  INSERT INTO storage_member_state (member_id) SELECT m.id FROM m RETURNING member_id
), pl AS (
  INSERT INTO storage_places (place, member_id, role)
  SELECT x.place, m.id, x.role FROM m, unnest(${input.places.map((p) => p.hash)}::text[], ${input.places.map((p) => p.role)}::smallint[]) AS x(place, role)
  RETURNING place
), p AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer WHERE id = 1 RETURNING rev
)
SELECT p.rev, ${msOf(sql`m.updated_at`)} AS updated_at_ms,
       (SELECT count(s.member_id) FROM s) AS states, (SELECT count(pl.place) FROM pl) AS places
  FROM m, p`,
      );
      return { rev: Number(row.rev), updatedAtMs: Number(row.updated_at_ms) };
    } catch (error) {
      clashOf(error);
    }
  },
);

// ─── Update ───────────────────────────────────────────────────────────────

/** A save of a member's name, settings and keys (fingerprints with them); the pool's rev moves. */
export const adminStorageUpdate = defineQuery(
  { name: 'adminStorage.update', statements: 1 },
  async (
    db,
    input: { id: number; name: string; settings: Record<string, unknown>; secrets: Buffer; fingerprints: Record<string, unknown>; adminId: number | null; needsTest?: boolean },
  ): Promise<{ rev: number; updatedAtMs: number }> => {
    try {
      const row = await one<{ rev: string; updated_at_ms: string }>(
        db,
        sql`
WITH m AS (
  UPDATE storage_members
     SET name = ${input.name}, settings = ${JSON.stringify(input.settings)}::jsonb, secrets = ${input.secrets}::bytea,
         fingerprints = ${JSON.stringify(input.fingerprints)}::jsonb, updated_at = now(), updated_by = ${input.adminId}::integer
   WHERE id = ${input.id}::smallint AND status <> 4
  RETURNING updated_at
), failing AS (
  -- New keys or settings: failures seen under the old ones are no evidence about these (D18's 14 days start again).
  UPDATE storage_member_state SET failing_since = NULL, updated_at = now()
   WHERE member_id = ${input.id}::smallint AND ${input.needsTest === true} AND EXISTS (SELECT 1 FROM m)
  RETURNING member_id
), p AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer WHERE id = 1 RETURNING rev
)
SELECT p.rev, ${msOf(sql`m.updated_at`)} AS updated_at_ms, (SELECT count(member_id) FROM failing) AS failing FROM m, p`,
      );
      return { rev: Number(row.rev), updatedAtMs: Number(row.updated_at_ms) };
    } catch (error) {
      clashOf(error);
    }
  },
);

// ─── On and off ───────────────────────────────────────────────────────────

/**
 * Turns a member on or off in one statement: on sets `ever_on`, clears
 * `copies_until` and records the rev that turned it on (`on_rev`); off stops
 * new copies two minutes from now (`copies_until`, a copy run's deadline: a
 * photo whose id time is later is never owed to it). Both clear readiness
 * (the last sync walk), and the pool's rev moves.
 */
export const adminStorageSetState = defineQuery(
  { name: 'adminStorage.setState', statements: 1 },
  async (db, input: { id: number; on: boolean; adminId: number | null }): Promise<{ rev: number; updatedAtMs: number }> => {
    const row = await one<{ rev: string; updated_at_ms: string }>(
      db,
      sql`
WITH p AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer WHERE id = 1 RETURNING rev
), m AS (
  UPDATE storage_members
     SET status = ${input.on ? 2 : 1}::smallint, ever_on = ever_on OR ${input.on},
         copies_until = ${input.on ? sql`NULL` : sql`now() + interval '2 minutes'`}, updated_at = now(), updated_by = ${input.adminId}::integer
   WHERE id = ${input.id}::smallint AND status IN (1, 2)
  RETURNING id, updated_at
), s AS (
  UPDATE storage_member_state
     SET on_rev = ${input.on ? sql`(SELECT p.rev FROM p)` : sql`NULL`}, synced_at = NULL, synced_from = NULL, walk_started_at = NULL, updated_at = now()
   WHERE member_id = (SELECT m.id FROM m)
  RETURNING member_id
)
SELECT p.rev, ${msOf(sql`m.updated_at`)} AS updated_at_ms, (SELECT count(s.member_id) FROM s) AS states FROM m, p`,
    );
    return { rev: Number(row.rev), updatedAtMs: Number(row.updated_at_ms) };
  },
);

/**
 * The member's database backups switch, and the pool's rev (the worker's view carries it), in one statement. Only a
 * member that is not member 0, not an old deployment store and not removed (its CHECK refuses the first two).
 */
export const adminStorageSetBackups = defineQuery(
  { name: 'adminStorage.setBackups', statements: 1 },
  async (db, input: { id: number; on: boolean; adminId: number | null }): Promise<{ rev: number; updatedAtMs: number }> => {
    const row = await one<{ rev: string; updated_at_ms: string }>(
      db,
      sql`
WITH p AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer WHERE id = 1 RETURNING rev
), m AS (
  UPDATE storage_members SET backups = ${input.on}, updated_at = now(), updated_by = ${input.adminId}::integer
   WHERE id = ${input.id}::smallint AND status <> 4
  RETURNING id, updated_at
)
SELECT p.rev, ${msOf(sql`m.updated_at`)} AS updated_at_ms FROM m, p`,
    );
    return { rev: Number(row.rev), updatedAtMs: Number(row.updated_at_ms) };
  },
);

// ─── Remove ───────────────────────────────────────────────────────────────

export type AdminStorageRemoveWrite =
  /** Emptying: the empty walk deletes what is ours, then the member is removed. */
  | { mode: 'empty' }
  /** Given up: credentials and location kept; an encrypted member's data key is wiped and its targets close (`shredded`). */
  | { mode: 'abandon'; shred: boolean }
  /** An old deployment store confirmed wiped, or the same store: removed, its targets dropped, its places freed. */
  | { mode: 'removed' };

/**
 * One remove in one statement, and the pool's rev. Returns the targets it
 * closed (a shred, or a removed old deployment store).
 */
export const adminStorageRemove = defineQuery(
  { name: 'adminStorage.remove', statements: 1 },
  async (db, input: { id: number; adminId: number | null } & AdminStorageRemoveWrite): Promise<{ rev: number; updatedAtMs: number; closed: number }> => {
    const closeTargets = input.mode === 'removed' || (input.mode === 'abandon' && input.shred);
    const set =
      input.mode === 'empty'
        ? sql`status = 3`
        : input.mode === 'abandon'
          ? sql`status = 5, copies_until = coalesce(copies_until, now())${input.shred ? sql`, data_key = NULL` : sql``}`
          : sql`status = 4, secrets = NULL, data_key = NULL, copies_until = coalesce(copies_until, now())`;
    const row = await one<{ rev: string; updated_at_ms: string; closed: string }>(
      db,
      sql`
WITH p AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer WHERE id = 1 RETURNING rev
), m AS (
  UPDATE storage_members SET ${set}, updated_at = now(), updated_by = ${input.adminId}::integer
   WHERE id = ${input.id}::smallint AND status <> 4
  RETURNING id, updated_at
), t AS (
  DELETE FROM storage_delete_targets x USING m WHERE ${closeTargets} AND x.member_id = m.id RETURNING x.photo_id
), pl AS (
  DELETE FROM storage_places x USING m WHERE ${input.mode === 'removed'} AND x.member_id = m.id RETURNING x.place
)
SELECT p.rev, ${msOf(sql`m.updated_at`)} AS updated_at_ms, (SELECT count(t.photo_id) FROM t) AS closed,
       (SELECT count(pl.place) FROM pl) AS freed
  FROM m, p`,
    );
    return { rev: Number(row.rev), updatedAtMs: Number(row.updated_at_ms), closed: Number(row.closed) };
  },
);
