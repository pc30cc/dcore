-- 0079 - A text of a message request is written and paid for once.
--
-- - client_id on message_requests and message_request_texts: the sender's id for
--   the text. The retry record in Valkey lasts minutes and is written after the
--   text, so a retry that raced the first call, or came late, wrote and paid
--   twice; message_request_add() now knows its own text under the request's
--   row lock and answers it again.
-- - message_request_add() also looks at the pair's match, as
--   message_request_send() does: a request left pending while the two matched
--   through likes takes no more texts, before or after that match ended.
--
-- Both functions get p_client as a last argument with a default, so a call
-- without it still resolves. A second run changes nothing.

ALTER TABLE message_requests ADD COLUMN IF NOT EXISTS client_id uuid;
COMMENT ON COLUMN message_requests.client_id IS 'The sender''s id for the request''s own text (POST clientId); null before 0079.';
ALTER TABLE message_request_texts ADD COLUMN IF NOT EXISTS client_id uuid;
COMMENT ON COLUMN message_request_texts.client_id IS 'The sender''s id for this text (POST clientId); null before 0079.';
CREATE UNIQUE INDEX IF NOT EXISTS message_request_texts_client_idx ON message_request_texts (request_id, client_id) WHERE client_id IS NOT NULL;

DROP FUNCTION IF EXISTS message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint);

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
COMMENT ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) IS
  'POST /v1/message-requests in one statement: the checks, the wallet''s direct message when the free quota is spent, the request row with the flags its body was screened with and the sender''s id for it.';
REVOKE ALL ON FUNCTION message_request_send(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) FROM PUBLIC;

DROP FUNCTION IF EXISTS message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint);

CREATE OR REPLACE FUNCTION message_request_add(
  p_id          bigint,
  p_request     bigint,
  p_from        bigint,
  p_body        text,
  p_max         integer,
  p_pay         boolean,
  p_ledger_id   bigint,
  p_store       smallint,
  p_cross_store boolean,
  p_flags       smallint,
  p_client      uuid     DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r         message_requests%ROWTYPE;
  v_store   smallint;
  v_balance integer;
  v_state   smallint;
  v_replay  boolean;
BEGIN
  SELECT * INTO r FROM message_requests x WHERE x.id = p_request AND x.from_id = p_from FOR UPDATE;
  IF NOT FOUND OR NOT can_see(p_from, r.to_id, 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  -- The same text again (its answer was lost): what it was answered, nothing written or paid.
  v_replay := p_client IS NOT NULL AND (r.client_id IS NOT DISTINCT FROM p_client OR EXISTS (
    SELECT 1 FROM message_request_texts t WHERE t.request_id = r.id AND t.client_id = p_client));
  IF NOT v_replay THEN
    IF r.status = 2 THEN
      RETURN jsonb_build_object('outcome', 'already_matched');
    END IF;
    -- Expired (14 days after it was sent) or taken back: a new request is the way.
    IF r.status NOT IN (1, 3) OR id_time(r.id) < now() - interval '14 days' THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    -- Matched some other way since (likes), or that match ended: as message_request_send() answers.
    SELECT m.state INTO v_state FROM matches m WHERE m.user_lo = least(p_from, r.to_id) AND m.user_hi = greatest(p_from, r.to_id);
    IF v_state = 1 THEN
      RETURN jsonb_build_object('outcome', 'already_matched');
    ELSIF v_state IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    IF (SELECT count(*) FROM message_request_texts t WHERE t.request_id = r.id) >= p_max THEN
      RETURN jsonb_build_object('outcome', 'full');
    END IF;
    IF p_pay THEN
      SELECT s.store, s.balance INTO v_store, v_balance FROM wallet_balances s
       WHERE s.user_id = p_from AND s.item = 4 AND s.balance >= 1
         AND (p_cross_store OR s.store = 0 OR s.store = p_store)
       ORDER BY (s.store = p_store) DESC, s.store DESC
       LIMIT 1
       FOR UPDATE;
      IF v_store IS NULL THEN
        RETURN jsonb_build_object('outcome', 'no_balance');
      END IF;
      -- A text nobody will be shown is never paid for.
      IF r.status = 1 THEN
        UPDATE wallet_balances b SET balance = b.balance - 1, updated_at = now()
         WHERE b.user_id = p_from AND b.item = 4 AND b.store = v_store
        RETURNING b.balance INTO v_balance;
        INSERT INTO wallet_ledger (id, user_id, ref_id, delta, balance_after, item, store, reason)
        VALUES (p_ledger_id, p_from, p_id, -1, v_balance, 4, v_store, 2);
      END IF;
    END IF;
    INSERT INTO message_request_texts (id, request_id, flags, body, client_id) VALUES (p_id, r.id, coalesce(p_flags, 0), p_body, p_client);
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'outcome', 'added',
    'replayed', v_replay,
    'status', r.status,
    'paid', p_pay AND r.status = 1 AND NOT v_replay,
    'told', NOT v_replay AND r.status = 1 AND can_see(r.to_id, p_from, 1),
    'toId', r.to_id::text,
    'body', r.body,
    'flags', r.flags,
    'texts', (SELECT jsonb_agg(jsonb_build_object('id', t.id::text, 'body', t.body, 'flags', t.flags) ORDER BY t.id)
                FROM message_request_texts t WHERE t.request_id = r.id),
    'toCard', profile_card(r.to_id)));
END
$$;
COMMENT ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) IS
  'POST /v1/message-requests/:id/messages in one statement: one more text in the sender''s waiting request, once per client id, and the wallet''s direct message when the free quota is spent.';
REVOKE ALL ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint, uuid) FROM PUBLIC;
