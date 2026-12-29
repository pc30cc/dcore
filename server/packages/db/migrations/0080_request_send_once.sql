-- 0080 - A message request itself is written once too, and the app may call both functions.
--
-- - message_request_send() knows the request it wrote under the same client id
--   and answers it again, also after it was accepted or taken back.
-- - EXECUTE for app_rw on the two functions 0079 made anew (a DROP takes the
--   grants with it).
--
-- A second run changes nothing.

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
  p_flags       smallint DEFAULT 0,
  p_client      uuid     DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  was       message_requests%ROWTYPE;
  v_state   smallint;
  v_store   smallint;
  v_balance integer;
  v_id      bigint;
BEGIN
  IF p_from = p_to OR NOT can_see(p_from, p_to, 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  -- The same request again (its answer was lost): what it was answered, whatever became of it since.
  IF p_client IS NOT NULL THEN
    SELECT * INTO was FROM message_requests x WHERE x.from_id = p_from AND x.to_id = p_to AND x.client_id = p_client LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_strip_nulls(jsonb_build_object(
        'outcome', 'sent', 'replayed', true, 'id', was.id::text, 'status', was.status, 'paid', false, 'told', false,
        'texts', (SELECT jsonb_agg(jsonb_build_object('id', t.id::text, 'body', t.body, 'flags', t.flags) ORDER BY t.id)
                    FROM message_request_texts t WHERE t.request_id = was.id),
        'toCard', profile_card(p_to)));
    END IF;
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
  INSERT INTO message_requests (id, from_id, to_id, body, flags, client_id)
  VALUES (p_id, p_from, p_to, p_body, coalesce(p_flags, 0), p_client)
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

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) TO app_rw;
    GRANT EXECUTE ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
