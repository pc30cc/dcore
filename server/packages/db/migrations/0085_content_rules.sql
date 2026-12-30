-- 0085 - The rules of what people may put up: banned words with a severity
-- for each place, a photo refused for its dress, photos looked at again, and
-- how long the oldest photo has waited.
--
-- - banned_terms: a word (term, match_kind, locale) may now have a row per
--   severity, each with the places (scope bits) it applies in: refused in a
--   profile, asked about in a message. banned_terms_key takes the scope in,
--   and one unique index per place keeps two rows of a word from naming the
--   same place. The rows there are stay as they are: a word that had one row
--   still has one. banned_terms_key keeps its name, so an API that predates
--   this (it inserts ON CONFLICT ON CONSTRAINT banned_terms_key) still adds
--   words; one that names a place the word already has meets a unique
--   violation, which it answers as "this term exists".
-- - photos.reject_reason: 10, dress. profile_videos.reject_reason holds the
--   same codes.
-- - photos_approved_idx: the panel's list of photos approved before a day,
--   the longest approved first. A photo kept there has decided_at and
--   decided_by moved to now and to the admin who looked, and leaves the list;
--   its status never changes, so it stays on the person's card throughout.
-- - stats_rollup_moderation() (0035) counts a photo kept that way
--   (audit_log action photo.keep) as a decision, and times a photo's wait
--   only when the decision took it out of the queue: a photo approved last
--   year and refused today did not wait a year.
-- - stats_waiting(): what stats_live() (0075's, unchanged) does not count, in
--   the same statement once a minute: since when the oldest photo has waited
--   for a human with the minutes the alert waits for (`photos.rules`), and
--   the people with a text waiting, an opening question (0084) included, in
--   place of stats_live()'s 'texts'.
-- - app_config `photos.rules`: dress is not offered as a reason, the alert
--   after 120 minutes (0: no alert).
--
-- The runner wraps the file in one transaction. A second run changes
-- nothing: the key is replaced only while it lacks the scope, the indexes are
-- made only while missing, the functions are replaced by the same definitions,
-- the seed keeps a stored row, and granting a privilege already granted is a
-- no-op. On a database with very many photos, build photos_approved_idx by
-- hand first (CREATE INDEX CONCURRENTLY under the same name): this then skips
-- it.

-- ─── Banned words: a severity for each place ──────────────────────────────
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                  WHERE c.conrelid = 'public.banned_terms'::regclass AND c.conname = 'banned_terms_key' AND cardinality(c.conkey) = 4) THEN
    ALTER TABLE banned_terms DROP CONSTRAINT IF EXISTS banned_terms_key;
    ALTER TABLE banned_terms ADD CONSTRAINT banned_terms_key UNIQUE NULLS NOT DISTINCT (term, match_kind, locale, scope);
  END IF;
END
$key$;

-- A word has at most one severity in a place: one index per scope bit.
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_name_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 1) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_about_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 2) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_prompts_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 4) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_messages_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 8) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_job_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 16) <> 0;

COMMENT ON TABLE banned_terms IS
  'A word (term, match_kind, locale) has one row per severity, with the places it applies in; no place is in two rows of a word. match_kind: 1 substring, 2 whole word, 3 regular expression (RE2 syntax, checked by the API). severity: 1 ask "are you sure?", 2 allow and flag for review, 3 refuse. scope bitmask: 1 name, 2 about, 4 prompts, 8 messages, 16 job title.';
COMMENT ON COLUMN banned_terms.scope IS
  'Bitmask: 1 name, 2 about, 4 prompts, 8 messages, 16 job title. 4 covers a prompt answer and the opening question.';

-- ─── Photos: dress, and photos looked at again ────────────────────────────
COMMENT ON COLUMN photos.reject_reason IS
  '1 no face visible, 2 nudity or sexual content, 3 violence, 4 text or contact details, 5 someone else, 6 blurry or too small, 7 a minor in the photo, 8 unreadable file, 9 other, 10 dress against the rules. Shown to the uploader as the text photo.reject.<code>; the worker sets 6 and 8; 10 only while app_config photos.rules offers it.';
COMMENT ON COLUMN photos.decided_at IS
  'When its status was decided, or an approved photo was last looked at again and kept.';

CREATE INDEX IF NOT EXISTS photos_approved_idx ON photos (decided_at, id) WHERE status = 3;

INSERT INTO app_config (key, value) VALUES ('photos.rules', '{"dress": false, "alert_minutes": 120}') ON CONFLICT (key) DO NOTHING;

-- ─── What waits for a human, beside stats_live()'s counts ─────────────────
CREATE OR REPLACE FUNCTION stats_waiting(p_cap integer) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    -- Deleted and purged accounts (users.status 7, 8) are in no queue.
    'texts', (SELECT count(*) FROM (SELECT x.user_id FROM (
                 SELECT p.user_id FROM profiles p JOIN users u ON u.id = p.user_id AND u.status NOT IN (7, 8)
                  WHERE p.text_state = 1 AND (p.about IS NOT NULL OR p.job_title IS NOT NULL)
                 UNION
                 SELECT pp.user_id FROM profile_prompts pp JOIN users u ON u.id = pp.user_id AND u.status NOT IN (7, 8)
                  WHERE pp.status = 1
                 UNION
                 SELECT o.user_id FROM profile_openers o JOIN users u ON u.id = o.user_id AND u.status NOT IN (7, 8)
                  WHERE o.status = 1) x LIMIT greatest(coalesce(p_cap, 10000), 1) + 1) q),
    -- The first row of the photo queue (photos_review_queue_idx): a photo waits since its upload, the time its id was minted.
    'photoWait', jsonb_build_object(
      'sinceMs', (SELECT id_ms(p.id) FROM photos p JOIN users u ON u.id = p.user_id
                   WHERE p.status = 2 AND u.status NOT IN (7, 8) ORDER BY p.id LIMIT 1),
      'alertMinutes', coalesce((SELECT (c.value ->> 'alert_minutes')::integer FROM app_config c WHERE c.key = 'photos.rules'), 120)))
$$;

-- ─── The team's daily figures ─────────────────────────────────────────────
-- As 0035, with the photos looked at again: photo.keep is a decision about a
-- photo, and a photo's waiting time is counted only from the queue (a row
-- without the state before is one from it).
CREATE OR REPLACE FUNCTION stats_rollup_moderation(p_day date) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_lo bigint := id_floor(p_day::timestamp AT TIME ZONE 'UTC');
  v_hi bigint := id_floor((p_day + 1)::timestamp AT TIME ZONE 'UTC');
  v_n  integer;
BEGIN
  DELETE FROM stats_moderation_daily WHERE day = p_day;
  WITH a AS (
    SELECT a.id, a.admin_id, a.action, a.target_type, a.target_id, a.detail
      FROM audit_log a
     WHERE a.id >= v_lo AND a.id < v_hi AND a.admin_id IS NOT NULL
       AND a.action IN ('photo.approve', 'photo.reject', 'photo.keep', 'text.approve', 'text.reject',
                        'report.resolve', 'report.dismiss', 'appeal.uphold', 'appeal.overturn')
  ), d AS (
    SELECT a.admin_id, split_part(a.action, '.', 1) AS kind,
           CASE a.target_type
             WHEN 3 THEN (SELECT r.target_id FROM reports r WHERE r.id = a.target_id)
             WHEN 4 THEN (SELECT ap.user_id FROM appeals ap WHERE ap.id = a.target_id)
             ELSE a.target_id END AS subject,
           CASE
             WHEN a.target_type IN (3, 4) AND a.target_id > 0 THEN (a.id >> 22) - (a.target_id >> 22)
             WHEN a.action IN ('photo.approve', 'photo.reject') AND coalesce(a.detail #>> '{before,status}', 'review') = 'review'
                  AND (a.detail->>'photoId') ~ '^[1-9][0-9]{0,17}$'
               THEN (a.id >> 22) - ((a.detail->>'photoId')::bigint >> 22)
           END AS wait_ms
      FROM a
  ), kept AS (
    SELECT * FROM d WHERE d.subject IS NULL OR d.subject NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
  ), per AS (
    SELECT k.admin_id, count(*) AS decisions,
           count(*) FILTER (WHERE k.kind = 'photo') AS photos, count(*) FILTER (WHERE k.kind = 'text') AS texts,
           count(*) FILTER (WHERE k.kind = 'report') AS reports, count(*) FILTER (WHERE k.kind = 'appeal') AS appeals,
           count(*) FILTER (WHERE k.wait_ms >= 0) AS timed,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY k.wait_ms) FILTER (WHERE k.wait_ms >= 0) AS p50_ms
      FROM kept k GROUP BY k.admin_id
  ), o AS (
    SELECT ma.admin_id, count(*) AS n
      FROM a
      JOIN appeals ap ON ap.id = a.target_id
      JOIN moderation_actions ma ON ma.id = ap.action_id
     WHERE a.action = 'appeal.overturn' AND a.target_type = 4 AND ma.admin_id IS NOT NULL
       AND ap.user_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
     GROUP BY ma.admin_id
  )
  INSERT INTO stats_moderation_daily (day, admin_id, decisions, photos, texts, reports, appeals, timed, response_p50_s, overturned)
  SELECT p_day, coalesce(per.admin_id, o.admin_id), coalesce(per.decisions, 0), coalesce(per.photos, 0), coalesce(per.texts, 0),
         coalesce(per.reports, 0), coalesce(per.appeals, 0), coalesce(per.timed, 0), round(per.p50_ms / 1000)::integer,
         coalesce(o.n, 0)
    FROM per FULL JOIN o ON o.admin_id = per.admin_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('rows', v_n);
END;
$$;

-- ─── Grants ───────────────────────────────────────────────────────────────
-- The worker's figures, as stats_live() (0035): the API cannot run it.
REVOKE ALL ON FUNCTION stats_waiting(integer) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_maint') THEN
    GRANT EXECUTE ON FUNCTION stats_waiting(integer) TO app_maint;
  ELSE
    RAISE NOTICE 'role app_maint does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
