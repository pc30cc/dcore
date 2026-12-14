-- 0067 - discovery.giving: how often a person likes the people they decide
-- on, beside discovery.quality (how often they are liked), both written by
-- the worker's quality job from the decision counters in Valkey, relative to
-- everyone's rate, and never shown to anyone.
--
-- - discovery.giving smallint NOT NULL DEFAULT 500, 0 to 1000: likes and
--   super likes made per decision made, with a prior, relative to everyone's
--   rate (round(1000 * p / (p + mean)): 500 is exactly the average and the
--   value of a person with no decision, so the default is the neutral
--   value). Like quality it is in neither discovery_sync()'s INSERT nor its
--   DO UPDATE list: a new row takes the default and a re-sync keeps the
--   value the job wrote.
-- - deck_candidates() returns it after quality (the deck's estimate of how
--   likely a candidate is to like the viewer). Its result type changes, so
--   it is dropped and created again while it does not return giving yet;
--   nothing else calls it, and PUBLIC keeps EXECUTE.
-- - The comments of the table and of both columns.
-- - app_ro no longer reads discovery.quality: 0009 granted it with every
--   column of discovery not on its deny list while it was a constant; the
--   job writes it now, and the analytics role reads neither rate. The
--   REVOKE names that one column, so 0009's grants of the other columns
--   stay; giving was never granted.
--
-- The runner wraps the file in one transaction. The column is added with a
-- constant default (no rewrite) and its CHECK NOT VALID (no scan: every
-- existing row holds the default; every row written later is checked). A
-- second run changes nothing: the column, the CHECK and the function are
-- each made only while missing (the function is replaced by the same
-- definition), and revoking a privilege already revoked is a no-op.

ALTER TABLE discovery ADD COLUMN IF NOT EXISTS giving smallint NOT NULL DEFAULT 500;

DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                  WHERE c.conrelid = 'public.discovery'::regclass AND c.conname = 'discovery_giving_check') THEN
    ALTER TABLE discovery ADD CONSTRAINT discovery_giving_check CHECK (giving BETWEEN 0 AND 1000) NOT VALID;
  END IF;
END
$check$;

COMMENT ON TABLE discovery IS
  'Derived; never written by the application except active_on (daily), quality and giving (worker). Membership needs status active, not shadowbanned, mode_match on and at least two approved photos (the configured photo minimum). flags: 1 verified, 2 incognito, 4 hide distance, 8 test account. attrs: filter_slot * 256 + option id of every filterable choice field. geo: centre of h3_r7 (the effective cell: travel while it lasts, else home).';

COMMENT ON COLUMN discovery.quality IS
  'Likes and super likes received per decision received over the last four like weeks, with a Bayesian prior, relative to everyone''s rate: round(1000 * p / (p + mean)), 0 to 1000, 500 = average (and the value until written). Written by the worker''s quality job only, kept by discovery_sync(); never shown to anyone.';

COMMENT ON COLUMN discovery.giving IS
  'Likes and super likes made per decision made over the last four like weeks, with a Bayesian prior, relative to everyone''s rate: round(1000 * p / (p + mean)), 0 to 1000, 500 = average (and the value until written). Written by the worker''s quality job only, kept by discovery_sync(); never shown to anyone.';

-- ─── app_ro: not quality (giving was never granted) ────────────────────────
DO $ro$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    REVOKE SELECT (quality) ON discovery FROM app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: revoke skipped';
  END IF;
END
$ro$;

-- ─── deck_candidates(): giving after quality ───────────────────────────────
DO $drop$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = 'public.deck_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, date, bigint, integer, bigint[])'::regprocedure
                    AND 'giving' = ANY (p.proargnames)) THEN
    DROP FUNCTION deck_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, date, bigint, integer, bigint[]);
  END IF;
END
$drop$;

CREATE OR REPLACE FUNCTION deck_candidates(
  p_viewer        bigint,
  p_res           integer,
  p_cells         bigint[],
  p_country       text,
  p_center        geography,
  p_radius_m      integer,
  p_likers        bigint[],
  p_max_idle_days integer,
  p_seed          bigint,
  p_after_active  date,
  p_after_tie     bigint,
  p_limit         integer,
  p_only          bigint[] DEFAULT NULL
) RETURNS TABLE (
  user_id       bigint,
  profile_ver   integer,
  distance_m    integer,
  active_on     date,
  tie           bigint,
  birth_date    date,
  completeness  smallint,
  quality       smallint,
  giving        smallint,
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
BEGIN
  IF p_only IS NOT NULL AND cardinality(p_only) = 0 THEN
    RETURN;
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
    RAISE EXCEPTION 'deck_candidates: p_res must be 5, 3 or 0, got %', p_res;
  END IF;
  IF p_only IS NOT NULL THEN
    v_where := v_where || ' AND c.user_id = ANY ($22)';
  END IF;

  RETURN QUERY EXECUTE format($q$
    SELECT c.user_id, c.profile_ver,
           CASE WHEN $5 IS NULL THEN NULL ELSE ST_Distance(c.geo, $5, false)::integer END,
           c.active_on, hashint8extended(c.user_id, $9),
           c.birth_date, c.completeness, c.quality, c.giving, c.flags, c.intents, c.height_cm, c.city_id, c.attrs, c.h3_r5
      FROM discovery c
     WHERE %s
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
       AND ($10 IS NULL OR (c.active_on, hashint8extended(c.user_id, $9)) < ($10, $11))
     ORDER BY c.active_on DESC, hashint8extended(c.user_id, $9) DESC
     LIMIT $12
  $q$, v_where)
  USING p_viewer, p_res, p_cells, p_country, p_center, p_radius_m, p_likers, p_max_idle_days, p_seed,
        p_after_active, p_after_tie, p_limit,
        v_genders, v_born_after, v_born_until, v_gender::integer, v_age, v_intents, v_verified_only, v_is_test,
        v_hidden, p_only;
END;
$fn$;

COMMENT ON FUNCTION deck_candidates(bigint, integer, bigint[], text, geography, integer, bigint[], integer, bigint, date, bigint, integer, bigint[]) IS
  'The deck worker''s candidate query (0006) with p_only (only these people, same rules), each candidate''s r5 cell and, since 0067, giving beside quality. Never on a request path.';
