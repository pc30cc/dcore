-- 0070 - restore_drills: one row per run of pg-restore-drill
-- (deploy/postgres/restore-drill.sh).
--
-- - restore_drills: when a drill started and finished, how it ended
--   (outcome; 5 a signal stopped it, 6 its scratch copy could not be
--   dropped), the time of the backup it restored (from the backup's own
--   name), that file's size, how long the restore took and the row counts of
--   users, matches and store_purchases in the restored copy. No file name,
--   path, URL, key, host or person.
-- - Written by pg-restore-drill alone, as the superuser over the local
--   socket: one statement per run that inserts its row and deletes the rows
--   older than 2 years (a monthly run keeps about two dozen rows: no index
--   beyond the key).
-- - app_rw reads it (GET /v1/admin/system/backups, the alert checks) and
--   nothing more: the DML 0009's default privileges give every new table,
--   and the identity's sequence, are taken back. app_ro: none.
--
-- The runner wraps the file in one transaction. The table is new and empty.

CREATE TABLE IF NOT EXISTS restore_drills (
  id                 bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz NOT NULL DEFAULT now(),
  outcome            smallint    NOT NULL CHECK (outcome BETWEEN 0 AND 6),
  backup_at          timestamptz,
  size_bytes         bigint      CHECK (size_bytes >= 0),
  restore_ms         integer     CHECK (restore_ms >= 0),
  restored_users     bigint      CHECK (restored_users >= 0),
  restored_matches   bigint      CHECK (restored_matches >= 0),
  restored_purchases bigint      CHECK (restored_purchases >= 0)
);

COMMENT ON TABLE restore_drills IS
  'One row per pg-restore-drill run, written by the script (the superuser, over the socket) in one statement that also deletes the rows older than 2 years. outcome: 0 done, 1 no backup, 2 restore failed, 3 checks failed, 4 no room, 5 interrupted, 6 copy left on the disk. backup_at: the time in the restored backup''s name (NULL: none found). size_bytes: that encrypted file. restore_ms: how long the decryption and restore took (NULL: not restored). restored_users, restored_matches, restored_purchases: the counts of users, matches and store_purchases in the restored copy (NULL: not counted). Never a file name, path, key or person.';

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    -- Read only: the rows are pg-restore-drill's.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON restore_drills FROM app_rw;
    GRANT SELECT ON restore_drills TO app_rw;
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM app_rw', pg_get_serial_sequence('public.restore_drills', 'id'));
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
