import { z } from 'zod';
import { hasSqlState, SqlState } from '../errors.js';
import { many, one, sql } from '../query.js';
import { adminIdText, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The storage pool's data (migration 0042): the worker's view of the
 * members, the deletion ledger's three statements per batch (claim, settle,
 * heads), the tick's two statements, re-copy requests, the narrow writers
 * and the one statement that tells a copy, walk or repair what a photo is.
 *
 * Codes stay codes here (kind, preset, status, copies, place roles, delete
 * errors: `@app/shared` codes.ts); ids are decimal text; times epoch ms.
 * Every statement is keyed by a primary key or the targets' (member_id,
 * not_before) / (photo_id) indexes. None of these runs on an app request
 * path; the ledger itself is written by the SQL that deletes, rejects or
 * hides (deletePhoto, account_purge_photos, photo_decide, the users trigger).
 */

const id = adminIdText;

// ─── The worker's view ────────────────────────────────────────────────────

const placeRow = z.object({ place: z.string().regex(/^[0-9a-f]{64}$/), role: z.number().int().min(1).max(3) });

/** A member as the worker loads it: sealed secrets and data key included (opened only by the worker). */
export interface StorageMemberRow {
  id: number;
  /** storage_members.kind: 1 s3, 2 ftp. */
  kind: number;
  /** 1 generic, 2 r2, 3 arvan, 4 minio. */
  preset: number;
  /** 1 off, 2 on, 3 emptying, 5 abandoned (removed members are never loaded). */
  status: number;
  everOn: boolean;
  name: string;
  location: Record<string, unknown>;
  encrypt: boolean;
  /** 1 all sizes, 2 largest only. */
  copies: number;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  secrets: Buffer | null;
  dataKey: Buffer | null;
  copiesUntilMs: number | null;
  updatedAtMs: number;
  mark: string | null;
  markSeenVersion: string | null;
  placesHash: string | null;
  certPem: string | null;
  testedVersion: string | null;
  /** A mark a Test began to write but has not recorded (`last_test.pendingMark`, while `mark` is NULL): its own. */
  pendingMark: string | null;
  places: z.infer<typeof placeRow>[];
  /** storage_members.backups: database backup files are copied to it while it is on. */
  backups: boolean;
}

export interface StoragePoolRows {
  deploymentId: string;
  primaryId: number;
  rev: number;
  members: StorageMemberRow[];
  /** The marks recorded for removed members: ours, but no member's any more (a store removed without being emptied may still hold one). */
  releasedMarks: string[];
}

interface MemberDbRow {
  id: number;
  kind: number;
  preset: number;
  status: number;
  ever_on: boolean;
  name: string;
  location: Record<string, unknown>;
  encrypt: boolean;
  copies: number;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  secrets: Buffer | null;
  data_key: Buffer | null;
  copies_until_ms: string | null;
  updated_at_ms: string;
  mark: string | null;
  mark_seen_version: string | null;
  places_hash: string | null;
  cert_pem: string | null;
  tested_version: string | null;
  pending_mark: string | null;
  places: unknown;
  backups: boolean;
  released_marks: unknown;
  deployment_id: string;
  primary_id: number;
  rev: string;
}

/**
 * `storage.config`: everything the worker builds its view from, in one
 * statement: the pool and every member that is not removed, with sealed
 * secrets, data key, places, mark, pinned certificate and tested version.
 * Never on the API's side (its snapshot block has no secret).
 */
export const storageConfig = defineQuery({ name: 'storage.config', statements: 1 }, async (db): Promise<StoragePoolRows> => {
  const rows = await many<MemberDbRow>(
    db,
    sql`
SELECT m.id, m.kind, m.preset, m.status, m.ever_on, m.name, m.location, m.encrypt, m.copies, m.settings, m.fingerprints,
       m.secrets, m.data_key, m.backups, ${msOf(sql`m.copies_until`)} AS copies_until_ms, ${msOf(sql`m.updated_at`)} AS updated_at_ms,
       s.mark, s.mark_seen_version, s.places_hash, s.cert_pem, s.tested_version,
       CASE WHEN s.mark IS NULL THEN s.last_test->>'pendingMark' END AS pending_mark,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('place', pl.place, 'role', pl.role) ORDER BY pl.role, pl.place), '[]'::jsonb)
          FROM storage_places pl WHERE pl.member_id = m.id) AS places,
       (SELECT coalesce(jsonb_agg(DISTINCT k.mark ORDER BY k.mark), '[]'::jsonb)
          FROM storage_members r JOIN storage_member_state x ON x.member_id = r.id,
               LATERAL (VALUES (x.mark), (x.last_test->>'pendingMark')) k(mark)
         WHERE r.status = 4 AND k.mark ~ '^[0-9a-f]{32}$') AS released_marks,
       p.deployment_id, p.primary_id, p.rev
  FROM storage_pool p
  JOIN storage_members m ON m.status <> 4
  LEFT JOIN storage_member_state s ON s.member_id = m.id
 WHERE p.id = 1
 ORDER BY m.id`,
  );
  const first = rows[0];
  if (!first) throw new Error('storage.config: the pool row or member 0 is missing');
  return {
    deploymentId: first.deployment_id,
    primaryId: first.primary_id,
    rev: Number(first.rev),
    releasedMarks: z.array(z.string()).parse(first.released_marks),
    members: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      preset: row.preset,
      status: row.status,
      everOn: row.ever_on,
      name: row.name,
      location: row.location,
      encrypt: row.encrypt,
      copies: row.copies,
      settings: row.settings,
      fingerprints: row.fingerprints,
      secrets: row.secrets,
      dataKey: row.data_key,
      copiesUntilMs: row.copies_until_ms === null ? null : Number(row.copies_until_ms),
      updatedAtMs: Number(row.updated_at_ms),
      mark: row.mark,
      markSeenVersion: row.mark_seen_version,
      placesHash: row.places_hash,
      certPem: row.cert_pem,
      testedVersion: row.tested_version,
      pendingMark: row.pending_mark !== null && /^[0-9a-f]{32}$/.test(row.pending_mark) ? row.pending_mark : null,
      places: z.array(placeRow).parse(row.places),
      backups: row.backups,
    })),
  };
});

// ─── Database backup copies (migration 0068) ──────────────────────────────

export interface StorageBackupCopy {
  memberId: number;
  /** The file name only (`<database>-<yyyymmdd>T<hhmmss>Z.dump.gpg`). */
  file: string;
  sizeBytes: number;
}

/** `storage.backupCopies`: the backup copies recorded on these members, by member and file. */
export const storageBackupCopies = defineQuery({ name: 'storage.backupCopies', statements: 1 }, async (db, memberIds: readonly number[]): Promise<StorageBackupCopy[]> => {
  if (memberIds.length === 0) return [];
  const rows = await many<{ member_id: number; file: string; size_bytes: string }>(
    db,
    sql`SELECT c.member_id, c.file, c.size_bytes::text AS size_bytes
          FROM storage_backup_copies c
         WHERE c.member_id = ANY(${[...memberIds]}::smallint[])
         ORDER BY c.member_id, c.file`,
  );
  return rows.map((r) => ({ memberId: r.member_id, file: r.file, sizeBytes: Number(r.size_bytes) }));
});

/**
 * `storage.backupCopied`: a copy proven whole on a member (written again with its size when the file was copied once
 * more), while the member is on or off, marked or not, so the prune ages out a copy whose member was turned off or
 * unmarked during its upload. Emptying, removed and abandoned members refuse it (their copies go with the empty walk,
 * or stay with an abandoned store). The member's row is read `FOR SHARE`: a turn-off or an empty committing meanwhile
 * waits for this statement, or this statement waits for it and reads its outcome. Returns whether it was written.
 */
export const storageBackupCopied = defineQuery({ name: 'storage.backupCopied', statements: 1 }, async (db, copy: StorageBackupCopy): Promise<boolean> => {
  const rows = await many<{ member_id: number }>(
    db,
    sql`INSERT INTO storage_backup_copies (member_id, file, size_bytes)
        SELECT m.id, ${copy.file}, ${copy.sizeBytes}::bigint
          FROM storage_members m
         WHERE m.id = ${copy.memberId}::smallint AND m.status IN (1, 2)
           FOR SHARE OF m
        ON CONFLICT (member_id, file) DO UPDATE SET size_bytes = EXCLUDED.size_bytes, copied_at = now()
        RETURNING member_id`,
  );
  return rows.length > 0;
});

/** `storage.backupTakes`: whether a member takes new backup copies now (on and marked), read before each file is started. */
export const storageBackupTakes = defineQuery({ name: 'storage.backupTakes', statements: 1 }, async (db, memberId: number): Promise<boolean> => {
  const rows = await many<{ id: number }>(db, sql`SELECT m.id FROM storage_members m WHERE m.id = ${memberId}::smallint AND m.status = 2 AND m.backups`);
  return rows.length > 0;
});

/** `storage.backupForget`: the rows of copies whose delete was proven. Returns how many went. */
export const storageBackupForget = defineQuery({ name: 'storage.backupForget', statements: 1 }, async (db, memberId: number, files: readonly string[]): Promise<number> => {
  if (files.length === 0) return 0;
  const rows = await many<{ file: string }>(
    db,
    sql`DELETE FROM storage_backup_copies WHERE member_id = ${memberId}::smallint AND file = ANY(${[...files]}::text[]) RETURNING file`,
  );
  return rows.length;
});

// ─── The ledger's writers ─────────────────────────────────────────────────

export interface StorageLedgerPhoto {
  photoId: string;
  blobVer: number;
  /** `{size: hex}` of the primary's variants (a held head's record); `{}` when the primary held none. */
  sha256?: Record<string, string>;
}

/**
 * `storage_ledger_add` from the worker: the photo/delete job under a legal
 * hold (kind 1, with the SHA-256 of the primary's variants it read), and
 * delete jobs queued before the ledger existed. Idempotent. Returns the
 * targets written.
 */
export const storageLedgerAdd = defineQuery(
  { name: 'storage.ledgerAdd', statements: 1 },
  async (db, kind: 1 | 2, userId: string, photos: readonly StorageLedgerPhoto[]): Promise<number> => {
    if (photos.length === 0) return 0;
    const hashes = photos.some((p) => p.sha256 !== undefined) ? photos.map((p) => (p.sha256 === undefined ? null : JSON.stringify(p.sha256))) : null;
    const row = await one<{ n: number }>(
      db,
      sql`SELECT storage_ledger_add(${kind}::smallint, ${userId}::bigint, ${photos.map((p) => p.photoId)}::bigint[],
                                    ${photos.map((p) => p.blobVer)}::smallint[], ${hashes}::jsonb[]) AS n`,
    );
    return row.n;
  },
);

/** storage_member_state.walk_reason codes (`storageWalkReason`). */
export type StorageWalkReasonCode = 1 | 2 | 3 | 4;

/**
 * `storage_mark_dirty`: only a full sync walk can repair these members (an
 * enqueue of copies that failed, a repair set over its cap or lost). The one
 * statement of those failure paths.
 */
export const storageMarkDirty = defineQuery(
  { name: 'storage.markDirty', statements: 1 },
  async (db, memberIds: readonly number[], reason: StorageWalkReasonCode): Promise<number> => {
    if (memberIds.length === 0) return 0;
    const row = await one<{ n: number }>(db, sql`SELECT storage_mark_dirty(${[...memberIds]}::smallint[], ${reason}::smallint) AS n`);
    return row.n;
  },
);

// ─── A delete batch: claim, settle, heads ─────────────────────────────────

export interface StorageClaimedTarget {
  photoId: string;
  blobVer: number;
  /** 1 gone, 2 rejected or hidden. */
  kind: 1 | 2;
  /** A hold names the person (only ever true for kind 2 here: held kind 1 is deferred). */
  held: boolean;
  /** The head has no SHA-256 record yet (a held one gets it read from the primary in this run). */
  unhashed: boolean;
}

export interface StorageClaim {
  /** Leased for 5 minutes: act on these now. */
  act: StorageClaimedTarget[];
  /** Kind-2 targets of a photo served again: removed (their heads go in the heads statement). */
  dropped: string[];
  /** Held kind-1 targets moved a day ahead without an attempt. */
  deferred: number;
}

const claimRow = z.object({
  step: z.enum(['act', 'dropped', 'deferred']),
  photo_id: id,
  blob_ver: z.number().int().positive().nullable(),
  kind: z.number().int().min(1).max(2).nullable(),
  held: z.boolean().nullable(),
  unhashed: z.boolean().nullable(),
});

/**
 * Statement 1 of 3: at most `limit` due targets of one member (`FOR UPDATE
 * SKIP LOCKED`), with the head, the hold and the photo's served state. Held
 * kind-1 targets go a day ahead (no attempt counted); kind-2 targets of a
 * photo served again are dropped; every other claimed target is leased 5
 * minutes (past the 2-minute run deadline), so a concurrent claim skips it
 * and a crashed run's targets come back by themselves. `kinds` limits the
 * claim to targets of those kinds (the others are neither claimed, leased,
 * dropped nor deferred: they stay due).
 */
export const storageDeleteClaim = defineQuery(
  { name: 'storage.deleteClaim', statements: 1 },
  async (db, memberId: number, limit: number, options: { kinds?: readonly (1 | 2)[] | undefined } = {}): Promise<StorageClaim> => {
    const kinds = options.kinds ?? [1, 2];
    const rows = await many(
      db,
      sql`
WITH due AS (
  SELECT t.member_id, t.photo_id, d.blob_ver, d.kind, d.sha256 IS NULL AS unhashed,
         (d.user_id IS NOT NULL AND legal_hold_active(d.user_id, NULL)) AS held,
         coalesce(storage_served(p.status, p.width, p.mod_flags, u.status), false) AS served
    FROM storage_delete_targets t
    JOIN storage_deletes d ON d.photo_id = t.photo_id
    LEFT JOIN photos p ON p.id = t.photo_id
    LEFT JOIN users u ON u.id = p.user_id
   WHERE t.member_id = ${memberId}::smallint AND t.not_before <= now() AND d.kind = ANY (${[...kinds]}::smallint[])
   ORDER BY t.not_before
   LIMIT ${limit}::integer
     FOR UPDATE OF t SKIP LOCKED
), deferred AS (
  UPDATE storage_delete_targets t SET not_before = now() + interval '1 day'
    FROM due WHERE due.held AND due.kind = 1
     AND t.member_id = due.member_id AND t.photo_id = due.photo_id
  RETURNING t.photo_id
), dropped AS (
  DELETE FROM storage_delete_targets t USING due
   WHERE due.kind = 2 AND due.served
     AND t.member_id = due.member_id AND t.photo_id = due.photo_id
  RETURNING t.photo_id
), leased AS (
  UPDATE storage_delete_targets t SET not_before = now() + interval '5 minutes'
    FROM due WHERE NOT (due.held AND due.kind = 1) AND NOT (due.kind = 2 AND due.served)
     AND t.member_id = due.member_id AND t.photo_id = due.photo_id
  RETURNING t.photo_id
)
SELECT 'act' AS step, due.photo_id::text AS photo_id, due.blob_ver, due.kind, due.held, due.unhashed
  FROM due JOIN leased USING (photo_id)
UNION ALL
SELECT 'dropped', photo_id::text, NULL, NULL, NULL, NULL FROM dropped
UNION ALL
SELECT 'deferred', photo_id::text, NULL, NULL, NULL, NULL FROM deferred`,
    );
    const claim: StorageClaim = { act: [], dropped: [], deferred: 0 };
    for (const raw of rows) {
      const row = claimRow.parse(raw);
      if (row.step === 'dropped') claim.dropped.push(row.photo_id);
      else if (row.step === 'deferred') claim.deferred += 1;
      else
        claim.act.push({
          photoId: row.photo_id,
          blobVer: row.blob_ver ?? 1,
          kind: row.kind === 2 ? 2 : 1,
          held: row.held === true,
          unhashed: row.unhashed === true,
        });
    }
    return claim;
  },
);

export interface StorageSettleInput {
  /** Targets whose absence was proven (D14). */
  proven: readonly string[];
  /** Targets not proven, with why (`storageDeleteError` codes 1-13): backed off. */
  failed: readonly { photoId: string; error: number }[];
  /** Held kind-2 targets whose primary copy is missing: a day ahead, no attempt counted. */
  heldMissing: readonly string[];
  /** SHA-256 records of held heads read in this batch (kept where one exists). */
  hashes: readonly { photoId: string; sha256: Record<string, string> }[];
}

export interface StorageSettled {
  proven: number;
  failed: number;
  heldMissing: number;
  hashed: number;
  /** The member's earliest open target after this settle (the chain's next wake), or null when none is left. */
  nextAtMs: number | null;
}

/**
 * Statement 2 of 3, one CTE: removes the proven targets, backs off the
 * others (`attempts + 1`, `not_before = now() + least(2^attempts minutes,
 * 6 h)`, the error's code), moves held kind-2 targets whose primary copy is
 * missing a day ahead without an attempt, records SHA-256s on held heads
 * that had none, and returns the member's earliest `not_before`.
 */
export const storageDeleteSettle = defineQuery(
  { name: 'storage.deleteSettle', statements: 1 },
  async (db, memberId: number, input: StorageSettleInput): Promise<StorageSettled> => {
    const touched = [...input.proven, ...input.failed.map((f) => f.photoId), ...input.heldMissing];
    const row = await one<{ proven: number; failed: number; held_missing: number; hashed: number; next_at_ms: string | null }>(
      db,
      sql`
WITH proven AS (
  DELETE FROM storage_delete_targets t
   WHERE t.member_id = ${memberId}::smallint AND t.photo_id = ANY (${[...input.proven]}::bigint[])
  RETURNING t.photo_id
), failed AS (
  UPDATE storage_delete_targets t
     SET attempts = t.attempts + 1,
         not_before = now() + least(make_interval(mins => power(2, least(t.attempts + 1, 9))::integer), interval '6 hours'),
         last_error = f.code
    FROM unnest(${input.failed.map((f) => f.photoId)}::bigint[], ${input.failed.map((f) => f.error)}::smallint[]) AS f(photo_id, code)
   WHERE t.member_id = ${memberId}::smallint AND t.photo_id = f.photo_id
  RETURNING t.photo_id, t.not_before
), waiting AS (
  UPDATE storage_delete_targets t SET not_before = now() + interval '1 day'
   WHERE t.member_id = ${memberId}::smallint AND t.photo_id = ANY (${[...input.heldMissing]}::bigint[])
  RETURNING t.photo_id, t.not_before
), hashed AS (
  UPDATE storage_deletes d SET sha256 = coalesce(d.sha256, h.sha256)
    FROM unnest(${input.hashes.map((h) => h.photoId)}::bigint[], ${input.hashes.map((h) => JSON.stringify(h.sha256))}::jsonb[]) AS h(photo_id, sha256)
   WHERE d.photo_id = h.photo_id AND d.sha256 IS NULL
  RETURNING d.photo_id
), next AS (
  SELECT min(x.not_before) AS at FROM (
    (SELECT t.not_before FROM storage_delete_targets t
      WHERE t.member_id = ${memberId}::smallint AND t.photo_id <> ALL (${touched}::bigint[])
      ORDER BY t.not_before LIMIT 1)
    UNION ALL SELECT not_before FROM failed
    UNION ALL SELECT not_before FROM waiting
  ) x
)
SELECT (SELECT count(photo_id)::integer FROM proven) AS proven,
       (SELECT count(photo_id)::integer FROM failed) AS failed,
       (SELECT count(photo_id)::integer FROM waiting) AS held_missing,
       (SELECT count(photo_id)::integer FROM hashed) AS hashed,
       (SELECT ${msOf(sql`at`)} FROM next) AS next_at_ms`,
    );
    return {
      proven: row.proven,
      failed: row.failed,
      heldMissing: row.held_missing,
      hashed: row.hashed,
      nextAtMs: row.next_at_ms === null ? null : Number(row.next_at_ms),
    };
  },
);

/**
 * Statement 3 of 3, run alone after the settle committed (a new snapshot, so
 * it sees the removed targets): deletes the heads of `photoIds` that no
 * target refers to. A target that `storage_ledger_add` wrote meanwhile makes
 * the foreign key refuse it (23503): nothing is deleted (`null`) and the
 * heads stay for the next batch or the tick. Never inside a transaction the
 * caller goes on using (the refusal ends it).
 */
export const storageDeleteHeads = defineQuery(
  { name: 'storage.deleteHeads', statements: 1 },
  async (db, photoIds: readonly string[]): Promise<number | null> => {
    if (photoIds.length === 0) return 0;
    try {
      const rows = await many(
        db,
        sql`
DELETE FROM storage_deletes d
 WHERE d.photo_id = ANY (${[...photoIds]}::bigint[])
   AND NOT EXISTS (SELECT 1 FROM storage_delete_targets t WHERE t.photo_id = d.photo_id)
RETURNING d.photo_id`,
      );
      return rows.length;
    } catch (error) {
      if (hasSqlState(error, SqlState.foreignKeyViolation)) return null;
      throw error;
    }
  },
);

// ─── The tick ─────────────────────────────────────────────────────────────

export interface StorageTickMember {
  id: number;
  status: number;
  everOn: boolean;
  encrypt: boolean;
  /** The earliest open target (due when not later than now), or null. */
  nextAtMs: number | null;
  /** Open targets. */
  open: number;
  /** Open targets of heads a hold names. */
  held: number;
  /** The oldest head among the open targets no hold names (the escalation's age), or null. */
  oldestMs: number | null;
  dirtyAtMs: number | null;
  walkNeededAtMs: number | null;
  syncedAtMs: number | null;
}

export interface StorageTick {
  members: StorageTickMember[];
  /** A re-copy request is due. */
  recopyDue: boolean;
  /** Targets of removed members deleted (written while a remove committed). */
  removedTargets: number;
  /** Heads whose person was unlinked (owed only to abandoned or retired stores, no hold). */
  unlinked: number;
  /** Targets of crypto-shredded members deleted (written while the abandon committed). */
  shreddedTargets: number;
  /** `storage_pool.rev`: a process whose view is older reads the pool again (a missed `cfg:v` move). */
  poolRev: number;
  /** Where the next tick's unlink page starts (`user_id`, `photo_id` of the last head read; null: from the start). */
  unlinkCursor: { userId: string; photoId: string } | null;
  nowMs: number;
}

const tickRow = z.object({
  id: z.number().int().nonnegative(),
  status: z.number().int().min(1).max(5),
  ever_on: z.boolean(),
  encrypt: z.boolean(),
  next_at_ms: z.coerce.number().int().nullable(),
  open: z.coerce.number().int().nonnegative(),
  held: z.coerce.number().int().nonnegative(),
  oldest_ms: z.coerce.number().int().nullable(),
  dirty_at_ms: z.coerce.number().int().nullable(),
  walk_needed_at_ms: z.coerce.number().int().nullable(),
  synced_at_ms: z.coerce.number().int().nullable(),
  recopy_due: z.boolean(),
  removed_targets: z.coerce.number().int().nonnegative(),
  shredded_targets: z.coerce.number().int().nonnegative(),
  pool_rev: z.coerce.number().int().nonnegative(),
  unlinked: z.coerce.number().int().nonnegative(),
  unlink_user: z.string().regex(/^[0-9]{1,20}$/).nullable(),
  unlink_photo: z.string().regex(/^[0-9]{1,20}$/).nullable(),
  now_ms: z.coerce.number().int(),
});

/** Heads the tick's unlink pass reads per tick (an index range of `storage_deletes_user_idx`). */
export const STORAGE_UNLINK_PAGE = 2_000;
/** The open-target count of a member is counted up to this (an index-only range), like the page's. */
const TICK_OPEN_CAP = 100_000;

/**
 * The tick's statement 1 (every 10 minutes): per member that is not
 * removed, its open targets (earliest, a capped count, held count, the oldest
 * one no hold names) and its walk state; whether a re-copy request is due;
 * and, in the same statement, the targets of removed and crypto-shredded
 * members are deleted, and one page of heads (`storage_deletes_user_idx`,
 * from `unlinkAfter`) is read for heads owed only to abandoned or retired
 * members of a person no hold names, which lose their user id. Every
 * per-member figure is an index range (`due`, `age`, the holds through
 * `storage_deletes_user_idx`), never a scan of a member's targets; holds are
 * read once (their partial index). The unlink pass runs only while an
 * abandoned or retired member exists.
 */
/** What the lanes saw of a member since the last tick (`st:hl:<id>`): its last success and the first failure after it. */
export interface StorageHealthInput {
  memberId: number;
  okAtMs: number | null;
  okVersion: string | null;
  failAtMs: number | null;
}

export const storageTick = defineQuery(
  { name: 'storage.tick', statements: 1 },
  async (db, health: readonly StorageHealthInput[] = [], unlinkAfter: { userId: string; photoId: string } | null = null): Promise<StorageTick> => {
    const rows = await many(
      db,
      sql`
WITH health AS (
  UPDATE storage_member_state s
     SET last_ok_at = CASE WHEN h.ok_at IS NOT NULL AND (s.last_ok_at IS NULL OR s.last_ok_at < h.ok_at) THEN h.ok_at ELSE s.last_ok_at END,
         ok_settings_version = CASE WHEN h.ok_at IS NOT NULL AND h.ok_version IS NOT NULL AND (s.last_ok_at IS NULL OR s.last_ok_at < h.ok_at)
                                    THEN h.ok_version ELSE s.ok_settings_version END,
         failing_since = CASE WHEN h.fail_at IS NOT NULL AND (h.ok_at IS NULL OR h.fail_at > h.ok_at) AND (s.last_ok_at IS NULL OR h.fail_at > s.last_ok_at)
                              THEN coalesce(s.failing_since, h.fail_at)
                              WHEN h.ok_at IS NOT NULL AND (s.failing_since IS NULL OR h.ok_at > s.failing_since) THEN NULL
                              ELSE s.failing_since END,
         updated_at = now()
    FROM unnest(${health.map((h) => h.memberId)}::smallint[],
                ${health.map((h) => (h.okAtMs === null ? null : new Date(h.okAtMs).toISOString()))}::timestamptz[],
                ${health.map((h) => h.okVersion)}::text[],
                ${health.map((h) => (h.failAtMs === null ? null : new Date(h.failAtMs).toISOString()))}::timestamptz[]) AS h(member_id, ok_at, ok_version, fail_at)
   WHERE s.member_id = h.member_id
  RETURNING s.member_id
), held AS (
  SELECT DISTINCT h.user_id FROM legal_holds h WHERE h.released_at IS NULL AND h.user_id IS NOT NULL
), removed AS (
  DELETE FROM storage_delete_targets t USING storage_members m
   WHERE m.id = t.member_id AND m.status = 4
  RETURNING t.photo_id
), shredded AS (
  DELETE FROM storage_delete_targets t USING storage_members m
   WHERE m.id = t.member_id AND m.status = 5 AND m.encrypt AND m.data_key IS NULL
  RETURNING t.photo_id
), page AS (
  SELECT c.photo_id, c.user_id FROM storage_deletes c
   WHERE c.user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM storage_members x WHERE x.status = 5)
     AND (c.user_id, c.photo_id) > (${unlinkAfter?.userId ?? '0'}::bigint, ${unlinkAfter?.photoId ?? '0'}::bigint)
   ORDER BY c.user_id, c.photo_id
   LIMIT ${STORAGE_UNLINK_PAGE}::integer
), unlinked AS (
  UPDATE storage_deletes d SET user_id = NULL
    FROM page
   WHERE d.photo_id = page.photo_id
     AND NOT EXISTS (SELECT 1 FROM held WHERE held.user_id = page.user_id)
     AND EXISTS (SELECT 1 FROM storage_delete_targets t JOIN storage_members m ON m.id = t.member_id WHERE t.photo_id = d.photo_id AND m.status = 5)
     AND NOT EXISTS (SELECT 1 FROM storage_delete_targets t JOIN storage_members m ON m.id = t.member_id
                      WHERE t.photo_id = d.photo_id AND m.status NOT IN (4, 5))
  RETURNING d.photo_id
), page_end AS (
  SELECT p.user_id, p.photo_id FROM page p ORDER BY p.user_id DESC, p.photo_id DESC LIMIT 1
)
SELECT m.id, m.status, m.ever_on, m.encrypt,
       ${msOf(sql`(SELECT t.not_before FROM storage_delete_targets t WHERE t.member_id = m.id ORDER BY t.not_before LIMIT 1)`)} AS next_at_ms,
       (SELECT count(c.one) FROM (SELECT 1 AS one FROM storage_delete_targets t WHERE t.member_id = m.id LIMIT ${TICK_OPEN_CAP}::integer) c) AS open,
       (SELECT count(t.photo_id) FROM held h JOIN storage_deletes d ON d.user_id = h.user_id
          JOIN storage_delete_targets t ON t.photo_id = d.photo_id AND t.member_id = m.id) AS held,
       ${msOf(sql`(SELECT t.created_at FROM storage_delete_targets t JOIN storage_deletes d ON d.photo_id = t.photo_id
                    WHERE t.member_id = m.id AND NOT EXISTS (SELECT 1 FROM held h WHERE h.user_id = d.user_id)
                    ORDER BY t.created_at LIMIT 1)`)} AS oldest_ms,
       ${msOf(sql`s.dirty_at`)} AS dirty_at_ms, ${msOf(sql`s.walk_needed_at`)} AS walk_needed_at_ms, ${msOf(sql`s.synced_at`)} AS synced_at_ms,
       EXISTS (SELECT 1 FROM storage_recopy r WHERE r.not_before <= now()) AS recopy_due,
       (SELECT count(photo_id) FROM removed) AS removed_targets,
       (SELECT count(photo_id) FROM shredded) AS shredded_targets,
       (SELECT p.rev FROM storage_pool p WHERE p.id = 1) AS pool_rev,
       (SELECT count(photo_id) FROM unlinked) AS unlinked,
       (SELECT count(member_id) FROM health) AS healthy,
       (SELECT CASE WHEN (SELECT count(photo_id) FROM page) >= ${STORAGE_UNLINK_PAGE}::integer THEN user_id::text END FROM page_end) AS unlink_user,
       (SELECT CASE WHEN (SELECT count(photo_id) FROM page) >= ${STORAGE_UNLINK_PAGE}::integer THEN photo_id::text END FROM page_end) AS unlink_photo,
       ${msOf(sql`now()`)} AS now_ms
  FROM storage_members m
  LEFT JOIN storage_member_state s ON s.member_id = m.id
 WHERE m.status <> 4
 ORDER BY m.id`,
    );
    const parsed = rows.map((raw) => tickRow.parse(raw));
    const first = parsed[0];
    return {
      members: parsed.map((row) => ({
        id: row.id,
        status: row.status,
        everOn: row.ever_on,
        encrypt: row.encrypt,
        nextAtMs: row.next_at_ms,
        open: row.open,
        held: row.held,
        oldestMs: row.oldest_ms,
        dirtyAtMs: row.dirty_at_ms,
        walkNeededAtMs: row.walk_needed_at_ms,
        syncedAtMs: row.synced_at_ms,
      })),
      recopyDue: first?.recopy_due ?? false,
      removedTargets: first?.removed_targets ?? 0,
      shreddedTargets: first?.shredded_targets ?? 0,
      poolRev: first?.pool_rev ?? 0,
      unlinked: first?.unlinked ?? 0,
      unlinkCursor: first?.unlink_user && first.unlink_photo ? { userId: first.unlink_user, photoId: first.unlink_photo } : null,
      nowMs: first?.now_ms ?? Date.now(),
    };
  },
);

/**
 * The tick's statement 2: up to `limit` heads that no target refers to are
 * deleted (heads whose last target was proven when the batch's heads
 * statement was refused, kind-2 heads every member was excluded from,
 * targets of removed members). A 23503 (a target written meanwhile) drops
 * the statement until the next tick: `null`.
 */
export const storageTickHeads = defineQuery(
  { name: 'storage.tickHeads', statements: 1 },
  async (db, limit = 1_000): Promise<number | null> => {
    try {
      const rows = await many(
        db,
        sql`
DELETE FROM storage_deletes d
 WHERE d.photo_id IN (SELECT x.photo_id FROM storage_deletes x
                       WHERE NOT EXISTS (SELECT 1 FROM storage_delete_targets t WHERE t.photo_id = x.photo_id)
                       LIMIT ${limit}::integer)
   AND NOT EXISTS (SELECT 1 FROM storage_delete_targets t WHERE t.photo_id = d.photo_id)
RETURNING d.photo_id`,
      );
      return rows.length;
    } catch (error) {
      if (hasSqlState(error, SqlState.foreignKeyViolation)) return null;
      throw error;
    }
  },
);

// ─── Re-copy requests ─────────────────────────────────────────────────────

export interface StorageRecopyClaim {
  userId: string;
  /** The lease (epoch µs of `not_before`): the request is deleted only while it still holds this value. */
  lease: string;
  photos: { photoId: string; blobVer: number }[];
}

const recopyRow = z.object({
  user_id: id,
  lease: z.string().regex(/^[0-9]{1,20}$/),
  photo_id: id.nullable(),
  blob_ver: z.number().int().positive().nullable(),
});

/**
 * The re-copy job's statement 1: up to `limit` due requests, leased 5
 * minutes (a failed enqueue lets them come back), with their accounts'
 * served photo versions read in the same statement.
 */
export const storageRecopyClaim = defineQuery(
  { name: 'storage.recopyClaim', statements: 1 },
  async (db, limit: number): Promise<StorageRecopyClaim[]> => {
    const rows = await many(
      db,
      sql`
WITH due AS (
  SELECT r.user_id FROM storage_recopy r
   WHERE r.not_before <= now()
   ORDER BY r.not_before
   LIMIT ${limit}::integer
     FOR UPDATE SKIP LOCKED
), leased AS (
  UPDATE storage_recopy r SET not_before = now() + interval '5 minutes'
    FROM due WHERE r.user_id = due.user_id
  RETURNING r.user_id, r.not_before
)
SELECT l.user_id::text AS user_id, floor(extract(epoch FROM l.not_before) * 1000000)::bigint::text AS lease,
       p.id::text AS photo_id, p.blob_ver
  FROM leased l
  LEFT JOIN users u ON u.id = l.user_id
  LEFT JOIN photos p ON p.user_id = l.user_id AND storage_served(p.status, p.width, p.mod_flags, u.status)
 ORDER BY l.user_id, p.id`,
    );
    const byUser = new Map<string, StorageRecopyClaim>();
    for (const raw of rows) {
      const row = recopyRow.parse(raw);
      let claim = byUser.get(row.user_id);
      if (!claim) {
        claim = { userId: row.user_id, lease: row.lease, photos: [] };
        byUser.set(row.user_id, claim);
      }
      if (row.photo_id !== null && row.blob_ver !== null) claim.photos.push({ photoId: row.photo_id, blobVer: row.blob_ver });
    }
    return [...byUser.values()];
  },
);

/**
 * The re-copy job's statement 2, once its copies are queued: deletes the
 * requests it leased, unless one was made again meanwhile (its `not_before`
 * then differs from the lease, and it runs again).
 */
export const storageRecopyDone = defineQuery(
  { name: 'storage.recopyDone', statements: 1 },
  async (db, claims: readonly Pick<StorageRecopyClaim, 'userId' | 'lease'>[]): Promise<number> => {
    if (claims.length === 0) return 0;
    const rows = await many(
      db,
      sql`
DELETE FROM storage_recopy r
 USING unnest(${claims.map((c) => c.userId)}::bigint[], ${claims.map((c) => c.lease)}::bigint[]) AS x(user_id, lease)
 WHERE r.user_id = x.user_id AND floor(extract(epoch FROM r.not_before) * 1000000)::bigint = x.lease
RETURNING r.user_id`,
    );
    return rows.length;
  },
);

// ─── What a photo is, for a copy, walk, repair or orphan check ───────────

export interface StoragePhotoState {
  photoId: string;
  /** The photo row exists. */
  present: boolean;
  blobVer: number | null;
  /** photos.status (null when the row is gone). */
  status: number | null;
  /** Variants were written (width set). */
  variants: boolean;
  /** users.status of its account (null when the row is gone). */
  account: number | null;
  /** `storage_served`: its variants belong on the mirrors. */
  served: boolean;
  /** The ledger head's kind (null: no head). */
  headKind: 1 | 2 | null;
  /** A hold names the head's person. */
  held: boolean;
  /** This member is owed the head's delete. */
  targeted: boolean;
  /** A hold names the photo's own account (only asked with `holds`; false otherwise). */
  userHeld: boolean;
}

const photoStateRow = z.object({
  photoId: id,
  present: z.boolean(),
  blobVer: z.number().int().positive().nullable(),
  status: z.number().int().nullable(),
  variants: z.boolean(),
  account: z.number().int().nullable(),
  served: z.boolean(),
  headKind: z.number().int().min(1).max(2).nullable(),
  held: z.boolean(),
  targeted: z.boolean(),
  userHeld: z.boolean(),
});

export interface StoragePhotoStates {
  /** The member's status now (null: no such member). */
  memberStatus: number | null;
  photos: StoragePhotoState[];
}

/**
 * One statement per copy run, walk page or repair batch: for each photo id
 * (in the order given), whether its row is there and served, its version,
 * statuses, ledger head, hold and whether `memberId` has a target; and the
 * member's status. Keyed by the photos', users', heads' and targets'
 * primary keys.
 */
export const storagePhotoStates = defineQuery(
  { name: 'storage.photoStates', statements: 1 },
  async (db, memberId: number, photoIds: readonly string[], options: { holds?: boolean } = {}): Promise<StoragePhotoStates> => {
    const ids = [...new Set(photoIds)];
    const row = await one<{ member_status: number | null; photos: unknown }>(
      db,
      sql`
SELECT (SELECT m.status FROM storage_members m WHERE m.id = ${memberId}::smallint) AS member_status,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'photoId', x.id::text, 'present', p.id IS NOT NULL, 'blobVer', p.blob_ver, 'status', p.status,
                  'variants', coalesce(p.width IS NOT NULL, false), 'account', u.status,
                  'served', coalesce(storage_served(p.status, p.width, p.mod_flags, u.status), false),
                  'headKind', d.kind, 'held', coalesce(d.user_id IS NOT NULL AND legal_hold_active(d.user_id, NULL), false),
                  'targeted', EXISTS (SELECT 1 FROM storage_delete_targets t WHERE t.member_id = ${memberId}::smallint AND t.photo_id = x.id),
                  'userHeld', ${options.holds === true ? sql`coalesce(p.user_id IS NOT NULL AND legal_hold_active(p.user_id, NULL), false)` : sql`false`})
                ORDER BY x.n), '[]'::jsonb)
          FROM unnest(${ids}::bigint[]) WITH ORDINALITY AS x(id, n)
          LEFT JOIN photos p ON p.id = x.id
          LEFT JOIN users u ON u.id = p.user_id
          LEFT JOIN storage_deletes d ON d.photo_id = x.id) AS photos`,
    );
    const photos = z.array(photoStateRow).parse(row.photos);
    return {
      memberStatus: row.member_status,
      photos: photos.map((p) => ({ ...p, headKind: p.headKind === null ? null : p.headKind === 2 ? 2 : 1 })),
    };
  },
);

/** The ledger's open targets of one photo (tests and the panel's diagnostics): member and due time. */
export const storageTargetsOf = defineQuery(
  { name: 'storage.targetsOf', statements: 1 },
  async (db, photoId: string): Promise<{ memberId: number; notBeforeMs: number; attempts: number; lastError: number | null }[]> => {
    const rows = await many<{ member_id: number; not_before_ms: string; attempts: number; last_error: number | null }>(
      db,
      sql`SELECT t.member_id, ${msOf(sql`t.not_before`)} AS not_before_ms, t.attempts, t.last_error
            FROM storage_delete_targets t WHERE t.photo_id = ${photoId}::bigint ORDER BY t.member_id`,
    );
    return rows.map((r) => ({ memberId: r.member_id, notBeforeMs: Number(r.not_before_ms), attempts: r.attempts, lastError: r.last_error }));
  },
);

/**
 * Whether the ledger holds a head for a photo (one statement, on `photo/process`'s no-row path only): a photo deleted
 * before it was processed has one, and its upload `u/<id>` is then the ledger's to delete (by its proof, and not
 * while a hold names the person); without one the row was never written and the upload is an orphan.
 */
export const storageHeadExists = defineQuery(
  { name: 'storage.headExists', statements: 1 },
  async (db, photoId: string): Promise<boolean> => {
    const rows = await many<{ found: boolean }>(db, sql`SELECT EXISTS (SELECT 1 FROM storage_deletes WHERE photo_id = ${photoId}::bigint) AS found`);
    return rows[0]?.found === true;
  },
);


// ─── The worker's records (storage_member_state, the deployment store, the empty walk) ─

/**
 * A notice written on a member's state. `members` (only `location_conflict` on the deployment store): the members
 * whose marks or places are at its place, when every one is known; without it the conflict holds every member back.
 */
export interface StorageNoticeSet {
  code: string;
  atMs: number;
  count?: number | null | undefined;
  members?: readonly number[] | undefined;
}

/**
 * Whether the deployment store's open `location_conflict` notice holds this
 * member back (D5): `named` when it names the member (its mark was found at
 * the deployment store's place: an alias under another spelling), `unnamed`
 * when it names none (a mark no member carries, or another deployment's),
 * null when it does not hold it. The API refuses to turn such a member on or
 * empty it; a walk deleting through it stops on this. One statement, by
 * primary keys.
 */
export type StoragePrimaryHold = 'named' | 'unnamed';

export const storagePrimaryConflict = defineQuery(
  { name: 'storage.primaryConflict', statements: 1 },
  async (db, memberId: number): Promise<StoragePrimaryHold | null> => {
    const row = await one<{ hold: StoragePrimaryHold | null }>(
      db,
      sql`
SELECT CASE WHEN bool_or(jsonb_typeof(n->'members') = 'array') THEN 'named' WHEN bool_or(true) THEN 'unnamed' END AS hold
  FROM storage_pool p
  JOIN storage_member_state x ON x.member_id = p.primary_id,
       jsonb_array_elements(CASE jsonb_typeof(x.notice) WHEN 'array' THEN x.notice WHEN 'object' THEN jsonb_build_array(x.notice) ELSE '[]'::jsonb END) n
 WHERE p.id = 1 AND p.primary_id <> ${memberId}::smallint AND n->>'code' = 'location_conflict'
   AND (jsonb_typeof(n->'members') IS DISTINCT FROM 'array' OR n->'members' @> to_jsonb(${memberId}::integer))`,
    );
    return row.hold === 'named' || row.hold === 'unnamed' ? row.hold : null;
  },
);

/**
 * A member's notices (`storage_member_state.notice`, one object or a list):
 * `set` adds or replaces a notice of that code, `clear` drops codes. One
 * statement; nothing happens without a state row.
 */
export const storageNotice = defineQuery(
  { name: 'storage.notice', statements: 1 },
  async (db, memberId: number, change: { set?: StorageNoticeSet | undefined; clear?: readonly string[] | undefined }): Promise<boolean> => {
    const drop = [...(change.clear ?? []), ...(change.set ? [change.set.code] : [])];
    const add = change.set
      ? JSON.stringify({
          code: change.set.code,
          at: Math.floor(change.set.atMs),
          ...(change.set.count !== undefined && change.set.count !== null ? { count: change.set.count } : {}),
          ...(change.set.members ? { members: [...new Set(change.set.members)].sort((a, b) => a - b) } : {}),
        })
      : null;
    const rows = await many(
      db,
      sql`
WITH cur AS (
  SELECT s.member_id,
         CASE jsonb_typeof(s.notice) WHEN 'array' THEN s.notice WHEN 'object' THEN jsonb_build_array(s.notice) ELSE '[]'::jsonb END AS list
    FROM storage_member_state s WHERE s.member_id = ${memberId}::smallint FOR UPDATE
), kept AS (
  SELECT cur.member_id,
         coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(cur.list) e WHERE NOT ((e->>'code') = ANY (${drop}::text[]))), '[]'::jsonb)
           || CASE WHEN ${add}::jsonb IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(${add}::jsonb) END AS list
    FROM cur
)
UPDATE storage_member_state s
   SET notice = CASE WHEN jsonb_array_length(kept.list) = 0 THEN NULL ELSE kept.list END, updated_at = now()
  FROM kept WHERE s.member_id = kept.member_id
RETURNING s.member_id`,
    );
    return rows.length > 0;
  },
);

export interface StorageRevBump {
  /** The pool's rev after the write. */
  rev: number;
  /** The write moved the rev (a new mark, trust anchor or tested settings version): `cfg:v` must move too. */
  bumped: boolean;
}

/**
 * The deployment store's record at a worker start (D5): its mark and the
 * places it was confirmed at, its places as rows (rows of places no longer
 * its own are dropped; a place another member holds is reported, never
 * taken), the tested settings version and the verdict. The pool's rev moves
 * when the mark or the tested version changed. One statement.
 */
export const storagePrimaryRecord = defineQuery(
  { name: 'storage.primaryRecord', statements: 1 },
  async (
    db,
    input: {
      primaryId: number;
      mark: string;
      placesHash: string;
      places: readonly { hash: string; role: number }[];
      testedVersion: string | null;
      bucketVerdict: Record<string, unknown> | null;
    },
  ): Promise<StorageRevBump & { taken: number }> => {
    const row = await one<{ rev: string; bumped: boolean; taken: number }>(
      db,
      sql`
WITH old AS (
  SELECT s.mark, s.tested_version FROM storage_member_state s WHERE s.member_id = ${input.primaryId}::smallint FOR UPDATE
), dropped AS (
  DELETE FROM storage_places pl
   WHERE pl.member_id = ${input.primaryId}::smallint AND pl.place <> ALL (${input.places.map((p) => p.hash)}::text[])
  RETURNING pl.place
), added AS (
  INSERT INTO storage_places (place, member_id, role)
  SELECT x.place, ${input.primaryId}::smallint, x.role
    FROM unnest(${input.places.map((p) => p.hash)}::text[], ${input.places.map((p) => p.role)}::smallint[]) AS x(place, role)
  ON CONFLICT (place) DO NOTHING
  RETURNING place
), taken AS (
  SELECT count(pl.place)::integer AS n FROM storage_places pl
   WHERE pl.place = ANY (${input.places.map((p) => p.hash)}::text[]) AND pl.member_id <> ${input.primaryId}::smallint
), st AS (
  UPDATE storage_member_state
     SET mark = ${input.mark}, mark_seen_version = coalesce(${input.testedVersion}::text, mark_seen_version), places_hash = ${input.placesHash},
         tested_version = coalesce(${input.testedVersion}::text, tested_version),
         bucket_verdict = coalesce(${input.bucketVerdict === null ? null : JSON.stringify(input.bucketVerdict)}::jsonb, bucket_verdict),
         updated_at = now()
   WHERE member_id = ${input.primaryId}::smallint
  RETURNING member_id
), bump AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now()
   WHERE id = 1 AND EXISTS (SELECT 1 FROM st)
     AND ((SELECT mark FROM old) IS DISTINCT FROM ${input.mark}
          OR (${input.testedVersion}::text IS NOT NULL AND (SELECT tested_version FROM old) IS DISTINCT FROM ${input.testedVersion}::text))
  RETURNING rev
)
SELECT coalesce((SELECT rev FROM bump), (SELECT rev FROM storage_pool WHERE id = 1)) AS rev, EXISTS (SELECT 1 FROM bump) AS bumped,
       (SELECT n FROM taken) AS taken, (SELECT count(place) FROM dropped) AS dropped, (SELECT count(place) FROM added) AS added`,
    );
    return { rev: Number(row.rev), bumped: row.bumped, taken: row.taken };
  },
);

/**
 * The deployment store's recorded mark, its state row locked for the rest of the transaction (statement 1 of the
 * start's transaction): a start records only when the mark is still the one it read before it wrote anything, so
 * two processes starting at once never both record (the second sees the first's mark and stops).
 */
export const storagePrimaryLockMark = defineQuery(
  { name: 'storage.primaryLockMark', statements: 1 },
  async (db, primaryId: number): Promise<string | null> => {
    const rows = await many<{ mark: string | null }>(db, sql`SELECT s.mark FROM storage_member_state s WHERE s.member_id = ${primaryId}::smallint FOR UPDATE`);
    return rows[0]?.mark ?? null;
  },
);

/**
 * The deployment store moved, or its places changed (D5): a retired member
 * (status 5, `location {"source": "env-old"}`, no secrets, ever on, copies
 * until now) takes the deployment store's place rows that are no longer its
 * own and a copy of every open target the deployment store is owed, so
 * deletes of photos older than the move stay owed to the old place until the
 * owner confirms it wiped or the same store; its notice says why. Every
 * mirror that is on owes a full sync walk (`primary_moved`). The pool's rev
 * moves. One statement; returns the retired member's id and its targets.
 */
export const storagePrimaryRetire = defineQuery(
  { name: 'storage.primaryRetire', statements: 1 },
  async (
    db,
    input: { primaryId: number; reason: 'moved' | 'place_changed'; currentPlaces: readonly string[]; previousHashes: readonly string[]; nowMs: number },
  ): Promise<{ retiredId: number; targets: number; places: number; rev: number }> => {
    const row = await one<{ retired_id: number; targets: string; places: string; rev: string }>(
      db,
      sql`
WITH pool AS (
  SELECT p.rev FROM storage_pool p WHERE p.id = 1 FOR UPDATE
), nid AS (
  SELECT (coalesce(max(m.id), 0) + 1)::smallint AS id FROM storage_members m
), m AS (
  INSERT INTO storage_members (id, kind, preset, status, ever_on, copies_until, name, location)
  SELECT nid.id, 1, 1, 5, true, now(), 'deployment-old-' || nid.id,
         jsonb_build_object('source', 'env-old', 'reason', ${input.reason}::text, 'places', to_jsonb(${[...input.previousHashes]}::text[]))
    FROM nid, pool
  RETURNING id
), st AS (
  INSERT INTO storage_member_state (member_id, notice)
  SELECT m.id, jsonb_build_array(jsonb_build_object('code', ${input.reason}::text, 'at', ${Math.floor(input.nowMs)}::bigint)) FROM m
  RETURNING member_id
), moved AS (
  UPDATE storage_places pl SET member_id = m.id
    FROM m
   WHERE pl.member_id = ${input.primaryId}::smallint AND pl.place <> ALL (${[...input.currentPlaces]}::text[])
  RETURNING pl.place
), owed AS (
  INSERT INTO storage_delete_targets (member_id, photo_id, not_before, created_at)
  SELECT m.id, t.photo_id, t.not_before, t.created_at FROM storage_delete_targets t, m WHERE t.member_id = ${input.primaryId}::smallint
  ON CONFLICT DO NOTHING
  RETURNING photo_id
), walks AS (
  UPDATE storage_member_state s SET walk_needed_at = now(), walk_reason = 4, updated_at = now()
    FROM storage_members x WHERE x.id = s.member_id AND x.status = 2 AND x.id <> ${input.primaryId}::smallint
  RETURNING s.member_id
), bump AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now() WHERE id = 1 AND EXISTS (SELECT 1 FROM m) RETURNING rev
)
SELECT (SELECT id FROM m) AS retired_id, (SELECT count(photo_id) FROM owed) AS targets, (SELECT count(place) FROM moved) AS places,
       (SELECT rev FROM bump) AS rev, (SELECT count(member_id) FROM st) AS states, (SELECT count(member_id) FROM walks) AS walks`,
    );
    return { retiredId: row.retired_id, targets: Number(row.targets), places: Number(row.places), rev: Number(row.rev) };
  },
);

/**
 * A Test is about to write a new mark into the member's buckets: the mark is
 * kept first (`last_test.pendingMark`, while the member has none), so a write
 * that stops half way (a bucket refused it, the process stopped) stays the
 * member's own: its next Test writes the same mark, and a removal releases
 * it. One statement, by primary key; never announced.
 */
export const storageMarkPending = defineQuery({ name: 'storage.markPending', statements: 1 }, async (db, memberId: number, mark: string): Promise<boolean> => {
  if (!/^[0-9a-f]{32}$/.test(mark)) throw new Error('storage.markPending: not a mark');
  const rows = await many<{ member_id: number }>(
    db,
    sql`
UPDATE storage_member_state
   SET last_test = coalesce(last_test, '{}'::jsonb) || jsonb_build_object('pendingMark', ${mark}::text), updated_at = now()
 WHERE member_id = ${memberId}::smallint AND mark IS NULL
RETURNING member_id`,
  );
  return rows.length === 1;
});

export interface StorageTestWrite {
  memberId: number;
  /** storage_member_state.last_test (`{at, ok, settingsVersion, steps, ...}`). */
  lastTest: Record<string, unknown>;
  /** The settings version the Test ran under. */
  settingsVersion: string;
  passed: boolean;
  /** A new identity mark written by this Test (none was recorded). */
  newMark?: string | null | undefined;
  /** The recorded mark was seen: it was seen under this settings version. */
  markSeen?: boolean | undefined;
  bucketVerdict?: Record<string, unknown> | null | undefined;
  /** The certificate an FTPS server presented (public PEM), and the trust anchor the pasted fingerprint matched. */
  certSeen?: string | null | undefined;
  certPem?: string | null | undefined;
  /** At least one call answered (the member's last success, under this settings version). */
  answered: boolean;
}

/**
 * A Test's record in one statement: the result, and on a pass the tested
 * settings version; the mark it wrote or saw; the verdict; the certificate;
 * the member's last success (or the first failure since). The pool's rev
 * moves when the tested version, the mark or the trust anchor changed.
 */
export const storageTestRecorded = defineQuery({ name: 'storage.testRecorded', statements: 1 }, async (db, input: StorageTestWrite): Promise<StorageRevBump> => {
  const certPem = input.certPem === undefined ? null : input.certPem;
  const row = await one<{ rev: string; bumped: boolean }>(
    db,
    sql`
WITH old AS (
  SELECT s.tested_version, s.mark, s.cert_pem FROM storage_member_state s WHERE s.member_id = ${input.memberId}::smallint FOR UPDATE
), st AS (
  UPDATE storage_member_state
     SET last_test = ${JSON.stringify(input.lastTest)}::jsonb
                     || CASE WHEN coalesce(${input.newMark ?? null}::text, mark) IS NULL AND last_test ? 'pendingMark'
                             THEN jsonb_build_object('pendingMark', last_test->'pendingMark') ELSE '{}'::jsonb END,
         tested_version = CASE WHEN ${input.passed} THEN ${input.settingsVersion} ELSE tested_version END,
         mark = coalesce(${input.newMark ?? null}::text, mark),
         mark_seen_version = CASE WHEN ${input.markSeen === true || (input.newMark ?? null) !== null} THEN ${input.settingsVersion} ELSE mark_seen_version END,
         bucket_verdict = coalesce(${input.bucketVerdict ? JSON.stringify(input.bucketVerdict) : null}::jsonb, bucket_verdict),
         cert_seen = coalesce(${input.certSeen ?? null}::text, cert_seen),
         cert_pem = CASE WHEN ${input.certPem !== undefined} THEN ${certPem}::text ELSE cert_pem END,
         last_ok_at = CASE WHEN ${input.answered} THEN now() ELSE last_ok_at END,
         ok_settings_version = CASE WHEN ${input.answered} THEN ${input.settingsVersion} ELSE ok_settings_version END,
         failing_since = CASE WHEN ${input.passed} OR ${input.answered} THEN NULL ELSE coalesce(failing_since, now()) END,
         updated_at = now()
   WHERE member_id = ${input.memberId}::smallint
  RETURNING tested_version, mark, cert_pem
), bump AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now()
   WHERE id = 1 AND EXISTS (SELECT 1 FROM st)
     AND ((SELECT tested_version FROM st) IS DISTINCT FROM (SELECT tested_version FROM old)
          OR (SELECT mark FROM st) IS DISTINCT FROM (SELECT mark FROM old)
          OR (SELECT cert_pem FROM st) IS DISTINCT FROM (SELECT cert_pem FROM old))
  RETURNING rev
)
SELECT coalesce((SELECT rev FROM bump), (SELECT rev FROM storage_pool WHERE id = 1)) AS rev, EXISTS (SELECT 1 FROM bump) AS bumped`,
  );
  return { rev: Number(row.rev), bumped: row.bumped };
});

/**
 * "Write a new mark" (or the deployment store's mark body rewritten): the
 * mark, the settings version it was written under, the places it names; a
 * reset voids readiness and owes a full sync walk. The pool's rev moves.
 */
export const storageMarkRecorded = defineQuery(
  { name: 'storage.markRecorded', statements: 1 },
  async (db, input: { memberId: number; mark: string; settingsVersion: string; placesHash?: string | null | undefined; reset: boolean }): Promise<StorageRevBump> => {
    const row = await one<{ rev: string }>(
      db,
      sql`
WITH st AS (
  UPDATE storage_member_state
     SET mark = ${input.mark}, mark_seen_version = ${input.settingsVersion},
         places_hash = coalesce(${input.placesHash ?? null}::text, places_hash),
         synced_at = CASE WHEN ${input.reset} THEN NULL ELSE synced_at END,
         synced_from = CASE WHEN ${input.reset} THEN NULL ELSE synced_from END,
         walk_needed_at = CASE WHEN ${input.reset} THEN now() ELSE walk_needed_at END,
         updated_at = now()
   WHERE member_id = ${input.memberId}::smallint
  RETURNING member_id
), bump AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now() WHERE id = 1 AND EXISTS (SELECT 1 FROM st) RETURNING rev
)
SELECT coalesce((SELECT rev FROM bump), (SELECT rev FROM storage_pool WHERE id = 1)) AS rev`,
    );
    return { rev: Number(row.rev), bumped: true };
  },
);

/** The repair set gained its first entry: `dirty_at` is set once (and its reason). */
export const storageMarkBehind = defineQuery(
  { name: 'storage.markBehind', statements: 1 },
  async (db, memberIds: readonly number[], reason: 1 | 2 | 3): Promise<number> => {
    if (memberIds.length === 0) return 0;
    const rows = await many(
      db,
      sql`UPDATE storage_member_state
             SET dirty_at = coalesce(dirty_at, now()), dirty_reason = coalesce(dirty_reason, ${reason}::smallint), updated_at = now()
           WHERE member_id = ANY (${[...memberIds]}::smallint[]) AND dirty_at IS NULL
          RETURNING member_id`,
    );
    return rows.length;
  },
);

export interface StorageWalkRow {
  walk: Record<string, unknown>;
  /** The member's status now. */
  memberStatus: number;
  /** The rev that turned it on. */
  onRev: number | null;
  dirtyAtMs: number | null;
  walkNeededAtMs: number | null;
  /** The newest photo id in the database (the orphan walk's brake). */
  newestPhotoId: string | null;
  nowMs: number;
}

const walkRow = z.object({
  walk: z.record(z.string(), z.unknown()),
  member_status: z.number().int(),
  on_rev: z.coerce.number().int().nullable(),
  dirty_at_ms: z.coerce.number().int().nullable(),
  walk_needed_at_ms: z.coerce.number().int().nullable(),
  newest: z.string().nullable(),
  now_ms: z.coerce.number().int(),
});

function walkOf(raw: unknown): StorageWalkRow {
  const r = walkRow.parse(raw);
  return {
    walk: r.walk,
    memberStatus: r.member_status,
    onRev: r.on_rev,
    dirtyAtMs: r.dirty_at_ms,
    walkNeededAtMs: r.walk_needed_at_ms,
    newestPhotoId: r.newest,
    nowMs: r.now_ms,
  };
}

const walkTail = sql`s.walk, m.status AS member_status, s.on_rev, ${msOf(sql`s.dirty_at`)} AS dirty_at_ms, ${msOf(sql`s.walk_needed_at`)} AS walk_needed_at_ms,
       (SELECT max(p.id)::text FROM photos p) AS newest, ${msOf(sql`now()`)} AS now_ms`;

/**
 * A walk starts (run 0): its record replaces any earlier walk's (which then
 * stops at its next write), its start is the database's `now()`. One
 * statement; null when the member is gone.
 */
export const storageWalkBegin = defineQuery(
  { name: 'storage.walkBegin', statements: 1 },
  async (db, memberId: number, walk: { id: string; mode: string; grants: boolean; reason: string }): Promise<StorageWalkRow | null> => {
    const rows = await many(
      db,
      sql`
UPDATE storage_member_state s
   SET walk = jsonb_build_object('id', ${walk.id}::text, 'mode', ${walk.mode}::text, 'reason', ${walk.reason}::text, 'grants', ${walk.grants}::boolean,
                                 'startedAt', ${msOf(sql`now()`)}, 'scanned', 0, 'copied', 0, 'skipped', 0, 'sourceMissing', 0, 'failed', 0,
                                 'deleted', 0, 'held', 0, 'done', false, 'endedAt', NULL, 'error', NULL, 'cursor', NULL, 'pass', 0),
       updated_at = now()
  FROM storage_members m
 WHERE s.member_id = ${memberId}::smallint AND m.id = s.member_id AND m.status <> 4
RETURNING ${walkTail}`,
    );
    return rows[0] ? walkOf(rows[0]) : null;
  },
);

export interface StorageWalkEnd {
  /** A sync walk that may grant readiness: synced from this primary, started at this time. */
  synced?: { primaryId: number; startedAtMs: number } | undefined;
  /** A repair run that emptied the set: `dirty_at` cleared unless an entry came after the run started. */
  repairedSinceMs?: number | undefined;
}

/**
 * One write per walk run: the walk's record merged (`patch`) while it is
 * still this walk (`walk.id`); at the end of a sync walk that granted
 * readiness the member is synced (and `walk_needed_at` cleared when the
 * walk started after it); at the end of a repair that emptied the set,
 * `dirty_at` cleared unless it is later than the run's start. Null when the
 * walk was superseded (another walk's record) or the member is gone: the
 * run stops.
 */
export const storageWalkWrite = defineQuery(
  { name: 'storage.walkWrite', statements: 1 },
  async (db, memberId: number, walkId: string, patch: Record<string, unknown>, end: StorageWalkEnd = {}): Promise<StorageWalkRow | null> => {
    const synced = end.synced;
    const rows = await many(
      db,
      sql`
UPDATE storage_member_state s
   SET walk = s.walk || ${JSON.stringify(patch)}::jsonb,
       synced_at = CASE WHEN ${synced !== undefined} THEN now() ELSE s.synced_at END,
       synced_from = CASE WHEN ${synced !== undefined} THEN ${synced?.primaryId ?? null}::smallint ELSE s.synced_from END,
       walk_started_at = CASE WHEN ${synced !== undefined} THEN to_timestamp(${synced?.startedAtMs ?? 0}::bigint / 1000.0) ELSE s.walk_started_at END,
       walk_needed_at = CASE WHEN ${synced !== undefined} AND s.walk_needed_at < to_timestamp(${synced?.startedAtMs ?? 0}::bigint / 1000.0) THEN NULL ELSE s.walk_needed_at END,
       walk_reason = CASE WHEN ${synced !== undefined} AND s.walk_needed_at < to_timestamp(${synced?.startedAtMs ?? 0}::bigint / 1000.0) THEN NULL ELSE s.walk_reason END,
       dirty_at = CASE WHEN ${end.repairedSinceMs !== undefined} AND s.dirty_at <= to_timestamp(${end.repairedSinceMs ?? 0}::bigint / 1000.0) THEN NULL ELSE s.dirty_at END,
       dirty_reason = CASE WHEN ${end.repairedSinceMs !== undefined} AND s.dirty_at <= to_timestamp(${end.repairedSinceMs ?? 0}::bigint / 1000.0) THEN NULL ELSE s.dirty_reason END,
       updated_at = now()
  FROM storage_members m
 WHERE s.member_id = ${memberId}::smallint AND m.id = s.member_id AND m.status <> 4 AND s.walk->>'id' = ${walkId}
RETURNING ${walkTail}`,
    );
    return rows[0] ? walkOf(rows[0]) : null;
  },
);

/**
 * The end of an empty walk (D18): the member is removed (status 4, secrets
 * and data key wiped, places freed) and its targets go (verified empty), the
 * pool's rev moves, its walk record says done. Only while it is still
 * emptying and the walk is still this one. One statement; false when not.
 */
export const storageEmptied = defineQuery(
  { name: 'storage.emptied', statements: 1 },
  async (db, memberId: number, walkId: string, patch: Record<string, unknown>): Promise<{ removed: boolean; targets: number; rev: number | null }> => {
    const row = await one<{ removed: boolean; targets: string; rev: string | null }>(
      db,
      sql`
WITH m AS (
  UPDATE storage_members SET status = 4, secrets = NULL, data_key = NULL, copies_until = coalesce(copies_until, now()), updated_at = now()
   WHERE id = ${memberId}::smallint AND status = 3
     AND EXISTS (SELECT 1 FROM storage_member_state s WHERE s.member_id = ${memberId}::smallint AND s.walk->>'id' = ${walkId})
  RETURNING id
), t AS (
  DELETE FROM storage_delete_targets x USING m WHERE x.member_id = m.id RETURNING x.photo_id
), pl AS (
  DELETE FROM storage_places x USING m WHERE x.member_id = m.id RETURNING x.place
), st AS (
  UPDATE storage_member_state s SET walk = s.walk || ${JSON.stringify(patch)}::jsonb, updated_at = now() FROM m WHERE s.member_id = m.id RETURNING s.member_id
), bump AS (
  UPDATE storage_pool SET rev = rev + 1, updated_at = now() WHERE id = 1 AND EXISTS (SELECT 1 FROM m) RETURNING rev
)
SELECT EXISTS (SELECT 1 FROM m) AS removed, (SELECT count(photo_id) FROM t) AS targets, (SELECT rev FROM bump)::text AS rev,
       (SELECT count(place) FROM pl) AS places, (SELECT count(member_id) FROM st) AS states`,
    );
    return { removed: row.removed, targets: Number(row.targets), rev: row.rev === null ? null : Number(row.rev) };
  },
);

/**
 * The daily check's record (statement 2 of 2): its counts merged into the
 * last record (a key a run does not write, such as the held check's
 * `heldCheckedAt` while that check is still going, keeps its value), the
 * verdict read again, and `dirty_at` (reason 2 missing, 3 different) when
 * copies were missing or different. `clearNotice` drops an open notice of
 * that code in the same statement (a place found clean again).
 */
export const storageCheckRecorded = defineQuery(
  { name: 'storage.checkRecorded', statements: 1 },
  async (
    db,
    input: {
      memberId: number;
      lastCheck: Record<string, unknown>;
      bucketVerdict?: Record<string, unknown> | null | undefined;
      dirtyReason?: 2 | 3 | null | undefined;
      clearNotice?: string | undefined;
    },
  ): Promise<boolean> => {
    const rows = await many(
      db,
      sql`
UPDATE storage_member_state
   SET last_check = coalesce(last_check, '{}'::jsonb) || ${JSON.stringify(input.lastCheck)}::jsonb,
       bucket_verdict = coalesce(${input.bucketVerdict ? JSON.stringify(input.bucketVerdict) : null}::jsonb, bucket_verdict),
       dirty_at = CASE WHEN ${input.dirtyReason ?? null}::smallint IS NOT NULL THEN coalesce(dirty_at, now()) ELSE dirty_at END,
       dirty_reason = CASE WHEN ${input.dirtyReason ?? null}::smallint IS NOT NULL THEN coalesce(dirty_reason, ${input.dirtyReason ?? null}::smallint) ELSE dirty_reason END,
       notice = CASE WHEN ${input.clearNotice ?? null}::text IS NULL THEN notice ELSE (
         SELECT CASE WHEN count(e) = 0 THEN NULL ELSE jsonb_agg(e) END
           FROM jsonb_array_elements(CASE jsonb_typeof(notice) WHEN 'array' THEN notice WHEN 'object' THEN jsonb_build_array(notice) ELSE '[]'::jsonb END) e
          WHERE jsonb_typeof(e) = 'object' AND (e->>'code') IS DISTINCT FROM ${input.clearNotice ?? null}::text) END,
       updated_at = now()
 WHERE member_id = ${input.memberId}::smallint
RETURNING member_id`,
    );
    return rows.length > 0;
  },
);

/** The bucket-level verdict alone (read before a destructive step whose last read is more than a day old). */
export const storageVerdictRecorded = defineQuery(
  { name: 'storage.verdictRecorded', statements: 1 },
  async (db, memberId: number, bucketVerdict: Record<string, unknown>): Promise<boolean> => {
    const rows = await many(
      db,
      sql`UPDATE storage_member_state SET bucket_verdict = ${JSON.stringify(bucketVerdict)}::jsonb, updated_at = now()
           WHERE member_id = ${memberId}::smallint RETURNING member_id`,
    );
    return rows.length > 0;
  },
);

/** The daily sweep's record (one statement per run). */
export const storageSweepRecorded = defineQuery(
  { name: 'storage.sweepRecorded', statements: 1 },
  async (db, memberId: number, lastSweep: Record<string, unknown>): Promise<boolean> => {
    const rows = await many(
      db,
      sql`UPDATE storage_member_state SET last_sweep = ${JSON.stringify(lastSweep)}::jsonb, updated_at = now()
           WHERE member_id = ${memberId}::smallint RETURNING member_id`,
    );
    return rows.length > 0;
  },
);

/**
 * The daily check's sample (statement 1 of 2): up to `perStart` photo
 * versions from each of `starts` random places in the photos' primary key,
 * with variants and older than an hour: served ones for a mirror, statuses
 * 2-4 for the primary (whose check counts sources that are missing).
 */
export const storageCheckSample = defineQuery(
  { name: 'storage.checkSample', statements: 1 },
  async (db, input: { primary: boolean; starts?: number; perStart?: number }): Promise<{ photoId: string; blobVer: number }[]> => {
    const rows = await many<{ id: string; blob_ver: number }>(
      db,
      sql`
WITH b AS (
  SELECT min(p.id) AS lo, max(p.id) AS hi FROM photos p
), starts AS (
  SELECT (b.lo + floor(random() * greatest(b.hi - b.lo, 1)::float8)::bigint) AS s FROM b, generate_series(1, ${input.starts ?? 3}::integer)
  WHERE b.lo IS NOT NULL
)
SELECT DISTINCT x.id::text AS id, x.blob_ver
  FROM starts, LATERAL (
    SELECT p.id, p.blob_ver FROM photos p JOIN users u ON u.id = p.user_id
     WHERE p.id >= starts.s AND p.id < id_floor(now() - interval '1 hour') AND p.width IS NOT NULL
       AND ${input.primary ? sql`p.status IN (2, 3, 4)` : sql`storage_served(p.status, p.width, p.mod_flags, u.status)`}
     ORDER BY p.id LIMIT ${input.perStart ?? 100}::integer
  ) x`,
    );
    return rows.map((r) => ({ photoId: r.id, blobVer: r.blob_ver }));
  },
);

export interface StorageHeldHead {
  photoId: string;
  blobVer: number;
  kind: 1 | 2;
  /** `{size: hex}` of the primary's variants; null until recorded, `{}` when the primary held none. */
  sha256: Record<string, string> | null;
}

/**
 * The held check's heads (D15): every head a legal hold names (through the
 * active holds' partial index and the heads' user index), keyset by photo
 * id, `limit` at a time.
 */
export const storageHeldHeads = defineQuery(
  { name: 'storage.heldHeads', statements: 1 },
  async (db, after: string | null, limit: number): Promise<StorageHeldHead[]> => {
    const rows = await many<{ photo_id: string; blob_ver: number; kind: number; sha256: Record<string, string> | null }>(
      db,
      sql`
SELECT d.photo_id::text, d.blob_ver, d.kind, d.sha256
  FROM (SELECT DISTINCT h.user_id FROM legal_holds h WHERE h.released_at IS NULL AND h.user_id IS NOT NULL) hu
  JOIN storage_deletes d ON d.user_id = hu.user_id
 WHERE d.photo_id > ${after ?? '0'}::bigint
 ORDER BY d.photo_id
 LIMIT ${limit}::integer`,
    );
    return rows.map((r) => ({ photoId: r.photo_id, blobVer: r.blob_ver, kind: r.kind === 2 ? 2 : 1, sha256: r.sha256 }));
  },
);

/** SHA-256 records of held heads that had none (never replaces one). */
export const storageHeadHashes = defineQuery(
  { name: 'storage.headHashes', statements: 1 },
  async (db, hashes: readonly { photoId: string; sha256: Record<string, string> }[]): Promise<number> => {
    if (hashes.length === 0) return 0;
    const rows = await many(
      db,
      sql`
UPDATE storage_deletes d SET sha256 = h.sha256
  FROM unnest(${hashes.map((h) => h.photoId)}::bigint[], ${hashes.map((h) => JSON.stringify(h.sha256))}::jsonb[]) AS h(photo_id, sha256)
 WHERE d.photo_id = h.photo_id AND d.sha256 IS NULL
RETURNING d.photo_id`,
    );
    return rows.length;
  },
);

/**
 * A held object restored to the primary from another member: the audit row
 * (the system, target 23 storage, `storage.held_restore`, the source member
 * and the count; never a key). One statement.
 */
export const storageHeldRestored = defineQuery(
  { name: 'storage.heldRestored', statements: 1 },
  async (db, input: { auditId: string; primaryId: number; sourceMemberId: number; count: number }): Promise<void> => {
    await one(
      db,
      sql`INSERT INTO audit_log (id, target_id, session_id, admin_id, target_type, ip, action, detail)
          VALUES (${input.auditId}::bigint, ${input.primaryId}::bigint, NULL, NULL, 23, NULL, 'storage.held_restore',
                  ${JSON.stringify({ source: input.sourceMemberId, count: input.count })}::jsonb)
          RETURNING id`,
    );
  },
);
