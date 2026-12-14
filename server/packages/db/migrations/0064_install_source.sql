-- 0064 - Where an account's install came from, and the revenue rollups that
-- read it.
--
-- - users.install_source: the store the app was installed from, as the API
--   maps the installer package the sign-up names (codes in
--   packages/shared/src/codes.ts, installSource); users.install_campaign: the
--   install referrer's campaign tags as `source/medium/name` (each part 0 to
--   40 of [A-Za-z0-9._-], at most 122 in all). Both are written in the INSERT
--   that creates the account and never change; NULL when the sign-up named
--   none (an older build, or an account made before this migration). A purge
--   keeps the source (it names no one, and the sign-up figures count purged
--   accounts too) and clears the campaign (a campaign's name can be made for
--   one person).
-- - stats_rollup_depth(day): one more statement of the nightly rollup
--   (worker, app_maint only): sign-ups by install source, the 7, 30 and 90
--   day LTV of the cohorts that turn 8, 31 and 91 days old, the month's
--   paying people per currency, and failed and recovered renewals, into
--   stats_daily (names: packages/shared/src/stats.ts).
-- - admin_user_view(): the account's install source and campaign.
-- - account_purge(): the tombstone's campaign cleared.
-- - app_ro reads both columns, as it reads the other users columns.
--
-- The runner wraps the file in one transaction. The columns are added bare
-- (no rewrite, no scan: every existing row holds NULL) and their CHECKs NOT
-- VALID (every row written later is checked); no default, no index. One
-- function added, two replaced (CREATE OR REPLACE keeps their grants and
-- comments).

ALTER TABLE users ADD COLUMN install_source smallint;
ALTER TABLE users ADD COLUMN install_campaign text;
ALTER TABLE users ADD CONSTRAINT users_install_source_check CHECK (install_source BETWEEN 1 AND 4) NOT VALID;
ALTER TABLE users ADD CONSTRAINT users_install_campaign_format
  CHECK (install_campaign ~ '^[A-Za-z0-9._-]{0,40}/[A-Za-z0-9._-]{0,40}/[A-Za-z0-9._-]{0,40}$' AND install_campaign <> '//') NOT VALID;

COMMENT ON COLUMN users.install_source IS
  '1 Google Play, 2 Cafe Bazaar, 3 direct (a system package installer), 4 other (another installer). NULL: the sign-up named no installer (an install by adb, an older build, or an account made before 0064). Written when the account is made; never changes.';
COMMENT ON COLUMN users.install_campaign IS
  'The install referrer''s campaign tags as source/medium/name (utm_source, utm_medium, utm_campaign; an absent tag is an empty part). NULL: none. Written when the account is made; never changes.';

-- ─── Nightly rollup: install sources, LTV, paying people, renewals ────────
-- Five statements for p_day, each bounded by id ranges (ids carry their
-- time) and leaving test accounts out as the 0035 functions do. p_day must
-- be a closed day (before today, UTC): a run for today would write LTV
-- figures of a partial day for good, so it is refused.
-- - signups_src (sign-up days p_day - 29 .. p_day, dim the install source's
--   name or unknown): the accounts made on those days, by the primary key,
--   recomputed as stats_rollup_people recomputes `signups`, so an account
--   marked as a test account later leaves both;
-- - ltv_d7, ltv_d30, ltv_d90 (sign-up day p_day - N, dim
--   <currency>:<source>): the net store revenue in micros of the cohort's
--   purchases that had a payment within N days of sign-up (sign-up day to
--   p_day - 1): those payments less the purchases' refunds (event 10)
--   recorded in the same days. Each window of the cohort also gets a marker
--   row, dim '' and value 0: the figure was computed, so a source without a
--   row is 0 there, while a window without the marker (a day missed, or
--   rolled up before this migration) is unknown. A reader that sums or lists
--   the dims of ltv_* skips the marker. Written once, when the cohort is
--   N + 1 days old (ON CONFLICT DO NOTHING): a later refund, or a day run
--   again, changes nothing. The cohort's range is stated on p.user_id as
--   well, since a range does not pass through the join's equality: the
--   purchases are then read by store_purchases_user_idx over that range, not
--   by a scan of the table;
-- - payers_m (the month's first day, dim currency): distinct people with a
--   payment in p_day's month, up to the start of today, so the run of each
--   night recomputes the month to date and the run on the 1st (p_day the
--   last day of the month before) its whole month; a day run again later
--   never shortens a month;
-- - renew_failed (p_day, dim store code): purchases whose renewal failed,
--   once per purchase: entering the grace period (event 5), or on hold
--   (event 6) other than from the grace period (that failure was counted
--   when the grace began);
-- - renew_recovered (p_day, dim store code): purchases back to active from
--   the grace period or on hold (event 7 from state 4 or 5; a resume after a
--   pause, from state 6, is no recovery), once per purchase.
CREATE OR REPLACE FUNCTION stats_rollup_depth(p_day date) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_lo    bigint := id_floor(p_day::timestamp AT TIME ZONE 'UTC');
  v_hi    bigint := id_floor((p_day + 1)::timestamp AT TIME ZONE 'UTC');
  v_lo30  bigint := id_floor((p_day - 29)::timestamp AT TIME ZONE 'UTC');
  v_today bigint := id_floor((now() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC');
  v_month date   := p_day - (extract(day FROM p_day)::integer - 1);
  v_m_lo  bigint;
  v_m_hi  bigint;
  v_n     integer;
  v_total integer := 0;
BEGIN
  IF p_day >= (now() AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION 'stats_rollup_depth: % is not a closed day', p_day USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_m_lo := id_floor(v_month::timestamp AT TIME ZONE 'UTC');
  v_m_hi := least(id_floor((v_month + interval '1 month')::date::timestamp AT TIME ZONE 'UTC'), greatest(v_today, v_hi));

  DELETE FROM stats_daily WHERE metric = 'signups_src' AND day BETWEEN p_day - 29 AND p_day;
  INSERT INTO stats_daily (metric, day, dim, value)
  SELECT 'signups_src', (id_time(u.id) AT TIME ZONE 'UTC')::date,
         CASE u.install_source WHEN 1 THEN 'play' WHEN 2 THEN 'bazaar' WHEN 3 THEN 'direct' WHEN 4 THEN 'other' ELSE 'unknown' END,
         count(*)
    FROM users u
   WHERE u.id >= v_lo30 AND u.id < v_hi AND (u.flags & 1) = 0
   GROUP BY 2, 3;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;

  INSERT INTO stats_daily (metric, day, dim, value)
  SELECT 'ltv_d' || w.n::text, p_day - w.n, g.dim, g.net
    FROM (VALUES (7), (30), (90)) AS w(n)
   CROSS JOIN LATERAL (
     -- The window's marker: computed, so a source without a row is 0.
     SELECT '' AS dim, 0::numeric AS net
     UNION ALL
     SELECT x.currency || ':' || x.src, sum(x.paid) - coalesce(sum(x.refunded), 0)
       FROM (SELECT e.currency::text AS currency,
                    CASE u.install_source WHEN 1 THEN 'play' WHEN 2 THEN 'bazaar' WHEN 3 THEN 'direct' WHEN 4 THEN 'other' ELSE 'unknown' END AS src,
                    sum(e.amount_micros) FILTER (WHERE e.event <> 10) AS paid,
                    sum(e.amount_micros) FILTER (WHERE e.event = 10) AS refunded
               FROM users u
               JOIN store_purchases p ON p.user_id = u.id
               JOIN store_events e ON e.purchase_id = p.id
              WHERE u.id >= id_floor((p_day - w.n)::timestamp AT TIME ZONE 'UTC')
                AND u.id < id_floor((p_day - w.n + 1)::timestamp AT TIME ZONE 'UTC')
                AND p.user_id >= id_floor((p_day - w.n)::timestamp AT TIME ZONE 'UTC')
                AND p.user_id < id_floor((p_day - w.n + 1)::timestamp AT TIME ZONE 'UTC')
                AND (u.flags & 1) = 0 AND NOT p.is_test
                AND e.id >= id_floor((p_day - w.n)::timestamp AT TIME ZONE 'UTC') AND e.id < v_lo
                AND e.amount_micros IS NOT NULL
              GROUP BY e.purchase_id, e.currency, u.install_source
             HAVING sum(e.amount_micros) FILTER (WHERE e.event <> 10) IS NOT NULL) x
      GROUP BY x.currency, x.src) g
  ON CONFLICT (metric, day, dim) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;

  DELETE FROM stats_daily WHERE metric = 'payers_m' AND day = v_month;
  INSERT INTO stats_daily (metric, day, dim, value)
  SELECT 'payers_m', v_month, e.currency::text, count(DISTINCT coalesce(e.user_id, p.user_id))
    FROM store_events e JOIN store_purchases p ON p.id = e.purchase_id
   WHERE e.id >= v_m_lo AND e.id < v_m_hi AND e.amount_micros IS NOT NULL AND e.event <> 10 AND NOT p.is_test
     AND coalesce(e.user_id, p.user_id) NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
   GROUP BY e.currency
  HAVING count(DISTINCT coalesce(e.user_id, p.user_id)) > 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;

  DELETE FROM stats_daily WHERE metric IN ('renew_failed', 'renew_recovered') AND day = p_day;
  INSERT INTO stats_daily (metric, day, dim, value)
  SELECT 'renew_failed', p_day, e.store::text, count(DISTINCT e.purchase_id)
    FROM store_events e JOIN store_purchases p ON p.id = e.purchase_id
   WHERE e.id >= v_lo AND e.id < v_hi AND (e.event = 5 OR (e.event = 6 AND e.state_from IS DISTINCT FROM 4)) AND NOT p.is_test
     AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0))
   GROUP BY e.store;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;

  INSERT INTO stats_daily (metric, day, dim, value)
  SELECT 'renew_recovered', p_day, e.store::text, count(DISTINCT e.purchase_id)
    FROM store_events e JOIN store_purchases p ON p.id = e.purchase_id
   WHERE e.id >= v_lo AND e.id < v_hi AND e.event = 7 AND e.state_from IN (4, 5) AND NOT p.is_test
     AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0))
   GROUP BY e.store;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;
  RETURN jsonb_build_object('rows', v_total);
END;
$$;

-- ─── Admin view: the install source and campaign ──────────────────────────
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

-- ─── The purge: the tombstone keeps the install source, not the campaign ───
-- 0012's body, with install_campaign cleared in the tombstone's UPDATE.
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

-- ─── Grants ───────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION stats_rollup_depth(date) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_maint') THEN
    -- The worker's role; the API cannot run it.
    GRANT EXECUTE ON FUNCTION stats_rollup_depth(date) TO app_maint;
  ELSE
    RAISE NOTICE 'role app_maint does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (install_source, install_campaign) ON users TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
