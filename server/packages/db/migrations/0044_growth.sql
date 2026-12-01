-- 0044 - Growth: push campaigns that send (one store per campaign, local
-- time from the person's city, caps, quiet hours, results without
-- per-recipient rows), feature flags edited in the panel, and the deck's
-- trial weights and the campaign sending rules.
--
-- - push_campaigns: nothing wrote the table before (no rows), so the column
--   that becomes send_mode is dropped rather than migrated. New: revision,
--   who changed or cancelled it and when, the first instant a push may go
--   (starts_at), the local date and minute of a local-time campaign, the
--   push's TTL, its in-app destination (deeplink). The store is part of the
--   segment (one per campaign: a text may name its own store only).
-- - users_offers_idx: the people who turned on offers (notify_flags bit 16),
--   in id order: the campaign walk and the audience estimate read it instead
--   of all of users. It does not stop HOT updates of last_active_on.
--   user_consents_marketing_idx: the accepted marketing consents, so the
--   consent check of a large estimate reads them from an index; statistics
--   users_offers_stats on the offers bit, so the planner knows how few
--   people have it.
-- - feature_flags: an id (the audit log's target), a revision, a note, and
--   a cap of 200 rows.
-- - app_config: deck.weights_trial (null: no trial) and campaigns.settings.
-- - Functions: campaign_chunk (the walk), campaign_estimate (the panel's
--   "about N people"), campaign_targets (the send-time check of a batch,
--   with push tokens: never granted to app_ro).
--
-- On a large database build users_offers_idx, user_consents_marketing_idx
-- and the two campaign indexes by hand first with CREATE INDEX CONCURRENTLY
-- under the same names (the file says IF NOT EXISTS).

-- ─── push_campaigns ───────────────────────────────────────────────────────
ALTER TABLE push_campaigns
  DROP COLUMN IF EXISTS local_time,
  ADD COLUMN IF NOT EXISTS updated_at    timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_by    integer     REFERENCES admin_users (id),
  ADD COLUMN IF NOT EXISTS cancelled_at  timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by  integer     REFERENCES admin_users (id),
  ADD COLUMN IF NOT EXISTS starts_at     timestamptz,
  ADD COLUMN IF NOT EXISTS local_date    date,
  ADD COLUMN IF NOT EXISTS local_minute  smallint    CHECK (local_minute BETWEEN 0 AND 1439),
  ADD COLUMN IF NOT EXISTS rev           integer     NOT NULL DEFAULT 1 CHECK (rev > 0),
  ADD COLUMN IF NOT EXISTS send_mode     smallint    NOT NULL DEFAULT 1 CHECK (send_mode BETWEEN 1 AND 3),
  ADD COLUMN IF NOT EXISTS ttl_hours     smallint    NOT NULL DEFAULT 24 CHECK (ttl_hours BETWEEN 1 AND 72),
  ADD COLUMN IF NOT EXISTS deeplink      text        NOT NULL DEFAULT '/' CHECK (deeplink ~ '^/[A-Za-z0-9/_?=&.-]{0,200}$');

UPDATE push_campaigns SET daily_cap = 1 WHERE daily_cap IS NULL;
UPDATE push_campaigns SET segment = segment || '{"store": 1}' WHERE NOT segment ? 'store';
ALTER TABLE push_campaigns
  ALTER COLUMN daily_cap SET DEFAULT 1,
  ALTER COLUMN daily_cap SET NOT NULL,
  ALTER COLUMN segment SET DEFAULT '{"store": 1}';

ALTER TABLE push_campaigns
  ADD CONSTRAINT push_campaigns_store CHECK ((segment ->> 'store') IN ('1', '2')),
  ADD CONSTRAINT push_campaigns_local CHECK ((send_mode = 3) = (local_date IS NOT NULL AND local_minute IS NOT NULL)),
  ADD CONSTRAINT push_campaigns_at CHECK (send_mode <> 2 OR scheduled_at IS NOT NULL),
  ADD CONSTRAINT push_campaigns_starts CHECK (status = 1 OR starts_at IS NOT NULL),
  ADD CONSTRAINT push_campaigns_cancelled CHECK ((status = 5) = (cancelled_at IS NOT NULL));

-- The panel's list per status, newest first; the hourly sweep of campaigns still to run.
CREATE INDEX IF NOT EXISTS push_campaigns_status_idx ON push_campaigns (status, id);
CREATE INDEX IF NOT EXISTS push_campaigns_due_idx ON push_campaigns (starts_at) WHERE status IN (2, 3);

COMMENT ON TABLE push_campaigns IS
  'status: 1 draft, 2 scheduled, 3 sending, 4 done, 5 cancelled, 6 failed. send_mode: 1 now, 2 at, 3 local (local_date and local_minute in each person''s zone: their home city''s, else their country''s, else UTC). scheduled_at: the instant of an "at" campaign. starts_at: the first instant a push may go (local: the wall time at UTC+14). segment: {"store": 1 or 2, "countries": ["IR"], "genders": [1, 2, 3], "plans": ["free"], "inactive_min": n, "inactive_max": n}; a missing list is everyone. message: {"<locale>": {"title", "body"}}. deeplink: an in-app path. stats: the counts kept at the end {targeted, noDevice, noText, capped, skipped, late, failed, sent, devices, opened, tracked, returned, final}. No per-recipient rows: sends are counted in Valkey. Test accounts are never in a segment; only people who accepted the marketing consent and turned on offers are.';

-- ─── users_offers_idx ─────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS users_offers_idx ON users (id) WHERE (notify_flags & 16) <> 0;
CREATE INDEX IF NOT EXISTS user_consents_marketing_idx ON user_consents (user_id) WHERE kind = 6 AND withdrawn_at IS NULL;
-- CREATE STATISTICS takes a ShareUpdateExclusiveLock only; the next ANALYZE fills it.
CREATE STATISTICS IF NOT EXISTS users_offers_stats ON ((notify_flags & 16)) FROM users;

-- ─── feature_flags ────────────────────────────────────────────────────────
ALTER TABLE feature_flags
  ADD COLUMN IF NOT EXISTS id          integer GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN IF NOT EXISTS rev         integer NOT NULL DEFAULT 1 CHECK (rev > 0),
  ADD COLUMN IF NOT EXISTS description text    NOT NULL DEFAULT '' CHECK (char_length(description) <= 200);
ALTER TABLE feature_flags ADD CONSTRAINT feature_flags_id_key UNIQUE (id);

COMMENT ON TABLE feature_flags IS
  'rules: {"countries": [...], "stores": [1, 2], "min_version": n, "max_version": n, "plans": ["plus"]} (a "platforms" member written before is ignored). A user is in the rollout when hash(flag key, user id) mod 100 < rollout_pct; evaluated in the API (GET /v1/me) and, for the flags the server reads (deck.trial), in the worker. id names the flag in the audit log. At most 200 rows (feature_flags_cap).';

CREATE OR REPLACE FUNCTION feature_flags_cap() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF (SELECT count(*) FROM feature_flags) >= 200 THEN
    RAISE EXCEPTION 'at most 200 feature flags' USING ERRCODE = 'P0001', HINT = 'too_many_flags';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS feature_flags_cap ON feature_flags;
CREATE TRIGGER feature_flags_cap BEFORE INSERT ON feature_flags FOR EACH ROW EXECUTE FUNCTION feature_flags_cap();

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('deck.weights_trial', 'null'),
  ('campaigns.settings', '{"quiet_start": 1320, "quiet_end": 540, "rate_per_minute": 5000, "max_per_day": 3}')
ON CONFLICT (key) DO NOTHING;

-- ─── Campaign functions ───────────────────────────────────────────────────
-- Who may get a campaign: active (status 3), not a test account, not
-- shadowbanned, offers on (bit 16, the walk's index), the marketing consent
-- (kind 6) not withdrawn and a device of the campaign's store with a live
-- session; then the segment's filters. The device that can take a push has
-- a token and notifications on (the rule of every push); without one the
-- person counts as "no push on the phone".

-- The walk: the next p_scan opted-in accounts after p_after (by id, from
-- users_offers_idx) and, for the eligible ones, what the worker queues them
-- by: u id, l account language, dl device language, c home city, co country,
-- d whether a push device of the store exists.
CREATE OR REPLACE FUNCTION campaign_chunk(
  p_store smallint, p_countries text[], p_genders smallint[], p_plans text[], p_inactive_min integer, p_inactive_max integer,
  p_after bigint, p_scan integer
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

-- The panel's audience estimate: exact over the opted-in accounts while
-- they are at most 1.5 x p_exact_max (the walk of the first p_exact_max + 1
-- entries), else a sample taken on users_offers_idx itself: the opted-in ids
-- whose hash falls in v_k of 1,024 buckets (an index-only read of the
-- index, about p_exact_max of them kept), then each kept person's row and
-- checks, scaled by 1,024 / v_k. It never reads the users heap beyond the
-- sampled people. Counts people (matched), those with a push device of the
-- store (reachable) and those per language their push would be in (device
-- language, else the account's; fa, tr, else en).
CREATE OR REPLACE FUNCTION campaign_estimate(
  p_store smallint, p_countries text[], p_genders smallint[], p_plans text[], p_inactive_min integer, p_inactive_max integer,
  p_exact_max integer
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
    v_out := campaign_chunk(p_store, p_countries, p_genders, p_plans, p_inactive_min, p_inactive_max, 0, p_exact_max + 1);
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

-- The send-time check of a batch (at most 500 ids): those still eligible
-- (the base rule; the segment's filters were applied when they were queued)
-- with every push device of the store (p_store NULL: either) and their
-- tokens. p_test: test accounts only, whatever their consent (a test send).
CREATE OR REPLACE FUNCTION campaign_targets(p_ids bigint[], p_store smallint, p_test boolean) RETURNS jsonb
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
     AND CASE WHEN p_test THEN (u.flags & 1) = 1
              ELSE (u.flags & 1) = 0 AND NOT u.is_shadowbanned AND (u.notify_flags & 16) <> 0
                   AND EXISTS (SELECT 1 FROM user_consents c WHERE c.user_id = u.id AND c.kind = 6 AND c.withdrawn_at IS NULL) END;
$$;

-- ─── Grants ───────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION campaign_chunk(smallint, text[], smallint[], text[], integer, integer, bigint, integer),
  campaign_estimate(smallint, text[], smallint[], text[], integer, integer, integer),
  campaign_targets(bigint[], smallint, boolean) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION campaign_chunk(smallint, text[], smallint[], text[], integer, integer, bigint, integer),
      campaign_estimate(smallint, text[], smallint[], text[], integer, integer, integer),
      campaign_targets(bigint[], smallint, boolean) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (updated_at, updated_by, cancelled_at, cancelled_by, starts_at, local_date, local_minute, rev, send_mode, ttl_hours, deeplink)
      ON push_campaigns TO app_ro;
    GRANT SELECT (id, rev, description) ON feature_flags TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
