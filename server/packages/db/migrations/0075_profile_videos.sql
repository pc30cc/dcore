-- 0075 - The profile's short video.
--
-- - profile_videos: at most one per account (user_id UNIQUE), written by the
--   upload's completion (status 1, processing), finished by the worker's
--   `video/process` (2 waiting for a human, 3 approved, 4 rejected with a
--   photoRejectReason code; no_face is never one) and decided by the panel.
--   Its files are `pvu/<public owner id>/<id>` (the upload, private bucket)
--   and `pv/<public owner id>/<id>.mp4` and `.webp` (media bucket), never on
--   the storage pool's mirrors. A row in review or approved has its length
--   and size (profile_videos_processed).
-- - Statement triggers bump profiles.version on every insert, update and
--   delete, as photos' do (0006): the card cache key and the own view move.
-- - profile_card() carries an approved video as the internal 'vd' (id, w, h,
--   ms, bh), which the API shows only while app_config `profile.video` is
--   on; account_view() carries the account's video in any state ('video').
--   Both are 0047's and 0059's functions otherwise.
-- - account_purge() deletes the account's video row with its prompts (the
--   worker deletes its files by prefix); 0064's function otherwise.
-- - stats_live() gains 'videos': videos waiting for a human (status 2) of
--   accounts not deleted, counted up to the same cap as 'photos'; 0069's
--   function otherwise.
-- - app_config `profile.video` is seeded off, 15 seconds.
-- - Grants as photos: app_rw reads and writes the table (0009's default
--   privileges, granted again here), app_ro reads every column but the
--   blurhash.
--
-- The runner wraps the file in one transaction. A second run changes
-- nothing: the table, its index and its triggers are made only while
-- missing, the functions are replaced by the same definitions (CREATE OR
-- REPLACE keeps their oids and grants), the seed keeps a stored row, and
-- granting a privilege already granted is a no-op.

CREATE TABLE IF NOT EXISTS profile_videos (
  id             bigint      PRIMARY KEY,
  user_id        bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status         smallint    NOT NULL CHECK (status BETWEEN 1 AND 4),
  reject_reason  smallint    CHECK (reject_reason BETWEEN 2 AND 30),
  mod_flags      integer     NOT NULL DEFAULT 0 CHECK (mod_flags >= 0),
  duration_ms    integer     CHECK (duration_ms > 0),
  w              smallint    CHECK (w > 0),
  h              smallint    CHECK (h > 0),
  bytes          integer     CHECK (bytes > 0),
  blurhash       text        CHECK (char_length(blurhash) <= 64),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  decided_by     integer     REFERENCES admin_users (id),
  CONSTRAINT profile_videos_user_key UNIQUE (user_id),
  CONSTRAINT profile_videos_rejected CHECK ((status = 4) = (reject_reason IS NOT NULL)),
  CONSTRAINT profile_videos_processed CHECK (status NOT IN (2, 3) OR (duration_ms IS NOT NULL AND w IS NOT NULL AND h IS NOT NULL))
);

-- The panel's queue: waiting for a human, oldest (lowest id) first.
CREATE INDEX IF NOT EXISTS profile_videos_review_idx ON profile_videos (id) WHERE status = 2;

COMMENT ON TABLE profile_videos IS
  'An account''s short profile video (at most one). status: 1 processing, 2 waiting for a human, 3 approved, 4 rejected. Files: pvu/<public owner id>/<id> (upload, private bucket), pv/<public owner id>/<id>.mp4 and .webp (media bucket).';
COMMENT ON COLUMN profile_videos.reject_reason IS
  'A photoRejectReason code while status is 4 (never 1, no face); the worker sets 8, unreadable.';
COMMENT ON COLUMN profile_videos.mod_flags IS
  'photoModFlags bits of the frames'' automatic checks, OR''ed.';
COMMENT ON COLUMN profile_videos.bytes IS
  'The size of the re-encoded MP4 served from the media bucket.';

DO $triggers$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_videos'::regclass AND tgname = 'profile_videos_version_ins') THEN
    CREATE TRIGGER profile_videos_version_ins AFTER INSERT ON profile_videos
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_new();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_videos'::regclass AND tgname = 'profile_videos_version_upd') THEN
    CREATE TRIGGER profile_videos_version_upd AFTER UPDATE ON profile_videos
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_new();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_videos'::regclass AND tgname = 'profile_videos_version_del') THEN
    CREATE TRIGGER profile_videos_version_del AFTER DELETE ON profile_videos
      REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_old();
  END IF;
END
$triggers$;

-- ─── Cards: an approved video ('vd') ──────────────────────────────────────
CREATE OR REPLACE FUNCTION profile_card(p_user bigint) RETURNS jsonb
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'v', p.version,
           'name', p.display_name,
           'age', CASE WHEN p.hide_age THEN NULL ELSE extract(year FROM age(current_date, u.birth_date))::integer END,
           'gender', u.gender,
           'verified', u.is_verified,
           'intention', p.intention,
           'job', CASE WHEN p.text_state = 2 THEN p.job_title END,
           'about', CASE WHEN p.text_state = 2 THEN p.about END,
           'city', CASE WHEN l.travel_until > now() THEN l.travel_city_id ELSE l.home_city_id END,
           'traveling', CASE WHEN l.travel_until > now() THEN true END,
           'hd', p.hide_distance,
           'so', p.show_online,
           'photos', coalesce((SELECT jsonb_agg(jsonb_build_object('id', ph.id::text, 'w', ph.width, 'h', ph.height,
                                                                   'bh', ph.blurhash, 'bv', ph.blob_ver)
                                                ORDER BY ph.position)
                                 FROM photos ph WHERE ph.user_id = u.id AND ph.status = 3), '[]'),
           'vd', (SELECT jsonb_build_object('id', v.id::text, 'w', v.w, 'h', v.h, 'ms', v.duration_ms, 'bh', v.blurhash)
                    FROM profile_videos v
                   WHERE v.user_id = u.id AND v.status = 3
                     AND v.w IS NOT NULL AND v.h IS NOT NULL AND v.duration_ms IS NOT NULL),
           'prompts', coalesce((SELECT jsonb_agg(jsonb_build_object('p', pp.prompt_id, 'a', pp.answer, 'ms', pp.audio_ms,
                                                                    'm', pp.audio_id::text)
                                                 ORDER BY pp.position)
                                  FROM profile_prompts pp JOIN prompt_defs d ON d.id = pp.prompt_id
                                 WHERE pp.user_id = u.id AND pp.status = 2 AND d.is_active), '[]'),
           'fields', coalesce((SELECT jsonb_agg(jsonb_build_object('f', v.field_id, 'o', v.opt, 'os', v.opts,
                                                                   'n', v.num, 't', v.txt)
                                                ORDER BY f.sort, f.id)
                                 FROM profile_field_values v JOIN profile_field_defs f ON f.id = v.field_id
                                WHERE v.user_id = u.id AND f.is_public AND f.is_active), '[]')))
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN user_locations l ON l.user_id = u.id
   WHERE u.id = p_user
     AND u.status IN (3, 4)
$$;


-- ─── The own view: the video in any state ('video') ───────────────────────
CREATE OR REPLACE FUNCTION account_view(p_user bigint) RETURNS jsonb
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  WITH cfg AS (
    SELECT (SELECT value FROM app_config WHERE key = 'legal.versions') AS legal,
           coalesce((SELECT value FROM app_config WHERE key = 'retention.deleted_account_days')::text::integer, 30) AS grace_days
  ),
  accepted AS (
    SELECT c.kind, max(c.version) AS version
      FROM user_consents c
     WHERE c.user_id = p_user AND c.withdrawn_at IS NULL
     GROUP BY c.kind
  )
  SELECT CASE
    WHEN u.status = 8 THEN jsonb_build_object('status', u.status)
    WHEN u.status = 7 THEN jsonb_build_object(
      'status', u.status,
      'deletedAtMs', floor(extract(epoch FROM u.deleted_at) * 1000)::bigint,
      'purgeAtMs', floor(extract(epoch FROM u.deleted_at + make_interval(days => cfg.grace_days)) * 1000)::bigint)
    ELSE jsonb_strip_nulls(jsonb_build_object(
      'status', u.status,
      'onboardingStep', u.onboarding_step,
      'flags', u.flags,
      'locale', u.locale,
      'country', u.country,
      'birthDate', u.birth_date,
      'gender', u.gender,
      'verified', u.is_verified,
      'notifyFlags', u.notify_flags,
      'profile', (
        SELECT jsonb_build_object(
                 'v', p.version,
                 'name', p.display_name,
                 'about', p.about,
                 'job', p.job_title,
                 'intention', p.intention,
                 'textState', p.text_state,
                 'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
                 'nameRejectReason', p.name_reject_reason,
                 'completeness', p.completeness,
                 'modeMatch', p.mode_match,
                 'modeSocial', p.mode_social,
                 'incognito', p.incognito,
                 'hideAge', p.hide_age,
                 'hideDistance', p.hide_distance,
                 'showOnline', p.show_online,
                 'acceptCalls', p.accept_calls,
                 'uiTemplate', p.ui_template,
                 'instagram', p.instagram,
                 'spotify', p.spotify)
          FROM profiles p WHERE p.user_id = u.id),
      'photos', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', ph.id::text, 'position', ph.position, 'status', ph.status,
                 'rejectReason', ph.reject_reason, 'w', ph.width, 'h', ph.height,
                 'blurhash', ph.blurhash, 'blobVer', ph.blob_ver)
               ORDER BY ph.position)
          FROM photos ph WHERE ph.user_id = u.id), '[]'::jsonb),
      'video', (
        SELECT jsonb_build_object(
                 'id', v.id::text, 'status', v.status, 'rejectReason', v.reject_reason,
                 'durationMs', v.duration_ms, 'w', v.w, 'h', v.h, 'blurhash', v.blurhash)
          FROM profile_videos v WHERE v.user_id = u.id),
      'prompts', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'position', pp.position, 'promptId', pp.prompt_id, 'answer', pp.answer,
                 'audioMs', pp.audio_ms, 'audioId', pp.audio_id::text, 'audioMt', pp.audio_mt, 'status', pp.status,
                 'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
               ORDER BY pp.position)
          FROM profile_prompts pp WHERE pp.user_id = u.id), '[]'::jsonb),
      'fields', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'fieldId', v.field_id, 'option', v.opt, 'options', v.opts, 'number', v.num, 'text', v.txt)
               ORDER BY v.field_id)
          FROM profile_field_values v WHERE v.user_id = u.id), '[]'::jsonb),
      'preferences', (
        SELECT jsonb_build_object(
                 'interestedIn', pr.interested_in, 'ageMin', pr.age_min, 'ageMax', pr.age_max,
                 'maxDistanceKm', pr.max_distance_km, 'intents', pr.intents, 'flags', pr.flags,
                 'filters', pr.filters, 'activeWithin', pr.active_within)
          FROM preferences pr WHERE pr.user_id = u.id),
      'location', (
        SELECT jsonb_build_object(
                 'cityId', l.home_city_id, 'country', l.country, 'source', l.source,
                 'travel', CASE WHEN l.travel_until > now() THEN jsonb_build_object(
                             'cityId', l.travel_city_id, 'country', l.travel_country,
                             'untilMs', floor(extract(epoch FROM l.travel_until) * 1000)::bigint) END)
          FROM user_locations l WHERE l.user_id = u.id),
      'moderation', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', m.id::text, 'kind', m.kind, 'reasonText', m.reason_text,
                 'startsAtMs', floor(extract(epoch FROM m.starts_at) * 1000)::bigint,
                 'endsAtMs', floor(extract(epoch FROM m.ends_at) * 1000)::bigint,
                 'appeal', a.appeal)
               ORDER BY m.id DESC)
          FROM moderation_actions m
          LEFT JOIN LATERAL (
            SELECT jsonb_build_object('id', ap.id::text, 'status', ap.status, 'decisionText', ap.decision_text) AS appeal
              FROM appeals ap WHERE ap.action_id = m.id
             ORDER BY ap.id DESC LIMIT 1) a ON true
         WHERE m.user_id = u.id
           AND m.kind IN (2, 3)
           AND m.revoked_at IS NULL
           AND m.starts_at <= now()
           AND (m.ends_at IS NULL OR m.ends_at > now())), '[]'::jsonb),
      'consents', coalesce((SELECT jsonb_object_agg(a.kind::text, a.version) FROM accepted a), '{}'::jsonb),
      'consentsDue', coalesce((
        SELECT jsonb_agg(k.kind ORDER BY k.kind)
          FROM (VALUES (1, 'terms'), (2, 'privacy'), (3, 'guidelines')) AS k(kind, name)
          LEFT JOIN accepted a ON a.kind = k.kind
         WHERE (cfg.legal ->> k.name)::integer > coalesce(a.version, 0)), '[]'::jsonb),
      'review', CASE WHEN u.status = 2 THEN (
        SELECT jsonb_build_object(
                 'state', r.state,
                 'message', CASE WHEN r.state IN (2, 3) THEN r.reason_text END,
                 'decidedAtMs', CASE WHEN r.state IN (2, 3) THEN floor(extract(epoch FROM r.decided_at) * 1000)::bigint END)
          FROM profile_reviews r WHERE r.user_id = u.id) END))
  END
    FROM users u, cfg
   WHERE u.id = p_user
$$;


-- ─── Live counts (stats/live, once a minute): 'videos' ────────────────────
CREATE OR REPLACE FUNCTION stats_live(p_cap integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_lo  bigint := id_floor(v_day::timestamp AT TIME ZONE 'UTC');
  v_cap integer := greatest(coalesce(p_cap, 10000), 1) + 1;
BEGIN
  RETURN jsonb_build_object(
    'day', v_day::text,
    'signups', (SELECT count(*) FROM users u WHERE u.id >= v_lo AND (u.flags & 1) = 0),
    'matches', (SELECT count(*) FROM matches m WHERE m.id >= v_lo
                   AND m.user_lo NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                   AND m.user_hi NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'calls', (SELECT count(*) FROM calls c WHERE c.id >= v_lo
                 AND c.caller_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                 AND c.callee_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'callsAnswered', (SELECT count(*) FROM calls c WHERE c.id >= v_lo AND c.outcome = 1
                         AND c.caller_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                         AND c.callee_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'reports', (SELECT count(*) FROM reports r WHERE r.id >= v_lo AND r.reporter_id IS NOT NULL
                   AND r.reporter_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    -- The photo and text queues leave deleted and purged accounts out (users.status 7, 8): so do their counts.
    'photos', (SELECT count(*) FROM (SELECT 1 FROM photos p JOIN users u ON u.id = p.user_id
                                      WHERE p.status = 2 AND u.status NOT IN (7, 8) LIMIT v_cap) q),
    'videos', (SELECT count(*) FROM (SELECT 1 FROM profile_videos v JOIN users u ON u.id = v.user_id
                                      WHERE v.status = 2 AND u.status NOT IN (7, 8) LIMIT v_cap) q),
    'texts', (SELECT count(*) FROM (SELECT x.user_id FROM (
                 SELECT p.user_id FROM profiles p JOIN users u ON u.id = p.user_id AND u.status NOT IN (7, 8)
                  WHERE p.text_state = 1 AND (p.about IS NOT NULL OR p.job_title IS NOT NULL)
                 UNION
                 SELECT pp.user_id FROM profile_prompts pp JOIN users u ON u.id = pp.user_id AND u.status NOT IN (7, 8)
                  WHERE pp.status = 1) x LIMIT v_cap) q),
    'reportsOpen', (SELECT count(*) FROM (SELECT 1 FROM reports r WHERE r.status IN (1, 2) LIMIT v_cap) q),
    'reportsUrgent', (SELECT count(*) FROM (SELECT 1 FROM reports r WHERE r.status IN (1, 2) AND r.reason IN (6, 8) LIMIT v_cap) q),
    -- Open reports filed (their id time) more than 24 hours ago: past their answer time.
    'reportsOverdue', (SELECT count(*) FROM (SELECT 1 FROM reports r WHERE r.status IN (1, 2)
                                               AND r.id < id_floor(now() - interval '24 hours') LIMIT v_cap) q),
    'appeals', (SELECT count(*) FROM (SELECT 1 FROM appeals a WHERE a.status = 1 LIMIT v_cap) q),
    'tickets', (SELECT count(*) FROM (SELECT 1 FROM support_tickets s WHERE s.status = 1 LIMIT v_cap) q),
    'revenue', coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency', g.currency, 'micros', g.micros::text, 'estimated', g.estimated) ORDER BY g.currency)
        FROM (SELECT e.currency::text AS currency, sum(e.amount_micros) AS micros, bool_or(e.amount_estimated) AS estimated
                FROM store_events e JOIN store_purchases p ON p.id = e.purchase_id
               WHERE e.id >= v_lo AND e.amount_micros IS NOT NULL AND e.event <> 10 AND NOT p.is_test
                 AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0))
               GROUP BY e.currency) g), '[]'::jsonb));
END;
$$;


-- ─── The account purge: the video's row goes with the profile ─────────────
CREATE OR REPLACE FUNCTION account_purge(p_user bigint, p_now timestamptz DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_now       timestamptz := coalesce(p_now, now());
  v_status    smallint;
  v_deleted   timestamptz;
  v_purge_at  timestamptz;
  v_matches   bigint[];
  v_held      bigint[];
  v_devices   bigint[];
  v_sessions  bigint[];
  v_photos    jsonb;
BEGIN
  SELECT u.status, u.deleted_at INTO v_status, v_deleted FROM users u WHERE u.id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  END IF;
  IF v_status NOT IN (7, 8) THEN
    RETURN jsonb_build_object('outcome', 'not_deleted');
  END IF;
  v_purge_at := account_purge_at(v_deleted);
  IF v_status = 7 AND v_purge_at > v_now THEN
    RETURN jsonb_build_object('outcome', 'not_due',
                              'purgeAtMs', floor(extract(epoch FROM v_purge_at) * 1000)::bigint);
  END IF;
  IF EXISTS (SELECT 1 FROM legal_holds h WHERE h.user_id = p_user AND h.released_at IS NULL) THEN
    RETURN jsonb_build_object('outcome', 'held',
                              'purgeAtMs', floor(extract(epoch FROM v_purge_at) * 1000)::bigint);
  END IF;

  -- The account's conversations, apart from the ones an active hold names.
  SELECT coalesce(array_agg(x.id) FILTER (WHERE NOT x.held), '{}'),
         coalesce(array_agg(x.id) FILTER (WHERE x.held), '{}')
    INTO v_matches, v_held
    FROM (SELECT m.id, EXISTS (SELECT 1 FROM legal_holds h WHERE h.match_id = m.id AND h.released_at IS NULL) AS held
            FROM matches m WHERE m.user_lo = p_user
          UNION ALL
          SELECT m.id, EXISTS (SELECT 1 FROM legal_holds h WHERE h.match_id = m.id AND h.released_at IS NULL)
            FROM matches m WHERE m.user_hi = p_user) x;

  IF cardinality(v_matches) > 0 THEN
    -- Each messages partition is probed by its primary key (match_id, id).
    DELETE FROM messages WHERE match_id = ANY (v_matches);
    -- calls cascade; reports and message requests keep their row (match_id SET NULL).
    DELETE FROM matches WHERE id = ANY (v_matches);
  END IF;

  DELETE FROM message_requests WHERE from_id = p_user;
  DELETE FROM message_requests WHERE to_id = p_user;
  DELETE FROM likes WHERE target_id = p_user;
  DELETE FROM blocks WHERE user_lo = p_user;
  DELETE FROM blocks WHERE user_hi = p_user;

  DELETE FROM verifications WHERE user_id = p_user;
  DELETE FROM profile_prompts WHERE user_id = p_user;
  DELETE FROM profile_videos WHERE user_id = p_user;
  DELETE FROM profile_field_values WHERE user_id = p_user;
  DELETE FROM preferences WHERE user_id = p_user;
  DELETE FROM user_locations WHERE user_id = p_user;
  DELETE FROM profiles WHERE user_id = p_user;
  DELETE FROM discovery WHERE user_id = p_user;

  -- Sessions name devices: both in one statement (foreign keys are checked at its end).
  WITH s AS (DELETE FROM sessions WHERE user_id = p_user RETURNING id),
       d AS (DELETE FROM devices WHERE user_id = p_user RETURNING id)
  SELECT coalesce((SELECT array_agg(s.id) FROM s), '{}'), coalesce((SELECT array_agg(d.id) FROM d), '{}')
    INTO v_sessions, v_devices;
  DELETE FROM auth_identities WHERE user_id = p_user;

  UPDATE users
     SET status = 8, birth_date = NULL, gender = NULL, country = NULL, last_active_on = NULL,
         is_verified = false, restore_status = NULL, install_campaign = NULL
   WHERE id = p_user;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id::text, 'blobVer', p.blob_ver) ORDER BY p.id), '[]')
    INTO v_photos
    FROM photos p WHERE p.user_id = p_user;

  RETURN jsonb_build_object(
    'outcome', 'purged',
    'purgeAtMs', floor(extract(epoch FROM v_purge_at) * 1000)::bigint,
    'matchIds', (SELECT coalesce(jsonb_agg(v::text), '[]') FROM unnest(v_matches) v),
    'heldMatchIds', (SELECT coalesce(jsonb_agg(v::text), '[]') FROM unnest(v_held) v),
    'deviceIds', (SELECT coalesce(jsonb_agg(v::text), '[]') FROM unnest(v_devices) v),
    'sessionIds', (SELECT coalesce(jsonb_agg(v::text), '[]') FROM unnest(v_sessions) v),
    'photos', v_photos);
END;
$$;

-- ─── The switch: off until the panel turns it on ──────────────────────────
INSERT INTO app_config (key, value) VALUES ('profile.video', '{"enabled": false, "maxSeconds": 15}') ON CONFLICT (key) DO NOTHING;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON profile_videos TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (id, user_id, status, reject_reason, mod_flags, duration_ms, w, h, bytes, created_at, decided_at, decided_by)
      ON profile_videos TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
