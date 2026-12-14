-- 0061 - backup_runs: one row per run of pg-backup (deploy/postgres/backup.sh).
--
-- - backup_runs: when a run started and finished, how it ended (outcome),
--   the size of the encrypted file it wrote, whether the file went off-site
--   and the BACKUP_KEEP_DAYS it ran with. No file name, URL, key or host.
-- - Written by pg-backup alone, as the superuser over the local socket: one
--   statement per run that inserts its row and deletes the rows older than
--   90 days (a nightly run keeps about a hundred rows: no index beyond the
--   key).
-- - app_rw reads it (GET /v1/admin/system/backups) and nothing more: the DML
--   0009's default privileges give every new table, and the identity's
--   sequence, are taken back. app_ro: none.
--
-- The runner wraps the file in one transaction. The table is new and empty.

CREATE TABLE IF NOT EXISTS backup_runs (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  outcome     smallint    NOT NULL CHECK (outcome BETWEEN 0 AND 5),
  size_bytes  bigint      CHECK (size_bytes >= 0),
  offsite     smallint    NOT NULL CHECK (offsite BETWEEN 0 AND 2),
  keep_days   smallint    CHECK (keep_days BETWEEN 1 AND 3650)
);

COMMENT ON TABLE backup_runs IS
  'One row per pg-backup run, written by the script (the superuser, over the socket) in one statement that also deletes the rows older than 90 days. outcome: 0 done, 1 not written (the settings refused, the dump or the encryption failed), 2 upload failed (written, not uploaded), 3 off-site settings unusable (written, not uploaded: the run''s 64), 4 off-site copies kept (written and uploaded, nothing pruned: the bucket keeps versions or locks objects, the run''s 75), 5 prune failed (written, a prune ended otherwise). offsite: 0 not set up (no BACKUP_S3_URL), 1 uploaded, 2 not uploaded. size_bytes: the encrypted file (NULL: none written). keep_days: the run''s BACKUP_KEEP_DAYS (NULL: the settings were refused). Never a file name, URL, key or host.';

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    -- Read only: the rows are pg-backup's.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON backup_runs FROM app_rw;
    GRANT SELECT ON backup_runs TO app_rw;
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM app_rw', pg_get_serial_sequence('public.backup_runs', 'id'));
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
