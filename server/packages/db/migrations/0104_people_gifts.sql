-- 0104 - People in the panel: an index for each filter of the list, and a
-- gift to a whole group.
--
-- - GET /v1/admin/users filters by city, by woman or man and by an open
--   complaint: each has its index here, newest account first. The other
--   filters have theirs already: the newest accounts, and those nobody has
--   liked yet, are a range of the primary key (and probes of the likes'
--   key); people with a plan are the key of subscriptions (a plan that ran
--   out has no row there).
-- - gift_groups: one gift to everybody a filter finds, given by the worker
--   (account/gift-group) a few hundred people at a time. Its limits hold
--   here too, whatever a route lets through: at most 5,000 people, 3 super
--   likes or 1 boost or 7 days of a plan each, one gift at a time, one
--   request id once.
-- - gift_group_people: who is in it, each once, and what became of them;
--   given_at is what "once in 30 days" reads. The rows go when that rule no
--   longer needs them (the worker's daily sweep) and with a purged account
--   (the trigger of users). What a person was given stays in wallet_ledger
--   and entitlement_grants: that is what the person's own export reads.
-- - entitlement_grants.gift_id: the group gift a plan's days came with
--   (wallet_ledger.ref_id of an admin gift names the same), so the list of
--   gifts shows a group's once instead of a row for each of its people.
--
-- The runner wraps the file in one transaction, so the three indexes on the
-- tables that exist are built in place, holding a SHARE lock on their table
-- until COMMIT. On a large database build each by hand first with CREATE
-- INDEX CONCURRENTLY under the same name: IF NOT EXISTS then skips it. The
-- two tables are new and empty. A second run changes nothing.

-- ─── The filters of the list ──────────────────────────────────────────────
-- A person's home city, newest account first (a move changes the row's city
-- seldom, so the other updates of the row stay out of the index).
CREATE INDEX IF NOT EXISTS user_locations_home_city_idx ON user_locations (home_city_id, user_id) WHERE home_city_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_gender_idx ON users (gender, id) WHERE status <> 8;
-- The people somebody complains about, once per open complaint.
CREATE INDEX IF NOT EXISTS reports_open_target_idx ON reports (target_id) WHERE status IN (1, 2);

-- ─── gift_groups ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS gift_groups (
  id          bigint      PRIMARY KEY,
  request_id  uuid        NOT NULL CONSTRAINT gift_groups_request_key UNIQUE,
  ended_at    timestamptz,
  admin_id    integer     REFERENCES admin_users (id),
  stopped_by  integer     REFERENCES admin_users (id),
  total       integer     NOT NULL,
  given       integer     NOT NULL DEFAULT 0 CHECK (given >= 0),
  left_out    integer     NOT NULL DEFAULT 0 CHECK (left_out >= 0),
  what        smallint    NOT NULL,
  amount      smallint    NOT NULL,
  plan_id     smallint    REFERENCES plans (id),
  state       smallint    NOT NULL DEFAULT 1 CHECK (state BETWEEN 1 AND 3),
  filter      jsonb       NOT NULL CHECK (jsonb_typeof(filter) = 'object'),
  note        text        CHECK (char_length(note) BETWEEN 1 AND 500),
  CONSTRAINT gift_groups_people_cap CHECK (total BETWEEN 1 AND 5000),
  CONSTRAINT gift_groups_amount_cap CHECK (
    (what = 1 AND amount BETWEEN 1 AND 3) OR (what = 2 AND amount = 1) OR (what = 3 AND amount BETWEEN 1 AND 7)
  ),
  CONSTRAINT gift_groups_counted CHECK (given + left_out <= total),
  CONSTRAINT gift_groups_plan CHECK ((what = 3) = (plan_id IS NOT NULL)),
  CONSTRAINT gift_groups_ended CHECK ((state = 1) = (ended_at IS NULL)),
  CONSTRAINT gift_groups_stopped CHECK (stopped_by IS NULL OR state = 3)
) WITH (fillfactor = 70);

COMMENT ON TABLE gift_groups IS
  'A gift to everybody a filter of the panel''s list finds. what: 1 super like, 2 boost, 3 plan days (of plan_id). amount: per person. state: 1 running, 2 done, 3 stopped. total: the people in it when it began; given and left_out (gone, closed or given another group gift meanwhile) are counted with each person. filter: as GET /v1/admin/users takes it, never a name or a number. Time = id_time(id). What each person got is their wallet_ledger row (reason 4, ref_id = the gift) or their entitlement_grants row (gift_id).';

-- One at a time.
CREATE UNIQUE INDEX IF NOT EXISTS gift_groups_running_key ON gift_groups (state) WHERE state = 1;

CREATE TABLE IF NOT EXISTS gift_group_people (
  gift_id   bigint      NOT NULL REFERENCES gift_groups (id) ON DELETE CASCADE,
  user_id   bigint      NOT NULL REFERENCES users (id),
  given_at  timestamptz,
  state     smallint    NOT NULL DEFAULT 1 CHECK (state BETWEEN 1 AND 3),
  PRIMARY KEY (gift_id, user_id),
  CONSTRAINT gift_group_people_given CHECK ((state = 2) = (given_at IS NOT NULL))
) WITH (fillfactor = 70);

COMMENT ON TABLE gift_group_people IS
  'The people of a group gift, each once. state: 1 waiting, 2 given (given_at), 3 left out. Deleted by the worker once "a group gift at most every 30 days" no longer reads them, with a purged account, and the waiting ones with a gift that is stopped.';

-- The next people of a running gift.
CREATE INDEX IF NOT EXISTS gift_group_people_waiting_idx ON gift_group_people (gift_id, user_id) WHERE state = 1;
-- When a person was last given one; a purged person's rows.
CREATE INDEX IF NOT EXISTS gift_group_people_user_idx ON gift_group_people (user_id, given_at);

CREATE OR REPLACE FUNCTION gift_group_people_purge() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM gift_group_people p WHERE p.user_id = NEW.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_gift_group_people_purge ON users;
CREATE TRIGGER users_gift_group_people_purge
  AFTER UPDATE OF status ON users
  FOR EACH ROW WHEN (NEW.status = 8)
  EXECUTE FUNCTION gift_group_people_purge();

-- ─── entitlement_grants ───────────────────────────────────────────────────
ALTER TABLE entitlement_grants ADD COLUMN IF NOT EXISTS gift_id bigint REFERENCES gift_groups (id);
COMMENT ON COLUMN entitlement_grants.gift_id IS 'The gift to a group these days came with (gift_groups); NULL for days given to one person.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on both tables through 0009's default privileges.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    -- What was given to how many; never to whom, the filter or the note.
    GRANT SELECT (id, ended_at, total, given, left_out, what, amount, plan_id, state) ON gift_groups TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
