-- 0058 - The device check of a phone sign-in, on its session.
--
-- - sessions.integrity: the tier of the Play Integrity verdict sent with the
--   code request that made the session, as the API judged it (codes in
--   packages/shared/src/codes.ts, sessionIntegrity). The sign-in writes it in
--   the INSERT that creates the session; a refresh keeps it. Sessions made
--   any other way (Google sign-in, every session before this migration)
--   hold NULL.
-- - app_ro reads it, as it reads the other sessions columns but the hashes.
--
-- The runner wraps the file in one transaction. The column is added bare (no
-- rewrite, no scan) and its CHECK NOT VALID: the rows that exist hold NULL,
-- and every row written later is checked.

ALTER TABLE sessions ADD COLUMN integrity smallint;
ALTER TABLE sessions ADD CONSTRAINT sessions_integrity_check CHECK (integrity BETWEEN 0 AND 3) NOT VALID;

COMMENT ON COLUMN sessions.integrity IS
  'Play Integrity tier of the sign-in code request that made the session: 0 none (no verdict read: the check off, another build, no token, or the decode failed), 1 failed, 2 basic, 3 strong. NULL: not a phone sign-in, or made before the check existed. Never changes.';

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (integrity) ON sessions TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
