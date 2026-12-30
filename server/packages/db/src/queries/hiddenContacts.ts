import { z } from 'zod';
import { execute, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';

/**
 * The phone numbers a person hides from (`hidden_contacts`, migration 0083),
 * one statement each. A number arrives here as its keyed hashes only, and
 * what an owner reads back is an id and a time: nothing says whether the
 * number belongs to anybody. The rule itself lives in SQL (`can_see`,
 * `visible_subset`, `hidden_peers`, context 1).
 */

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

export interface HiddenContact {
  id: string;
  createdAtMs: number;
}

export interface HiddenContactInput {
  id: string;
  ownerId: string;
  /** The number's hash under every key, the current one first. */
  hashes: readonly Buffer[];
  /** The key of the first hash. */
  kid: number;
  /** At most this many numbers per person. */
  max: number;
}

const addedSchema = z.union([
  z.object({ outcome: z.literal('own') }),
  z.object({ outcome: z.literal('full') }),
  z.object({
    outcome: z.enum(['added', 'kept']),
    id,
    createdAtMs: z.number().int().nonnegative(),
    viewerId: id.nullable(),
  }),
]);
/**
 * `own`: the owner's own number; `full`: `max` numbers already; `kept`: the
 * number was hidden before (that row); `added`. `viewerId` is who signs in
 * with the number now, for the server's own follow-up (their prepared
 * lists): it never reaches an answer, an event or a log.
 */
export type HiddenContactAdded = z.infer<typeof addedSchema>;

/** `hidden_contact_add()`: hides the owner from a number. The same statement and steps whether or not it belongs to anybody. */
export const addHiddenContact = defineQuery({ name: 'hiddenContacts.add', statements: 1 }, async (db, input: HiddenContactInput): Promise<HiddenContactAdded> => {
  const row = await one<{ out: unknown }>(
    db,
    sql`SELECT hidden_contact_add(${input.id}::bigint, ${input.ownerId}::bigint, ${input.hashes}::bytea[], ${input.kid}::smallint, ${input.max}::integer) AS out`,
  );
  return addedSchema.parse(row.out);
});

/** Every number the person hides from, newest first: an id and when. */
export const hiddenContactsOf = defineQuery({ name: 'hiddenContacts.of', statements: 1 }, async (db, ownerId: string): Promise<HiddenContact[]> => {
  const rows = await many<{ id: string; created_ms: string }>(
    db,
    sql`SELECT h.id::text AS id, floor(extract(epoch FROM h.created_at) * 1000)::bigint::text AS created_ms
          FROM hidden_contacts h
         WHERE h.owner_id = ${ownerId}::bigint
         ORDER BY h.id DESC`,
  );
  return rows.map((r) => ({ id: r.id, createdAtMs: Number(r.created_ms) }));
});

/** Stops hiding from one number, or with no `contactId` from all of them; how many rows went (a row that is not there, or not theirs, is none). */
export const removeHiddenContacts = defineQuery({ name: 'hiddenContacts.remove', statements: 1 }, async (db, ownerId: string, contactId?: string): Promise<number> =>
  execute(
    db,
    sql`DELETE FROM hidden_contacts h
         WHERE h.owner_id = ${ownerId}::bigint AND (${contactId ?? null}::bigint IS NULL OR h.id = ${contactId ?? null}::bigint)`,
  ),
);

/** Who hid a number and who signs in with it now (null: nobody), for the follow-up of hiding it; null once it is hidden no more. */
export const hiddenContactPair = defineQuery(
  { name: 'hiddenContacts.pair', statements: 1 },
  async (db, contactId: string): Promise<{ ownerId: string; viewerId: string | null } | null> => {
    const row = await maybeOne<{ owner_id: string; viewer_id: string | null }>(
      db,
      sql`SELECT h.owner_id::text AS owner_id, h.viewer_id::text AS viewer_id FROM hidden_contacts h WHERE h.id = ${contactId}::bigint`,
    );
    return row ? { ownerId: row.owner_id, viewerId: row.viewer_id } : null;
  },
);

/**
 * `userId` signs in from now on with the number these hashes are of. The
 * trigger of `auth_identities` does it for the hash the identity is stored
 * under; this is for the number's hashes under the server's other keys,
 * while a key change is under way.
 */
export const holdHiddenNumber = defineQuery({ name: 'hiddenContacts.hold', statements: 1 }, async (tx, userId: string, hashes: readonly Buffer[]): Promise<void> => {
  await execute(tx, sql`SELECT hidden_contacts_hold(${userId}::bigint, ${hashes}::bytea[])`);
});

/**
 * The condition of a list, a page or a count about `viewer` that holds no
 * visibility rule of its own: `owner` has not hidden the number `viewer`
 * signs in with. One probe of `hidden_contacts_viewer_idx`.
 */
export const notHiddenFrom = (viewer: SqlFragment, owner: SqlFragment): SqlFragment =>
  sql`NOT EXISTS (SELECT 1 FROM hidden_contacts hc WHERE hc.viewer_id = ${viewer} AND hc.owner_id = ${owner})`;

/** Everyone who has hidden the number `viewerId` signs in with: left out of whatever is shown, named or counted to `viewerId`. */
export const contactHiders = defineQuery({ name: 'hiddenContacts.hiders', statements: 1 }, async (db, viewerId: string): Promise<string[]> => {
  const rows = await many<{ id: string }>(db, sql`SELECT h.id::text AS id FROM contact_hiders(${viewerId}::bigint) AS h(id)`);
  return rows.map((r) => r.id);
});
