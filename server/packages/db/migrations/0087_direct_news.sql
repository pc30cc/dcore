-- 0087 - News without Google: how a phone hears of what a push would tell it.
--
-- - devices.news: how the phone asks for its news besides FCM: 0 not at all,
--   1 checks (a background job asks now and then), 2 live (it keeps one quiet
--   connection). The app says it with its registration (PUT
--   /v1/devices/current); an app that does not is 0. A phone may have an FCM
--   token as well. What waits for a phone is in Valkey (news:<device id>),
--   never here.
-- - campaign_chunk(), campaign_estimate() and campaign_targets(): a phone
--   with no token that asks for its news can be sent a campaign too, and each
--   target device says its way ('news'); a target's token is null for such a
--   phone. Otherwise 0065's functions, signatures and grants.
-- - phone_ways(): the phones signed in now per way, for the panel.
-- - app_config: news.settings {enabled, check_minutes, live} (on, 15, on).
-- - Grants: app_rw runs phone_ways(); app_ro reads the new column.
--
-- The runner wraps the file in one transaction. Adding the column rewrites
-- nothing, the functions are replaced by the same definitions, the seed keeps
-- a stored row: a second run changes nothing.

ALTER TABLE devices ADD COLUMN IF NOT EXISTS news smallint NOT NULL DEFAULT 0;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.devices'::regclass AND c.conname = 'devices_news_check') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_news_check CHECK (news BETWEEN 0 AND 2) NOT VALID;
  END IF;
END
$check$;
COMMENT ON COLUMN devices.news IS
  'How the phone asks for its news besides FCM (news: 0 none, 1 checks, 2 live), as the app said with its registration. Back to 0 when the phone is signed out from another one or its token moves to another account.';

-- ─── Campaigns reach the phones that ask ──────────────────────────────────
-- As 0065; "a push device" is one with a token or a way of its own.
CREATE OR REPLACE FUNCTION campaign_chunk(
  p_store smallint, p_countries text[], p_genders smallint[], p_plans text[], p_inactive_min integer, p_inactive_max integer,
  p_after bigint, p_scan integer, p_cities integer[] DEFAULT NULL
) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  WITH scan AS MATERIALIZED (
    SELECT u.id, u.status, u.flags, u.is_shadowbanned, u.country, u.gender, u.locale, u.last_active_on
      FROM users u
     WHERE (u.notify_flags & 16) <> 0 AND u.id > p_after
     ORDER BY u.id
     LIMIT p_scan
  ), hit AS (
    SELECT s.id, s.locale, l.home_city_id, coalesce(s.country, l.country) AS country, dv.locale AS dlocale, dv.pushable AS has_device
      FROM scan s
      LEFT JOIN user_locations l ON l.user_id = s.id
      JOIN LATERAL (
        SELECT d.id, d.locale, ((d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL) AS pushable FROM devices d
         WHERE d.user_id = s.id AND d.store = p_store
           AND EXISTS (SELECT 1 FROM sessions x WHERE x.user_id = s.id AND x.device_id = d.id AND x.revoked_at IS NULL AND x.expires_at > now())
         ORDER BY ((d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL) DESC, d.updated_at DESC
         LIMIT 1) dv ON true
     WHERE s.status = 3 AND (s.flags & 1) = 0 AND NOT s.is_shadowbanned
       AND EXISTS (SELECT 1 FROM user_consents c WHERE c.user_id = s.id AND c.kind = 6 AND c.withdrawn_at IS NULL)
       AND (p_countries IS NULL OR coalesce(s.country, l.country) = ANY (p_countries))
       AND (p_cities IS NULL OR l.home_city_id = ANY (p_cities))
       AND (p_genders IS NULL OR s.gender = ANY (p_genders))
       AND (p_inactive_min IS NULL OR current_date - coalesce(s.last_active_on, (id_time(s.id) AT TIME ZONE 'UTC')::date) >= p_inactive_min)
       AND (p_inactive_max IS NULL OR current_date - coalesce(s.last_active_on, (id_time(s.id) AT TIME ZONE 'UTC')::date) <= p_inactive_max)
       AND (p_plans IS NULL OR coalesce((SELECT p.key FROM subscriptions su JOIN plans p ON p.id = su.plan_id
                                          WHERE su.user_id = s.id AND su.expires_at > now()
                                          ORDER BY p.rank DESC LIMIT 1), 'free') = ANY (p_plans))
  )
  SELECT jsonb_build_object(
    'lastId', (SELECT max(s.id)::text FROM scan s),
    'scanned', (SELECT count(*) FROM scan),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('u', h.id::text, 'l', h.locale, 'dl', h.dlocale, 'c', h.home_city_id, 'co', h.country, 'd', h.has_device)
                                       ORDER BY h.id) FROM hit h), '[]'::jsonb));
$$;

CREATE OR REPLACE FUNCTION campaign_estimate(
  p_store smallint, p_countries text[], p_genders smallint[], p_plans text[], p_inactive_min integer, p_inactive_max integer,
  p_exact_max integer, p_cities integer[] DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_entries double precision;
  v_k integer;
  v_scanned bigint;
  v_out jsonb;
BEGIN
  SELECT c.reltuples INTO v_entries FROM pg_class c WHERE c.relname = 'users_offers_idx' AND c.relkind = 'i';
  IF v_entries IS NULL OR v_entries < 0 OR v_entries <= p_exact_max * 1.5 THEN
    v_out := campaign_chunk(p_store, p_countries, p_genders, p_plans, p_inactive_min, p_inactive_max, 0, p_exact_max + 1, p_cities);
    v_scanned := (v_out ->> 'scanned')::bigint;
    IF v_scanned <= p_exact_max THEN
      RETURN (SELECT jsonb_build_object(
        'exact', true,
        'matched', count(*),
        'reachable', count(*) FILTER (WHERE (r ->> 'd')::boolean),
        'fa', count(*) FILTER (WHERE (r ->> 'd')::boolean AND left(coalesce(r ->> 'dl', r ->> 'l'), 2) = 'fa'),
        'tr', count(*) FILTER (WHERE (r ->> 'd')::boolean AND left(coalesce(r ->> 'dl', r ->> 'l'), 2) = 'tr'),
        'en', count(*) FILTER (WHERE (r ->> 'd')::boolean AND left(coalesce(r ->> 'dl', r ->> 'l'), 2) NOT IN ('fa', 'tr')))
        FROM jsonb_array_elements(v_out -> 'rows') r);
    END IF;
    v_entries := greatest(v_entries, v_scanned);
  END IF;
  v_k := least(1024, greatest(1, ceil(1024.0 * p_exact_max / greatest(v_entries, 1))::integer));
  RETURN (
    WITH ids AS MATERIALIZED (
      SELECT o.id FROM users o WHERE (o.notify_flags & 16) <> 0 AND (hashint8(o.id) & 1023) < v_k
    ), sample AS (
      SELECT u.id, u.locale, dv.locale AS dlocale, dv.pushable AS has_device
        FROM ids
        JOIN users u ON u.id = ids.id
        LEFT JOIN user_locations l ON l.user_id = u.id
        JOIN LATERAL (
          SELECT d.locale, ((d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL) AS pushable FROM devices d
           WHERE d.user_id = u.id AND d.store = p_store
             AND EXISTS (SELECT 1 FROM sessions x WHERE x.user_id = u.id AND x.device_id = d.id AND x.revoked_at IS NULL AND x.expires_at > now())
           ORDER BY ((d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL) DESC, d.updated_at DESC
           LIMIT 1) dv ON true
       WHERE (u.notify_flags & 16) <> 0 AND u.status = 3 AND (u.flags & 1) = 0 AND NOT u.is_shadowbanned
         AND EXISTS (SELECT 1 FROM user_consents c WHERE c.user_id = u.id AND c.kind = 6 AND c.withdrawn_at IS NULL)
         AND (p_countries IS NULL OR coalesce(u.country, l.country) = ANY (p_countries))
         AND (p_cities IS NULL OR l.home_city_id = ANY (p_cities))
         AND (p_genders IS NULL OR u.gender = ANY (p_genders))
         AND (p_inactive_min IS NULL OR current_date - coalesce(u.last_active_on, (id_time(u.id) AT TIME ZONE 'UTC')::date) >= p_inactive_min)
         AND (p_inactive_max IS NULL OR current_date - coalesce(u.last_active_on, (id_time(u.id) AT TIME ZONE 'UTC')::date) <= p_inactive_max)
         AND (p_plans IS NULL OR coalesce((SELECT p.key FROM subscriptions su JOIN plans p ON p.id = su.plan_id
                                            WHERE su.user_id = u.id AND su.expires_at > now()
                                            ORDER BY p.rank DESC LIMIT 1), 'free') = ANY (p_plans))
    )
    SELECT jsonb_build_object(
      'exact', false,
      'matched', round(count(*) * 1024.0 / v_k),
      'reachable', round(count(*) FILTER (WHERE has_device) * 1024.0 / v_k),
      'fa', round(count(*) FILTER (WHERE has_device AND left(coalesce(dlocale, locale), 2) = 'fa') * 1024.0 / v_k),
      'tr', round(count(*) FILTER (WHERE has_device AND left(coalesce(dlocale, locale), 2) = 'tr') * 1024.0 / v_k),
      'en', round(count(*) FILTER (WHERE has_device AND left(coalesce(dlocale, locale), 2) NOT IN ('fa', 'tr')) * 1024.0 / v_k))
      FROM sample);
END
$$;

-- Every push device of the store: its token (null: none), its language and
-- its way.
CREATE OR REPLACE FUNCTION campaign_targets(p_ids bigint[], p_store smallint, p_test boolean, p_cities integer[] DEFAULT NULL) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'u', u.id::text, 'l', u.locale, 'c', l.home_city_id, 'co', coalesce(u.country, l.country),
           'd', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id::text, 'token', d.push_token, 'locale', d.locale, 'news', d.news) ORDER BY d.id), '[]'::jsonb)
                   FROM devices d
                  WHERE d.user_id = u.id AND (d.push_token IS NOT NULL OR d.news > 0) AND d.disabled_at IS NULL
                    AND (p_store IS NULL OR d.store = p_store)
                    AND EXISTS (SELECT 1 FROM sessions x WHERE x.user_id = u.id AND x.device_id = d.id AND x.revoked_at IS NULL AND x.expires_at > now())))
           ORDER BY u.id), '[]'::jsonb)
    FROM users u
    LEFT JOIN user_locations l ON l.user_id = u.id
   WHERE u.id = ANY (p_ids) AND u.status = 3
     AND (p_cities IS NULL OR l.home_city_id = ANY (p_cities))
     AND CASE WHEN p_test THEN (u.flags & 1) = 1
              ELSE (u.flags & 1) = 0 AND NOT u.is_shadowbanned AND (u.notify_flags & 16) <> 0
                   AND EXISTS (SELECT 1 FROM user_consents c WHERE c.user_id = u.id AND c.kind = 6 AND c.withdrawn_at IS NULL) END;
$$;

-- ─── The phones per way ───────────────────────────────────────────────────
-- Phones with notifications on and a live session: how many have an FCM
-- token ('token'), ask now and then ('checks'), keep a connection ('live'),
-- have a token and a way of their own ('both'), or neither ('neither': only
-- the open app tells them). Reads every device: the panel keeps the answer
-- for some minutes.
CREATE OR REPLACE FUNCTION phone_ways() RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
           'token', count(*) FILTER (WHERE d.push_token IS NOT NULL),
           'checks', count(*) FILTER (WHERE d.news = 1),
           'live', count(*) FILTER (WHERE d.news = 2),
           'both', count(*) FILTER (WHERE d.push_token IS NOT NULL AND d.news > 0),
           'neither', count(*) FILTER (WHERE d.push_token IS NULL AND d.news = 0))
    FROM devices d
   WHERE d.disabled_at IS NULL
     AND EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.user_id = d.user_id AND s.revoked_at IS NULL AND s.expires_at > now());
$$;

COMMENT ON FUNCTION phone_ways() IS
  'The phones signed in now with notifications on, by how a push reaches them: {token, checks, live, both, neither}. Counts only; for the panel, kept for some minutes.';

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('news.settings', '{"enabled": true, "check_minutes": 15, "live": true}')
ON CONFLICT (key) DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION phone_ways() FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION phone_ways() TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (news) ON devices TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
