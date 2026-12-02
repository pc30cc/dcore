import { many, one, sql } from '../query.js';
import { defineQuery } from './define.js';

/**
 * The worker's maintenance statements (queue `maint`). Each is one
 * autocommit statement, so nothing holds a lock of one table while the next
 * is touched, and each works through PgBouncer in transaction mode.
 * Partition maintenance is EXECUTE for `app_maint` only (0009): the worker's
 * login role is a member, the API's is not.
 */

/** The parents partition maintenance works on (registry `partitioned_tables`). */
export const partitionParents = defineQuery({ name: 'maint.partitionParents', statements: 1 }, async (db) => {
  const rows = await many<{ parent: string }>(db, sql`SELECT parent FROM partitioned_tables ORDER BY parent`);
  return rows.map((r) => r.parent);
});

export interface PartitionAction {
  /** `ensure`, `ensure_deferred`, `dropped`, `drop_deferred` or `drop_held`. */
  action: string;
  partition: string;
}

/** The current period and the periods ahead of one parent (`partitions_maintain`). */
export const maintainPartitions = defineQuery({ name: 'maint.partitions', statements: 1 }, async (db, parent: string) => {
  const rows = await many<{ action: string; partition_name: string }>(
    db,
    sql`SELECT action, partition_name FROM partitions_maintain(${parent}::text)`,
  );
  return rows.map((r) => ({ action: r.action, partition: r.partition_name }) satisfies PartitionAction);
});

/** Drops at most one expired partition of one parent (`partition_drop_expired`); empty when nothing is due. */
export const dropExpiredPartition = defineQuery({ name: 'maint.dropExpired', statements: 1 }, async (db, parent: string) => {
  const rows = await many<{ action: string; partition_name: string }>(
    db,
    sql`SELECT action, partition_name FROM partition_drop_expired(${parent}::text)`,
  );
  return rows.map((r) => ({ action: r.action, partition: r.partition_name }) satisfies PartitionAction);
});

/** "Active on `day`" for a batch of accounts (`users_mark_active`); the users rows written. */
export const markActive = defineQuery({ name: 'maint.markActive', statements: 1 }, async (db, userIds: readonly string[], day: string) => {
  const row = await one<{ n: number }>(db, sql`SELECT users_mark_active(${userIds}::bigint[], ${day}::date) AS n`);
  return row.n;
});

/**
 * One chunk of the weekly sessions clean-up: of the next `limit` sessions
 * after `after` in primary-key order, deletes those revoked or expired
 * before `cutoff`. Walking the primary key keeps each statement bounded
 * without an index on the timestamps. `last` is null once the table ends.
 */
export const deleteStaleSessions = defineQuery(
  { name: 'maint.staleSessions', statements: 1 },
  async (db, after: string, limit: number, cutoff: Date): Promise<{ last: string | null; deleted: number }> => {
    return one<{ last: string | null; deleted: number }>(
      db,
      sql`
WITH chunk AS (
  SELECT id FROM sessions WHERE id > ${after}::bigint ORDER BY id LIMIT ${limit}::integer
), gone AS (
  DELETE FROM sessions s
   USING chunk c
   WHERE s.id = c.id
     AND ((s.revoked_at IS NOT NULL AND s.revoked_at < ${cutoff}::timestamptz) OR s.expires_at < ${cutoff}::timestamptz)
  RETURNING s.id
)
SELECT (SELECT max(id) FROM chunk)::text AS last, (SELECT count(gone.id) FROM gone)::integer AS deleted`,
    );
  },
);

// ─── content: the deck's filter columns after a catalogue change ─────────

/**
 * One chunk of `discovery_resync()`: the next `limit` people in discovery's
 * primary-key order after `after` recomputed (a row that would not change is
 * not written). `last` is null once the table ends.
 */
export const discoveryResync = defineQuery(
  { name: 'maint.discoveryResync', statements: 1 },
  async (db, after: string | null, limit: number): Promise<{ last: string | null }> => {
    return one<{ last: string | null }>(db, sql`SELECT discovery_resync(${after}::bigint, ${limit}::integer)::text AS last`);
  },
);

/**
 * One chunk of a sensitive field's clean-up, read only: of the next `limit`
 * accounts after `after` in primary-key order, those holding an answer to
 * `fieldIds` without the sensitive-fields consent (`consentKind`, not
 * withdrawn). `last` is null once the table ends. The caller records them
 * durably (their notes are owed from then on) before
 * {@link purgeAnswersOf} deletes, so a run that dies after the delete
 * still knows whose notes to write.
 */
export const purgeCandidates = defineQuery(
  { name: 'maint.purgeCandidates', statements: 1 },
  async (db, input: { fieldIds: readonly number[]; consentKind: number; after: string | null; limit: number }): Promise<{ last: string | null; users: string[] }> => {
    const row = await one<{ last: string | null; users: string[] | null }>(
      db,
      sql`
WITH chunk AS (
  SELECT id FROM users WHERE id > coalesce(${input.after}::bigint, 0) ORDER BY id LIMIT ${input.limit}::integer
)
SELECT (SELECT max(id) FROM chunk)::text AS last,
       (SELECT array_agg(c.id::text ORDER BY c.id) FROM chunk c
         WHERE EXISTS (SELECT 1 FROM profile_field_values v WHERE v.user_id = c.id AND v.field_id = ANY(${input.fieldIds}::smallint[]))
           AND NOT EXISTS (SELECT 1 FROM user_consents k
                            WHERE k.user_id = c.id AND k.kind = ${input.consentKind}::smallint AND k.withdrawn_at IS NULL)) AS users`,
    );
    return { last: row.last, users: row.users ?? [] };
  },
);

/**
 * Deletes the answers to `fieldIds` of these accounts (the candidates of one
 * chunk) that still lack the sensitive-fields consent: the consent is
 * checked again here, so an account that consented meanwhile keeps its
 * answers. Returns the accounts whose answers went (their own view and card
 * change).
 */
export const purgeAnswersOf = defineQuery(
  { name: 'maint.purgeAnswersOf', statements: 1 },
  async (db, input: { fieldIds: readonly number[]; consentKind: number; userIds: readonly string[] }): Promise<string[]> => {
    const rows = await many<{ user_id: string }>(
      db,
      sql`
WITH gone AS (
  DELETE FROM profile_field_values v
   WHERE v.user_id = ANY(${input.userIds}::bigint[]) AND v.field_id = ANY(${input.fieldIds}::smallint[])
     AND NOT EXISTS (SELECT 1 FROM user_consents k
                      WHERE k.user_id = v.user_id AND k.kind = ${input.consentKind}::smallint AND k.withdrawn_at IS NULL)
  RETURNING v.user_id
)
SELECT DISTINCT user_id::text AS user_id FROM gone ORDER BY 1`,
    );
    return rows.map((r) => r.user_id);
  },
);

/** The clean-up of these sensitive fields is done; the fields whose mark was cleared. */
export const clearPurgeMarks = defineQuery({ name: 'maint.clearPurgeMarks', statements: 1 }, async (db, fieldIds: readonly number[]): Promise<number[]> => {
  const rows = await many<{ id: number }>(
    db,
    sql`UPDATE profile_field_defs SET purge_unconsented = false WHERE id = ANY(${fieldIds}::smallint[]) AND purge_unconsented RETURNING id`,
  );
  return rows.map((r) => Number(r.id));
});
