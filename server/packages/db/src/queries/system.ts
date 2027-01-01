import { z } from 'zod';
import { createPool, type Pool, type PoolOptions } from '../pool.js';
import { many, maybeOne, one, sql } from '../query.js';
import { msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The admin panel's system area (0039): the partitions overview, read from
 * the catalog in one statement, the backup runs pg-backup records (0061, one
 * statement), and the role editor's writes on the small
 * role tables (`admin_roles`, `admin_role_permissions`, `admin_user_roles`,
 * `admin_sessions` of the role's holders). The role rules live in the
 * database too (`admin_role_rules()`), which refuses with check_violation and
 * the rule's name in the hint.
 */

// ─── Partitions ────────────────────────────────────────────────────────────

/** A bigint column cast to text and back: every value here stays below 2^53. */
const bigintText = z.string().regex(/^-?[0-9]{1,19}$/).transform(Number);
const nullableBigint = bigintText.nullable();

const partitionRow = z.object({
  parent: z.string(),
  period: z.enum(['week', 'month']),
  premake: z.number().int(),
  retention_months: z.number().int().nullable(),
  retention_days: z.number().int().nullable(),
  partition_name: z.string(),
  from_ms: nullableBigint,
  to_ms: nullableBigint,
  drop_after_ms: nullableBigint,
  rows_estimate: nullableBigint,
  bytes_estimate: bigintText,
  xid_age: z.number().int(),
});

export interface PartitionOverviewRow {
  parent: string;
  period: 'week' | 'month';
  premake: number;
  /** The parent's retention as months and days (null: every partition is kept). */
  retention: { months: number; days: number } | null;
  name: string;
  fromMs: number | null;
  toMs: number | null;
  /** When `partition_drop_expired()` may drop it (null: kept). */
  dropAfterMs: number | null;
  /** The planner's estimate; null before the first ANALYZE. */
  rowsEstimate: number | null;
  bytesEstimate: number;
  xidAge: number;
}

/** Every partition of every registered parent, by parent and name (oldest first). */
export const partitionsOverview = defineQuery({ name: 'system.partitions', statements: 1 }, async (db): Promise<PartitionOverviewRow[]> => {
  const rows = await many(
    db,
    sql`SELECT parent, period, premake::integer AS premake, retention_months, retention_days, partition_name,
               from_ms::text AS from_ms, to_ms::text AS to_ms, drop_after_ms::text AS drop_after_ms,
               rows_estimate::text AS rows_estimate, bytes_estimate::text AS bytes_estimate, xid_age
          FROM partitions_overview()`,
  );
  return rows.map((raw) => {
    const row = partitionRow.parse(raw);
    return {
      parent: row.parent,
      period: row.period,
      premake: row.premake,
      retention: row.retention_months === null && row.retention_days === null ? null : { months: row.retention_months ?? 0, days: row.retention_days ?? 0 },
      name: row.partition_name,
      fromMs: row.from_ms,
      toMs: row.to_ms,
      dropAfterMs: row.drop_after_ms,
      rowsEstimate: row.rows_estimate,
      bytesEstimate: row.bytes_estimate,
      xidAge: row.xid_age,
    };
  });
});

// ─── Backups ───────────────────────────────────────────────────────────────

const backupRunRow = z.object({
  started_ms: bigintText.nullable(),
  finished_ms: bigintText.nullable(),
  outcome: z.number().int().nullable(),
  size_bytes: nullableBigint,
  offsite: z.number().int().nullable(),
  last_done_ms: nullableBigint,
  stores: z.array(
    z.object({
      id: z.number().int().nonnegative(),
      name: z.string(),
      status: z.number().int(),
      copies: z.coerce.number().int(),
      newest: z.object({ file: z.string(), size: z.coerce.number().int() }).nullable(),
    }),
  ),
  drill: z
    .object({
      started_ms: z.number().int(),
      finished_ms: z.number().int(),
      outcome: z.number().int(),
      backup_ms: z.number().int().nullable(),
      size: z.number().int().nullable(),
      restore_ms: z.number().int().nullable(),
    })
    .nullable(),
});

export interface BackupRunRow {
  startedMs: number;
  finishedMs: number;
  /** backup_runs.outcome (codes: backupOutcome). */
  outcome: number;
  /** The encrypted file; null when the run wrote none. */
  sizeBytes: number | null;
  /** backup_runs.offsite (codes: backupOffsite). */
  offsite: number;
}

/** A storage pool member marked for the backup copies (storage_members.backups), with what it holds of them. */
export interface BackupStoreRow {
  id: number;
  name: string;
  /** storage_members.status: 1 off, 2 on (members being emptied, abandoned or removed are not listed). */
  status: number;
  /** Its storage_backup_copies rows. */
  copies: number;
  /** The copy of the newest file (by its stamp), or null without one. */
  newest: { file: string; sizeBytes: number } | null;
}

/** A pg-restore-drill run (a restore_drills row), without its restored counts. */
export interface RestoreDrillRow {
  startedMs: number;
  finishedMs: number;
  /** restore_drills.outcome (codes: restoreDrillOutcome). */
  outcome: number;
  /** The restored backup's own time; null when none was found. */
  backupMs: number | null;
  /** That backup's encrypted file; null when none was found. */
  sizeBytes: number | null;
  /** How long the restore took; null when nothing was restored. */
  restoreMs: number | null;
}

export interface BackupRuns {
  /** Newest first (by finish, then id), at most the limit asked for. */
  runs: BackupRunRow[];
  /** When the newest done run (outcome 0) of every row kept finished, also when it is older than the runs listed; null with none. */
  lastDoneMs: number | null;
  /** The members marked for the backup copies that are on or off, by id. */
  stores: BackupStoreRow[];
  /** The newest restore drill (by id); null with none. */
  drill: RestoreDrillRow | null;
}

/**
 * The newest backup runs, the newest done one, the members marked for the
 * backup copies and the newest restore drill (by its key), in one statement
 * (the table keeps about a hundred rows: pg-backup deletes the ones older
 * than 90 days; members are a handful; restore_drills about two dozen). The
 * done run's time, the members and the drill ride on every row, and on the
 * one row a table without runs answers with.
 */
export const backupRunsRecent = defineQuery({ name: 'system.backups', statements: 1 }, async (db, limit: number): Promise<BackupRuns> => {
  const rows = await many(
    db,
    sql`SELECT r.started_ms, r.finished_ms, r.outcome, r.size_bytes, r.offsite,
               (SELECT ${msOf(sql`max(d.finished_at)`)}::text FROM backup_runs d WHERE d.outcome = 0) AS last_done_ms,
               (SELECT coalesce(jsonb_agg(jsonb_build_object(
                         'id', m.id, 'name', m.name, 'status', m.status,
                         'copies', (SELECT count(c.file) FROM storage_backup_copies c WHERE c.member_id = m.id),
                         'newest', (SELECT jsonb_build_object('file', c.file, 'size', c.size_bytes) FROM storage_backup_copies c WHERE c.member_id = m.id
                                     ORDER BY substring(c.file FROM '[0-9]{8}T[0-9]{6}Z') DESC, c.file DESC LIMIT 1)) ORDER BY m.id), '[]'::jsonb)
                  FROM storage_members m WHERE m.backups AND m.status IN (1, 2)) AS stores,
               (SELECT jsonb_build_object('started_ms', ${msOf(sql`x.started_at`)}, 'finished_ms', ${msOf(sql`x.finished_at`)}, 'outcome', x.outcome,
                         'backup_ms', ${msOf(sql`x.backup_at`)}, 'size', x.size_bytes, 'restore_ms', x.restore_ms)
                  FROM restore_drills x ORDER BY x.id DESC LIMIT 1) AS drill
          FROM (SELECT 1) one
          LEFT JOIN LATERAL (
                SELECT ${msOf(sql`b.started_at`)}::text AS started_ms, ${msOf(sql`b.finished_at`)}::text AS finished_ms,
                       b.outcome::integer AS outcome, b.size_bytes::text AS size_bytes, b.offsite::integer AS offsite,
                       b.finished_at AS finished_at, b.id AS id
                  FROM backup_runs b
                 ORDER BY b.finished_at DESC, b.id DESC
                 LIMIT ${limit}::integer) r ON true
         ORDER BY r.finished_at DESC, r.id DESC`,
  );
  const parsed = rows.map((raw) => backupRunRow.parse(raw));
  const first = parsed[0];
  return {
    runs: parsed.flatMap((row) =>
      row.started_ms === null || row.finished_ms === null || row.outcome === null || row.offsite === null
        ? []
        : [{ startedMs: row.started_ms, finishedMs: row.finished_ms, outcome: row.outcome, sizeBytes: row.size_bytes, offsite: row.offsite }],
    ),
    lastDoneMs: first?.last_done_ms ?? null,
    stores: (first?.stores ?? []).map((m) => ({ id: m.id, name: m.name, status: m.status, copies: m.copies, newest: m.newest === null ? null : { file: m.newest.file, sizeBytes: m.newest.size } })),
    drill:
      first === undefined || first.drill === null
        ? null
        : {
            startedMs: first.drill.started_ms,
            finishedMs: first.drill.finished_ms,
            outcome: first.drill.outcome,
            backupMs: first.drill.backup_ms,
            sizeBytes: first.drill.size,
            restoreMs: first.drill.restore_ms,
          },
  };
});

// ─── Alerts ────────────────────────────────────────────────────────────────

const alertReadsRow = z.object({
  newest_outcome: z.number().int().nullable(),
  newest_finished_ms: nullableBigint,
  last_done_ms: nullableBigint,
  oldest_backup_ms: nullableBigint,
  ahead: z.array(z.object({ parent: z.string(), ahead: z.number().int(), xid_age: z.number().int(), late_ms: z.number().int().nonnegative() })),
  drill: z.object({ outcome: z.number().int(), finished_ms: z.number().int() }).nullable(),
  play_unacked: z.number().int(),
  freeze_max_age: z.coerce.number().int().positive(),
  danger: z.object({ reports: z.number().int(), letters: z.number().int(), newest_ms: z.number().int().nullable() }),
});

/** Granted Play purchases not acknowledged 48 h after their start, counted up to this. */
export const ALERT_PLAY_UNACKED_CAP = 1_000;
/** How long after its start a granted Play purchase still unacknowledged counts (the alert's `ALERT_STORE_ACK_LATE_MS`, pinned equal by a test). */
export const ALERT_PLAY_ACK_LATE_MS = 48 * 3_600_000;
/** Only purchases started within this window are read, so the count never walks the whole history. */
export const ALERT_PLAY_ACK_WINDOW_MS = 30 * 86_400_000;

/** Reports of danger, and letters about safety, counted up to this. */
export const ALERT_DANGER_CAP = 100;

/** The alert checker's pool closes a connection idle this long: above the check interval (60 s), so one connection is kept. */
export const ALERT_POOL_IDLE_MS = 180_000;

/**
 * The alert checker's own pool: the main pool's URL and settings with one
 * connection, kept between checks, so a main pool busy with requests or jobs
 * never delays the checker's read into a `db_down`. Closed with the process.
 */
export function createAlertReadPool(options: PoolOptions): Pool {
  return createPool({ ...options, max: 1, idleTimeoutMs: ALERT_POOL_IDLE_MS });
}

export interface AlertReads {
  /** The newest backup run (by finish, then id); null with none. */
  newestBackup: { outcome: number; finishedMs: number } | null;
  /** When the newest done run finished; null with none. */
  lastDoneMs: number | null;
  /** When the oldest backup run still recorded finished; null with none. */
  oldestBackupMs: number | null;
  /** Partitions starting after `nowMs`, per registered parent (one with no partition at all: 0), its partitions' oldest `age(relfrozenxid)` (0 without any), and how far `nowMs` is past its oldest partition's drop time (0: none past, or kept). */
  ahead: { parent: string; ahead: number; xidAge: number; lateMs: number }[];
  /** The newest restore drill (by id); null with none. */
  newestDrill: { outcome: number; finishedMs: number } | null;
  /** Owned Play purchases in a granting state, neither acknowledged nor consumed, started more than 48 h and less than 30 days before `nowMs` (at most {@link ALERT_PLAY_UNACKED_CAP}). */
  playUnacknowledged: number;
  /** The server's `autovacuum_freeze_max_age`, read in the same statement as the ages. */
  freezeMaxAge: number;
  /** Reports of danger and letters about safety nobody has opened (at most {@link ALERT_DANGER_CAP} of each), and when the newest came. */
  danger: { reports: number; letters: number; newestMs: number | null };
}

/**
 * What the alert checker reads from the database once a minute, in one
 * statement: the newest backup run and the newest done one (as the backups
 * card reads them) and the oldest one, the partitions each registered parent
 * has made ahead of `nowMs`, its partitions' oldest transaction age and how
 * far `nowMs` is past its oldest drop time (from `partitioned_tables`, so a
 * parent without any partition counts 0; bounds, drop times and ages from
 * the catalog only, as the partitions card), the newest
 * restore drill (by its key, as the backups card reads it), the server's
 * `autovacuum_freeze_max_age` (partition_xid_age's line) and the granted
 * Play purchases not acknowledged 48 h after their start, started within
 * the last 30 days (on `store_purchases_owed_idx`, the hourly sweep's
 * index: its predicate repeated, the purchase time as the range).
 */
export const alertReads = defineQuery({ name: 'system.alertReads', statements: 1 }, async (db, nowMs: number): Promise<AlertReads> => {
  const raw = await one(
    db,
    sql`SELECT n.outcome::integer AS newest_outcome, ${msOf(sql`n.finished_at`)}::text AS newest_finished_ms,
               (SELECT ${msOf(sql`max(d.finished_at)`)}::text FROM backup_runs d WHERE d.outcome = 0) AS last_done_ms,
               (SELECT ${msOf(sql`min(b.finished_at)`)}::text FROM backup_runs b) AS oldest_backup_ms,
               coalesce((SELECT jsonb_agg(jsonb_build_object('parent', a.parent, 'ahead', a.ahead, 'xid_age', a.xid_age, 'late_ms', a.late_ms) ORDER BY a.parent)
                           FROM (SELECT p.parent, count(o.from_ms) FILTER (WHERE o.from_ms > ${nowMs}::bigint)::integer AS ahead,
                                        coalesce(max(o.xid_age), 0)::integer AS xid_age,
                                        greatest(${nowMs}::bigint - min(o.drop_after_ms), 0)::bigint AS late_ms
                                   FROM partitioned_tables p
                                   LEFT JOIN partitions_overview() o ON o.parent = p.parent
                                  GROUP BY p.parent) a), '[]'::jsonb) AS ahead,
               (SELECT jsonb_build_object('outcome', x.outcome, 'finished_ms', ${msOf(sql`x.finished_at`)})
                  FROM restore_drills x ORDER BY x.id DESC LIMIT 1) AS drill,
               (SELECT count(u.one)::integer
                  FROM (SELECT 1 AS one FROM store_purchases s
                         WHERE ((s.kind = 1 AND s.store = 1 AND s.acknowledged_at IS NULL) OR (s.kind = 2 AND s.consumed_at IS NULL))
                           AND s.purchased_at < to_timestamp(${nowMs - ALERT_PLAY_ACK_LATE_MS}::double precision / 1000)
                           AND s.purchased_at > to_timestamp(${nowMs - ALERT_PLAY_ACK_WINDOW_MS}::double precision / 1000)
                           AND s.store = 1 AND s.acknowledged_at IS NULL AND s.user_id IS NOT NULL
                           AND ((s.kind = 1 AND s.state IN (2, 3, 4)) OR (s.kind = 2 AND s.state = 12))
                         LIMIT ${ALERT_PLAY_UNACKED_CAP}) u) AS play_unacked,
               (SELECT jsonb_build_object('reports', count(w.id) FILTER (WHERE w.report), 'letters', count(w.id) FILTER (WHERE NOT w.report),
                                          'newest_ms', ${msOf(sql`id_time(max(w.id))`)})
                  FROM ((SELECT r.id, true AS report FROM reports r
                          WHERE r.status IN (1, 2) AND r.status = 1 AND r.assigned_to IS NULL AND r.reason IN (6, 8)
                          ORDER BY r.priority DESC, r.id LIMIT ${ALERT_DANGER_CAP})
                        UNION ALL
                        (SELECT s.id, false FROM support_tickets s
                          WHERE s.status = 1 AND s.assigned_to IS NULL AND s.category = 3 AND s.first_response_at IS NULL
                          ORDER BY s.due_at, s.id LIMIT ${ALERT_DANGER_CAP})) w) AS danger,
               current_setting('autovacuum_freeze_max_age')::bigint::text AS freeze_max_age
          FROM (SELECT 1) one
          LEFT JOIN LATERAL (SELECT r.outcome, r.finished_at FROM backup_runs r ORDER BY r.finished_at DESC, r.id DESC LIMIT 1) n ON true`,
  );
  const row = alertReadsRow.parse(raw);
  return {
    newestBackup: row.newest_outcome === null || row.newest_finished_ms === null ? null : { outcome: row.newest_outcome, finishedMs: row.newest_finished_ms },
    lastDoneMs: row.last_done_ms,
    oldestBackupMs: row.oldest_backup_ms,
    ahead: row.ahead.map((a) => ({ parent: a.parent, ahead: a.ahead, xidAge: a.xid_age, lateMs: a.late_ms })),
    newestDrill: row.drill === null ? null : { outcome: row.drill.outcome, finishedMs: row.drill.finished_ms },
    playUnacknowledged: row.play_unacked,
    freezeMaxAge: row.freeze_max_age,
    danger: { reports: row.danger.reports, letters: row.danger.letters, newestMs: row.danger.newest_ms },
  };
});

// ─── The role editor ───────────────────────────────────────────────────────

export interface AdminRoleLocked {
  id: number;
  key: string;
  names: Record<string, string>;
  /** Every stored grant, sorted (also those this build does not know). */
  grants: string[];
  /** The role keys of every admin holding the role (disabled ones too), each sorted. */
  holders: string[][];
}

const lockedRow = z.object({
  id: z.number().int(),
  key: z.string(),
  names: z.record(z.string(), z.unknown()),
  grants: z.array(z.string()),
  holders: z.array(z.array(z.string())),
});

/*
 * The row lock in a statement of its own, then the grants and holders in the
 * next one. Read in the locking statement itself they would be stale after a
 * wait for the lock: READ COMMITTED fetches the locked row again, but its
 * subqueries keep the snapshot taken before the wait, so a second save would
 * check (and audit) the grants as they were before the first one committed.
 */

/** The role, its grants and its holders' roles, the role's row locked until the transaction ends; null when there is none. */
export const adminRoleForUpdate = defineQuery({ name: 'system.roleForUpdate', statements: 2 }, async (tx, key: string): Promise<AdminRoleLocked | null> => {
  const locked = await maybeOne<{ id: number }>(tx, sql`SELECT r.id::integer AS id FROM admin_roles r WHERE r.key = ${key}::text FOR UPDATE`);
  if (!locked) return null;
  const row = await maybeOne(
    tx,
    sql`SELECT r.id::integer AS id, r.key, r.names,
               ARRAY(SELECT p.permission FROM admin_role_permissions p WHERE p.role_id = r.id ORDER BY p.permission) AS grants,
               coalesce((SELECT jsonb_agg(h.roles)
                           FROM (SELECT array_agg(o.key ORDER BY o.key) AS roles
                                   FROM admin_user_roles ur
                                   JOIN admin_user_roles other ON other.admin_id = ur.admin_id
                                   JOIN admin_roles o ON o.id = other.role_id
                                  WHERE ur.role_id = r.id
                                  GROUP BY ur.admin_id) h), '[]'::jsonb) AS holders
          FROM admin_roles r
         WHERE r.id = ${Number(locked.id)}::smallint`,
  );
  if (!row) return null;
  const parsed = lockedRow.parse(row);
  const names = Object.fromEntries(Object.entries(parsed.names).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return { ...parsed, names };
});

export interface RoleGrantsChange {
  added: string[];
  removed: string[];
}

/**
 * Makes the role's grants exactly `grants`: the others are deleted, the
 * missing ones inserted (rows already there are left alone, so the rule
 * trigger checks only what is new).
 */
export const adminRoleSetGrants = defineQuery(
  { name: 'system.roleSetGrants', statements: 1 },
  async (tx, roleId: number, grants: readonly string[]): Promise<RoleGrantsChange> => {
    const row = await one<{ removed: string[]; added: string[] }>(
      tx,
      sql`WITH gone AS (
            DELETE FROM admin_role_permissions
             WHERE role_id = ${roleId}::smallint AND permission <> ALL (${grants}::text[])
         RETURNING permission
          ), added AS (
            INSERT INTO admin_role_permissions (role_id, permission)
            SELECT ${roleId}::smallint, g
              FROM unnest(${grants}::text[]) g
             WHERE NOT EXISTS (SELECT 1 FROM admin_role_permissions p WHERE p.role_id = ${roleId}::smallint AND p.permission = g)
            ON CONFLICT DO NOTHING
         RETURNING permission
          )
          SELECT ARRAY(SELECT permission FROM gone ORDER BY 1) AS removed,
                 ARRAY(SELECT permission FROM added ORDER BY 1) AS added`,
    );
    return { added: row.added, removed: row.removed };
  },
);

export interface RoleHolderSignOut {
  sessionIds: string[];
  /** Distinct admins whose sessions ended. */
  admins: number;
}

/** Ends every live (unexpired, unrevoked) session of every holder of the role (but `exceptAdminId`'s). */
export const adminRevokeRoleHolderSessions = defineQuery(
  { name: 'system.roleSignOut', statements: 1 },
  async (tx, roleId: number, reason: number, exceptAdminId: number): Promise<RoleHolderSignOut> => {
    const rows = await many<{ id: string; admin_id: number }>(
      tx,
      sql`UPDATE admin_sessions s
             SET revoked_at = now(), revoke_reason = ${reason}::smallint
            FROM admin_user_roles ur
           WHERE ur.role_id = ${roleId}::smallint
             AND s.admin_id = ur.admin_id
             AND s.admin_id <> ${exceptAdminId}::integer
             AND s.revoked_at IS NULL
             AND s.expires_at > now()
       RETURNING s.id::text AS id, s.admin_id`,
    );
    return { sessionIds: rows.map((r) => r.id), admins: new Set(rows.map((r) => Number(r.admin_id))).size };
  },
);

export interface RoleHolders {
  key: string;
  /** Enabled admins holding the role. */
  admins: number;
}

/** How many enabled admins hold each role, in role id order. */
export const adminRoleHolders = defineQuery({ name: 'system.roleHolders', statements: 1 }, async (db): Promise<RoleHolders[]> => {
  const rows = await many<{ key: string; admins: number }>(
    db,
    sql`SELECT r.key, count(u.id)::integer AS admins
          FROM admin_roles r
          LEFT JOIN admin_user_roles ur ON ur.role_id = r.id
          LEFT JOIN admin_users u ON u.id = ur.admin_id AND u.disabled_at IS NULL
         GROUP BY r.id
         ORDER BY r.id`,
  );
  return rows.map((r) => ({ key: r.key, admins: Number(r.admins) }));
});
