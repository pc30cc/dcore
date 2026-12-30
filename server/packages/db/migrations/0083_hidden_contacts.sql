-- 0083 - Hidden from people I know: a person names phone numbers, and whoever
-- signs in with one of them never finds the person in the app, also when they
-- join later.
--
-- One way only. The number's holder does not see its owner; the owner's own
-- lists, counts and answers stay as they are, and nothing tells the owner
-- whether a number belongs to anybody (a rule that worked both ways would:
-- hide a number, see who disappears).
--
-- - hidden_contacts: one row per owner and number, the number as
--   auth_identities.subject_hash has it. viewer_id is who signs in with that
--   number now; the trigger of auth_identities keeps it (a sign-up, a changed
--   number, an account that leaves), hidden_contact_add() fills it at once.
-- - The visibility rule (0006), context 1: can_see(), visible_subset() and
--   hidden_peers() leave out a target that has hidden the viewer's number.
--   Context 2 (matches, chats, calls) is as it was: a pair that already talks
--   keeps its conversation. pair_visible() is the rule without hidden numbers.
-- - match_create(): the one who acts second must see the other; what the
--   first one hid is no bar (their like came first, the wish is the second's).
-- - social_plan_candidates(): the same people are left out of the plans list.
-- - hidden_without_chat(): for lists that hold people of both kinds.
-- - A purged account's numbers go with it (the trigger of users).
-- - referrals.refuse_reason 6: the invited person has hidden the inviter.
--
-- The runner wraps the file in one transaction. The table is new and empty;
-- until a number is hidden every function answers as before.

-- ─── hidden_contacts ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hidden_contacts (
  id            bigint      PRIMARY KEY,
  owner_id      bigint      NOT NULL REFERENCES users (id),
  -- Who signs in with the number now; NULL: nobody.
  viewer_id     bigint      REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  hash_kid      smallint    NOT NULL DEFAULT 1 CHECK (hash_kid > 0),
  subject_hash  bytea       NOT NULL CHECK (octet_length(subject_hash) = 32),
  CONSTRAINT hidden_contacts_owner_number_key UNIQUE (owner_id, subject_hash),
  CONSTRAINT hidden_contacts_not_self CHECK (viewer_id <> owner_id)
);

COMMENT ON TABLE hidden_contacts IS
  'Phone numbers a person (owner_id) hides from: whoever signs in with one (viewer_id, kept by the trigger of auth_identities; NULL while nobody does) never sees the owner in a discovery list. One way: the owner''s own lists are never touched, and no answer tells whether viewer_id is set. subject_hash and hash_kid as in auth_identities; the number itself is never stored. Rows go when the owner removes them or is purged.';

-- The visibility rule: who has hidden this viewer's number. Not partial: a
-- number with a holder and one without are written with the same work.
CREATE INDEX IF NOT EXISTS hidden_contacts_viewer_idx ON hidden_contacts (viewer_id, owner_id);
-- The owner's list, newest first.
CREATE INDEX IF NOT EXISTS hidden_contacts_owner_idx ON hidden_contacts (owner_id, id DESC);
-- A number that gets a holder.
CREATE INDEX IF NOT EXISTS hidden_contacts_number_idx ON hidden_contacts (subject_hash);

-- ─── The visibility rule ──────────────────────────────────────────────────
-- Everyone who has hidden the number p_viewer signs in with.
CREATE OR REPLACE FUNCTION contact_hiders(p_viewer bigint) RETURNS SETOF bigint
  LANGUAGE sql STABLE PARALLEL SAFE
  BEGIN ATOMIC
    SELECT h.owner_id FROM hidden_contacts h WHERE h.viewer_id = p_viewer;
  END;

COMMENT ON FUNCTION contact_hiders(bigint) IS
  'The people who have hidden the number p_viewer signs in with: never listed, named or counted to p_viewer outside a conversation the two already have.';

-- Everyone p_viewer must never be offered again: blocks either way, every
-- match ever made (active or ended), and everyone who has hidden p_viewer's
-- number (one way: whom p_viewer hides from stays). Passes are excluded
-- separately, by the viewer's Bloom filters in Valkey.
CREATE OR REPLACE FUNCTION hidden_peers(p_viewer bigint) RETURNS SETOF bigint
  LANGUAGE sql STABLE PARALLEL SAFE
  BEGIN ATOMIC
    SELECT b.user_hi FROM blocks b WHERE b.user_lo = p_viewer
    UNION ALL
    SELECT b.user_lo FROM blocks b WHERE b.user_hi = p_viewer
    UNION ALL
    SELECT m.user_hi FROM matches m WHERE m.user_lo = p_viewer
    UNION ALL
    SELECT m.user_lo FROM matches m WHERE m.user_hi = p_viewer
    UNION ALL
    SELECT h.owner_id FROM hidden_contacts h WHERE h.viewer_id = p_viewer;
  END;

-- can_see() as 0006 wrote it, before anybody could hide a number: status,
-- shadowban, the test-account side and blocks. For the two places where a
-- hidden number is no bar (the first liker of a match, the reminders of a
-- conversation the two have).
CREATE OR REPLACE FUNCTION pair_visible(p_viewer bigint, p_target bigint, p_ctx integer) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN p_viewer <> p_target
     AND EXISTS (SELECT 1 FROM users u, users v
                  WHERE u.id = p_target AND v.id = p_viewer
                    AND user_listable(u.status, u.is_shadowbanned, p_ctx)
                    AND (u.flags & 1) = (v.flags & 1))
     AND NOT EXISTS (SELECT 1 FROM blocks b
                      WHERE b.user_lo = least(p_viewer, p_target) AND b.user_hi = greatest(p_viewer, p_target));

COMMENT ON FUNCTION pair_visible(bigint, bigint, integer) IS
  'can_see() without hidden numbers: the accounts, the test side and blocks only. A list never uses it.';

-- Point check: may p_viewer see p_target in a list of context p_ctx? In
-- context 1 also not when the target has hidden the viewer's number.
CREATE OR REPLACE FUNCTION can_see(p_viewer bigint, p_target bigint, p_ctx integer) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN pair_visible(p_viewer, p_target, p_ctx)
     AND (p_ctx <> 1 OR NOT EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.viewer_id = p_viewer AND h.owner_id = p_target));

-- Batch check for a list built elsewhere (ids from Valkey, a cached page):
-- returns the ids p_viewer may see, in no particular order. One statement,
-- two primary-key probes per id (plus one for the viewer) and, in context 1,
-- one of hidden_contacts_viewer_idx.
CREATE OR REPLACE FUNCTION visible_subset(p_viewer bigint, p_ids bigint[], p_ctx integer) RETURNS SETOF bigint
  LANGUAGE sql STABLE PARALLEL SAFE
  BEGIN ATOMIC
    SELECT u.id
      FROM users v
      JOIN users u ON u.id = ANY (p_ids)
     WHERE v.id = p_viewer
       AND u.id <> p_viewer
       AND user_listable(u.status, u.is_shadowbanned, p_ctx)
       AND (u.flags & 1) = (v.flags & 1)
       AND NOT EXISTS (SELECT 1 FROM blocks b
                        WHERE b.user_lo = least(p_viewer, u.id) AND b.user_hi = greatest(p_viewer, u.id))
       AND (p_ctx <> 1 OR NOT EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.viewer_id = p_viewer AND h.owner_id = u.id));
  END;

-- A list of context 2 that also holds people who never matched (the requests
-- of a plan) asks this beside can_see(): p_owner has hidden p_viewer's number
-- and the two have no conversation open.
CREATE OR REPLACE FUNCTION hidden_without_chat(p_viewer bigint, p_owner bigint) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.viewer_id = p_viewer AND h.owner_id = p_owner)
     AND NOT EXISTS (SELECT 1 FROM matches m
                      WHERE m.user_lo = least(p_viewer, p_owner) AND m.user_hi = greatest(p_viewer, p_owner) AND m.state = 1);

COMMENT ON FUNCTION hidden_without_chat(bigint, bigint) IS
  'p_owner has hidden the number p_viewer signs in with, and no active conversation joins them: p_viewer is not shown p_owner in a mixed list of context 2.';

-- ─── The match ────────────────────────────────────────────────────────────
-- As 0017 wrote it but for the condition. p_actor is the one who acts second
-- (the like back, the request accepted, the wave back, the host's yes): they
-- must be able to find the other, as before. The other already said yes, so
-- what p_actor has hidden is p_actor's own business and no bar.
CREATE OR REPLACE FUNCTION match_create(p_id bigint, p_actor bigint, p_target bigint, p_source smallint)
  RETURNS TABLE (o_id bigint, o_lo bigint, o_hi bigint, o_state smallint, o_flags smallint, o_source smallint,
                 o_created boolean, o_lo_card jsonb, o_hi_card jsonb)
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_lo bigint := least(p_actor, p_target);
  v_hi bigint := greatest(p_actor, p_target);
BEGIN
  IF p_actor = p_target THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(pair_lock_key(v_lo, v_hi));
  PERFORM 1 FROM users u WHERE u.id IN (v_lo, v_hi) ORDER BY u.id FOR SHARE;
  -- A new statement: its snapshot sees whatever the locks waited for.
  RETURN QUERY
    WITH ins AS (
      INSERT INTO matches (id, user_lo, user_hi, source, flags)
      SELECT p_id, v_lo, v_hi, p_source,
             ((CASE WHEN coalesce((SELECT pl.accept_calls FROM profiles pl WHERE pl.user_id = v_lo), true) THEN 1 ELSE 0 END)
              | (CASE WHEN coalesce((SELECT ph.accept_calls FROM profiles ph WHERE ph.user_id = v_hi), true) THEN 2 ELSE 0 END))::smallint
       WHERE can_see(p_actor, p_target, 1) AND pair_visible(p_target, p_actor, 1)
      ON CONFLICT (user_lo, user_hi) DO NOTHING
      RETURNING id, user_lo, user_hi, state, flags, source
    ), found AS (
      SELECT i.id, i.user_lo, i.user_hi, i.state, i.flags, i.source, true AS created FROM ins i
      UNION ALL
      SELECT x.id, x.user_lo, x.user_hi, x.state, x.flags, x.source, false
        FROM matches x
       WHERE x.user_lo = v_lo AND x.user_hi = v_hi AND NOT EXISTS (SELECT 1 FROM ins)
    )
    SELECT f.id, f.user_lo, f.user_hi, f.state, f.flags, f.source, f.created,
           profile_card(f.user_lo), profile_card(f.user_hi)
      FROM found f;
END
$$;

COMMENT ON FUNCTION match_create(bigint, bigint, bigint, smallint) IS
  'The match of a mutual like under the pair''s advisory lock and share locks on both users rows (so a block, a ban or a deletion of either is never passed): the created or existing row with both cards; no row when the pair may not match. p_actor acts second: they must see p_target (context 1, hidden numbers included); a number p_actor has hidden is no bar.';

-- ─── A viewer's plans list ────────────────────────────────────────────────
-- As 0055 wrote it, without the hosts who have hidden the viewer's number.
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
    SELECT m.user_lo FROM matches m WHERE m.user_hi = p_viewer AND m.state <> 1
    UNION ALL
    SELECT h.owner_id FROM contact_hiders(p_viewer) AS h(owner_id));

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
  'The deck worker''s plans list of one viewer (soonest first) through the visibility rule and social_discovery''s membership, without the hosts who have hidden the viewer''s number. Never on a request path.';

-- ─── Whose number it is ───────────────────────────────────────────────────
-- The advisory lock key of a number. Hiding it, signing up with it and moving
-- to it take the lock first, so none passes another unseen: whichever comes
-- second reads what the first one wrote. (A collision only makes two
-- unrelated numbers wait for each other.)
CREATE OR REPLACE FUNCTION hidden_number_key(p_hash bytea) RETURNS bigint
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN hashtextextended('hidden-number:' || encode(p_hash, 'hex'), 0);

-- p_user signs in with the number these hashes are of: everyone who hides it
-- is hidden from p_user from now on. The trigger below calls it with the
-- hash the identity is stored under. While the server has more than one hash
-- key (a pepper change), the API also calls it with the number's hashes under
-- the other keys, because a row keeps the key of its day.
CREATE OR REPLACE FUNCTION hidden_contacts_hold(p_user bigint, p_hashes bytea[]) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_hash  bytea;
  v_n     integer;
BEGIN
  FOREACH v_hash IN ARRAY p_hashes LOOP
    PERFORM pg_advisory_xact_lock(hidden_number_key(v_hash));
  END LOOP;
  -- A new statement: its snapshot sees a row hidden while the locks were waited for.
  UPDATE hidden_contacts h SET viewer_id = p_user
   WHERE h.subject_hash = ANY (p_hashes) AND h.owner_id <> p_user;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;

COMMENT ON FUNCTION hidden_contacts_hold(bigint, bytea[]) IS
  'Everyone who hides a number with one of these hashes is hidden from p_user, who signs in with it now. Returns the rows; the caller tells nobody.';

-- The rows follow the number, never the person: an identity that goes, or
-- moves to another number or account, lets go of what hid its old number,
-- and the number it has now is held.
CREATE OR REPLACE FUNCTION hidden_contacts_follow() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.provider = 1 THEN
    PERFORM pg_advisory_xact_lock(hidden_number_key(OLD.subject_hash));
    UPDATE hidden_contacts h SET viewer_id = NULL WHERE h.viewer_id = OLD.user_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.provider = 1 THEN
    PERFORM hidden_contacts_hold(NEW.user_id, ARRAY[NEW.subject_hash]);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS auth_identities_hidden_contacts ON auth_identities;
CREATE TRIGGER auth_identities_hidden_contacts
  AFTER INSERT OR DELETE OR UPDATE OF user_id, provider, subject_hash ON auth_identities
  FOR EACH ROW EXECUTE FUNCTION hidden_contacts_follow();

-- A purged account (its tombstone): the numbers it hid from go with it. What
-- others hid of its own number was let go with its identity.
CREATE OR REPLACE FUNCTION hidden_contacts_purge() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM hidden_contacts h WHERE h.owner_id = NEW.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_hidden_contacts_purge ON users;
CREATE TRIGGER users_hidden_contacts_purge
  AFTER UPDATE OF status ON users
  FOR EACH ROW WHEN (NEW.status = 8)
  EXECUTE FUNCTION hidden_contacts_purge();

-- ─── Hiding a number ──────────────────────────────────────────────────────
-- p_hashes: the number under every hash key, the current one (p_kid) first.
-- The same steps whether or not the number has a holder: `own` (the owner's
-- own number), `kept` (hidden already: the same row), `full` (p_max rows), or
-- `added`. viewerId is for the server's own follow-up (the holder's prepared
-- lists) and never leaves it.
CREATE OR REPLACE FUNCTION hidden_contact_add(p_id bigint, p_owner bigint, p_hashes bytea[], p_kid smallint, p_max integer) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_hash     bytea;
  v_viewer   bigint;
  v_outcome  text := 'kept';
  r          hidden_contacts%ROWTYPE;
BEGIN
  -- One owner's adds wait for each other: one row per number whatever key it is under, and an exact limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('hidden-owner:' || p_owner::text, 0));
  FOREACH v_hash IN ARRAY p_hashes LOOP
    PERFORM pg_advisory_xact_lock(hidden_number_key(v_hash));
  END LOOP;
  SELECT ai.user_id INTO v_viewer
    FROM auth_identities ai JOIN users u ON u.id = ai.user_id
   WHERE ai.provider = 1 AND ai.subject_hash = ANY (p_hashes) AND u.status <> 8
   ORDER BY ai.id
   LIMIT 1;
  IF v_viewer = p_owner THEN
    RETURN jsonb_build_object('outcome', 'own');
  END IF;
  SELECT * INTO r FROM hidden_contacts h WHERE h.owner_id = p_owner AND h.subject_hash = ANY (p_hashes) ORDER BY h.id LIMIT 1;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM hidden_contacts h WHERE h.owner_id = p_owner) >= p_max THEN
      RETURN jsonb_build_object('outcome', 'full');
    END IF;
    IF v_viewer IS NULL THEN
      -- The check viewer_id's foreign key makes for a holder: a number without one costs the same.
      PERFORM 1 FROM users u WHERE u.id = p_owner FOR KEY SHARE;
    END IF;
    INSERT INTO hidden_contacts (id, owner_id, viewer_id, hash_kid, subject_hash)
    VALUES (p_id, p_owner, v_viewer, p_kid, p_hashes[1])
    RETURNING * INTO r;
    v_outcome := 'added';
  END IF;
  RETURN jsonb_build_object('outcome', v_outcome, 'id', r.id::text,
                            'createdAtMs', floor(extract(epoch FROM r.created_at) * 1000)::bigint,
                            'viewerId', v_viewer::text);
END
$$;

COMMENT ON FUNCTION hidden_contact_add(bigint, bigint, bytea[], smallint, integer) IS
  'POST /v1/me/hidden-contacts in one statement: own, full, kept or added (id, createdAtMs), the same steps for a number with and without a holder. viewerId, the holder if any, is for the server alone.';

-- ─── referrals ────────────────────────────────────────────────────────────
-- An invited person who has hidden the inviter's number gets their reward as
-- anybody does; the inviter gets nothing and hears nothing (reason 6).
ALTER TABLE referrals DROP CONSTRAINT IF EXISTS referrals_refuse_reason_check;
ALTER TABLE referrals ADD CONSTRAINT referrals_refuse_reason_check CHECK (refuse_reason BETWEEN 1 AND 6);
COMMENT ON TABLE referrals IS
  'An invited account (invitee_id, invited once ever) and whose code it claimed. status: 1 pending, 2 rewarded, 3 refused, 4 expired. refuse_reason: 1 self, 2 same device (a device the inviter used in the last 90 days), 3 inviter not active, 4 cap reached (the invited person still gets theirs), 5 invitee left, 6 inviter hidden (the invited person has hidden the inviter''s number: they still get theirs, and the inviter is never told). Both rewards are wallet_ledger reason 5 rows (store 0, ref_id = invitee_id) written in the transaction that decides the claim.';

-- Writes: only the application's roles.
REVOKE ALL ON FUNCTION hidden_contacts_hold(bigint, bytea[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION hidden_contact_add(bigint, bigint, bytea[], smallint, integer) FROM PUBLIC;

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new table through 0009's default privileges. The
-- analytics role counts rows by day; never who hides from whom, never a hash.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION hidden_contacts_hold(bigint, bytea[]) TO app_rw;
    GRANT EXECUTE ON FUNCTION hidden_contact_add(bigint, bigint, bytea[], smallint, integer) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (created_at) ON hidden_contacts TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
