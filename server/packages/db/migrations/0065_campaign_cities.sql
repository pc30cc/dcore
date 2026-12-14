-- 0065 - Campaign segments by home city.
--
-- - push_campaigns.segment may hold "cities": GeoNames ids of the API's
--   bundled table, sorted (absent: every city). A person is in such a
--   segment when user_locations.home_city_id is one of them; no other place
--   (a stay elsewhere, the last position) counts.
-- - campaign_chunk() (the walk), campaign_estimate() and campaign_targets()
--   (the send-time check of a batch) take the list as a last argument,
--   p_cities (NULL: any city), and test it in the statement each already
--   runs: no statement is added, the walk still reads users_offers_idx and
--   the estimate is exact up to p_exact_max as before. The send-time check
--   tests the home city again, so a person whose home city changed since
--   the walk is skipped.
--
-- The runner wraps the file in one transaction. A new argument changes a
-- function's signature, so each of the three is dropped and created again
-- (a call without the new argument still resolves to it: p_cities defaults
-- to NULL) and given the grants 0044 gave it: EXECUTE for app_rw only,
-- nothing for PUBLIC or app_ro. No table, index or row changes; the table's
-- comment names the new member.

DROP FUNCTION campaign_chunk(smallint, text[], smallint[], text[], integer, integer, bigint, integer);
DROP FUNCTION campaign_estimate(smallint, text[], smallint[], text[], integer, integer, integer);
DROP FUNCTION campaign_targets(bigint[], smallint, boolean);

COMMENT ON TABLE push_campaigns IS
  'status: 1 draft, 2 scheduled, 3 sending, 4 done, 5 cancelled, 6 failed. send_mode: 1 now, 2 at, 3 local (local_date and local_minute in each person''s zone: their home city''s, else their country''s, else UTC). scheduled_at: the instant of an "at" campaign. starts_at: the first instant a push may go (local: the wall time at UTC+14). segment: {"store": 1 or 2, "countries": ["IR"], "genders": [1, 2, 3], "plans": ["free"], "inactive_min": n, "inactive_max": n, "cities": [GeoNames id]}; a missing list is everyone; cities are home cities (user_locations.home_city_id). message: {"<locale>": {"title", "body"}}. deeplink: an in-app path. stats: the counts kept at the end {targeted, noDevice, noText, capped, skipped, late, failed, sent, devices, opened, tracked, returned, final}. No per-recipient rows: sends are counted in Valkey. Test accounts are never in a segment; only people who accepted the marketing consent and turned on offers are.';

-- ─── The walk ─────────────────────────────────────────────────────────────
-- As 0044: the next p_scan opted-in accounts after p_after (by id, from
-- users_offers_idx) and, for the eligible ones, u id, l account language,
-- dl device language, c home city, co country, d whether a push device of
-- the store exists; p_cities keeps those whose home city is one of them.
CREATE FUNCTION campaign_chunk(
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
        SELECT d.id, d.locale, (d.push_token IS NOT NULL AND d.disabled_at IS NULL) AS pushable FROM devices d
         WHERE d.user_id = s.id AND d.store = p_store
           AND EXISTS (SELECT 1 FROM sessions x WHERE x.user_id = s.id AND x.device_id = d.id AND x.revoked_at IS NULL AND x.expires_at > now())
         ORDER BY (d.push_token IS NOT NULL AND d.disabled_at IS NULL) DESC, d.updated_at DESC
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

-- ─── The estimate ─────────────────────────────────────────────────────────
-- As 0044 (exact over the walk of the first p_exact_max + 1 opted-in
-- entries, else a sample of 1,024 hash buckets of users_offers_idx scaled
-- back), with the home-city test in both branches.
CREATE FUNCTION campaign_estimate(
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
          SELECT d.locale, (d.push_token IS NOT NULL AND d.disabled_at IS NULL) AS pushable FROM devices d
           WHERE d.user_id = u.id AND d.store = p_store
             AND EXISTS (SELECT 1 FROM sessions x WHERE x.user_id = u.id AND x.device_id = d.id AND x.revoked_at IS NULL AND x.expires_at > now())
           ORDER BY (d.push_token IS NOT NULL AND d.disabled_at IS NULL) DESC, d.updated_at DESC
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

-- ─── The send-time check ──────────────────────────────────────────────────
-- As 0044 (the base rule, every push device of the store and its token;
-- p_test: test accounts only), and p_cities: only people whose home city is
-- one of them now.
CREATE FUNCTION campaign_targets(p_ids bigint[], p_store smallint, p_test boolean, p_cities integer[] DEFAULT NULL) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'u', u.id::text, 'l', u.locale, 'c', l.home_city_id, 'co', coalesce(u.country, l.country),
           'd', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id::text, 'token', d.push_token, 'locale', d.locale) ORDER BY d.id), '[]'::jsonb)
                   FROM devices d
                  WHERE d.user_id = u.id AND d.push_token IS NOT NULL AND d.disabled_at IS NULL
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

-- ─── Grants (as 0044) ─────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION campaign_chunk(smallint, text[], smallint[], text[], integer, integer, bigint, integer, integer[]),
  campaign_estimate(smallint, text[], smallint[], text[], integer, integer, integer, integer[]),
  campaign_targets(bigint[], smallint, boolean, integer[]) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION campaign_chunk(smallint, text[], smallint[], text[], integer, integer, bigint, integer, integer[]),
      campaign_estimate(smallint, text[], smallint[], text[], integer, integer, integer, integer[]),
      campaign_targets(bigint[], smallint, boolean, integer[]) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
