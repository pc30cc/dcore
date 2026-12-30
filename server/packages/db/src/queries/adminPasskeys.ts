import { z } from 'zod';
import { execute, maybeOne, many, one, sql, type SqlFragment } from '../query.js';
import type { AdminSessionInput, AdminSignedIn } from './admin.js';
import { defineQuery } from './define.js';

/**
 * Admin passkeys (0002, 0049): WebAuthn credentials an admin signs in with
 * in place of the TOTP code, and the WebAuthn user handle of each admin
 * (`admin_users.passkey_handle`). Rare writes and the panel's own reads.
 *
 * A credential is kept with the relying party id it was registered on;
 * sign-in reads only the ones of the request's relying party id. Ids leave
 * as decimal strings, times as epoch milliseconds, binary members as
 * Buffers.
 */

const ms = (column: SqlFragment) => sql`(extract(epoch FROM ${column}) * 1000)::bigint`;

const descriptorRow = z.array(z.object({ id: z.string(), transports: z.array(z.string()) }));

export interface AdminPasskeyDescriptor {
  credentialId: Buffer;
  transports: string[];
}

const descriptorsOf = (value: unknown): AdminPasskeyDescriptor[] =>
  descriptorRow.parse(value).map((entry) => ({ credentialId: Buffer.from(entry.id, 'base64'), transports: entry.transports }));

/** This admin's credentials of one relying party id, oldest first, as a json array (id in base64). */
const descriptorsJson = (adminId: SqlFragment, rpId: string) =>
  sql`coalesce((SELECT json_agg(json_build_object('id', encode(p.credential_id, 'base64'), 'transports', p.transports) ORDER BY p.id)
                  FROM admin_passkeys p WHERE p.admin_id = ${adminId} AND p.rp_id = ${rpId}::text), '[]'::json)`;

// ─── Signing in ────────────────────────────────────────────────────────────

export interface AdminPasskeySignInState {
  disabled: boolean;
  locked: boolean;
  totpEnabled: boolean;
  /** The account's passkeys of this relying party id, oldest first. */
  credentials: AdminPasskeyDescriptor[];
}

/** What the sign-in's passkey options need: the account's state and its passkeys of `rpId`. Null: no such admin. */
export const adminPasskeySignInState = defineQuery(
  { name: 'adminPasskeys.signInState', statements: 1 },
  async (db, adminId: number, rpId: string): Promise<AdminPasskeySignInState | null> => {
    const row = await maybeOne<{ disabled: boolean; locked: boolean; totp_enabled: boolean; credentials: unknown }>(
      db,
      sql`SELECT u.disabled_at IS NOT NULL AS disabled, coalesce(u.locked_until > now(), false) AS locked,
                 u.totp_enabled_at IS NOT NULL AS totp_enabled, ${descriptorsJson(sql`u.id`, rpId)} AS credentials
            FROM admin_users u
           WHERE u.id = ${adminId}::integer`,
    );
    return row ? { disabled: row.disabled, locked: row.locked, totpEnabled: row.totp_enabled, credentials: descriptorsOf(row.credentials) } : null;
  },
);

export interface AdminPasskeyForSignIn {
  disabled: boolean;
  locked: boolean;
  totpEnabled: boolean;
  /** Failures counted since the last lock or sign-in. */
  failures: number;
  /** The WebAuthn user handle (null before the first passkey). */
  handle: Buffer | null;
  /** The account's passkey of this relying party id with that credential id, or null. */
  passkey: { id: string; publicKey: Buffer; signCount: number; transports: string[] } | null;
}

/** The account and the one passkey an assertion names (by credential id, of `rpId` only). Null: no such admin. */
export const adminPasskeyForSignIn = defineQuery(
  { name: 'adminPasskeys.forSignIn', statements: 1 },
  async (db, adminId: number, rpId: string, credentialId: Buffer): Promise<AdminPasskeyForSignIn | null> => {
    const row = await maybeOne<{
      disabled: boolean;
      locked: boolean;
      totp_enabled: boolean;
      failures: number;
      handle: Buffer | null;
      passkey_id: string | null;
      public_key: Buffer | null;
      sign_count: string | null;
      transports: string[] | null;
    }>(
      db,
      sql`SELECT u.disabled_at IS NOT NULL AS disabled, coalesce(u.locked_until > now(), false) AS locked,
                 u.totp_enabled_at IS NOT NULL AS totp_enabled, u.failed_logins::integer AS failures, u.passkey_handle AS handle,
                 p.id::text AS passkey_id, p.public_key, p.sign_count::text AS sign_count, p.transports
            FROM admin_users u
            LEFT JOIN admin_passkeys p ON p.admin_id = u.id AND p.rp_id = ${rpId}::text AND p.credential_id = ${credentialId}::bytea
           WHERE u.id = ${adminId}::integer`,
    );
    if (!row) return null;
    return {
      disabled: row.disabled,
      locked: row.locked,
      totpEnabled: row.totp_enabled,
      failures: row.failures,
      handle: row.handle,
      passkey:
        row.passkey_id !== null && row.public_key !== null && row.sign_count !== null
          ? { id: row.passkey_id, publicKey: row.public_key, signCount: Number(row.sign_count), transports: row.transports ?? [] }
          : null,
    };
  },
);

export interface AdminPasskeySignInInput {
  adminId: number;
  passkeyId: string;
  /** The counter read before the signature was checked: another sign-in that moved it meanwhile refuses this one. */
  storedCount: number;
  /** The counter the authenticator reported (0 when it keeps none). */
  newCount: number;
  backedUp: boolean;
  session: AdminSessionInput;
}

/**
 * A passkey signed the sign-in in: clears the failure count and the lock,
 * records the passkey's counter and use, and opens the session (a second
 * factor, `mfa`), in one statement, only while the account is enabled, not
 * locked and enrolled in TOTP, and the counter is still the one read. Null
 * when one of those changed; the caller then rolls the transaction back
 * (the account row may have been written).
 */
export const adminSignInPasskey = defineQuery(
  { name: 'adminPasskeys.signIn', statements: 1 },
  async (tx, input: AdminPasskeySignInInput): Promise<AdminSignedIn | null> => {
    const { session } = input;
    const row = await maybeOne<{ expires_ms: string; roles: string[] | null }>(
      tx,
      sql`WITH signed AS (
            UPDATE admin_users u
               SET failed_logins = 0, locked_until = NULL, last_login_at = now()
             WHERE u.id = ${input.adminId}::integer AND u.disabled_at IS NULL
               AND (u.locked_until IS NULL OR u.locked_until <= now())
               AND u.totp_enabled_at IS NOT NULL
         RETURNING u.id
          ), used AS (
            UPDATE admin_passkeys p
               SET sign_count = ${input.newCount}::bigint, last_used_at = now(), backed_up = ${input.backedUp}::boolean
              FROM signed
             WHERE p.id = ${input.passkeyId}::bigint AND p.admin_id = signed.id AND p.sign_count = ${input.storedCount}::bigint
         RETURNING p.admin_id
          ), s AS (
            INSERT INTO admin_sessions (id, admin_id, expires_at, refreshed_at, ip, refresh_hash, user_agent, mfa)
            SELECT ${session.id}::bigint, used.admin_id, now() + make_interval(secs => ${session.idleSeconds}::integer), now(),
                   ${session.ip}::inet, ${session.refreshHash}::bytea, ${session.userAgent}::text, true
              FROM used
         RETURNING admin_id, expires_at
          )
          SELECT ${ms(sql`s.expires_at`)}::text AS expires_ms,
                 (SELECT array_agg(r.key ORDER BY r.id) FROM admin_user_roles ur JOIN admin_roles r ON r.id = ur.role_id WHERE ur.admin_id = s.admin_id) AS roles
            FROM s`,
    );
    return row ? { expiresAtMs: Number(row.expires_ms), roles: row.roles ?? [] } : null;
  },
);

/**
 * A passkey that answered for a session already open (the password asked
 * again): its counter and its last use, nothing else. False when it changed
 * since it was read, or the account is disabled.
 */
export const adminPasskeyUsed = defineQuery(
  { name: 'adminPasskeys.used', statements: 1 },
  async (db, input: { adminId: number; passkeyId: string; storedCount: number; newCount: number; backedUp: boolean }): Promise<boolean> => {
    const row = await maybeOne<{ id: string }>(
      db,
      sql`UPDATE admin_passkeys p
             SET sign_count = ${input.newCount}::bigint, last_used_at = now(), backed_up = ${input.backedUp}::boolean
            FROM admin_users u
           WHERE p.id = ${input.passkeyId}::bigint AND p.admin_id = ${input.adminId}::integer AND p.sign_count = ${input.storedCount}::bigint
             AND u.id = p.admin_id AND u.disabled_at IS NULL
          RETURNING p.id::text AS id`,
    );
    return row !== null;
  },
);

// ─── One's own passkeys ────────────────────────────────────────────────────

export interface AdminPasskeyRow {
  id: string;
  name: string;
  createdAtMs: number;
  lastUsedAtMs: number | null;
  backedUp: boolean;
  rpId: string;
}

const passkeyRow = z.object({
  id: z.string(),
  name: z.string(),
  created_ms: z.string(),
  last_used_ms: z.string().nullable(),
  backed_up: z.boolean(),
  rp_id: z.string(),
});

const rowOf = (row: unknown): AdminPasskeyRow => {
  const parsed = passkeyRow.parse(row);
  return {
    id: parsed.id,
    name: parsed.name,
    createdAtMs: Number(parsed.created_ms),
    lastUsedAtMs: parsed.last_used_ms === null ? null : Number(parsed.last_used_ms),
    backedUp: parsed.backed_up,
    rpId: parsed.rp_id,
  };
};

/** An admin's passkeys, oldest first (at most 10). */
export const adminPasskeyList = defineQuery({ name: 'adminPasskeys.list', statements: 1 }, async (db, adminId: number): Promise<AdminPasskeyRow[]> => {
  const rows = await many(
    db,
    sql`SELECT p.id::text AS id, p.name, ${ms(sql`p.created_at`)}::text AS created_ms, ${ms(sql`p.last_used_at`)}::text AS last_used_ms,
               p.backed_up, p.rp_id
          FROM admin_passkeys p
         WHERE p.admin_id = ${adminId}::integer
         ORDER BY p.id`,
  );
  return rows.map(rowOf);
});

export interface AdminPasskeyAddState {
  passwordHash: string | null;
  email: string;
  displayName: string;
  disabled: boolean;
  handle: Buffer | null;
  /** Every passkey of the account, whatever its relying party id. */
  total: number;
  /** The account's passkeys of this relying party id (the browser is told not to make one again on them). */
  credentials: AdminPasskeyDescriptor[];
}

/** What adding a passkey asks first: the password to check, the names, the handle and the passkeys there are. */
export const adminPasskeyAddState = defineQuery(
  { name: 'adminPasskeys.addState', statements: 1 },
  async (db, adminId: number, rpId: string): Promise<AdminPasskeyAddState | null> => {
    const row = await maybeOne<{
      password_hash: string | null;
      email: string;
      display_name: string;
      disabled: boolean;
      handle: Buffer | null;
      total: number;
      credentials: unknown;
    }>(
      db,
      sql`SELECT u.password_hash, u.email, u.display_name, u.disabled_at IS NOT NULL AS disabled, u.passkey_handle AS handle,
                 (SELECT count(p.id) FROM admin_passkeys p WHERE p.admin_id = u.id)::integer AS total,
                 ${descriptorsJson(sql`u.id`, rpId)} AS credentials
            FROM admin_users u
           WHERE u.id = ${adminId}::integer`,
    );
    if (!row) return null;
    return {
      passwordHash: row.password_hash,
      email: row.email,
      displayName: row.display_name,
      disabled: row.disabled,
      handle: row.handle,
      total: row.total,
      credentials: descriptorsOf(row.credentials),
    };
  },
);

export interface AdminPasskeyInsert {
  adminId: number;
  /** The handle the options carried: stored when the account has none yet; another one stored meanwhile refuses the add. */
  handle: Buffer;
  rpId: string;
  credentialId: Buffer;
  publicKey: Buffer;
  signCount: number;
  transports: string[];
  backedUp: boolean;
  name: string;
  /** The most passkeys an admin may have. */
  max: number;
}

export type AdminPasskeyInsertOutcome =
  | { outcome: 'added'; row: AdminPasskeyRow }
  /** The account is gone or disabled. */
  | { outcome: 'gone' }
  /** Another handle was stored since the options were made. */
  | { outcome: 'stale' }
  | { outcome: 'too_many' }
  /** That credential id is stored already. */
  | { outcome: 'exists' };

/**
 * Stores a new passkey (inside the caller's transaction): the first takes
 * the account row's lock and keeps the handle, the second counts the
 * account's passkeys under that lock and inserts below `max` (a credential
 * id stored already inserts nothing).
 */
export const adminPasskeyInsert = defineQuery(
  { name: 'adminPasskeys.insert', statements: 2 },
  async (tx, input: AdminPasskeyInsert): Promise<AdminPasskeyInsertOutcome> => {
    const owner = await maybeOne<{ same: boolean }>(
      tx,
      sql`UPDATE admin_users u SET passkey_handle = coalesce(u.passkey_handle, ${input.handle}::bytea)
           WHERE u.id = ${input.adminId}::integer AND u.disabled_at IS NULL
       RETURNING u.passkey_handle = ${input.handle}::bytea AS same`,
    );
    if (!owner) return { outcome: 'gone' };
    if (!owner.same) return { outcome: 'stale' };
    const row = await one<{ total: number; id: string | null; name: string | null; created_ms: string | null; backed_up: boolean | null; rp_id: string | null }>(
      tx,
      sql`WITH n AS (
            SELECT count(p.id)::integer AS total FROM admin_passkeys p WHERE p.admin_id = ${input.adminId}::integer
          ), added AS (
            INSERT INTO admin_passkeys (admin_id, rp_id, credential_id, public_key, sign_count, transports, backed_up, name)
            SELECT ${input.adminId}::integer, ${input.rpId}::text, ${input.credentialId}::bytea, ${input.publicKey}::bytea,
                   ${input.signCount}::bigint, ${input.transports}::text[], ${input.backedUp}::boolean, ${input.name}::text
              FROM n
             WHERE n.total < ${input.max}::integer
            ON CONFLICT (credential_id) DO NOTHING
         RETURNING id, name, created_at, backed_up, rp_id
          )
          SELECT n.total, added.id::text AS id, added.name, ${ms(sql`added.created_at`)}::text AS created_ms, added.backed_up, added.rp_id
            FROM n LEFT JOIN added ON true`,
    );
    if (row.id === null) return { outcome: row.total >= input.max ? 'too_many' : 'exists' };
    return { outcome: 'added', row: rowOf({ ...row, last_used_ms: null }) };
  },
);

export interface AdminPasskeyRenamed {
  row: AdminPasskeyRow;
  before: string;
}

/** Renames one of the admin's passkeys; null when the admin has no such passkey. `before` equal to the new name: nothing was written. */
export const adminPasskeyRename = defineQuery(
  { name: 'adminPasskeys.rename', statements: 1 },
  async (tx, adminId: number, passkeyId: string, name: string): Promise<AdminPasskeyRenamed | null> => {
    const row = await maybeOne<Record<string, unknown> & { before: string }>(
      tx,
      sql`WITH old AS (
            SELECT p.id, p.name, p.created_at, p.last_used_at, p.backed_up, p.rp_id
              FROM admin_passkeys p
             WHERE p.id = ${passkeyId}::bigint AND p.admin_id = ${adminId}::integer
               FOR UPDATE
          ), renamed AS (
            UPDATE admin_passkeys p SET name = ${name}::text FROM old WHERE p.id = old.id AND old.name <> ${name}::text RETURNING p.id
          )
          SELECT old.id::text AS id, ${name}::text AS name, old.name AS before, ${ms(sql`old.created_at`)}::text AS created_ms,
                 ${ms(sql`old.last_used_at`)}::text AS last_used_ms, old.backed_up, old.rp_id
            FROM old`,
    );
    return row ? { row: rowOf(row), before: row.before } : null;
  },
);

/** Removes one of the admin's passkeys; its name, or null when the admin has no such passkey. */
export const adminPasskeyRemove = defineQuery(
  { name: 'adminPasskeys.remove', statements: 1 },
  async (tx, adminId: number, passkeyId: string): Promise<{ name: string; rpId: string } | null> => {
    const row = await maybeOne<{ name: string; rp_id: string }>(
      tx,
      sql`DELETE FROM admin_passkeys WHERE id = ${passkeyId}::bigint AND admin_id = ${adminId}::integer RETURNING name, rp_id`,
    );
    return row ? { name: row.name, rpId: row.rp_id } : null;
  },
);

/** Removes every passkey of an admin (a reset of the second factor); how many there were. */
export const adminPasskeysRemoveAll = defineQuery({ name: 'adminPasskeys.removeAll', statements: 1 }, async (tx, adminId: number): Promise<number> => {
  return execute(tx, sql`DELETE FROM admin_passkeys WHERE admin_id = ${adminId}::integer`);
});
