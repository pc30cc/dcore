-- 0054 - Explore's weekly collections and the safety page's emergency numbers.
--
-- - explore_candidates(): kind 6, a collection: people who chose at least
--   one of p_options in the profile field p_field (profile_field_values, one
--   index probe per candidate, on 0040's (field_id, user_id) or the primary
--   key), ordered like kind 1 (top). The deck's rules, the hidden peers and
--   the other kinds are as in 0046. The function takes the field and the
--   options as two more arguments; the 0046 form stays, calling this one, so
--   a worker of the previous build keeps working during a deploy.
-- - app_config: explore.collections (none), safety.emergency (Iran: police
--   110, ambulance 115, fire 125; Turkey: 112; anywhere else: 112).
--
-- The runner wraps the file in one transaction. It adds a function and two
-- rows; no table changes.

-- ─── Candidates of one tab ────────────────────────────────────────────────
-- p_kind: 1 top (quality, then completeness), 2 online (active today or
-- yesterday, newest activity first), 3 nearby (by distance from p_center,
-- people who hide their distance left out), 4 new (accounts younger than
-- p_new_days, newest first), 5 goal (intents bit p_goal, newest activity
-- first), 6 collection (an answer of p_field among p_options, ordered as 1).
CREATE FUNCTION explore_candidates(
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
  IF p_kind NOT BETWEEN 1 AND 6 THEN
    RAISE EXCEPTION 'explore_candidates: p_kind must be 1 to 6, got %', p_kind;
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
             END;
  v_order := CASE p_kind
               WHEN 1 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
               WHEN 2 THEN 'c.active_on DESC, 5 DESC'
               WHEN 3 THEN '3 ASC, 5 DESC'
               WHEN 4 THEN 'c.user_id DESC'
               WHEN 5 THEN 'c.active_on DESC, 5 DESC'
               WHEN 6 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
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
  'The Explore worker''s candidates of one tab: the deck''s rules (deck_candidates) with an order and one condition per kind (1 top, 2 online, 3 nearby, 4 new, 5 goal, 6 collection: an answer of p_field among p_options). Never on a request path.';

-- The 0046 form: kinds 1 to 5, as before.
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
  p_limit         integer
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
BEGIN
  IF p_kind NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'explore_candidates: p_kind must be 1 to 5, got %', p_kind;
  END IF;
  RETURN QUERY SELECT * FROM explore_candidates(p_viewer, p_res, p_cells, p_country, p_center, p_radius_m, p_likers, p_max_idle_days,
                                                p_seed, p_kind, p_goal, p_new_days, p_limit, NULL::smallint, NULL::smallint[]);
END;
$fn$;

COMMENT ON FUNCTION explore_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, integer, integer, integer, integer) IS
  'The 0046 form of explore_candidates (kinds 1 to 5), kept for a worker of the previous build; calls the 15-argument form.';

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('explore.collections', '[]'),
  ('safety.emergency', '{
     "numbers": {
       "IR": [{"kind": "police", "number": "110"}, {"kind": "ambulance", "number": "115"}, {"kind": "fire", "number": "125"}],
       "TR": [{"kind": "emergency", "number": "112"}]
     },
     "fallback": [{"kind": "emergency", "number": "112"}]
   }')
ON CONFLICT (key) DO NOTHING;
