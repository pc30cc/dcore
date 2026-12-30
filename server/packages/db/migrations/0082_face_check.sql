-- 0082 - The face check: a short clip of the person's face, compared by a
-- member of the team with the approved photos.
--
-- - verifications (0004, written by nothing until now) gains what a clip
--   needs: the movements asked (prompts), when it was sent (submitted_at) and
--   the length of the prepared clip (duration_ms). At most one check of an
--   account is open. 0004's comment kept a clip until 30 days after the
--   decision: it now goes with the decision, and profile.face_check
--   keep_days after it was sent when nobody looked (media_purge_at is when
--   the worker's sweep deletes the files). Where the files are is written
--   nowhere: both keys are made from the ids.
-- - verification_reference_check() also lets a check that waits for the team
--   lapse when the main photo it was sent with leaves the first place, is
--   rejected or is deleted; 0004's function otherwise.
-- - face_check_start(), face_check_send() and face_check_decide(): the three
--   moves of a check, each one statement for the API. A yes gives the badge
--   only while the photo it was compared with is still the approved main
--   photo, and once in the account's life a super like.
-- - wallet_ledger: reason 10, that super like, at most once per account.
-- - deck_candidates() and explore_candidates(): "verified only" narrows
--   nothing while the face check is off, whatever a person stored; 0067's
--   and 0076's functions otherwise.
-- - app_config profile.face_check is seeded off, 7 days, with the super like.
-- - The moderator role may watch the clips and give the badge (users.verify),
--   unless the queues were taken from it.
--
-- The runner wraps the file in one transaction. The table is empty, so its
-- columns and indexes cost nothing; the ledger's wider CHECK is added NOT
-- VALID (every row written before it passes the narrower one) and its index
-- finds no row. A second run changes nothing: columns, constraints and
-- indexes are made only while missing or made again the same, functions are
-- replaced by the same definitions, the seed and the grant keep what is there.

-- ─── verifications ────────────────────────────────────────────────────────
ALTER TABLE verifications ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE verifications ADD COLUMN IF NOT EXISTS duration_ms integer;
ALTER TABLE verifications ADD COLUMN IF NOT EXISTS prompts smallint[];

ALTER TABLE verifications
  DROP CONSTRAINT IF EXISTS verifications_decided,
  DROP CONSTRAINT IF EXISTS verifications_refused,
  DROP CONSTRAINT IF EXISTS verifications_sent,
  DROP CONSTRAINT IF EXISTS verifications_duration_ms_check,
  DROP CONSTRAINT IF EXISTS verifications_prompts_check;
ALTER TABLE verifications
  -- Decided, lapsed: when. Expired: when a sent clip was given up (one never sent has no time).
  ADD CONSTRAINT verifications_decided CHECK (CASE WHEN status IN (3, 4, 6) THEN decided_at IS NOT NULL WHEN status IN (1, 2) THEN decided_at IS NULL ELSE true END),
  ADD CONSTRAINT verifications_refused CHECK ((status = 4) = (reject_reason IS NOT NULL)),
  ADD CONSTRAINT verifications_sent CHECK (status <> 2 OR submitted_at IS NOT NULL),
  ADD CONSTRAINT verifications_duration_ms_check CHECK (duration_ms > 0),
  ADD CONSTRAINT verifications_prompts_check CHECK (cardinality(prompts) = 2 AND prompts[1] <> prompts[2] AND prompts <@ ARRAY[1, 2, 3, 4]::smallint[]);

COMMENT ON TABLE verifications IS
  'Face checks. method: 1 selfie liveness (never used), 2 video selfie. status: 1 started (its clip is on its way, or sent and being prepared once submitted_at is set), 2 waiting for a human, 3 approved (the badge stands on the account''s newest one), 4 rejected, 5 expired (never sent, replaced by another start, or nobody looked in time), 6 lapsed (the reference photo left position 0, was rejected or deleted: verify again). score and provider_ref are for a machine''s check and never written: a member of the team compares. The clip is in private storage only, under keys made from the ids. A revocation by an admin is a moderation action (kind 8); a lapse is recorded here.';
COMMENT ON COLUMN verifications.photo_id IS
  'The reference: the main photo when the clip was sent (when the check was started, until then).';
COMMENT ON COLUMN verifications.prompts IS
  'The movements asked of the person, in this order: 1 turn right, 2 turn left, 3 smile, 4 blink.';
COMMENT ON COLUMN verifications.submitted_at IS
  'When the clip was sent to the team; NULL while it is not.';
COMMENT ON COLUMN verifications.duration_ms IS
  'The length of the clip as the worker prepared it.';
COMMENT ON COLUMN verifications.decided_at IS
  'When the check was decided, lapsed or, sent and never looked at, given up; NULL while it is open and for one never sent.';
COMMENT ON COLUMN verifications.reject_reason IS
  'Set while status is 4: 1 not the same person, 2 the movements were not made, 3 too dark or unclear, 4 more than one person, 5 unreadable file (the worker''s own, not counted among the starts of a day), 6 other.';
COMMENT ON COLUMN verifications.media_purge_at IS
  'When the clip''s files are due to be deleted (the worker''s sweep deletes them and empties the column, or looks once more a day after the start): an hour after the start while nothing is sent, profile.face_check keep_days after it was sent while nobody decided, and at once after a decision, though not before the last upload link stops taking a file. Under a legal hold files and column stay.';

-- One open check per account.
CREATE UNIQUE INDEX IF NOT EXISTS verifications_open_key ON verifications (user_id) WHERE status IN (1, 2);
-- Sent and not prepared yet: a check that lost its job is queued again.
CREATE INDEX IF NOT EXISTS verifications_preparing_idx ON verifications (submitted_at) WHERE status = 1 AND submitted_at IS NOT NULL;
-- Checks that are over, and starts whose clip never came: the retention sweep.
CREATE INDEX IF NOT EXISTS verifications_closed_idx ON verifications (decided_at) WHERE status IN (4, 5, 6);
CREATE INDEX IF NOT EXISTS verifications_unsent_idx ON verifications (id) WHERE status = 5 AND submitted_at IS NULL;
-- A photo's delete empties photo_id.
CREATE INDEX IF NOT EXISTS verifications_photo_idx ON verifications (photo_id) WHERE photo_id IS NOT NULL;

-- When the files of a check that was sent and is over may go: at once, though
-- not before its last upload link has stopped taking a file (a link lives 15
-- minutes at most, and a check that was sent is given no other).
CREATE OR REPLACE FUNCTION face_check_purge_at(p_sent timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT greatest(now(), p_sent + interval '16 minutes')
$$;

CREATE OR REPLACE FUNCTION verification_reference_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  WITH touched AS (
    SELECT DISTINCT o.user_id FROM old_rows o
  ),
  -- The check the badge stands on, and one that was sent and waits.
  standing AS (
    (SELECT DISTINCT ON (v.user_id) v.id, v.user_id, v.photo_id, true AS badge
       FROM verifications v JOIN touched t ON t.user_id = v.user_id
      WHERE v.status = 3
      ORDER BY v.user_id, v.id DESC)
    UNION ALL
    SELECT v.id, v.user_id, v.photo_id, false
      FROM verifications v JOIN touched t ON t.user_id = v.user_id
     WHERE v.status IN (1, 2) AND v.submitted_at IS NOT NULL
  ),
  lapsed AS (
    UPDATE verifications v
       SET status = 6, decided_at = now(),
           media_purge_at = CASE WHEN s.badge THEN v.media_purge_at ELSE face_check_purge_at(v.submitted_at) END
      FROM standing s
     WHERE v.id = s.id
       AND NOT EXISTS (SELECT 1 FROM photos p
                        WHERE p.id = s.photo_id AND p.user_id = s.user_id AND p.position = 0 AND p.status = 3)
    RETURNING v.user_id, s.badge
  )
  UPDATE users u SET is_verified = false
    FROM lapsed
   WHERE u.id = lapsed.user_id AND lapsed.badge AND u.is_verified;
  RETURN NULL;
END;
$$;

-- ─── The moves of a check ─────────────────────────────────────────────────
-- Starts a check: verified, open (one is with the team), no_photo (nothing
-- approved in the first place), limit (p_starts used within p_hours; nextAtMs
-- says when the next is allowed) or started (untilMs says until when its clip
-- may be sent). A start whose clip was not sent is replaced, never one that is
-- sent at the same moment. A clip that could not be read or that nobody looked
-- at does not count.
CREATE OR REPLACE FUNCTION face_check_start(
  p_user          bigint,
  p_id            bigint,
  p_prompts       smallint[],
  p_starts        integer,
  p_hours         integer,
  p_send_seconds  integer
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_verified boolean;
  v_photo    bigint;
  v_blocking bigint;
  v_until    timestamptz := now() + make_interval(secs => p_send_seconds);
BEGIN
  -- One start of an account at a time.
  SELECT u.is_verified INTO v_verified FROM users u WHERE u.id = p_user FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  ELSIF v_verified THEN
    RETURN jsonb_build_object('outcome', 'verified');
  END IF;
  IF EXISTS (SELECT 1 FROM verifications v WHERE v.user_id = p_user AND v.status IN (1, 2) AND v.submitted_at IS NOT NULL) THEN
    RETURN jsonb_build_object('outcome', 'open');
  END IF;
  SELECT p.id INTO v_photo FROM photos p WHERE p.user_id = p_user AND p.position = 0 AND p.status = 3;
  IF v_photo IS NULL THEN
    RETURN jsonb_build_object('outcome', 'no_photo');
  END IF;
  -- The newest start but p_starts - 1: while it is within the window there are as many as allowed.
  SELECT v.id INTO v_blocking
    FROM verifications v
   WHERE v.user_id = p_user AND v.id >= id_floor(now() - make_interval(hours => p_hours))
     AND v.reject_reason IS DISTINCT FROM 5 AND NOT (v.status = 5 AND v.submitted_at IS NOT NULL)
   ORDER BY v.id DESC
  OFFSET p_starts - 1 LIMIT 1;
  IF v_blocking IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'limit',
                              'nextAtMs', floor(extract(epoch FROM id_time(v_blocking) + make_interval(hours => p_hours)) * 1000)::bigint);
  END IF;
  -- Waits for a send of the same check; one that was sent meanwhile is with the team and stays.
  UPDATE verifications v SET status = 5 WHERE v.user_id = p_user AND v.status = 1 AND v.submitted_at IS NULL;
  IF EXISTS (SELECT 1 FROM verifications v WHERE v.user_id = p_user AND v.status IN (1, 2)) THEN
    RETURN jsonb_build_object('outcome', 'open');
  END IF;
  INSERT INTO verifications (id, user_id, photo_id, method, status, prompts, media_purge_at)
  VALUES (p_id, p_user, v_photo, 2, 1, p_prompts, v_until);
  RETURN jsonb_build_object('outcome', 'started', 'untilMs', floor(extract(epoch FROM v_until) * 1000)::bigint);
END;
$$;

COMMENT ON FUNCTION face_check_start(bigint, bigint, smallint[], integer, integer, integer) IS
  'POST /v1/me/verification: one open check per account, at most p_starts within p_hours.';

-- Sends a started check to the team: missing (not this account's, over or
-- replaced), sent already, no_photo or sent. The main photo it is compared
-- with is the one of this moment, its row locked: a change of the photo
-- made at the same time waits, then finds the check and lets it lapse.
CREATE OR REPLACE FUNCTION face_check_send(p_user bigint, p_id bigint, p_keep_days integer) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_photo bigint;
  v_sent  timestamptz;
BEGIN
  -- Twice at most: the main photo may move to another row while the first read waits for its lock.
  FOR i IN 1..2 LOOP
    SELECT p.id INTO v_photo FROM photos p WHERE p.user_id = p_user AND p.position = 0 AND p.status = 3 FOR SHARE;
    EXIT WHEN v_photo IS NOT NULL;
  END LOOP;
  SELECT v.submitted_at INTO v_sent
    FROM verifications v
   WHERE v.id = p_id AND v.user_id = p_user
     AND (v.submitted_at IS NOT NULL OR (v.status = 1 AND v.media_purge_at > now()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  ELSIF v_sent IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'sent_already');
  ELSIF v_photo IS NULL THEN
    RETURN jsonb_build_object('outcome', 'no_photo');
  END IF;
  UPDATE verifications v
     SET submitted_at = now(), photo_id = v_photo, media_purge_at = now() + make_interval(days => p_keep_days)
   WHERE v.id = p_id;
  RETURN jsonb_build_object('outcome', 'sent');
END;
$$;

COMMENT ON FUNCTION face_check_send(bigint, bigint, integer) IS
  'POST /v1/me/verification/{id}/submit, once the clip was found in storage.';

-- Decides a check once: missing (or its account is deleted), preparing (the
-- worker is not done with the clip), decided (somebody was first), expired
-- (nobody looked in time), lapsed (its main photo changed) or done. The photo
-- is locked before the check, in the order a change of the photos takes them.
CREATE OR REPLACE FUNCTION face_check_decide(
  p_id         bigint,
  p_admin      integer,
  p_reason     smallint,
  p_gift       boolean,
  p_ledger_id  bigint
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_user    bigint;
  v_photo   bigint;
  v_status  smallint;
  v_account smallint;
  v_balance integer;
BEGIN
  SELECT v.user_id, v.photo_id INTO v_user, v_photo FROM verifications v WHERE v.id = p_id AND v.submitted_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  END IF;
  PERFORM 1 FROM photos p WHERE p.id = v_photo FOR SHARE;
  SELECT v.status, u.status INTO v_status, v_account
    FROM verifications v JOIN users u ON u.id = v.user_id
   WHERE v.id = p_id
     FOR UPDATE OF v;
  IF NOT FOUND OR v_account IN (7, 8) THEN
    RETURN jsonb_build_object('outcome', 'missing');
  ELSIF v_status <> 2 THEN
    RETURN jsonb_build_object('outcome', CASE v_status WHEN 1 THEN 'preparing' WHEN 5 THEN 'expired' WHEN 6 THEN 'lapsed' ELSE 'decided' END);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = v_photo AND p.user_id = v_user AND p.position = 0 AND p.status = 3) THEN
    UPDATE verifications v SET status = 6, decided_at = now(), media_purge_at = face_check_purge_at(v.submitted_at) WHERE v.id = p_id;
    RETURN jsonb_build_object('outcome', 'lapsed');
  END IF;

  UPDATE verifications v
     SET status = CASE WHEN p_reason IS NULL THEN 3 ELSE 4 END, reject_reason = p_reason,
         decided_at = now(), reviewed_by = p_admin, media_purge_at = face_check_purge_at(v.submitted_at)
   WHERE v.id = p_id;
  IF p_reason IS NULL THEN
    UPDATE users u SET is_verified = true WHERE u.id = v_user AND NOT u.is_verified;
    IF p_gift AND NOT EXISTS (SELECT 1 FROM wallet_ledger l WHERE l.user_id = v_user AND l.reason = 10) THEN
      INSERT INTO wallet_balances AS b (user_id, item, store, balance) VALUES (v_user, 1, 0, 1)
      ON CONFLICT (user_id, item, store) DO UPDATE SET balance = b.balance + 1, updated_at = now()
      RETURNING b.balance INTO v_balance;
      INSERT INTO wallet_ledger (id, user_id, ref_id, delta, balance_after, item, store, reason)
      VALUES (p_ledger_id, v_user, p_id, 1, v_balance, 1, 0, 10);
    END IF;
  END IF;
  RETURN jsonb_build_object('outcome', 'done', 'userId', v_user::text, 'gift', v_balance IS NOT NULL, 'held', legal_hold_active(v_user, NULL));
END;
$$;

COMMENT ON FUNCTION face_check_decide(bigint, integer, smallint, boolean, bigint) IS
  'The panel''s decision on a face check: p_reason NULL is a yes (the badge, and with p_gift the account''s one super like), else the reason of a no.';

-- ─── wallet_ledger ────────────────────────────────────────────────────────
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_reason_check;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_reason_check CHECK (reason BETWEEN 1 AND 10) NOT VALID;
COMMENT ON TABLE wallet_ledger IS
  'Append-only. item: 1 super like, 2 boost, 3 spotlight, 4 direct message. store: the balance moved (as wallet_balances.store). reason: 1 purchase credit (ref = store_purchases.id), 2 use (ref = like/boost id), 3 refund reversal (ref = store_purchases.id; never below zero, the shortfall is noted in the panel), 4 admin gift, 5 referral reward, 6 plan allowance, 7 expiry, 8 admin correction, 9 restored, 10 face check (ref = verifications.id; the first yes of an account, once in its life). Time = id_time(id).';
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_face_check_once_idx ON wallet_ledger (user_id) WHERE reason = 10;

-- ─── "Verified only" follows the switch ───────────────────────────────────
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
         (pr.flags & 2) <> 0 AND coalesce((SELECT (c.value ->> 'enabled')::boolean FROM app_config c WHERE c.key = 'profile.face_check'), false),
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
  IF p_kind NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'explore_candidates: p_kind must be 1 to 7, got %', p_kind;
  END IF;
  IF p_kind = 5 AND (p_goal IS NULL OR p_goal NOT BETWEEN 0 AND 14) THEN
    RAISE EXCEPTION 'explore_candidates: a goal tab needs p_goal 0 to 14, got %', p_goal;
  END IF;
  IF p_kind = 6 AND (p_field IS NULL OR coalesce(cardinality(p_options), 0) = 0) THEN
    RAISE EXCEPTION 'explore_candidates: a collection needs p_field and at least one option';
  END IF;

  SELECT u.gender, pr.intents,
         (pr.flags & 2) <> 0 AND coalesce((SELECT (c.value ->> 'enabled')::boolean FROM app_config c WHERE c.key = 'profile.face_check'), false),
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
               WHEN 7 THEN 'to_char(c.birth_date, ''MMDD'') = ANY (ARRAY(SELECT to_char(current_date + n, ''MMDD'') FROM generate_series(-2, 2) AS n))
                            AND EXISTS (SELECT 1 FROM profiles bp WHERE bp.user_id = c.user_id AND bp.show_birthday)'
             END;
  v_order := CASE p_kind
               WHEN 1 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
               WHEN 2 THEN 'c.active_on DESC, 5 DESC'
               WHEN 3 THEN '3 ASC, 5 DESC'
               WHEN 4 THEN 'c.user_id DESC'
               WHEN 5 THEN 'c.active_on DESC, 5 DESC'
               WHEN 6 THEN 'c.quality DESC, c.completeness DESC, 5 DESC'
               WHEN 7 THEN 'c.active_on DESC, 5 DESC'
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

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('profile.face_check', '{"enabled": false, "keep_days": 7, "super_like": true}')
ON CONFLICT (key) DO NOTHING;

-- ─── The moderator's grant ────────────────────────────────────────────────
INSERT INTO admin_role_permissions (role_id, permission)
SELECT r.id, 'users.verify'
  FROM admin_roles r
 WHERE r.key = 'moderator'
   AND EXISTS (SELECT 1 FROM admin_role_permissions p WHERE p.role_id = r.id AND p.permission IN ('moderation.*', 'moderation.decide'))
   AND NOT EXISTS (SELECT 1 FROM admin_role_permissions p WHERE p.role_id = r.id AND p.permission IN ('*', 'users.*'))
ON CONFLICT DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION face_check_start(bigint, bigint, smallint[], integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION face_check_send(bigint, bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION face_check_decide(bigint, integer, smallint, boolean, bigint) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION face_check_start(bigint, bigint, smallint[], integer, integer, integer) TO app_rw;
    GRANT EXECUTE ON FUNCTION face_check_send(bigint, bigint, integer) TO app_rw;
    GRANT EXECUTE ON FUNCTION face_check_decide(bigint, integer, smallint, boolean, bigint) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (submitted_at, duration_ms, prompts) ON verifications TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
