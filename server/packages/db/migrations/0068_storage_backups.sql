-- 0068 - database backups copied to storage pool members: the nightly file
-- pg-backup writes (already encrypted) is also copied by the worker to every
-- member marked for it, and kept there as long as on the server.
--
-- - storage_members.backups boolean NOT NULL DEFAULT false: the member takes
--   the copies. Never on member 0 (the deployment's own store) or on an old
--   deployment store (location source env or env-old):
--   storage_members_backups. The admin route turns it on only while the
--   member is on and its current settings passed a Test.
-- - storage_backup_copies (member_id, file, size_bytes, copied_at): one row
--   per file proven whole on a member (its HEAD or SIZE answered the local
--   size); the row goes only once the copy's delete is proven. The file name
--   is the form pg-backup writes (<database>-<yyyymmdd>T<hhmmss>Z.dump.gpg):
--   storage_backup_copies_file. No URL, key, host or path is stored.
-- - app_rw reads and writes both (0009's default privileges, granted again
--   here by name); app_ro reads neither (0042 granted it named columns of
--   storage_members only, never backups; the REVOKE of the new table is
--   explicit).
--
-- The runner wraps the file in one transaction. The column takes a constant
-- default (no rewrite) and its CHECK holds for every existing row (all
-- false). A second run changes nothing: the column, the table and each
-- constraint are made only while missing, grants are idempotent.

ALTER TABLE storage_members ADD COLUMN IF NOT EXISTS backups boolean NOT NULL DEFAULT false;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'storage_members_backups' AND conrelid = 'storage_members'::regclass) THEN
    ALTER TABLE storage_members ADD CONSTRAINT storage_members_backups CHECK (NOT backups OR (id <> 0 AND NOT (location ? 'source')));
  END IF;
END
$constraints$;

COMMENT ON COLUMN storage_members.backups IS
  'The member takes copies of the nightly database backup file (already encrypted with the backup passphrase), kept there as long as on the server; never member 0 or an old deployment store. Off: no new copy; the copies there stay until they age out and are still pruned.';

CREATE TABLE IF NOT EXISTS storage_backup_copies (
  member_id  smallint    NOT NULL REFERENCES storage_members (id),
  file       text        NOT NULL,
  size_bytes bigint      NOT NULL CHECK (size_bytes >= 0),
  copied_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, file),
  CONSTRAINT storage_backup_copies_file CHECK (file ~ '^[a-z0-9_]{1,63}-[0-9]{8}T[0-9]{6}Z\.dump\.gpg$')
);

COMMENT ON TABLE storage_backup_copies IS
  'One row per backup file proven whole on a pool member (its HEAD or SIZE answered the local size), written by the worker after the copy; deleted only once the copy''s delete is proven (its stamp older than BACKUP_KEEP_DAYS, or the member emptied). file: the file name only (S3: db/<deployment_id>/<file> in the member''s private bucket; FTP: db/<file> in its folder). Never a URL, key, host or path.';

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage_backup_copies TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    REVOKE ALL ON storage_backup_copies FROM app_ro;
    REVOKE SELECT (backups) ON storage_members FROM app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: revokes skipped';
  END IF;
END
$grants$;
