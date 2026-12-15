-- 0074 - A message request keeps the flags its body was screened with, and
-- its first message is written with them.
--
-- - message_requests.flags: the bits of messages.flags the send screened the
--   body with (1 risky pattern, 128 offensive term let through; 4 never, as
--   nobody is asked before a request). Added bare with a constant default
--   (no rewrite: every existing row reads 0); its CHECK is NOT VALID, so no
--   scan (every row written later is checked, and every existing one is 0).
-- - message_request_send(): a tenth argument, p_flags (default 0), stored
--   with the request. The nine-argument function is dropped and the new one
--   takes its place with the same body otherwise, comment and grants; a call
--   with nine arguments (an API started before this migration) still
--   resolves to it, with flags 0.
-- - message_request_accept(): the first message is written with the
--   request's flags, and the answer carries them ("flags"; a repeated accept
--   gives the stored message's). Same signature, so CREATE OR REPLACE keeps
--   its grants and settings; the body is 0021's otherwise.
-- - app_ro reads the column, as it reads messages.flags.
--
-- The runner wraps the file in one transaction. A second run changes
-- nothing: the column and the CHECK are each made only while missing, the
-- nine-argument function is dropped only while it exists, both functions are
-- replaced by the same definitions (CREATE OR REPLACE keeps their oids and
-- grants), and granting a privilege already granted is a no-op.

ALTER TABLE message_requests ADD COLUMN IF NOT EXISTS flags smallint NOT NULL DEFAULT 0;

DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                  WHERE c.conrelid = 'public.message_requests'::regclass AND c.conname = 'message_requests_flags_check') THEN
    ALTER TABLE message_requests ADD CONSTRAINT message_requests_flags_check CHECK (flags BETWEEN 0 AND 255) NOT VALID;
  END IF;
END
$check$;

COMMENT ON COLUMN message_requests.flags IS
  'Bits of messages.flags the body was screened with at the send; the first message of an accept is written with them.';

DROP FUNCTION IF EXISTS message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean);

CREATE OR REPLACE FUNCTION message_request_send(
  p_id          bigint,
  p_from        bigint,
  p_to          bigint,
  p_body        text,
  p_resend_days integer,
  p_pay         boolean,
  p_ledger_id   bigint,
  p_store       smallint,
  p_cross_store boolean,
  p_flags       smallint DEFAULT 0
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_state   smallint;
  v_store   smallint;
  v_balance integer;
  v_id      bigint;
BEGIN
  IF p_from = p_to OR NOT can_see(p_from, p_to, 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT m.state INTO v_state FROM matches m WHERE m.user_lo = least(p_from, p_to) AND m.user_hi = greatest(p_from, p_to);
  IF v_state = 1 THEN
    RETURN jsonb_build_object('outcome', 'already_matched');
  ELSIF v_state IS NOT NULL THEN
    -- They matched before and it ended (an unmatch, a block): never revealed.
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM message_requests r
              WHERE r.from_id = p_from AND r.to_id = p_to
                AND (r.status = 1 OR (r.status = 3 AND r.decided_at > now() - make_interval(days => p_resend_days)))) THEN
    RETURN jsonb_build_object('outcome', 'already_requested');
  END IF;
  IF p_pay THEN
    UPDATE wallet_balances b
       SET balance = b.balance - 1, updated_at = now()
      FROM (SELECT s.store FROM wallet_balances s
             WHERE s.user_id = p_from AND s.item = 4 AND s.balance >= 1
               AND (p_cross_store OR s.store = 0 OR s.store = p_store)
             ORDER BY (s.store = p_store) DESC, s.store DESC
             LIMIT 1
             FOR UPDATE) pick
     WHERE b.user_id = p_from AND b.item = 4 AND b.store = pick.store AND b.balance >= 1
    RETURNING b.store, b.balance INTO v_store, v_balance;
    IF v_store IS NULL THEN
      RETURN jsonb_build_object('outcome', 'no_balance');
    END IF;
  END IF;
  INSERT INTO message_requests (id, from_id, to_id, body, flags)
  VALUES (p_id, p_from, p_to, p_body, coalesce(p_flags, 0))
  ON CONFLICT (from_id, to_id) WHERE status = 1 DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    -- Another request of the pair committed first: nothing is paid for this one.
    RAISE EXCEPTION 'already_requested' USING ERRCODE = 'P0001';
  END IF;
  IF p_pay THEN
    INSERT INTO wallet_ledger (id, user_id, ref_id, delta, balance_after, item, store, reason)
    VALUES (p_ledger_id, p_from, p_id, -1, v_balance, 4, v_store, 2);
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'outcome', 'sent',
    'paid', p_pay,
    'balance', v_balance,
    -- Whether the recipient may see the sender (a shadowbanned sender's request waits unseen).
    'told', can_see(p_to, p_from, 1),
    'toCard', profile_card(p_to)));
END
$$;

COMMENT ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) IS
  'POST /v1/message-requests in one statement: the checks, the wallet''s direct message when the free quota is spent, the request row with the flags its body was screened with.';

REVOKE ALL ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION message_request_accept(p_request bigint, p_user bigint, p_match_id bigint, p_message_id bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r       message_requests%ROWTYPE;
  m       record;
  v_from  bigint;
  v_msg   bigint;
  v_flags smallint;
BEGIN
  SELECT x.from_id INTO v_from FROM message_requests x WHERE x.id = p_request AND x.to_id = p_user;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  -- The pair's lock before any row lock, in the order match_create() and the block take them.
  PERFORM pg_advisory_xact_lock(pair_lock_key(v_from, p_user));
  SELECT * INTO r FROM message_requests x WHERE x.id = p_request AND x.to_id = p_user FOR UPDATE;
  IF NOT FOUND OR r.status NOT IN (1, 2) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF r.status = 2 THEN
    -- Already accepted: the same answer as the first time (its first message included, when it is stored).
    SELECT x.id, x.user_lo, x.user_hi, x.state, x.flags, x.source INTO m FROM matches x WHERE x.id = r.match_id;
    IF NOT FOUND OR m.state <> 1 THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    SELECT y.id, y.flags INTO v_msg, v_flags FROM messages y
     WHERE y.match_id = m.id AND y.sender_id = r.from_id AND y.kind = 1 AND y.body = r.body
       AND y.id >= id_floor(r.decided_at - interval '1 minute')
     ORDER BY y.id LIMIT 1;
    -- messageId is null when no first message is stored.
    RETURN jsonb_build_object(
      'outcome', 'accepted', 'created', false,
      'match', jsonb_build_object('id', m.id::text, 'lo', m.user_lo::text, 'hi', m.user_hi::text, 'state', m.state, 'flags', m.flags, 'source', m.source),
      'fromId', r.from_id::text, 'toId', r.to_id::text, 'body', r.body, 'messageId', v_msg::text,
      'flags', coalesce(v_flags, r.flags),
      'loCard', profile_card(m.user_lo), 'hiCard', profile_card(m.user_hi));
  END IF;

  SELECT c.o_id AS id, c.o_lo AS user_lo, c.o_hi AS user_hi, c.o_state AS state, c.o_flags AS flags, c.o_source AS source,
         c.o_created AS created, c.o_lo_card AS lo_card, c.o_hi_card AS hi_card
    INTO m
    FROM match_create(p_match_id, p_user, r.from_id, 3::smallint) c;
  IF NOT FOUND OR m.state <> 1 THEN
    -- The pair may not match (a block, a hidden account), or matched before and it ended.
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  UPDATE message_requests x SET status = 2, decided_at = now(), match_id = m.id
   WHERE x.id = r.id AND x.status = 1;
  INSERT INTO messages (match_id, id, sender_id, kind, flags, body)
  VALUES (m.id, p_message_id, r.from_id, 1, r.flags, r.body)
  ON CONFLICT (match_id, id) DO NOTHING;

  RETURN jsonb_build_object(
    'outcome', 'accepted', 'created', m.created,
    'match', jsonb_build_object('id', m.id::text, 'lo', m.user_lo::text, 'hi', m.user_hi::text, 'state', m.state, 'flags', m.flags, 'source', m.source),
    'fromId', r.from_id::text, 'toId', r.to_id::text, 'body', r.body, 'messageId', p_message_id::text,
    'flags', r.flags,
    'loCard', m.lo_card, 'hiCard', m.hi_card);
END
$$;

COMMENT ON FUNCTION message_request_accept(bigint, bigint, bigint, bigint) IS
  'POST /v1/message-requests/:id/accept in one statement: the pair''s lock, the match (match_create, source 3), this request accepted (a request the other way stays pending), its body as the first message with the request''s flags.';

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (flags) ON message_requests TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
