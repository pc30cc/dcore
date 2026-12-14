-- 0055 - Social plans: a host's activity at a time, in the host's effective
-- H3 cell at posting (never a position), which others ask to join.
--
-- - social_plans: one row per plan. h3_r7 and geo are the host's effective
--   cell and its centre when posting (travel while it lasts, else home);
--   distances shown are between cell centres, like a social card's. status
--   moves 1 open <-> 2 full (going = capacity), to 3 cancelled by the host,
--   4 ended (the maint sweep, 6 h after starts_at; every read treats the
--   plan so before it runs) or 5 removed by the panel (remove_reason, a text
--   reject reason code). Rows are deleted 30 days after their end.
-- - social_plan_requests: one row per person asking to join a plan, deleted
--   with it. A withdrawn request may be sent again.
-- - matches.source 5 also covers a request accepted (the comment only).
-- - social_plan_post(), social_plan_request(), social_plan_decide(): the
--   writes that need a lock or a count, one statement each from the API.
-- - social_plan_candidates(): a viewer's plans list, for the deck worker only.
-- - social_sync_from_user(): a purged account's plans and requests go too.
--
-- The runner wraps the file in one transaction. Both tables are new and
-- empty; social.settings gains its `plans` group through the schema's
-- default (off) until the panel saves it.

-- ─── social_plans ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_plans (
  id             bigint      PRIMARY KEY,
  host_id        bigint      NOT NULL REFERENCES users (id),
  -- One id of the purposes catalogue (social.settings), offered when posting.
  purpose        smallint    NOT NULL CHECK (purpose BETWEEN 1 AND 15),
  title          text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60 AND title !~ '[\r\n]' AND title = btrim(title)),
  note           text        CHECK (char_length(note) BETWEEN 1 AND 300 AND note = btrim(note)),
  starts_at      timestamptz NOT NULL,
  h3_r7          bigint      NOT NULL CHECK (h3_is_cell(h3_r7) AND h3_resolution(h3_r7) = 7),
  h3_r5          bigint      GENERATED ALWAYS AS (h3_parent(h3_r7, 5)) STORED,
  h3_r3          bigint      GENERATED ALWAYS AS (h3_parent(h3_r7, 3)) STORED,
  country        char(2)     NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  city_id        integer,
  geo            geography(Point, 4326) NOT NULL,
  capacity       smallint    NOT NULL CHECK (capacity BETWEEN 1 AND 10),
  going          smallint    NOT NULL DEFAULT 0,
  status         smallint    NOT NULL DEFAULT 1 CHECK (status BETWEEN 1 AND 5),
  remove_reason  smallint    CHECK (remove_reason BETWEEN 1 AND 30),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_plans_going CHECK (going BETWEEN 0 AND capacity),
  CONSTRAINT social_plans_full CHECK (status NOT IN (1, 2) OR (status = 2) = (going = capacity)),
  CONSTRAINT social_plans_removed CHECK ((status = 5) = (remove_reason IS NOT NULL)),
  -- 30 minutes to 14 days ahead at posting (the API checks against its own clock; five minutes of slack here).
  CONSTRAINT social_plans_ahead CHECK (starts_at BETWEEN created_at + interval '25 minutes' AND created_at + interval '14 days 5 minutes')
);

COMMENT ON TABLE social_plans IS
  'A plan a person in social mode hosts. status: 1 open, 2 full (going = capacity), 3 cancelled (by the host), 4 ended (6 h after starts_at, written by the maint sweep), 5 removed (by the panel, with remove_reason). capacity: guests, the host not counted; going: requests accepted. h3_r7, geo: the host''s effective cell at posting and its centre (never a position); country and city_id from the same place. title and note are checked against the banned terms at write. Rows are deleted 30 days after the end.';

-- The lists: open and full plans by area and start.
CREATE INDEX IF NOT EXISTS social_plans_r5_idx ON social_plans (h3_r5, starts_at) WHERE status IN (1, 2);
CREATE INDEX IF NOT EXISTS social_plans_r3_idx ON social_plans (h3_r3, starts_at) WHERE status IN (1, 2);
-- A host's plans (mine, the open count, the panel).
CREATE INDEX IF NOT EXISTS social_plans_host_idx ON social_plans (host_id, starts_at DESC);
-- The sweep's ranges.
CREATE INDEX IF NOT EXISTS social_plans_starts_idx ON social_plans (starts_at);

-- ─── social_plan_requests ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_plan_requests (
  plan_id     bigint      NOT NULL REFERENCES social_plans (id) ON DELETE CASCADE,
  user_id     bigint      NOT NULL REFERENCES users (id),
  message     text        CHECK (char_length(message) BETWEEN 1 AND 200 AND message = btrim(message)),
  status      smallint    NOT NULL DEFAULT 1 CHECK (status BETWEEN 1 AND 4),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  PRIMARY KEY (plan_id, user_id),
  CONSTRAINT social_plan_requests_decided CHECK ((status IN (2, 3)) = (decided_at IS NOT NULL))
);

COMMENT ON TABLE social_plan_requests IS
  'A request to join a plan. status: 1 pending, 2 accepted (the host and the person have a conversation, matches.source 5), 3 declined, 4 withdrawn (by the person; a new request makes it pending again). message is checked against the banned terms at write. Deleted with its plan.';

CREATE INDEX IF NOT EXISTS social_plan_requests_user_idx ON social_plan_requests (user_id, created_at DESC);

-- ─── matches.source 5 ─────────────────────────────────────────────────────
COMMENT ON TABLE matches IS
  'A match is the conversation. state: 1 active, 2 unmatched, 3 ended by a block, 4 ended by a ban or deletion, 5 ended by an admin. source: 1 mutual like, 2 super like, 3 message request accepted, 4 like on a photo or prompt, 5 social mode (two waves, or a request to join a plan accepted). ended_by: 1 user_lo, 2 user_hi, 3 system. flags: 1 user_lo allows calls, 2 user_hi allows calls, 4 user_lo muted, 8 user_hi muted; a new match takes the call bits from both profiles.accept_calls, and turning accept_calls off clears that person''s bit in every active match. lo_read_id/hi_read_id: the newest message id each side has read. Created by the API (fast path) or by the wb:match stream worker, both with INSERT ... ON CONFLICT (user_lo, user_hi) DO NOTHING and the same pre-minted id. Creation time = id_time(id).';

-- ─── A purged account (0051's trigger, with plans) ────────────────────────
CREATE OR REPLACE FUNCTION social_sync_from_user() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM social_profiles s WHERE s.user_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  IF NEW.status = 8 THEN
    -- A purged account (its tombstone): its plans, its requests (the plans it was going to count one guest less),
    -- its waves and its social profile go.
    UPDATE social_plans p
       SET going = p.going - 1,
           status = CASE WHEN p.status = 2 THEN 1 ELSE p.status END
      FROM social_plan_requests r
     WHERE r.user_id = NEW.id AND r.status = 2 AND p.id = r.plan_id;
    DELETE FROM social_plan_requests r WHERE r.user_id = NEW.id;
    DELETE FROM social_plans p WHERE p.host_id = NEW.id;
    DELETE FROM social_waves w WHERE w.from_id = NEW.id;
    DELETE FROM social_waves w WHERE w.to_id = NEW.id;
    DELETE FROM social_profiles s WHERE s.user_id = NEW.id;
    RETURN NULL;
  END IF;
  PERFORM social_sync(NEW.id);
  RETURN NULL;
END;
$$;

-- ─── Posting ──────────────────────────────────────────────────────────────
-- Under the host's social profile row (one post at a time per host, so the
-- count is exact): `no_profile` without one, `no_place` without a place,
-- `quota` at p_max_open plans open or full and not ended (resetsAtMs: the
-- end of the soonest; null p_max_open: no limit), else the row: `posted`
-- with its city, the host's card version, purposes and line.
CREATE OR REPLACE FUNCTION social_plan_post(
  p_id         bigint,
  p_host       bigint,
  p_purpose    smallint,
  p_title      text,
  p_note       text,
  p_starts_at  timestamptz,
  p_capacity   smallint,
  p_max_open   integer
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_open     integer;
  v_soonest  timestamptz;
  v_ver      integer;
  v_social   record;
  v_place    record;
BEGIN
  SELECT s.purposes, s.line INTO v_social FROM social_profiles s WHERE s.user_id = p_host FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'no_profile');
  END IF;
  SELECT CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END           AS h3_r7,
         CASE WHEN l.travel_until > now() THEN l.travel_geo ELSE l.home_geo END         AS geo,
         CASE WHEN l.travel_until > now() THEN l.travel_country ELSE l.country END      AS country,
         CASE WHEN l.travel_until > now() THEN l.travel_city_id ELSE l.home_city_id END AS city_id
    INTO v_place
    FROM user_locations l
   WHERE l.user_id = p_host;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'no_place');
  END IF;
  IF p_max_open IS NOT NULL THEN
    SELECT count(*), min(x.starts_at) INTO v_open, v_soonest
      FROM social_plans x
     WHERE x.host_id = p_host AND x.status IN (1, 2) AND x.starts_at > now() - interval '6 hours';
    IF v_open >= p_max_open THEN
      RETURN jsonb_build_object('outcome', 'quota',
                                'resetsAtMs', floor(extract(epoch FROM v_soonest + interval '6 hours') * 1000)::bigint);
    END IF;
  END IF;
  SELECT p.version INTO v_ver FROM profiles p WHERE p.user_id = p_host;
  INSERT INTO social_plans (id, host_id, purpose, title, note, starts_at, h3_r7, country, city_id, geo, capacity)
  VALUES (p_id, p_host, p_purpose, p_title, p_note, p_starts_at, v_place.h3_r7, v_place.country, v_place.city_id, v_place.geo, p_capacity);
  RETURN jsonb_build_object('outcome', 'posted', 'cityId', v_place.city_id, 'hostVer', coalesce(v_ver, 0),
                            'purposes', v_social.purposes, 'line', v_social.line);
END;
$$;

COMMENT ON FUNCTION social_plan_post(bigint, bigint, smallint, text, text, timestamptz, smallint, integer) IS
  'A plan posted under the host''s social profile row: posted (with cityId, hostVer, purposes and line), quota (resetsAtMs), no_place or no_profile.';

-- ─── Asking to join ───────────────────────────────────────────────────────
-- Under the plan's row: `not_found` when the plan is gone, not open or full,
-- ended, the asker's own, its host not listed in social mode, not visible to
-- the asker (context 1: status, shadowban, test side, a block either way) or
-- with an ended conversation between them; `already` for a request pending,
-- accepted or declined; `full`; else the request (a withdrawn one pending
-- again): `requested`, with `notify` when the host may see the asker.
CREATE OR REPLACE FUNCTION social_plan_request(p_plan bigint, p_user bigint, p_message text) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_plan  social_plans%ROWTYPE;
  v_req   smallint;
BEGIN
  SELECT * INTO v_plan FROM social_plans p WHERE p.id = p_plan FOR UPDATE;
  IF NOT FOUND OR v_plan.host_id = p_user OR v_plan.status NOT IN (1, 2) OR v_plan.starts_at <= now() - interval '6 hours'
     OR NOT EXISTS (SELECT 1 FROM social_discovery d WHERE d.user_id = v_plan.host_id)
     OR NOT can_see(p_user, v_plan.host_id, 1)
     OR EXISTS (SELECT 1 FROM matches m
                 WHERE m.user_lo = least(p_user, v_plan.host_id) AND m.user_hi = greatest(p_user, v_plan.host_id) AND m.state <> 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT r.status INTO v_req FROM social_plan_requests r WHERE r.plan_id = p_plan AND r.user_id = p_user;
  IF v_req IN (1, 2, 3) THEN
    RETURN jsonb_build_object('outcome', 'already', 'status', v_req);
  END IF;
  IF v_plan.status = 2 THEN
    RETURN jsonb_build_object('outcome', 'full');
  END IF;
  IF v_req = 4 THEN
    UPDATE social_plan_requests r SET status = 1, message = p_message, created_at = now(), decided_at = NULL
     WHERE r.plan_id = p_plan AND r.user_id = p_user;
  ELSE
    INSERT INTO social_plan_requests (plan_id, user_id, message) VALUES (p_plan, p_user, p_message);
  END IF;
  RETURN jsonb_build_object('outcome', 'requested', 'hostId', v_plan.host_id::text,
                            'startsAtMs', floor(extract(epoch FROM v_plan.starts_at) * 1000)::bigint,
                            'notify', can_see(v_plan.host_id, p_user, 1));
END;
$$;

COMMENT ON FUNCTION social_plan_request(bigint, bigint, text) IS
  'A request to join a plan under the plan''s row lock: requested (hostId, startsAtMs, notify), already (status), full or not_found.';

-- ─── The host's answer ────────────────────────────────────────────────────
-- Under the plan's row, then (accepting) the pair's lock: `not_found` when
-- the plan is not the host's, not open or full, or ended, or the request is
-- missing, withdrawn, or of someone the host may not see (context 2);
-- `declined` (again: the same); `conflict` for the other answer to a request
-- already answered; `full`; accepting: the pair's active conversation kept
-- (`chat`), or a new one (match_create(), source 5: `matched` with the match
-- row and both cards); an ended conversation, or one the pair may not have,
-- is `not_found`. An accepted request counts one guest more (2 full at
-- capacity). `accepted` again for a request accepted before, with its chat.
CREATE OR REPLACE FUNCTION social_plan_decide(p_plan bigint, p_host bigint, p_user bigint, p_accept boolean, p_match bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_plan   social_plans%ROWTYPE;
  v_req    smallint;
  v_lo     bigint := least(p_host, p_user);
  v_hi     bigint := greatest(p_host, p_user);
  v_id     bigint;
  v_state  smallint;
  v_match  jsonb;
  v_made   record;
BEGIN
  SELECT * INTO v_plan FROM social_plans p WHERE p.id = p_plan FOR UPDATE;
  IF NOT FOUND OR v_plan.host_id <> p_host OR p_user = p_host OR v_plan.status NOT IN (1, 2)
     OR v_plan.starts_at <= now() - interval '6 hours' THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT r.status INTO v_req FROM social_plan_requests r WHERE r.plan_id = p_plan AND r.user_id = p_user FOR UPDATE;
  IF NOT FOUND OR v_req = 4 OR NOT can_see(p_host, p_user, 2) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_req = 3 THEN
    RETURN jsonb_build_object('outcome', CASE WHEN p_accept THEN 'conflict' ELSE 'declined' END,
                              'startsAtMs', floor(extract(epoch FROM v_plan.starts_at) * 1000)::bigint);
  END IF;
  IF v_req = 2 AND NOT p_accept THEN
    RETURN jsonb_build_object('outcome', 'conflict');
  END IF;
  IF v_req = 1 AND NOT p_accept THEN
    UPDATE social_plan_requests r SET status = 3, decided_at = now() WHERE r.plan_id = p_plan AND r.user_id = p_user;
    RETURN jsonb_build_object('outcome', 'declined', 'startsAtMs', floor(extract(epoch FROM v_plan.starts_at) * 1000)::bigint);
  END IF;
  IF v_req = 1 AND v_plan.going >= v_plan.capacity THEN
    RETURN jsonb_build_object('outcome', 'full');
  END IF;

  PERFORM pg_advisory_xact_lock(pair_lock_key(v_lo, v_hi));
  SELECT m.id, m.state INTO v_id, v_state FROM matches m WHERE m.user_lo = v_lo AND m.user_hi = v_hi;
  IF FOUND THEN
    IF v_state <> 1 THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
  ELSIF v_req = 1 THEN
    SELECT c.* INTO v_made FROM match_create(p_match, p_host, p_user, 5::smallint) AS c;
    IF NOT FOUND OR v_made.o_state <> 1 THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    v_id := v_made.o_id;
    IF v_made.o_created THEN
      v_match := jsonb_build_object('id', v_made.o_id::text, 'lo', v_made.o_lo::text, 'hi', v_made.o_hi::text,
                                    'state', v_made.o_state, 'flags', v_made.o_flags, 'source', v_made.o_source,
                                    'created', v_made.o_created, 'loCard', v_made.o_lo_card, 'hiCard', v_made.o_hi_card);
    END IF;
  ELSE
    -- Accepted before, and the conversation is gone without an end (never: a match row is kept): nothing to open.
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_req = 1 THEN
    UPDATE social_plan_requests r SET status = 2, decided_at = now() WHERE r.plan_id = p_plan AND r.user_id = p_user;
    UPDATE social_plans p
       SET going = p.going + 1, status = CASE WHEN p.going + 1 >= p.capacity THEN 2 ELSE 1 END
     WHERE p.id = p_plan
    RETURNING p.going, p.status INTO v_plan.going, v_plan.status;
  END IF;
  RETURN jsonb_build_object('outcome', CASE WHEN v_req = 1 THEN 'accepted' ELSE 'again' END,
                            'chatId', v_id::text, 'match', v_match,
                            'going', v_plan.going, 'status', v_plan.status,
                            'startsAtMs', floor(extract(epoch FROM v_plan.starts_at) * 1000)::bigint);
END;
$$;

COMMENT ON FUNCTION social_plan_decide(bigint, bigint, bigint, boolean, bigint) IS
  'The host''s answer to a request under the plan''s row lock and, accepting, the pair''s lock: accepted (chatId, match when made with id p_match, source 5; going, status, startsAtMs), again (chatId), declined (startsAtMs), conflict, full or not_found.';

-- ─── A viewer's plans list ────────────────────────────────────────────────
-- Plans in p_cells (resolution p_res, 5 or 3) within p_radius_m of p_center,
-- open or full, not started, of the purpose when given, soonest first:
-- hosts listed in social mode (the visibility rule of context 1 and the
-- membership of social_discovery) other than the viewer, 18 or older, on the
-- viewer's side of the test flag, with no block either way and no ended
-- conversation between them (an active one is no bar: accepting reuses it).
-- `my_request`: the viewer's own request status, if any.
CREATE OR REPLACE FUNCTION social_plan_candidates(
  p_viewer    bigint,
  p_res       integer,
  p_cells     bigint[],
  p_center    geography,
  p_radius_m  integer,
  p_purpose   integer,
  p_limit     integer
) RETURNS TABLE (
  plan_id          bigint,
  host_id          bigint,
  profile_ver      integer,
  host_distance_m  integer,
  host_purposes    smallint,
  host_line        text,
  purpose          smallint,
  title            text,
  note             text,
  starts_at        timestamptz,
  city_id          integer,
  distance_m       integer,
  capacity         smallint,
  going            smallint,
  status           smallint,
  my_request       smallint
)
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_is_test  boolean;
  v_hidden   bigint[];
  v_where    text;
BEGIN
  IF p_purpose IS NOT NULL AND p_purpose NOT BETWEEN 1 AND 15 THEN
    RAISE EXCEPTION 'social_plan_candidates: p_purpose must be 1 to 15, got %', p_purpose;
  END IF;
  IF p_center IS NULL OR p_radius_m IS NULL THEN
    RAISE EXCEPTION 'social_plan_candidates: the list needs a centre and a radius';
  END IF;
  v_where := CASE p_res WHEN 5 THEN 'p.h3_r5 = ANY ($3)' WHEN 3 THEN 'p.h3_r3 = ANY ($3)' END;
  IF v_where IS NULL THEN
    RAISE EXCEPTION 'social_plan_candidates: p_res must be 5 or 3, got %', p_res;
  END IF;
  SELECT (u.flags & 1) <> 0 INTO v_is_test FROM users u WHERE u.id = p_viewer;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_hidden := ARRAY(
    SELECT b.peer FROM blocked_peers(p_viewer) AS b(peer)
    UNION ALL
    SELECT m.user_hi FROM matches m WHERE m.user_lo = p_viewer AND m.state <> 1
    UNION ALL
    SELECT m.user_lo FROM matches m WHERE m.user_hi = p_viewer AND m.state <> 1);

  RETURN QUERY EXECUTE format($q$
    SELECT p.id, p.host_id, d.profile_ver,
           ST_Distance(d.geo, $4, false)::integer,
           d.purposes,
           (SELECT s.line FROM social_profiles s WHERE s.user_id = p.host_id),
           p.purpose, p.title, p.note, p.starts_at, p.city_id,
           ST_Distance(p.geo, $4, false)::integer,
           p.capacity, p.going, p.status,
           (SELECT r.status FROM social_plan_requests r WHERE r.plan_id = p.id AND r.user_id = $1)
      FROM social_plans p
      JOIN social_discovery d ON d.user_id = p.host_id
     WHERE %s
       AND p.status IN (1, 2)
       AND p.starts_at > now()
       AND ST_DWithin(p.geo, $4, $5, false)
       AND p.host_id <> $1
       AND d.birth_date <= (current_date - make_interval(years => 18))::date
       AND ((d.flags & 8) <> 0) = $8
       AND ($6 IS NULL OR p.purpose = $6)
       AND p.host_id <> ALL ($9)
     ORDER BY p.starts_at, p.id
     LIMIT $7
  $q$, v_where)
  USING p_viewer, p_res, p_cells, p_center, p_radius_m, p_purpose, p_limit, v_is_test, v_hidden;
END;
$fn$;

COMMENT ON FUNCTION social_plan_candidates(bigint, integer, bigint[], geography, integer, integer, integer) IS
  'The deck worker''s plans list of one viewer (soonest first) through the visibility rule and social_discovery''s membership. Never on a request path.';

-- Writes: only the application's roles (match_create is theirs only).
REVOKE ALL ON FUNCTION social_plan_post(bigint, bigint, smallint, text, text, timestamptz, smallint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION social_plan_request(bigint, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION social_plan_decide(bigint, bigint, bigint, boolean, bigint) FROM PUBLIC;

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new tables through 0009's default privileges.
-- The analytics role reads counts, never a title, a note, a message, a
-- cell or who asked to join whose plan.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION social_plan_post(bigint, bigint, smallint, text, text, timestamptz, smallint, integer) TO app_rw;
    GRANT EXECUTE ON FUNCTION social_plan_request(bigint, bigint, text) TO app_rw;
    GRANT EXECUTE ON FUNCTION social_plan_decide(bigint, bigint, bigint, boolean, bigint) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (purpose, starts_at, country, capacity, going, status, remove_reason, created_at) ON social_plans TO app_ro;
    GRANT SELECT (status, created_at, decided_at) ON social_plan_requests TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
