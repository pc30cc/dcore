-- 0060 - The help page's articles, and the automatic spam detectors' setting.
--
-- - help_articles: a question and its answer per language, under a topic,
--   at a position in it, for one store or both. A draft is the panel's own;
--   a published one is served by GET /v1/help (built from one statement and
--   kept in kv-cache under the version help:v, which every panel save
--   moves). rev + 1 a save.
-- - help_articles_published_cap: at most 300 published at once. A row that
--   becomes published takes one advisory lock before it counts, so two
--   publishes cannot both see room for one more.
-- - audit_log.target_type gains 25 (help article).
-- - app_config: spam {likeBurst {minSwipes, ratio}, copied {conversations},
--   autoShadowban} (200, 0.95, 8, off), read by the API on the swipe and
--   message paths.
-- - reports.evidence documented, a detector's included.
--
-- The runner wraps the file in one transaction. The table is new and empty;
-- one app_config row.

-- ─── help_articles ────────────────────────────────────────────────────────
-- Texts: an object of languages (two lowercase letters), each a question of
-- 1 to 160 characters and an answer of 1 to 4000, nothing else.
CREATE OR REPLACE FUNCTION help_texts_valid(p_texts jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN jsonb_typeof(p_texts) IS DISTINCT FROM 'object' THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_each(p_texts) e
       WHERE e.key !~ '^[a-z]{2}$'
          OR jsonb_typeof(e.value) <> 'object'
          OR jsonb_typeof(e.value -> 'question') IS DISTINCT FROM 'string'
          OR jsonb_typeof(e.value -> 'answer') IS DISTINCT FROM 'string'
          OR char_length(e.value ->> 'question') NOT BETWEEN 1 AND 160
          OR char_length(e.value ->> 'answer') NOT BETWEEN 1 AND 4000
          OR EXISTS (SELECT 1 FROM jsonb_object_keys(e.value) k WHERE k NOT IN ('question', 'answer')))
  END
$$;

CREATE TABLE IF NOT EXISTS help_articles (
  id          integer     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rev         integer     NOT NULL DEFAULT 1 CHECK (rev > 0),
  topic       smallint    NOT NULL CHECK (topic BETWEEN 1 AND 8),
  position    integer     NOT NULL DEFAULT 0 CHECK (position >= 0),
  store       smallint    CHECK (store IN (1, 2)),
  status      smallint    NOT NULL DEFAULT 1 CHECK (status IN (1, 2)),
  texts       jsonb       NOT NULL DEFAULT '{}' CONSTRAINT help_articles_texts CHECK (help_texts_valid(texts)),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  CONSTRAINT help_articles_published_text CHECK (status = 1 OR texts <> '{}'::jsonb)
);

-- The published ones in the order GET /v1/help lists them; the panel's list by topic and place.
CREATE INDEX IF NOT EXISTS help_articles_published_idx ON help_articles (topic, position, id) WHERE status = 2;
CREATE INDEX IF NOT EXISTS help_articles_topic_idx ON help_articles (topic, position, id);

COMMENT ON TABLE help_articles IS
  'topic: 1 account, 2 profile, 3 matching, 4 chat and calls, 5 safety, 6 subscriptions, 7 privacy, 8 sign in. status: 1 draft, 2 published. store: 1 play, 2 bazaar (NULL: both builds). texts: {"<locale>": {"question", "answer"}}; a language left out falls back to English when served. position: the place in its topic (lower first). GET /v1/help serves the published ones (at most 300, help_articles_published_cap), cached in kv-cache under help:v.';

-- ─── At most 300 published ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION help_articles_published_cap() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status <> 2 THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 2 THEN
    RETURN NEW;
  END IF;
  -- The row becomes published: one such row at a time counts the others
  -- (each statement here reads with a fresh snapshot, so it sees the one before).
  PERFORM pg_advisory_xact_lock(1751477360, 0);
  IF (SELECT count(*) FROM help_articles a WHERE a.status = 2 AND a.id <> NEW.id) >= 300 THEN
    RAISE EXCEPTION 'at most 300 help articles published at once' USING ERRCODE = 'P0001', HINT = 'too_many_help_articles';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS help_articles_published_cap ON help_articles;
CREATE TRIGGER help_articles_published_cap BEFORE INSERT OR UPDATE ON help_articles FOR EACH ROW EXECUTE FUNCTION help_articles_published_cap();

-- ─── Audit target ─────────────────────────────────────────────────────────
COMMENT ON COLUMN audit_log.target_type IS
  '0 none, 1 user, 2 photo, 3 report, 4 appeal, 5 purchase, 6 config, 7 admin, 8 campaign, 9 ticket, 10 verification, 11 message (via a report), 12 feature flag, 13 i18n string, 14 product, 15 plan, 16 legal hold, 17 banned term, 18 device ban, 19 profile field, 20 prompt, 21 support reply, 22 support tag, 23 storage, 24 announcement, 25 help article.';

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('spam', '{"likeBurst": {"minSwipes": 200, "ratio": 0.95}, "copied": {"conversations": 8}, "autoShadowban": false}')
ON CONFLICT (key) DO NOTHING;

-- ─── reports.evidence ─────────────────────────────────────────────────────
COMMENT ON COLUMN reports.evidence IS
  'A person''s report: {"items": [...]} and, once copied, {"chat": [...]}. A detector''s (reporter_id NULL): {"detector": "like_burst" | "copied_messages", "window": "1h" | "24h", "counts": {...}, "sample"?: the text as last sent (copied_messages, at most 300 characters)}. Emptied at evidence_purge_at.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new table through 0009's default privileges;
-- the trigger function runs with the writer's rights.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (id, rev, topic, position, store, status, texts, created_at, created_by, updated_at, updated_by)
      ON help_articles TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
