-- 0110 - Somebody whose photos the team has not looked at yet.
--
-- discovery_sync() shows a person from two approved photos on. Until then
-- their likes and letters are kept, but the other person hears nothing of
-- them: they would see a tile without a face. waits_unseen() is that state,
-- for the lists and the news that carry a sender. A mutual like is no list:
-- it still becomes a match.
--
-- The runner wraps the file in one transaction. A second run changes nothing.

CREATE OR REPLACE FUNCTION waits_unseen(p_user bigint) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  -- The same minimum as discovery_sync(): two approved photos.
  RETURN coalesce((SELECT count(*) FILTER (WHERE ph.status = 3) < 2 AND count(*) FILTER (WHERE ph.status <> 3) > 0
                     FROM photos ph WHERE ph.user_id = p_user), false);

COMMENT ON FUNCTION waits_unseen(bigint) IS
  'p_user has photos, but fewer than two of them are approved: shown to nobody yet, and what they send is announced only once they are.';
