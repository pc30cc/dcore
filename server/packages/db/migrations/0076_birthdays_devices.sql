-- 0076 - Birthdays people chose to show, and the devices an account is on.
--
-- - profiles.show_birthday: off until the person turns it on (Settings,
--   privacy). profile_card() then carries the birth date as 'bd', internal
--   like 'hd' and 'so': the API answers only "today is their birthday" and
--   never the date. profiles_touch counts the switch as a change of the
--   card; account_view() carries it as 'showBirthday'.
-- - explore_candidates(): kind 7, birthdays: people who show it, born within
--   two days of today's date in the Gregorian year. The worker keeps the
--   ones whose day it is in the Persian calendar, which drifts by a day or
--   two against it. The other kinds are as in 0054.
-- - app_config explore.tabs: a "birthday" tab, where there is none and room.
-- - devices.model: the phone's name as it said at sign-in, for the list of
--   devices an account is signed in on. NULL for rows written before.
--
-- The runner wraps the file in one transaction. Adding the two columns
-- rewrites nothing, and a second run changes nothing.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS show_birthday boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN profiles.show_birthday IS 'Others are told on the day that it is the person''s birthday (never the date). Off until turned on.';

ALTER TABLE devices ADD COLUMN IF NOT EXISTS model text;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.devices'::regclass AND c.conname = 'devices_model_check') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_model_check CHECK (char_length(model) BETWEEN 1 AND 80) NOT VALID;
  END IF;
END
$check$;
COMMENT ON COLUMN devices.model IS 'The phone''s maker and model as the app said at sign-in; shown only to the account itself.';

CREATE OR REPLACE FUNCTION profiles_touch() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.version = OLD.version
     AND (NEW.display_name, NEW.about, NEW.job_title, NEW.intention, NEW.hide_age, NEW.text_state,
          NEW.hide_distance, NEW.show_online, NEW.show_birthday)
         IS DISTINCT FROM (OLD.display_name, OLD.about, OLD.job_title, OLD.intention, OLD.hide_age, OLD.text_state,
                           OLD.hide_distance, OLD.show_online, OLD.show_birthday) THEN
    NEW.version := OLD.version + 1;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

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
           'bd', CASE WHEN p.show_birthday THEN u.birth_date END,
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
                 'showBirthday', p.show_birthday,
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

CREATE OR REPLACE FUNCTION explore_candidates(
  p_viewer        bigint,
  p_res           integer,
  p_cells         bigint[],
  p_country       text,
  p_center        geography,
  p_radius_m      integer,
  p_likers        bigint[],
  p_max_idle_days integer,
  p_seed          bigint,
  p_kind          integer,
  p_goal          integer,
  p_new_days      integer,
  p_limit         integer,
  p_field         smallint,
  p_options       smallint[]
) RETURNS TABLE (
  user_id       bigint,
  profile_ver   integer,
  distance_m    integer,
  active_on     date,
  tie           bigint,
  birth_date    date,
  completeness  smallint,
  quality       smallint,
  flags         smallint,
  intents       smallint,
  height_cm     smallint,
  city_id       integer,
  attrs         smallint[],
  h3_r5         bigint
)
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_gender        smallint;
  v_intents       smallint;
  v_verified_only boolean;
  v_is_test       boolean;
  v_age           integer;
  v_genders       smallint[];
  v_born_after    date;
  v_born_until    date;
  v_hidden        bigint[];
  v_where         text;
  v_extra         text;
  v_order         text;
BEGIN
  IF p_kind NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'explore_candidates: p_kind must be 1 to 7, got %', p_kind;
  END IF;
  IF p_kind = 5 AND (p_goal IS NULL OR p_goal NOT BETWEEN 0 AND 14) THEN
    RAISE EXCEPTION 'explore_candidates: a goal tab needs p_goal 0 to 14, got %', p_goal;
  END IF;
  IF p_kind = 6 AND (p_field IS NULL OR coalesce(cardinality(p_options), 0) = 0) THEN
    RAISE EXCEPTION 'explore_candidates: a collection needs p_field and at least one option';
  END IF;

  SELECT u.gender, pr.intents,
         (pr.flags & 2) <> 0,
         (u.flags & 1) <> 0,
         extract(year FROM age(current_date, u.birth_date))::integer,
         ARRAY(SELECT g::smallint FROM generate_series(1, 3) AS g WHERE (pr.interested_in & (1 << g)) <> 0),
         (current_date - make_interval(years => pr.age_max + 1))::date,
         (current_date - make_interval(years => pr.age_min))::date
    INTO v_gender, v_intents, v_verified_only, v_is_test, v_age, v_genders, v_born_after, v_born_until
    FROM users u JOIN preferences pr ON pr.user_id = u.id
   WHERE u.id = p_viewer AND u.birth_date IS NOT NULL AND u.gender IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_hidden := ARRAY(SELECT h.peer FROM hidden_peers(p_viewer) AS h(peer));

  v_where := CASE p_res
               WHEN 5 THEN 'c.h3_r5 = ANY ($3)'
               WHEN 3 THEN 'c.h3_r3 = ANY ($3)'
               WHEN 0 THEN 'c.country = $4'
             END;
  IF v_where IS NULL THEN
    RAISE EXCEPTION 'explore_candidates: p_res must be 5, 3 or 0, got %', p_res;
  END IF;

  v_extra := CASE p_kind
               WHEN 1 THEN 'TRUE'
               WHEN 2 THEN 'c.active_on >= current_date - 1'
               WHEN 3 THEN '(c.flags & 4) = 0 AND $5 IS NOT NULL'
               WHEN 4 THEN 'c.user_id >= id_floor(now() - make_interval(days => $23))'
               WHEN 5 THEN '(c.intents & (1 << $22)) <> 0'
               WHEN 6 THEN 'EXISTS (SELECT 1 FROM profile_field_values v
                                     WHERE v.user_id = c.user_id AND v.field_id = $24
                                       AND (v.opt = ANY ($25) OR v.opts && $25))'
               WHEN 7 THEN 'to_char(c.birth_date, ''MMDD'') = ANY (ARRAY(SELECT to_char(current_date + n, ''MMDD'') FROM generate_series(-2, 2) AS n))
                            AND EXISTS (SELECT 1 FROM profiles bp WHERE bp.user_id = c.user_id AND bp.show_birthday)'
             END;
  v_order := CASE p_kind
               WHEN 1 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
               WHEN 2 THEN 'c.active_on DESC, 5 DESC'
               WHEN 3 THEN '3 ASC, 5 DESC'
               WHEN 4 THEN 'c.user_id DESC'
               WHEN 5 THEN 'c.active_on DESC, 5 DESC'
               WHEN 6 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
               WHEN 7 THEN 'c.active_on DESC, 5 DESC'
             END;

  RETURN QUERY EXECUTE format($q$
    SELECT c.user_id, c.profile_ver,
           CASE WHEN $5 IS NULL THEN NULL ELSE ST_Distance(c.geo, $5, false)::integer END,
           c.active_on, hashint8extended(c.user_id, $9),
           c.birth_date, c.completeness, c.quality, c.flags, c.intents, c.height_cm, c.city_id, c.attrs, c.h3_r5
      FROM discovery c
     WHERE %s
       AND %s
       AND c.gender = ANY ($13)
       AND c.birth_date > $14 AND c.birth_date <= $15
       AND c.user_id <> $1
       AND (c.interested_in & (1 << $16)) <> 0
       AND $17 BETWEEN c.age_min AND c.age_max
       AND ($18 = 0 OR c.intents = 0 OR ($18 & c.intents) <> 0)
       AND (NOT $19 OR (c.flags & 1) <> 0)
       AND ((c.flags & 2) = 0 OR c.user_id = ANY ($7))
       AND ((c.flags & 8) <> 0) = $20
       AND c.active_on >= current_date - $8
       AND ($6 IS NULL OR ST_DWithin(c.geo, $5, $6, false))
       AND c.user_id <> ALL ($21)
     ORDER BY %s
     LIMIT $12
  $q$, v_where, v_extra, v_order)
  USING p_viewer, p_res, p_cells, p_country, p_center, p_radius_m, p_likers, p_max_idle_days, p_seed,
        p_kind, NULL::bigint, p_limit,
        v_genders, v_born_after, v_born_until, v_gender::integer, v_age, v_intents, v_verified_only, v_is_test,
        v_hidden, p_goal, p_new_days, p_field, p_options;
END;
$fn$;

COMMENT ON FUNCTION explore_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, integer, integer, integer, integer, smallint, smallint[]) IS
  'The Explore worker''s candidates of one tab: the deck''s rules (deck_candidates) with an order and one condition per kind (1 top, 2 online, 3 nearby, 4 new, 5 goal, 6 collection: an answer of p_field among p_options, 7 birthday around today, for people who show it). Never on a request path.';

UPDATE app_config
   SET value = value || '[{"id": "birthday", "kind": "birthday", "goal": null, "feature": null, "enabled": true,
                           "label": {"en": "Birthdays today", "fa": "تولدشونه!", "tr": "Bugün doğanlar"}}]'::jsonb,
       updated_at = now()
 WHERE key = 'explore.tabs'
   AND jsonb_array_length(value) < 8
   AND NOT value @> '[{"kind": "birthday"}]'
   AND NOT value @> '[{"id": "birthday"}]';
