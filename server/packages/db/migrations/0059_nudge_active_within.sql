-- 0059 - Quiet-turn reminders and the "active recently" cut of the deck.
--
-- - preferences.active_within: 1, 3 or 7 (days); NULL is no cut. The deck
--   worker's refill stops its idle walk there. account_view() and
--   deck_viewer() carry it as preferences.activeWithin (absent when NULL).
-- - app_config: chat.nudge {enabled, afterHours} (on, 24; hours 6 to 72),
--   read by the API when a message or a match arms a reminder in Valkey and
--   by the worker's sweep.
-- - report_file(): a social report (context 5) that names its conversation
--   waits for the chat evidence job, as a chat report does (evidence_at
--   NULL until the copy is taken); a merge keeps that wait.
--
-- The runner wraps the file in one transaction. The column is added bare (no
-- rewrite, no scan: every existing row holds NULL) with its CHECK; three
-- functions are replaced (CREATE OR REPLACE keeps their grants and comments);
-- one row. app_ro reads the new column, as it reads the other preferences
-- columns but interested_in and filters (0009).

ALTER TABLE preferences
  ADD COLUMN active_within smallint CONSTRAINT preferences_active_within CHECK (active_within IN (1, 3, 7));

COMMENT ON COLUMN preferences.active_within IS
  'Deck: only people active in the last 1, 3 or 7 days (the refill''s idle walk stops there). NULL: anyone the deck would show.';

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('chat.nudge', '{"enabled": true, "afterHours": 24}')
ON CONFLICT (key) DO NOTHING;

-- ─── The account's own view: preferences.activeWithin ─────────────────────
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

-- ─── The deck worker's read of the viewer: preferences.activeWithin ───────
CREATE OR REPLACE FUNCTION deck_viewer(
  p_viewer      bigint,
  p_store       smallint,
  p_cross_store boolean,
  p_window_days integer,
  p_with_likers boolean
) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'status', u.status,
           'test', (u.flags & 1) <> 0,
           'gender', u.gender,
           'birthDate', u.birth_date,
           'cell', (CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END)::text,
           'country', CASE WHEN l.travel_until > now() THEN l.travel_country ELSE l.country END,
           'preferences', CASE WHEN pr.user_id IS NOT NULL THEN jsonb_build_object(
                            'interestedIn', pr.interested_in, 'ageMin', pr.age_min, 'ageMax', pr.age_max,
                            'maxDistanceKm', pr.max_distance_km, 'intents', pr.intents, 'flags', pr.flags,
                            'filters', pr.filters, 'activeWithin', pr.active_within) END,
           'attrs', to_jsonb(d.attrs),
           'intents', d.intents,
           'plans', (SELECT jsonb_agg(s.plan_id ORDER BY s.plan_id)
                       FROM subscriptions s
                      WHERE s.user_id = u.id AND s.expires_at > now()
                        AND (p_cross_store OR s.store = 0 OR s.store = p_store)),
           'likers', CASE WHEN p_with_likers THEN coalesce((
                       SELECT jsonb_agg(x.actor_id::text)
                         FROM (SELECT DISTINCT lk.actor_id
                                 FROM likes lk
                                WHERE lk.target_id = u.id
                                  AND lk.id >= id_floor(now() - make_interval(days => p_window_days))
                                LIMIT 20000) x), '[]'::jsonb) END,
           'superLikers', CASE WHEN p_with_likers THEN coalesce((
                            SELECT jsonb_agg(DISTINCT lk.actor_id::text)
                              FROM likes lk
                             WHERE lk.target_id = u.id AND lk.kind = 2
                               AND lk.id >= id_floor(now() - make_interval(days => p_window_days))), '[]'::jsonb) END))
    FROM users u
    LEFT JOIN preferences pr   ON pr.user_id = u.id
    LEFT JOIN user_locations l ON l.user_id = u.id
    LEFT JOIN discovery d      ON d.user_id = u.id
   WHERE u.id = p_viewer
$$;

-- ─── Reports: a social report's chat evidence ─────────────────────────────
CREATE OR REPLACE FUNCTION report_file(
  p_id           bigint,
  p_reporter     bigint,
  p_target       bigint,
  p_context      smallint,
  p_reason       smallint,
  p_details      text,
  p_conversation bigint,
  p_messages     bigint[],
  p_photo        bigint,
  p_call         bigint,
  p_block        boolean
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_match     bigint;
  v_photo     jsonb;
  v_item      jsonb;
  v_report    bigint;
  v_inserted  boolean;
  v_reporters integer;
  v_actioned  integer;
  v_block     jsonb;
  v_holds     integer := 0;
  v_n         integer;
BEGIN
  IF p_reporter = p_target OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p_target) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT m.id INTO v_match FROM matches m
   WHERE m.user_lo = least(p_reporter, p_target) AND m.user_hi = greatest(p_reporter, p_target);
  IF p_conversation IS NOT NULL AND p_conversation IS DISTINCT FROM v_match THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF p_photo IS NOT NULL THEN
    SELECT jsonb_build_object('id', ph.id::text, 'blobVer', ph.blob_ver, 'position', ph.position, 'status', ph.status)
      INTO v_photo FROM photos ph WHERE ph.id = p_photo AND ph.user_id = p_target;
    IF v_photo IS NULL THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  END IF;
  IF p_call IS NOT NULL AND EXISTS (SELECT 1 FROM calls c WHERE c.id = p_call AND c.match_id IS DISTINCT FROM v_match) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  v_item := jsonb_strip_nulls(jsonb_build_object(
    'reportId', p_id::text,
    'atMs', floor(extract(epoch FROM now()) * 1000)::bigint,
    'context', p_context,
    'reason', p_reason,
    'details', p_details,
    'conversationId', p_conversation::text,
    'messageIds', (SELECT jsonb_agg(x::text ORDER BY o) FROM unnest(p_messages) WITH ORDINALITY AS u(x, o)),
    'photo', v_photo,
    'callId', p_call::text,
    'profile', report_profile_snapshot(p_target)));

  INSERT INTO reports AS r (id, target_id, reporter_id, match_id, context, reason, details, evidence, evidence_at, priority)
  VALUES (p_id, p_target, p_reporter, v_match, p_context, p_reason, p_details,
          report_evidence_append('{}'::jsonb, jsonb_build_array(v_item)),
          CASE WHEN p_context = 2 OR (p_context = 5 AND p_conversation IS NOT NULL) THEN NULL ELSE now() END,
          report_weight(p_reason))
  ON CONFLICT (reporter_id, target_id) WHERE status IN (1, 2) AND reporter_id IS NOT NULL
  DO UPDATE SET
    reason      = CASE WHEN report_weight(EXCLUDED.reason) > report_weight(r.reason) THEN EXCLUDED.reason ELSE r.reason END,
    details     = coalesce(EXCLUDED.details, r.details),
    match_id    = coalesce(r.match_id, EXCLUDED.match_id),
    evidence    = report_evidence_append(r.evidence, EXCLUDED.evidence -> 'items'),
    evidence_at = CASE WHEN EXCLUDED.evidence_at IS NULL THEN NULL ELSE r.evidence_at END
  RETURNING r.id, (r.xmax = 0) INTO v_report, v_inserted;

  -- Bounded counts: only as many as the bonuses can use.
  SELECT count(*) INTO v_reporters
    FROM (SELECT DISTINCT x.reporter_id FROM reports x
           WHERE x.target_id = p_target AND x.status IN (1, 2) AND x.reporter_id IS NOT NULL LIMIT 5) d;
  SELECT count(*) INTO v_actioned
    FROM (SELECT 1 FROM reports x WHERE x.target_id = p_target AND x.status = 3 LIMIT 4) d;
  UPDATE reports x
     SET priority = least(100, report_weight(x.reason) + least(20, 5 * greatest(v_reporters - 1, 0)) + least(20, 5 * v_actioned))
   WHERE x.target_id = p_target AND x.status IN (1, 2)
     AND x.priority IS DISTINCT FROM least(100, report_weight(x.reason) + least(20, 5 * greatest(v_reporters - 1, 0)) + least(20, 5 * v_actioned));

  IF p_block THEN
    v_block := block_apply(p_reporter, p_target);
  END IF;

  IF p_reason = 8 THEN
    INSERT INTO legal_holds (id, user_id, report_id, kind)
    SELECT id_next(), p_target, v_report, 1
     WHERE NOT EXISTS (SELECT 1 FROM legal_holds h
                        WHERE h.report_id = v_report AND h.user_id = p_target AND h.released_at IS NULL);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_holds := v_holds + v_n;
    IF v_match IS NOT NULL THEN
      INSERT INTO legal_holds (id, match_id, report_id, kind)
      SELECT id_next(), v_match, v_report, 1
       WHERE NOT EXISTS (SELECT 1 FROM legal_holds h
                          WHERE h.report_id = v_report AND h.match_id = v_match AND h.released_at IS NULL);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_holds := v_holds + v_n;
    END IF;
  END IF;

  RETURN jsonb_build_object('outcome', 'filed', 'reportId', v_report::text, 'merged', NOT v_inserted,
                            'block', v_block, 'holds', v_holds);
END
$$;

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (active_within) ON preferences TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
