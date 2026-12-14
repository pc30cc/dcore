-- 0047 - Voice prompts: a profile prompt answered with a recording.
--
-- - profile_prompts gains the recording's id (audio_id, the media id of
--   `vp/<owner>/<id>` in the media bucket) and type (audio_mt: 1 audio/mp4,
--   2 audio/ogg); audio_ms (0004) is its length. A row holds an answer or a
--   recording, never both; a voice prompt (prompt_defs.kind 2) holds a
--   recording, a text prompt an answer (the API writes them so; the
--   constraint holds the pairing of the columns).
-- - profile_card(), account_view(), admin_user_view() and admin_text_view()
--   carry the recording's id (cards only for an approved prompt, as before),
--   from which the API signs its link.
--
-- The runner wraps the file in one transaction. The constraint is checked
-- against the existing rows (every one holds an answer and no recording).

ALTER TABLE profile_prompts
  ADD COLUMN audio_id bigint,
  ADD COLUMN audio_mt smallint CHECK (audio_mt IN (1, 2)),
  ADD CONSTRAINT profile_prompts_audio CHECK (
    (audio_id IS NULL) = (audio_ms IS NULL) AND (audio_id IS NULL) = (audio_mt IS NULL)
    AND (answer IS NULL) <> (audio_id IS NULL));

COMMENT ON COLUMN profile_prompts.audio_id IS 'A voice prompt''s recording (media id; vp/<public owner id>/<audio_id> in the media bucket).';
COMMENT ON COLUMN profile_prompts.audio_mt IS 'The recording''s type: 1 audio/mp4, 2 audio/ogg.';

-- ─── Cards: an approved voice prompt carries its recording ('m') ──────────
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

-- ─── The account's own view: its recordings, whatever their state ─────────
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
                 'uiTemplate', p.ui_template)
          FROM profiles p WHERE p.user_id = u.id),
      'photos', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', ph.id::text, 'position', ph.position, 'status', ph.status,
                 'rejectReason', ph.reject_reason, 'w', ph.width, 'h', ph.height,
                 'blurhash', ph.blurhash, 'blobVer', ph.blob_ver)
               ORDER BY ph.position)
          FROM photos ph WHERE ph.user_id = u.id), '[]'::jsonb),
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
                 'filters', pr.filters)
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

-- ─── Admin views: the recordings the panel plays ──────────────────────────
CREATE OR REPLACE FUNCTION admin_user_view(p_user bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN (
    SELECT admin_user_summary(u) || jsonb_build_object(
             'locale', u.locale,
             'gender', u.gender,
             'birthDate', u.birth_date,
             'deletedAtMs', floor(extract(epoch FROM u.deleted_at) * 1000)::bigint,
             'purgeAtMs', floor(extract(epoch FROM account_purge_at(u.deleted_at)) * 1000)::bigint,
             'deletedVia', u.deleted_via,
             'restoreStatus', u.restore_status,
             'onboardingStep', u.onboarding_step,
             'phoneOnFile', EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 1),
             'googleOnFile', EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 2),
             'heldNow', legal_hold_active(u.id, NULL),
             'profile', (
               SELECT jsonb_build_object(
                        'name', p.display_name, 'about', p.about, 'job', p.job_title,
                        'textState', p.text_state,
                        'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
                        'intention', p.intention, 'completeness', p.completeness, 'version', p.version,
                        'prompts', coalesce((
                          SELECT jsonb_agg(jsonb_build_object(
                                   'position', pp.position, 'promptId', pp.prompt_id, 'answer', pp.answer, 'status', pp.status,
                                   'audioId', pp.audio_id::text, 'audioMs', pp.audio_ms,
                                   'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
                                 ORDER BY pp.position)
                            FROM profile_prompts pp WHERE pp.user_id = u.id), '[]'::jsonb))
                 FROM profiles p WHERE p.user_id = u.id),
             'standing', coalesce((
               SELECT jsonb_agg(admin_action_json(m) ORDER BY m.id DESC)
                 FROM moderation_actions m
                WHERE m.user_id = u.id AND m.kind BETWEEN 1 AND 4 AND m.revoked_at IS NULL
                  AND m.starts_at <= now() AND (m.ends_at IS NULL OR m.ends_at > now())), '[]'::jsonb),
             'openReports', cardinality(ARRAY(
               SELECT r.id FROM reports r WHERE r.target_id = u.id AND r.status IN (1, 2) LIMIT 21)))
      FROM users u
     WHERE u.id = p_user AND u.status <> 8);
END
$$;

CREATE OR REPLACE FUNCTION admin_text_view(p_user bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN (
    SELECT jsonb_build_object(
             'user', admin_user_ref(u),
             'version', p.version,
             'about', p.about,
             'job', p.job_title,
             'textState', p.text_state,
             'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
             'prompts', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'position', pp.position, 'promptId', pp.prompt_id, 'answer', pp.answer, 'status', pp.status,
                        'audioId', pp.audio_id::text, 'audioMs', pp.audio_ms,
                        'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
                      ORDER BY pp.position)
                 FROM profile_prompts pp WHERE pp.user_id = u.id), '[]'::jsonb))
      FROM users u JOIN profiles p ON p.user_id = u.id
     WHERE u.id = p_user AND u.status <> 8);
END
$$;
