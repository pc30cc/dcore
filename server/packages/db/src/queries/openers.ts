import { z } from 'zod';
import { execute, one, sql } from '../query.js';
import { defineQuery } from './define.js';
import { mayOpenProfile, pairCtes } from './social.js';

/**
 * The opening question (migration 0084): at most one row per profile, in a
 * textState (1 checking, 2 approved, 3 rejected with its code). Statement
 * triggers bump the profile version on every change, so nothing here
 * repeats that. The owner's writes take the profile's row before the
 * question's, in the order of profile_text_decide(), so one that meets a
 * decision waits for it instead of deadlocking with it.
 */

/** A question as the statements answer it (the panel's views too). */
export const openerRowSchema = z.object({ text: z.string(), status: z.number().int().min(1).max(3), rejectReason: z.number().int().nullable() });
export type OpenerRow = z.infer<typeof openerRowSchema>;

/** The account's own question, in any state (null: none). */
export const ownOpener = defineQuery({ name: 'openers.own', statements: 1 }, async (db, userId: string): Promise<OpenerRow | null> => {
  const row = await one<{ opener: unknown }>(
    db,
    sql`SELECT (SELECT jsonb_build_object('text', o.text, 'status', o.status, 'rejectReason', o.reject_reason)
                  FROM profile_openers o WHERE o.user_id = ${userId}::bigint) AS opener`,
  );
  return openerRowSchema.nullable().parse(row.opener);
});

/**
 * Writes the account's question in the state its checks gave it, and answers
 * it as it is now. The question it already holds is left as it is: a rejected
 * one stays rejected, an approved one is not checked again. Null when there
 * is no profile to put it in (no name yet).
 */
export const saveOpener = defineQuery(
  { name: 'openers.save', statements: 1 },
  async (db, userId: string, text: string, status: number): Promise<OpenerRow | null> => {
    const row = await one<{ profile: boolean; opener: unknown }>(
      db,
      sql`WITH p AS (
            SELECT p.user_id FROM profiles p WHERE p.user_id = ${userId}::bigint FOR NO KEY UPDATE
          ), w AS (
            INSERT INTO profile_openers AS o (user_id, text, status)
            SELECT p.user_id, ${text}::text, ${status}::smallint FROM p
            ON CONFLICT (user_id) DO UPDATE
               SET text = EXCLUDED.text, status = EXCLUDED.status, reject_reason = NULL, updated_at = now()
             WHERE o.text <> EXCLUDED.text
            RETURNING o.text, o.status, o.reject_reason)
          SELECT EXISTS (SELECT 1 FROM p) AS profile,
                 (SELECT jsonb_build_object('text', x.text, 'status', x.status, 'rejectReason', x.reject_reason)
                    FROM (SELECT w.text, w.status, w.reject_reason FROM w
                          UNION ALL
                          SELECT o.text, o.status, o.reject_reason FROM profile_openers o
                           WHERE o.user_id = ${userId}::bigint AND NOT EXISTS (SELECT 1 FROM w)) x) AS opener`,
    );
    if (!row.profile) return null;
    const opener = openerRowSchema.nullable().parse(row.opener);
    // Nothing written, and another question (or none) seen: the same one was saved by another request at the same moment.
    return opener?.text === text ? opener : { text, status, rejectReason: null };
  },
);

/** Takes the account's question away, in any state; true when there was one. */
export const deleteOpener = defineQuery({ name: 'openers.delete', statements: 1 }, async (db, userId: string): Promise<boolean> => {
  return (
    (await execute(
      db,
      sql`DELETE FROM profile_openers
           WHERE user_id = (SELECT p.user_id FROM profiles p WHERE p.user_id = ${userId}::bigint FOR NO KEY UPDATE)`,
    )) === 1
  );
});

export interface ShownOpener {
  /** The viewer may open the person's profile ({@link mayOpenProfile}). */
  visible: boolean;
  /** The approved question; null when there is none to show. */
  text: string | null;
}

/**
 * Somebody else's question, for a viewer who may open their profile: the
 * rule and one primary-key read. `matchesOnly` narrows the rule to an active
 * conversation (a paused viewer keeps those and opens no other profile).
 */
export const openerFor = defineQuery(
  { name: 'openers.for', statements: 1 },
  async (db, viewerId: string, targetId: string, windowDays: number, matchesOnly = false): Promise<ShownOpener> => {
    const row = await one<{ visible: boolean; text: string | null }>(
      db,
      sql`WITH ${pairCtes(viewerId, targetId)}
          SELECT ${mayOpenProfile(viewerId, targetId, windowDays)} AND (NOT ${matchesOnly}::boolean OR (SELECT yes FROM active)) AS visible,
                 (SELECT o.text FROM profile_openers o WHERE o.user_id = ${targetId}::bigint AND o.status = 2) AS text`,
    );
    return { visible: row.visible === true, text: row.visible === true ? row.text : null };
  },
);
