-- 0100 - The pictures the panel puts into the app.
--
-- - app_pictures: one row per picture an admin added, already prepared by
--   the API (upright, WebP, no metadata). Its hash is the first half of the
--   prepared bytes' SHA-256 and its address (GET /v1/pictures/<hash>.webp),
--   so a picture never changes under its name and phones keep it for good;
--   the same picture added twice is one row.
-- - The bytes are kept here and not in the object storage: a few dozen
--   pictures of the app itself, saved with the settings that name them and
--   in the same backup, on a deployment without any storage too. They are
--   compressed already, so EXTERNAL (no second try at it).
-- - audit_log.target_type gains 27 (picture).
--
-- The runner wraps the file in one transaction. The table is new and empty.
-- A second run changes nothing.

CREATE TABLE IF NOT EXISTS app_pictures (
  id          integer     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hash        text        NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{32}$'),
  name        text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  width       integer     NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height      integer     NOT NULL CHECK (height BETWEEN 1 AND 4096),
  bytes       integer     NOT NULL CHECK (bytes BETWEEN 1 AND 2097152),
  blurhash    text        NOT NULL CHECK (char_length(blurhash) BETWEEN 6 AND 100),
  data        bytea       NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  CONSTRAINT app_pictures_whole CHECK (octet_length(data) = bytes)
);
ALTER TABLE app_pictures ALTER COLUMN data SET STORAGE EXTERNAL;

COMMENT ON TABLE app_pictures IS
  'The panel''s pictures for the app (a season, the welcome, a page with nothing on it yet). A setting names one by its path, /v1/pictures/<hash>.webp; hash: the first 32 hex digits of the SHA-256 of data. data: WebP without metadata, at most 1080 pixels wide and 2400 high. A picture a setting names is never deleted (the API''s rule).';

-- ─── Audit target ─────────────────────────────────────────────────────────
COMMENT ON COLUMN audit_log.target_type IS
  '0 none, 1 user, 2 photo, 3 report, 4 appeal, 5 purchase, 6 config, 7 admin, 8 campaign, 9 ticket, 10 verification, 11 message (via a report), 12 feature flag, 13 i18n string, 14 product, 15 plan, 16 legal hold, 17 banned term, 18 device ban, 19 profile field, 20 prompt, 21 support reply, 22 support tag, 23 storage, 24 announcement, 25 help article, 26 app fault, 27 picture.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new table through 0009's default privileges.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    -- Everything but the bytes.
    GRANT SELECT (id, hash, name, width, height, bytes, blurhash, created_at, created_by) ON app_pictures TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
