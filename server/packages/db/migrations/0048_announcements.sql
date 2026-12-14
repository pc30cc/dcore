-- 0048 - In-app announcements: a banner or a dialog the panel writes and the
-- app shows. They ride the configuration documents (config.snapshot reads
-- the live ones), so no statement on the app's read path touches the table.
--
-- - announcements: texts per language, an in-app destination, an audience
--   (plans, inclusive version codes) checked by the app, and a window of at
--   most 90 days. A draft and a published one change (rev + 1 a save); an
--   ended one is kept as it was.
-- - announcements_live_idx: the published ones by their end, which the
--   snapshot reads.
-- - announcements_live_cap: at most 10 published and not past their end at
--   once. A row that becomes live takes one advisory lock before it counts,
--   so two publishes cannot both see room for one more.
-- - audit_log.target_type gains 24 (announcement).
--
-- The runner wraps the file in one transaction. The table is new and empty.

-- ─── announcements ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS announcements (
  id            integer     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rev           integer     NOT NULL DEFAULT 1 CHECK (rev > 0),
  name          text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind          smallint    NOT NULL DEFAULT 1 CHECK (kind IN (1, 2)),
  status        smallint    NOT NULL DEFAULT 1 CHECK (status IN (1, 2, 3)),
  store         smallint    CHECK (store IN (1, 2)),
  texts         jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(texts) = 'object'),
  link          jsonb       CHECK (jsonb_typeof(link) = 'object'),
  audience      jsonb       NOT NULL DEFAULT '{"plans": "any", "minVersion": null, "maxVersion": null}'
                            CHECK (jsonb_typeof(audience) = 'object' AND audience ->> 'plans' IN ('any', 'free', 'paid')),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  dismissible   boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  published_at  timestamptz,
  published_by  integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  ended_at      timestamptz,
  ended_by      integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  CONSTRAINT announcements_window CHECK (ends_at > starts_at),
  CONSTRAINT announcements_span CHECK (ends_at <= starts_at + interval '90 days'),
  CONSTRAINT announcements_published CHECK (status = 1 OR published_at IS NOT NULL),
  CONSTRAINT announcements_ended CHECK ((status = 3) = (ended_at IS NOT NULL))
);

-- The live ones by their end (config.snapshot, the cap); the panel's list per status, newest first.
CREATE INDEX IF NOT EXISTS announcements_live_idx ON announcements (ends_at) WHERE status = 2;
CREATE INDEX IF NOT EXISTS announcements_status_idx ON announcements (status, id);

COMMENT ON TABLE announcements IS
  'kind: 1 banner, 2 dialog. status: 1 draft, 2 published, 3 ended. store: 1 play, 2 bazaar (NULL: both builds). texts: {"<locale>": {"title", "body", "action"?}}; a language left out is not shown in it. link: {"to": "discover" | "likes" | "chats" | "profile" | "profile_edit" | "plans", "plan"?} or NULL (the button closes it). audience: {"plans": "any" | "free" | "paid", "minVersion": n | null, "maxVersion": n | null}, checked by the app with its window. name is the panel''s own. Every config document (GET /v1/config) carries the published ones not past their end, at most 10 at once (announcements_live_cap). What the app reports of one is counted in Valkey, never here.';

-- ─── At most 10 live ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION announcements_live_cap() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status <> 2 OR NEW.ends_at <= now() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 2 AND OLD.ends_at > now() THEN
    RETURN NEW;
  END IF;
  -- The row becomes live: one such row at a time counts the others (each
  -- statement here reads with a fresh snapshot, so it sees the one before).
  PERFORM pg_advisory_xact_lock(1634627183, 0);
  IF (SELECT count(*) FROM announcements a WHERE a.status = 2 AND a.ends_at > now() AND a.id <> NEW.id) >= 10 THEN
    RAISE EXCEPTION 'at most 10 announcements published at once' USING ERRCODE = 'P0001', HINT = 'too_many_announcements';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS announcements_live_cap ON announcements;
CREATE TRIGGER announcements_live_cap BEFORE INSERT OR UPDATE ON announcements FOR EACH ROW EXECUTE FUNCTION announcements_live_cap();

-- ─── Audit target ─────────────────────────────────────────────────────────
COMMENT ON COLUMN audit_log.target_type IS
  '0 none, 1 user, 2 photo, 3 report, 4 appeal, 5 purchase, 6 config, 7 admin, 8 campaign, 9 ticket, 10 verification, 11 message (via a report), 12 feature flag, 13 i18n string, 14 product, 15 plan, 16 legal hold, 17 banned term, 18 device ban, 19 profile field, 20 prompt, 21 support reply, 22 support tag, 23 storage, 24 announcement.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new table through 0009's default privileges;
-- the trigger function runs with the writer's rights.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (id, rev, name, kind, status, store, texts, link, audience, starts_at, ends_at, dismissible,
                  created_at, created_by, updated_at, updated_by, published_at, published_by, ended_at, ended_by)
      ON announcements TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
