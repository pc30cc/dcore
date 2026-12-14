-- 0051 - Social mode: a short profile apart from the deck card, the people listed
-- in it (by H3 cell, never a position), waves, and the chat two waves open.
--
-- - social_profiles: one row per person who opened social mode (the purposes,
--   one line, on the map or not). profiles.mode_social is the switch; turning
--   it off keeps the row for next time.
-- - social_discovery: derived like discovery (social_sync() and its triggers):
--   the people others may find, in their effective cell (travel while it
--   lasts, else home). Membership is the visibility rule of context 1, not
--   incognito, mode_social, a social profile with a purpose, the photo
--   minimum approved, a place.
-- - social_waves: who waved at whom. A wave back deletes both rows and makes
--   the match (source 5) in one transaction, under the pair's lock; the
--   maint sweep deletes rows older than 30 days.
-- - matches.source: 5 (two waves); the CHECK widens to 1-5.
-- - social_candidates(): the people of a list, for the deck worker only.
-- - social_wave(): a wave, in one statement.
-- - users_mark_active(): also moves social_discovery.active_on.
-- - app_config: social.settings (off).
--
-- The runner wraps the file in one transaction. The three tables are new and
-- empty; matches holds no source above 4 before this file.

-- ─── social_profiles ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_profiles (
  user_id             bigint      PRIMARY KEY REFERENCES users (id),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Bit (id - 1) of each purpose of the catalogue (ids 1-15), one to three of them.
  purposes            smallint    NOT NULL CHECK (purposes > 0 AND bit_count(purposes::integer::bit(15)) BETWEEN 1 AND 3),
  on_map              boolean     NOT NULL DEFAULT true,
  line                text        CHECK (char_length(line) BETWEEN 1 AND 140 AND line !~ '[\r\n]' AND line = btrim(line)),
  line_reject_reason  smallint    CHECK (line_reject_reason BETWEEN 1 AND 30)
);

COMMENT ON TABLE social_profiles IS
  'A person''s social mode profile, kept while the mode is off (profiles.mode_social is the switch). purposes: bit (id - 1) of each purpose id of social.settings, 1 to 3 bits. line: one line (1-140 characters, trimmed, checked against the banned terms at write); line_reject_reason: the text reject reason code of the panel''s last clearing of the line, until the person writes another.';

-- ─── social_discovery ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_discovery (
  user_id      bigint   PRIMARY KEY REFERENCES users (id),
  h3_r7        bigint   NOT NULL CHECK (h3_is_cell(h3_r7) AND h3_resolution(h3_r7) = 7),
  h3_r5        bigint   GENERATED ALWAYS AS (h3_parent(h3_r7, 5)) STORED,
  h3_r3        bigint   GENERATED ALWAYS AS (h3_parent(h3_r7, 3)) STORED,
  birth_date   date     NOT NULL,
  active_on    date     NOT NULL,
  profile_ver  integer  NOT NULL,
  city_id      integer,
  gender       smallint NOT NULL,
  purposes     smallint NOT NULL,
  flags        smallint NOT NULL,
  country      char(2)  NOT NULL,
  geo          geography(Point, 4326) NOT NULL
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);

COMMENT ON TABLE social_discovery IS
  'Derived; never written by the application except active_on (daily, users_mark_active). Membership needs status active, not shadowbanned, not incognito, mode_social on, a social profile with a purpose, at least two approved photos (the configured photo minimum) and a place. flags: 1 verified, 2 on the map, 4 hide distance, 8 test account. geo: centre of h3_r7 (the effective cell: travel while it lasts, else home).';

CREATE INDEX IF NOT EXISTS social_discovery_r5_idx ON social_discovery (h3_r5, birth_date);
CREATE INDEX IF NOT EXISTS social_discovery_r3_idx ON social_discovery (h3_r3);
CREATE INDEX IF NOT EXISTS social_discovery_country_idx ON social_discovery (country);

-- ─── social_waves ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_waves (
  from_id     bigint      NOT NULL REFERENCES users (id),
  to_id       bigint      NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, to_id),
  CONSTRAINT social_waves_not_self CHECK (from_id <> to_id)
);

CREATE INDEX IF NOT EXISTS social_waves_to_idx ON social_waves (to_id, created_at DESC);
-- The daily sweep's range.
CREATE INDEX IF NOT EXISTS social_waves_created_idx ON social_waves (created_at);

COMMENT ON TABLE social_waves IS
  'A wave from_id sent to to_id. A wave back deletes both rows and makes the match (matches.source 5) in the same transaction (social_wave()); the person waved at may hide it (the row is deleted). Rows older than 30 days are deleted by the maint sweep.';

-- ─── matches.source 5 ─────────────────────────────────────────────────────
ALTER TABLE matches DROP CONSTRAINT IF EXISTS matches_source_check;
ALTER TABLE matches ADD CONSTRAINT matches_source_check CHECK (source BETWEEN 1 AND 5);

COMMENT ON TABLE matches IS
  'A match is the conversation. state: 1 active, 2 unmatched, 3 ended by a block, 4 ended by a ban or deletion, 5 ended by an admin. source: 1 mutual like, 2 super like, 3 message request accepted, 4 like on a photo or prompt, 5 two waves (social mode). ended_by: 1 user_lo, 2 user_hi, 3 system. flags: 1 user_lo allows calls, 2 user_hi allows calls, 4 user_lo muted, 8 user_hi muted; a new match takes the call bits from both profiles.accept_calls, and turning accept_calls off clears that person''s bit in every active match. lo_read_id/hi_read_id: the newest message id each side has read. Created by the API (fast path) or by the wb:match stream worker, both with INSERT ... ON CONFLICT (user_lo, user_hi) DO NOTHING and the same pre-minted id. Creation time = id_time(id).';

-- ─── social_sync ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION social_sync(p_user bigint) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  SELECT u.birth_date,
         coalesce(u.last_active_on, (id_time(u.id) AT TIME ZONE 'UTC')::date)       AS active_on,
         p.version                                                                 AS profile_ver,
         u.gender, s.purposes,
         ((CASE WHEN u.is_verified THEN 1 ELSE 0 END)
          | (CASE WHEN s.on_map THEN 2 ELSE 0 END)
          | (CASE WHEN p.hide_distance THEN 4 ELSE 0 END)
          | (CASE WHEN (u.flags & 1) <> 0 THEN 8 ELSE 0 END))::smallint            AS flags,
         CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END      AS h3_r7,
         CASE WHEN l.travel_until > now() THEN l.travel_geo ELSE l.home_geo END    AS geo,
         CASE WHEN l.travel_until > now() THEN l.travel_country ELSE l.country END AS country,
         CASE WHEN l.travel_until > now() THEN l.travel_city_id ELSE l.home_city_id END AS city_id
    INTO r
    FROM users u
    JOIN profiles p         ON p.user_id = u.id
    JOIN social_profiles s  ON s.user_id = u.id
    JOIN user_locations l   ON l.user_id = u.id
   WHERE u.id = p_user
     AND user_listable(u.status, u.is_shadowbanned, 1)
     AND p.mode_social
     AND NOT p.incognito
     AND u.birth_date IS NOT NULL
     AND u.gender IS NOT NULL
     -- The photo minimum (GET /v1/config limits.photosMin): approved photos only.
     AND (SELECT count(*) FROM photos ph WHERE ph.user_id = u.id AND ph.status = 3) >= 2;

  IF NOT FOUND THEN
    DELETE FROM social_discovery WHERE user_id = p_user;
    RETURN;
  END IF;

  INSERT INTO social_discovery AS d (user_id, h3_r7, birth_date, active_on, profile_ver, city_id, gender, purposes,
                                     flags, country, geo)
  VALUES (p_user, r.h3_r7, r.birth_date, r.active_on, r.profile_ver, r.city_id, r.gender, r.purposes,
          r.flags, r.country, r.geo)
  ON CONFLICT (user_id) DO UPDATE
     SET h3_r7 = EXCLUDED.h3_r7, birth_date = EXCLUDED.birth_date, active_on = greatest(d.active_on, EXCLUDED.active_on),
         profile_ver = EXCLUDED.profile_ver, city_id = EXCLUDED.city_id, gender = EXCLUDED.gender,
         purposes = EXCLUDED.purposes, flags = EXCLUDED.flags, country = EXCLUDED.country, geo = EXCLUDED.geo
   -- No write when nothing changed (geo is a function of h3_r7).
   WHERE (d.h3_r7, d.birth_date, d.profile_ver, d.city_id, d.gender, d.purposes, d.flags, d.country)
         IS DISTINCT FROM
         (EXCLUDED.h3_r7, EXCLUDED.birth_date, EXCLUDED.profile_ver, EXCLUDED.city_id, EXCLUDED.gender,
          EXCLUDED.purposes, EXCLUDED.flags, EXCLUDED.country);
END;
$$;

COMMENT ON FUNCTION social_sync(bigint) IS
  'Keeps the person''s social_discovery row exact (inserted, updated or deleted); fired by the triggers of users, profiles, user_locations and social_profiles.';

-- ─── Triggers ─────────────────────────────────────────────────────────────
-- The same sources as discovery's, plus social_profiles. Nothing runs for a
-- person who never opened social mode beyond one primary-key probe.
CREATE OR REPLACE FUNCTION social_sync_from_user() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM social_profiles s WHERE s.user_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  IF NEW.status = 8 THEN
    -- A purged account (its tombstone): its social profile and waves go.
    DELETE FROM social_waves w WHERE w.from_id = NEW.id;
    DELETE FROM social_waves w WHERE w.to_id = NEW.id;
    DELETE FROM social_profiles s WHERE s.user_id = NEW.id;
    RETURN NULL;
  END IF;
  PERFORM social_sync(NEW.id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION social_sync_from_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM social_sync(CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_social_sync ON users;
CREATE TRIGGER users_social_sync
  AFTER UPDATE OF status, gender, birth_date, is_shadowbanned, is_verified, flags ON users
  FOR EACH ROW EXECUTE FUNCTION social_sync_from_user();

DROP TRIGGER IF EXISTS profiles_social_sync ON profiles;
CREATE TRIGGER profiles_social_sync
  AFTER INSERT OR DELETE ON profiles
  FOR EACH ROW EXECUTE FUNCTION social_sync_from_row();

-- The version catches photo, hide_distance and card changes (bumped by profiles_touch and the statement triggers).
DROP TRIGGER IF EXISTS profiles_social_sync_upd ON profiles;
CREATE TRIGGER profiles_social_sync_upd
  AFTER UPDATE ON profiles
  FOR EACH ROW
  WHEN ((NEW.version, NEW.mode_social, NEW.incognito) IS DISTINCT FROM (OLD.version, OLD.mode_social, OLD.incognito))
  EXECUTE FUNCTION social_sync_from_row();

DROP TRIGGER IF EXISTS user_locations_social_sync ON user_locations;
CREATE TRIGGER user_locations_social_sync
  AFTER INSERT OR UPDATE OR DELETE ON user_locations
  FOR EACH ROW EXECUTE FUNCTION social_sync_from_row();

DROP TRIGGER IF EXISTS social_profiles_sync ON social_profiles;
CREATE TRIGGER social_profiles_sync
  AFTER INSERT OR DELETE ON social_profiles
  FOR EACH ROW EXECUTE FUNCTION social_sync_from_row();

DROP TRIGGER IF EXISTS social_profiles_sync_upd ON social_profiles;
CREATE TRIGGER social_profiles_sync_upd
  AFTER UPDATE ON social_profiles
  FOR EACH ROW
  WHEN ((NEW.purposes, NEW.on_map) IS DISTINCT FROM (OLD.purposes, OLD.on_map))
  EXECUTE FUNCTION social_sync_from_row();

-- ─── users_mark_active (0006) and social_discovery ────────────────────────
CREATE OR REPLACE FUNCTION users_mark_active(p_ids bigint[], p_day date) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE users u SET last_active_on = p_day
   WHERE u.id = ANY (p_ids) AND (u.last_active_on IS NULL OR u.last_active_on < p_day);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE discovery d SET active_on = p_day
   WHERE d.user_id = ANY (p_ids) AND d.active_on < p_day;
  UPDATE social_discovery d SET active_on = p_day
   WHERE d.user_id = ANY (p_ids) AND d.active_on < p_day;
  RETURN v_n;
END;
$$;

-- ─── The people of a list ─────────────────────────────────────────────────
-- p_near true: the people of p_cells (resolution p_res, 5 or 3) within
-- p_radius_m of p_center, nearest first (people who hide their distance
-- after them, by activity). p_near false: the people on the map in p_cells
-- (resolution p_res, 7, 5 or 3), most recently active first. Both: members
-- other than the viewer, 18 or older, the viewer's side of the test flag,
-- no block either way and no match ever made (hidden_peers), the purpose
-- when given. `waved`: the person waved at the viewer.
CREATE OR REPLACE FUNCTION social_candidates(
  p_viewer    bigint,
  p_near      boolean,
  p_res       integer,
  p_cells     bigint[],
  p_center    geography,
  p_radius_m  integer,
  p_purpose   integer,
  p_limit     integer
) RETURNS TABLE (
  user_id      bigint,
  profile_ver  integer,
  distance_m   integer,
  active_on    date,
  purposes     smallint,
  flags        smallint,
  waved        boolean,
  line         text
)
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_is_test  boolean;
  v_hidden   bigint[];
  v_where    text;
  v_extra    text;
  v_order    text;
BEGIN
  IF p_purpose IS NOT NULL AND p_purpose NOT BETWEEN 1 AND 15 THEN
    RAISE EXCEPTION 'social_candidates: p_purpose must be 1 to 15, got %', p_purpose;
  END IF;
  SELECT (u.flags & 1) <> 0 INTO v_is_test FROM users u WHERE u.id = p_viewer;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_hidden := ARRAY(SELECT h.peer FROM hidden_peers(p_viewer) AS h(peer));

  v_where := CASE p_res
               WHEN 7 THEN 'c.h3_r5 = ANY (ARRAY(SELECT h3_parent(x, 5) FROM unnest($4) AS x)) AND c.h3_r7 = ANY ($4)'
               WHEN 5 THEN 'c.h3_r5 = ANY ($4)'
               WHEN 3 THEN 'c.h3_r3 = ANY ($4)'
             END;
  IF v_where IS NULL OR (p_near AND p_res = 7) THEN
    RAISE EXCEPTION 'social_candidates: p_res must be 5 or 3 (or 7 for cells), got %', p_res;
  END IF;
  IF p_near AND (p_center IS NULL OR p_radius_m IS NULL) THEN
    RAISE EXCEPTION 'social_candidates: the nearby list needs a centre and a radius';
  END IF;
  v_extra := CASE WHEN p_near THEN 'ST_DWithin(c.geo, $5, $6, false)' ELSE '(c.flags & 2) <> 0' END;
  v_order := CASE WHEN p_near THEN '(c.flags & 4) <> 0, CASE WHEN (c.flags & 4) = 0 THEN ST_Distance(c.geo, $5, false) END ASC, c.active_on DESC, c.user_id DESC'
                  ELSE 'c.active_on DESC, c.user_id DESC' END;

  RETURN QUERY EXECUTE format($q$
    SELECT c.user_id, c.profile_ver,
           CASE WHEN $5 IS NULL THEN NULL ELSE ST_Distance(c.geo, $5, false)::integer END,
           c.active_on, c.purposes, c.flags,
           EXISTS (SELECT 1 FROM social_waves w WHERE w.from_id = c.user_id AND w.to_id = $1),
           (SELECT s.line FROM social_profiles s WHERE s.user_id = c.user_id)
      FROM social_discovery c
     WHERE %s
       AND %s
       AND c.user_id <> $1
       AND c.birth_date <= (current_date - make_interval(years => 18))::date
       AND ((c.flags & 8) <> 0) = $9
       AND ($7 IS NULL OR (c.purposes & (1 << ($7 - 1))) <> 0)
       AND c.user_id <> ALL ($10)
     ORDER BY %s
     LIMIT $8
  $q$, v_where, v_extra, v_order)
  USING p_viewer, p_near, p_res, p_cells, p_center, p_radius_m, p_purpose, p_limit, v_is_test, v_hidden;
END;
$fn$;

COMMENT ON FUNCTION social_candidates(bigint, boolean, integer, bigint[], geography, integer, integer, integer) IS
  'The deck worker''s social list of one viewer: nearby (p_near, by distance) or the people on the map in some cells (by activity), through the visibility rule. Never on a request path.';

-- ─── A wave ───────────────────────────────────────────────────────────────
-- Under the pair's lock (the one match_create() and block_apply() take):
-- - the pair has a match: `chat` while it is active and the sender may see
--   the other in it, else `not_found`;
-- - the sender may not see the other (context 1): `not_found`;
-- - the other waved first: the match (source 5, match_create()) and both
--   rows deleted: `matched` with the match row and both cards. When the
--   match may not be made (the other may not see the sender), the wave is
--   kept like any other and nobody is told;
-- - the other is not a member: `not_found`;
-- - else the row: `waved` (with `notify` when the other may see the
--   sender), or `already`.
CREATE OR REPLACE FUNCTION social_wave(p_from bigint, p_to bigint, p_match bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_lo     bigint := least(p_from, p_to);
  v_hi     bigint := greatest(p_from, p_to);
  v_id     bigint;
  v_state  smallint;
  r        record;
BEGIN
  IF p_from = p_to THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(pair_lock_key(v_lo, v_hi));
  SELECT m.id, m.state INTO v_id, v_state FROM matches m WHERE m.user_lo = v_lo AND m.user_hi = v_hi;
  IF FOUND THEN
    IF v_state = 1 AND can_see(p_from, p_to, 2) THEN
      RETURN jsonb_build_object('outcome', 'chat', 'matchId', v_id::text);
    END IF;
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF NOT can_see(p_from, p_to, 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  IF EXISTS (SELECT 1 FROM social_waves w WHERE w.from_id = p_to AND w.to_id = p_from) THEN
    SELECT c.* INTO r FROM match_create(p_match, p_from, p_to, 5::smallint) AS c;
    IF FOUND THEN
      DELETE FROM social_waves w WHERE w.from_id = p_to AND w.to_id = p_from;
      DELETE FROM social_waves w WHERE w.from_id = p_from AND w.to_id = p_to;
      RETURN jsonb_build_object(
        'outcome', 'matched',
        'match', jsonb_build_object('id', r.o_id::text, 'lo', r.o_lo::text, 'hi', r.o_hi::text, 'state', r.o_state,
                                    'flags', r.o_flags, 'source', r.o_source, 'created', r.o_created,
                                    'loCard', r.o_lo_card, 'hiCard', r.o_hi_card));
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM social_discovery d WHERE d.user_id = p_to) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO social_waves (from_id, to_id) VALUES (p_from, p_to) ON CONFLICT (from_id, to_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'already');
  END IF;
  RETURN jsonb_build_object('outcome', 'waved', 'notify', can_see(p_to, p_from, 1));
END;
$$;

COMMENT ON FUNCTION social_wave(bigint, bigint, bigint) IS
  'A wave of p_from to p_to under the pair''s lock: chat (an active match), matched (a wave back: the match with id p_match, source 5, both rows deleted), waved (notify: the other may see the sender), already, or not_found.';

-- Writes: only the application's roles (match_create is theirs only).
REVOKE ALL ON FUNCTION social_wave(bigint, bigint, bigint) FROM PUBLIC;

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('social.settings', '{
     "enabled": false,
     "purposes": [
       {"id": 1, "enabled": true, "label": {"en": "Sport", "fa": "ورزش", "tr": "Spor"}},
       {"id": 2, "enabled": true, "label": {"en": "Networking", "fa": "شبکه‌سازی", "tr": "Ağ kurma"}},
       {"id": 3, "enabled": true, "label": {"en": "City walks", "fa": "گشت شهری", "tr": "Şehir yürüyüşü"}},
       {"id": 4, "enabled": true, "label": {"en": "Coffee", "fa": "قهوه", "tr": "Kahve"}},
       {"id": 5, "enabled": true, "label": {"en": "Language exchange", "fa": "تبادل زبان", "tr": "Dil değişimi"}},
       {"id": 6, "enabled": true, "label": {"en": "New in town", "fa": "تازه‌وارد شهر", "tr": "Şehirde yeni"}}
     ],
     "map": null,
     "daily_waves": 50,
     "list_radius_km": 25
   }')
ON CONFLICT (key) DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new tables through 0009's default privileges.
-- The analytics role reads counts, never a line, a cell or who waved at whom.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION social_wave(bigint, bigint, bigint) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (user_id, updated_at, purposes, on_map, line_reject_reason) ON social_profiles TO app_ro;
    GRANT SELECT (user_id, active_on, gender, purposes, flags, country) ON social_discovery TO app_ro;
    GRANT SELECT (created_at) ON social_waves TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
