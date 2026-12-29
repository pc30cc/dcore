-- 0078 - More than one text in a message request.
--
-- - message_request_texts: what the sender wrote after the request's own body
--   while it waits for an answer. The body stays in message_requests, so a
--   request of one text writes nothing here. Rows go with their request
--   (ON DELETE CASCADE: the account purge and the retention sweep delete
--   requests).
-- - message_request_add(): one more text, checked and paid for as a request
--   is. A declined request takes it as a pending one does (a decline is never
--   told), but nothing is paid for it and nobody hears of it.
-- - message_request_accept(): a fifth argument, the ids for the messages
--   those texts become; the answer lists them ("more"). The four-argument
--   function is dropped: a call with four arguments still resolves here, and
--   then only the first text becomes a message.
-- - report_chat_evidence(): a request's evidence holds every text.
--
-- The runner wraps the file in one transaction. A second run changes nothing.

CREATE TABLE IF NOT EXISTS message_request_texts (
  id          bigint   PRIMARY KEY,
  request_id  bigint   NOT NULL REFERENCES message_requests (id) ON DELETE CASCADE,
  flags       smallint NOT NULL DEFAULT 0 CHECK (flags BETWEEN 0 AND 255),
  body        text     NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000)
);
COMMENT ON TABLE message_request_texts IS
  'Texts the sender added to a message request after its body, oldest first by id; messages of the conversation once it is accepted.';
CREATE INDEX IF NOT EXISTS message_request_texts_request_idx ON message_request_texts (request_id, id);

CREATE OR REPLACE FUNCTION message_request_text(p_request bigint, p_body text, p_before bigint DEFAULT NULL) RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT concat_ws(E'\n', p_body,
           (SELECT string_agg(t.body, E'\n' ORDER BY t.id) FROM message_request_texts t
             WHERE t.request_id = p_request AND (p_before IS NULL OR t.id < p_before)))
$$;
COMMENT ON FUNCTION message_request_text(bigint, text, bigint) IS
  'Everything a message request says, a line per text: its body, then the texts added to it (before an id when one is given).';
REVOKE ALL ON FUNCTION message_request_text(bigint, text, bigint) FROM PUBLIC;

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
  p_flags       smallint
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r         message_requests%ROWTYPE;
  v_store   smallint;
  v_balance integer;
BEGIN
  SELECT * INTO r FROM message_requests x WHERE x.id = p_request AND x.from_id = p_from FOR UPDATE;
  IF NOT FOUND OR NOT can_see(p_from, r.to_id, 1) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF r.status = 2 THEN
    RETURN jsonb_build_object('outcome', 'already_matched');
  END IF;
  -- Expired (14 days after it was sent) or taken back: a new request is the way.
  IF r.status NOT IN (1, 3) OR id_time(r.id) < now() - interval '14 days' THEN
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
  INSERT INTO message_request_texts (id, request_id, flags, body) VALUES (p_id, r.id, coalesce(p_flags, 0), p_body);
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'outcome', 'added',
    'paid', p_pay AND r.status = 1,
    'told', r.status = 1 AND can_see(r.to_id, p_from, 1),
    'toId', r.to_id::text,
    'body', r.body,
    'flags', r.flags,
    'texts', (SELECT jsonb_agg(jsonb_build_object('id', t.id::text, 'body', t.body, 'flags', t.flags) ORDER BY t.id)
                FROM message_request_texts t WHERE t.request_id = r.id),
    'toCard', profile_card(r.to_id)));
END
$$;
COMMENT ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) IS
  'POST /v1/message-requests/:id/messages in one statement: one more text in the sender''s waiting request, and the wallet''s direct message when the free quota is spent.';
REVOKE ALL ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) FROM PUBLIC;

DROP FUNCTION IF EXISTS message_request_accept(bigint, bigint, bigint, bigint);

CREATE OR REPLACE FUNCTION message_request_accept(p_request bigint, p_user bigint, p_match_id bigint, p_message_id bigint,
                                                   p_more_ids bigint[] DEFAULT '{}') RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r       message_requests%ROWTYPE;
  m       record;
  v_from  bigint;
  v_msg   bigint;
  v_flags smallint;
  v_more  jsonb;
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
  -- What else was written before the answer, in order, each under the id given for it.
  WITH more AS (
    SELECT i.id, t.body, t.flags
      FROM (SELECT x.body, x.flags, row_number() OVER (ORDER BY x.id) AS n FROM message_request_texts x WHERE x.request_id = r.id) t
      JOIN unnest(coalesce(p_more_ids, '{}')) WITH ORDINALITY AS i(id, n) ON i.n = t.n
  ), written AS (
    INSERT INTO messages (match_id, id, sender_id, kind, flags, body)
    SELECT m.id, w.id, r.from_id, 1, w.flags, w.body FROM more w
    ON CONFLICT (match_id, id) DO NOTHING
  )
  SELECT jsonb_agg(jsonb_build_object('id', w.id::text, 'body', w.body, 'flags', w.flags) ORDER BY w.id) INTO v_more FROM more w;

  RETURN jsonb_build_object(
    'outcome', 'accepted', 'created', m.created,
    'match', jsonb_build_object('id', m.id::text, 'lo', m.user_lo::text, 'hi', m.user_hi::text, 'state', m.state, 'flags', m.flags, 'source', m.source),
    'fromId', r.from_id::text, 'toId', r.to_id::text, 'body', r.body, 'messageId', p_message_id::text,
    'flags', r.flags, 'more', coalesce(v_more, '[]'::jsonb),
    'loCard', m.lo_card, 'hiCard', m.hi_card);
END
$$;

COMMENT ON FUNCTION message_request_accept(bigint, bigint, bigint, bigint, bigint[]) IS
  'POST /v1/message-requests/:id/accept in one statement: the pair''s lock, the match (match_create, source 3), this request accepted (a request the other way stays pending), its body as the first message and the texts added to it as the next ones.';
REVOKE ALL ON FUNCTION message_request_accept(bigint, bigint, bigint, bigint, bigint[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION report_chat_evidence(
  p_report   bigint,
  p_filing   bigint,
  p_match    bigint,
  p_messages bigint[],
  p_context  integer,
  p_pending  jsonb
) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_report   reports%ROWTYPE;
  v_rows     jsonb;
  v_requests jsonb;
  v_n        integer;
BEGIN
  SELECT * INTO v_report FROM reports x WHERE x.id = p_report FOR UPDATE;
  IF NOT FOUND THEN
    RETURN -1;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_report.evidence -> 'chat', '[]'::jsonb)) s
              WHERE s ->> 'filingId' = p_filing::text) THEN
    RETURN 0;
  END IF;

  IF p_match IS NOT NULL THEN
    WITH picked AS (
      SELECT y.id, y.sender_id, y.ref_id, y.kind, y.flags, y.body
        FROM messages y
       WHERE y.match_id = p_match AND y.id = ANY (coalesce(p_messages, '{}'))
      UNION
      SELECT z.id, z.sender_id, z.ref_id, z.kind, z.flags, z.body
        FROM (SELECT w.id, w.sender_id, w.ref_id, w.kind, w.flags, w.body
                FROM messages w
               WHERE w.match_id = p_match AND w.id < p_filing
               ORDER BY w.id DESC
               LIMIT p_context) z
    ), rows AS (
      SELECT p.id, jsonb_strip_nulls(jsonb_build_object(
               'id', p.id::text, 'senderId', p.sender_id::text, 'refId', p.ref_id::text,
               'kind', p.kind, 'flags', p.flags, 'body', p.body,
               'atMs', floor(extract(epoch FROM id_time(p.id)) * 1000)::bigint)) AS row
        FROM picked p
      UNION ALL
      SELECT (e ->> 'id')::bigint, e
        FROM jsonb_array_elements(coalesce(p_pending, '[]'::jsonb)) e
       WHERE NOT EXISTS (SELECT 1 FROM picked p WHERE p.id = (e ->> 'id')::bigint)
    )
    SELECT coalesce(jsonb_agg(x.row ORDER BY x.id), '[]'::jsonb), count(*)::integer INTO v_rows, v_n FROM rows x;
  ELSE
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'requestId', q.id::text, 'senderId', q.from_id::text, 'status', q.status, 'body', q.body,
             'atMs', floor(extract(epoch FROM id_time(q.id)) * 1000)::bigint) ORDER BY q.id), '[]'::jsonb),
           count(*)::integer
      INTO v_requests, v_n
      FROM (SELECT r.id, r.from_id, r.status, message_request_text(r.id, r.body, p_filing) AS body FROM message_requests r
             WHERE r.from_id = v_report.target_id AND r.to_id = v_report.reporter_id AND r.id < p_filing
             ORDER BY r.id DESC LIMIT 5) q;
  END IF;

  UPDATE reports x
     SET evidence = report_evidence_chat_kept(jsonb_set(x.evidence, '{chat}',
                              coalesce(x.evidence -> 'chat', '[]'::jsonb) || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                                'filingId', p_filing::text,
                                'conversationId', p_match::text,
                                'takenAtMs', floor(extract(epoch FROM now()) * 1000)::bigint,
                                'messages', v_rows,
                                'requests', v_requests)))))
   WHERE x.id = p_report;
  RETURN v_n;
END
$$;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON message_request_texts TO app_rw;
    GRANT EXECUTE ON FUNCTION message_request_text(bigint, text, bigint) TO app_rw;
    GRANT EXECUTE ON FUNCTION message_request_add(bigint, bigint, bigint, text, integer, boolean, bigint, smallint, boolean, smallint) TO app_rw;
    GRANT EXECUTE ON FUNCTION message_request_accept(bigint, bigint, bigint, bigint, bigint[]) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (id, request_id, flags) ON message_request_texts TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
