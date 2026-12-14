-- 0049 - Admin passkeys: a WebAuthn credential an admin signs in with in
-- place of the TOTP code, after the password.
--
-- - admin_passkeys (0002) gets what the ceremonies need: the relying party
--   id it was registered on (a credential works only on that host, so the
--   panel offers only the ones of its own rp_id), the transports the
--   browser reported, whether the authenticator says it is backed up
--   (synced), and a name the admin gives it (1-40 characters). id becomes
--   bigint like the other identity keys added since.
-- - admin_users.passkey_handle: the WebAuthn user.id, 32 random bytes made
--   when the first passkey is added and kept after (never the admin id).
-- - At most 10 passkeys per admin: the route counts them under the admin
--   row's lock before it inserts.
--
-- The runner wraps the file in one transaction. Nothing wrote admin_passkeys
-- before this file, so the NOT NULL columns without a default meet no rows.

-- ─── admin_passkeys ───────────────────────────────────────────────────────
ALTER TABLE admin_passkeys ALTER COLUMN id TYPE bigint;

ALTER TABLE admin_passkeys
  ADD COLUMN IF NOT EXISTS rp_id      text      NOT NULL CHECK (char_length(rp_id) BETWEEN 1 AND 253),
  ADD COLUMN IF NOT EXISTS transports text[]    NOT NULL DEFAULT '{}' CHECK (cardinality(transports) <= 8),
  ADD COLUMN IF NOT EXISTS backed_up  boolean   NOT NULL DEFAULT false;

ALTER TABLE admin_passkeys DROP CONSTRAINT IF EXISTS admin_passkeys_name_check;
ALTER TABLE admin_passkeys ALTER COLUMN name SET NOT NULL;
ALTER TABLE admin_passkeys
  ADD CONSTRAINT admin_passkeys_name_check CHECK (char_length(name) BETWEEN 1 AND 40);

COMMENT ON TABLE admin_passkeys IS
  'WebAuthn credentials of admin accounts, at most 10 per admin (checked by the route under the admin row''s lock). credential_id is the raw credential id, public_key its COSE key. rp_id: the relying party id it was registered on (the panel''s host, or ADMIN_PASSKEY_RP_ID); one of another rp_id is listed but never offered at sign-in. sign_count: the last counter the authenticator reported (0 when it keeps none). backed_up: the authenticator reported it backed up (a synced passkey). Removing one signs nothing out.';

-- ─── admin_users.passkey_handle ───────────────────────────────────────────
ALTER TABLE admin_users
  ADD COLUMN IF NOT EXISTS passkey_handle bytea UNIQUE CHECK (octet_length(passkey_handle) = 32);

COMMENT ON COLUMN admin_users.passkey_handle IS
  'The WebAuthn user.id of this admin: 32 random bytes made when the first passkey is added, kept after (also when every passkey is removed). Never the admin id; never logged.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_ro reads admin_users by column (0009) and is not given the new one;
-- admin_passkeys stays out of its reach as a whole.
