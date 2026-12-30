-- 0084 - A person's opening question.
--
-- - profile_openers: at most one per profile, one line of at most 120
--   characters («بهترین چای زندگیت کجا بود؟»), written by its owner and
--   moderated like a prompt answer (textState codes: 1 checking, 2 approved,
--   3 rejected with a textRejectReason code). Others read it only while it is
--   approved. The row goes with the profile's (ON DELETE CASCADE), so
--   account_purge() and an under-age refusal, which delete the profile,
--   delete it too.
-- - Statement triggers bump profiles.version on every insert, update and
--   delete, as profile_prompts' do (0006): a text decision names the version
--   its admin read, so one made on another question is refused as stale.
-- - profile_text_decide() decides the opener with the other texts. It gets
--   p_reject_opener as a last argument with a default: a call without it (an
--   API that predates the opener) still resolves and leaves the opener as it
--   is. A voice answer (0047) is a part like a written one: the panel offers
--   it for rejection, and 0026's function answered that it was not there.
-- - admin_text_view() (0047's) and admin_user_view() (0064's) carry it as
--   'opener' (text, status, rejectReason).
-- - report_profile_snapshot() keeps it with the reported profile's other
--   texts; 0016's function otherwise.
-- - app_config `profile.opener` is seeded on.
-- - Grants as profile_prompts: app_rw reads and writes the table (0009's
--   default privileges, granted again here), app_ro reads every column but
--   the question.
--
-- The runner wraps the file in one transaction. A second run changes
-- nothing: the table, its index and its triggers are made only while
-- missing, the functions are replaced by the same definitions, the seed
-- keeps a stored row, and granting a privilege already granted is a no-op.

CREATE TABLE IF NOT EXISTS profile_openers (
  user_id        bigint      PRIMARY KEY REFERENCES profiles (user_id) ON DELETE CASCADE,
  status         smallint    NOT NULL CHECK (status BETWEEN 1 AND 3),
  reject_reason  smallint    CHECK (reject_reason BETWEEN 1 AND 30),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  text           text        NOT NULL CHECK (char_length(text) BETWEEN 1 AND 120),
  CONSTRAINT profile_openers_rejected CHECK ((status = 3) = (reject_reason IS NOT NULL))
);

-- The panel's text queue: people with a question waiting for a human, by account.
CREATE INDEX IF NOT EXISTS profile_openers_review_idx ON profile_openers (user_id) WHERE status = 1;

COMMENT ON TABLE profile_openers IS
  'A person''s opening question (at most one): the first card of a new chat, and over the field when somebody writes to them. status: 1 checking, 2 approved, 3 rejected (same moderation as profile text).';
COMMENT ON COLUMN profile_openers.reject_reason IS 'The codes of profiles.text_reject_reason, set while status = 3.';
COMMENT ON COLUMN profile_openers.updated_at IS 'When its owner last changed the question (a decision leaves it).';

DO $triggers$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_openers'::regclass AND tgname = 'profile_openers_version_ins') THEN
    CREATE TRIGGER profile_openers_version_ins AFTER INSERT ON profile_openers
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_new();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_openers'::regclass AND tgname = 'profile_openers_version_upd') THEN
    CREATE TRIGGER profile_openers_version_upd AFTER UPDATE ON profile_openers
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_new();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profile_openers'::regclass AND tgname = 'profile_openers_version_del') THEN
    CREATE TRIGGER profile_openers_version_del AFTER DELETE ON profile_openers
      REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION profile_version_bump_old();
  END IF;
END
$triggers$;

-- ─── The decision ─────────────────────────────────────────────────────────
-- p_reject_opener: true rejects the opener, false approves it if it waits,
-- NULL leaves it as it is, unless nothing at all is named: then every part
-- that waits is rejected, the opener included. A prompt answer is a part
-- whether it is written or a recording.
DROP FUNCTION IF EXISTS profile_text_decide(bigint, integer, integer, boolean, smallint[], smallint, bigint, text);

CREATE OR REPLACE FUNCTION profile_text_decide(
  p_user           bigint,
  p_version        integer,
  p_admin          integer,
  p_reject_profile boolean,
  p_reject_prompts smallint[],
  p_reason         smallint,
  p_action_id      bigint,
  p_reason_text    text,
  p_reject_opener  boolean DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_version  integer;
  v_state    smallint;
  v_about    text;
  v_job      text;
  v_locale   text;
  v_profile  boolean := coalesce(p_reject_profile, false);
  v_prompts  smallint[] := coalesce(p_reject_prompts, '{}'::smallint[]);
  v_opener   boolean := coalesce(p_reject_opener, false);
  v_question smallint;
  v_bad      smallint[];
  v_before   jsonb;
  v_after    jsonb;
  v_parts    text[] := '{}';
  v_action   bigint;
BEGIN
  SELECT p.version, p.text_state, p.about, p.job_title, u.locale
    INTO v_version, v_state, v_about, v_job, v_locale
    FROM profiles p JOIN users u ON u.id = p.user_id
   WHERE p.user_id = p_user AND u.status <> 8
     FOR UPDATE OF p;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  END IF;
  IF v_version <> p_version THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', v_version);
  END IF;
  SELECT o.status INTO v_question FROM profile_openers o WHERE o.user_id = p_user;
  IF p_reject_profile IS NULL AND p_reject_prompts IS NULL AND p_reject_opener IS NULL THEN
    v_profile := v_state = 1 AND (v_about IS NOT NULL OR v_job IS NOT NULL);
    v_prompts := ARRAY(SELECT pp.position FROM profile_prompts pp
                        WHERE pp.user_id = p_user AND pp.status = 1 ORDER BY pp.position);
    v_opener := coalesce(v_question = 1, false);
  END IF;
  IF (v_profile OR cardinality(v_prompts) > 0 OR v_opener) AND p_reason IS NULL THEN
    RAISE EXCEPTION 'profile_text_decide: a rejection needs a reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_profile AND v_about IS NULL AND v_job IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_part', 'part', 'profile');
  END IF;
  SELECT coalesce(array_agg(DISTINCT x.pos ORDER BY x.pos), '{}'::smallint[]) INTO v_bad
    FROM unnest(v_prompts) AS x(pos)
   WHERE NOT EXISTS (SELECT 1 FROM profile_prompts pp WHERE pp.user_id = p_user AND pp.position = x.pos);
  IF cardinality(v_bad) > 0 THEN
    RETURN jsonb_build_object('outcome', 'invalid_part', 'part', 'prompts', 'positions', to_jsonb(v_bad));
  END IF;
  IF v_opener AND v_question IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_part', 'part', 'opener');
  END IF;

  SELECT jsonb_build_object(
           'textState', p.text_state,
           'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
           'prompts', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                         'position', pp.position, 'status', pp.status,
                                         'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
                                       ORDER BY pp.position)
                                  FROM profile_prompts pp WHERE pp.user_id = p_user), '[]'::jsonb),
           'opener', (SELECT jsonb_build_object('status', o.status, 'rejectReason', o.reject_reason)
                        FROM profile_openers o WHERE o.user_id = p_user))
    INTO v_before
    FROM profiles p WHERE p.user_id = p_user;

  -- Only rows whose state or code changes are written: a repeated decision
  -- writes nothing (no version bump, no discovery resync) and reads 'unchanged'.
  UPDATE profiles
     SET text_state = CASE WHEN v_profile THEN 3 WHEN text_state = 1 THEN 2 ELSE text_state END,
         text_reject_reason = CASE WHEN v_profile THEN p_reason ELSE text_reject_reason END
   WHERE user_id = p_user AND (text_state = 1 OR v_profile)
     AND (text_state, text_reject_reason) IS DISTINCT FROM
         (CASE WHEN v_profile THEN 3 WHEN text_state = 1 THEN 2 ELSE text_state END,
          CASE WHEN v_profile THEN p_reason ELSE text_reject_reason END);

  UPDATE profile_prompts
     SET status = CASE WHEN position = ANY (v_prompts) THEN 3 ELSE 2 END,
         reject_reason = CASE WHEN position = ANY (v_prompts) THEN p_reason END
   WHERE user_id = p_user AND (status = 1 OR position = ANY (v_prompts))
     AND (status, reject_reason) IS DISTINCT FROM
         (CASE WHEN position = ANY (v_prompts) THEN 3 ELSE 2 END::smallint,
          CASE WHEN position = ANY (v_prompts) THEN p_reason END);

  -- An opener the caller does not know of (p_reject_opener left out) is left as it is.
  UPDATE profile_openers
     SET status = CASE WHEN v_opener THEN 3 ELSE 2 END,
         reject_reason = CASE WHEN v_opener THEN p_reason END
   WHERE user_id = p_user AND (v_opener OR (status = 1 AND p_reject_opener IS NOT NULL))
     AND (status, reject_reason) IS DISTINCT FROM
         (CASE WHEN v_opener THEN 3 ELSE 2 END::smallint, CASE WHEN v_opener THEN p_reason END);

  SELECT jsonb_build_object(
           'textState', p.text_state,
           'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
           'prompts', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                         'position', pp.position, 'status', pp.status,
                                         'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
                                       ORDER BY pp.position)
                                  FROM profile_prompts pp WHERE pp.user_id = p_user), '[]'::jsonb),
           'opener', (SELECT jsonb_build_object('status', o.status, 'rejectReason', o.reject_reason)
                        FROM profile_openers o WHERE o.user_id = p_user)),
         p.version
    INTO v_after, v_version
    FROM profiles p WHERE p.user_id = p_user;

  IF v_after = v_before THEN
    RETURN jsonb_build_object('outcome', 'unchanged', 'version', v_version, 'locale', v_locale);
  END IF;

  IF v_profile OR cardinality(v_prompts) > 0 OR v_opener THEN
    IF v_profile THEN v_parts := v_parts || 'about/job'::text; END IF;
    SELECT v_parts || coalesce(array_agg('prompt ' || (x.pos + 1) ORDER BY x.pos), '{}'::text[]) INTO v_parts
      FROM (SELECT DISTINCT unnest(v_prompts) AS pos) x;
    IF v_opener THEN v_parts := v_parts || 'opening question'::text; END IF;
    INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
    VALUES (p_action_id, p_user, p_admin, 7, p_reason, p_reason_text, array_to_string(v_parts, ', '));
    v_action := p_action_id;
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'decided',
    'userId', p_user::text,
    'locale', v_locale,
    'before', jsonb_strip_nulls(v_before),
    'after', jsonb_strip_nulls(v_after),
    'version', v_version,
    'rejected', jsonb_build_object('profile', v_profile, 'prompts', to_jsonb(v_prompts), 'opener', v_opener),
    'actionId', v_action::text);
END
$$;

-- ─── The panel's reads and the reported profile ───────────────────────────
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
                 FROM profile_prompts pp WHERE pp.user_id = u.id), '[]'::jsonb),
             'opener', (SELECT jsonb_build_object('text', o.text, 'status', o.status, 'rejectReason', o.reject_reason)
                          FROM profile_openers o WHERE o.user_id = u.id))
      FROM users u JOIN profiles p ON p.user_id = u.id
     WHERE u.id = p_user AND u.status <> 8);
END
$$;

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
             'installSource', u.install_source,
             'installCampaign', u.install_campaign,
             'phoneOnFile', EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 1),
             'googleOnFile', EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 2),
             'heldNow', legal_hold_active(u.id, NULL),
             'profile', (
               SELECT jsonb_build_object(
                        'name', p.display_name, 'about', p.about, 'job', p.job_title,
                        'textState', p.text_state,
                        'textRejectReason', CASE WHEN p.text_state = 3 THEN p.text_reject_reason END,
                        'intention', p.intention, 'completeness', p.completeness, 'version', p.version,
                        'instagram', p.instagram, 'spotify', p.spotify,
                        'prompts', coalesce((
                          SELECT jsonb_agg(jsonb_build_object(
                                   'position', pp.position, 'promptId', pp.prompt_id, 'answer', pp.answer, 'status', pp.status,
                                   'audioId', pp.audio_id::text, 'audioMs', pp.audio_ms,
                                   'rejectReason', CASE WHEN pp.status = 3 THEN pp.reject_reason END)
                                 ORDER BY pp.position)
                            FROM profile_prompts pp WHERE pp.user_id = u.id), '[]'::jsonb),
                        'opener', (SELECT jsonb_build_object('text', o.text, 'status', o.status, 'rejectReason', o.reject_reason)
                                     FROM profile_openers o WHERE o.user_id = u.id))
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

CREATE OR REPLACE FUNCTION report_profile_snapshot(p_user bigint) RETURNS jsonb
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN (SELECT jsonb_strip_nulls(jsonb_build_object(
                   'name', p.display_name,
                   'about', p.about,
                   'job', p.job_title,
                   'textState', p.text_state,
                   'prompts', (SELECT jsonb_agg(jsonb_build_object('promptId', pp.prompt_id, 'answer', pp.answer, 'status', pp.status)
                                                ORDER BY pp.position)
                                 FROM profile_prompts pp WHERE pp.user_id = p.user_id),
                   'opener', (SELECT jsonb_build_object('text', o.text, 'status', o.status)
                                FROM profile_openers o WHERE o.user_id = p.user_id),
                   'photos', (SELECT jsonb_agg(ph.id::text ORDER BY ph.position) FROM photos ph WHERE ph.user_id = p.user_id)))
            FROM profiles p WHERE p.user_id = p_user);

-- ─── The switch ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES ('profile.opener', '{"enabled": true}') ON CONFLICT (key) DO NOTHING;

REVOKE ALL ON FUNCTION profile_text_decide(bigint, integer, integer, boolean, smallint[], smallint, bigint, text, boolean) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON profile_openers TO app_rw;
    GRANT EXECUTE ON FUNCTION profile_text_decide(bigint, integer, integer, boolean, smallint[], smallint, bigint, text, boolean) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (user_id, status, reject_reason, created_at, updated_at) ON profile_openers TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
