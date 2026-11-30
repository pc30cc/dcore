-- 0041 - Support: requests filed in the app, replies and internal notes from
-- the panel, categories, response times, saved replies, tags and the
-- retention of closed requests.
--
-- - support_tickets: the build and app language a request was filed from,
--   when the team owes its answer (open requests only), the first answer,
--   why a request was closed, a revision for the panel's stale check, tags,
--   and the app's id of the filing (a resend returns the same request).
--   Older rows (no route wrote the table before this file: test or staging
--   rows at most): an open one owes its answer from its last message by its
--   category's seeded hours, a closed one was closed by the team, a category
--   outside the fixed list becomes `other`; only the rows that need a change
--   are written (closed ones read their reason from the column's default,
--   without a rewrite). The defaults set at the end keep a bare insert
--   (status 1) valid.
-- - support_messages: kind (a message the person reads, or an internal note
--   staff alone read) and the sender's id of the message.
-- - support_replies (saved replies, text per language) and support_tags.
-- - app_config: support.settings and retention.support_closed_days.
-- - Indexes of the inbox's views, the open-request cap at filing and the
--   daily sweep (auto-close, purged accounts, retention). On a large database
--   build each by hand first with CREATE INDEX CONCURRENTLY under the same
--   name (the file says IF NOT EXISTS).
-- - app_ro reads the new columns but what people wrote (subject, body) and
--   the client ids; support_replies stays out of it.

-- ─── support_tickets ──────────────────────────────────────────────────────
-- due_at gets its default only after the older rows are filled (a default
-- here would give each of them this moment plus 24 hours). closed_reason's
-- constant default makes every older row read 1 (staff) without a rewrite;
-- it is dropped at once, and the rows not closed are cleared below.
ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS store             smallint    CHECK (store IN (1, 2)),
  ADD COLUMN IF NOT EXISTS locale            text        CHECK (locale IN ('fa', 'en', 'tr')),
  ADD COLUMN IF NOT EXISTS due_at            timestamptz,
  ADD COLUMN IF NOT EXISTS first_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_reason     smallint    DEFAULT 1 CHECK (closed_reason BETWEEN 1 AND 4),
  ADD COLUMN IF NOT EXISTS rev               integer     NOT NULL DEFAULT 0 CHECK (rev >= 0),
  ADD COLUMN IF NOT EXISTS tags              smallint[]  NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 5),
  ADD COLUMN IF NOT EXISTS client_id         uuid;
ALTER TABLE support_tickets ALTER COLUMN closed_reason DROP DEFAULT;

-- Older rows not closed: open ones owe their answer from their last message
-- (safety 4 hours, the rest 24, the seeded settings), none has a closing reason.
UPDATE support_tickets
   SET due_at = CASE WHEN status = 1 THEN last_message_at + make_interval(hours => CASE category WHEN 3 THEN 4 ELSE 24 END) END,
       closed_reason = NULL,
       category = CASE WHEN category BETWEEN 1 AND 7 THEN category ELSE 7 END
 WHERE status <> 3;
UPDATE support_tickets SET category = 7 WHERE status = 3 AND category NOT BETWEEN 1 AND 7;

-- A bare insert (status 1) owes its answer in 24 hours.
ALTER TABLE support_tickets ALTER COLUMN due_at SET DEFAULT (now() + interval '24 hours');

ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_due CHECK ((status = 1) = (due_at IS NOT NULL)),
  ADD CONSTRAINT support_tickets_closed_reason CHECK ((status = 3) = (closed_reason IS NOT NULL)),
  ADD CONSTRAINT support_tickets_category_known CHECK (category BETWEEN 1 AND 7);

COMMENT ON TABLE support_tickets IS
  'status: 1 open, 2 waiting for the user, 3 closed. category: 1 account, 2 billing, 3 safety, 4 bug, 5 privacy and data, 6 feedback, 7 other. closed_reason: 1 staff, 2 the user, 3 no reply, 4 account deleted. store: the build the request was filed from (1 google_play, 2 cafe_bazaar). locale: the app language at filing (replies are written in it). due_at: when the team owes its answer (open requests only). first_response_at: the first answer from the team. rev: moves on every change of status, category, assignee or tags and on every message (the panel''s stale check). tags: support_tags ids, at most 5. client_id: the app''s id of the filing (a resend returns the same request). unread_by_user: an answer the user has not opened yet. Time = id_time(id).';

-- The inbox (replaces support_tickets_inbox_idx, which had no id tie-break).
DROP INDEX IF EXISTS support_tickets_inbox_idx;
-- view=queue: most urgent first.
CREATE INDEX IF NOT EXISTS support_tickets_queue_idx ON support_tickets (due_at, id) WHERE status = 1;
-- view=unassigned: the same order, only the requests nobody holds.
CREATE INDEX IF NOT EXISTS support_tickets_unassigned_idx ON support_tickets (due_at, id) WHERE status = 1 AND assigned_to IS NULL;
-- view=waiting: newest activity first (scanned backwards); the auto-close sweep reads it oldest first.
CREATE INDEX IF NOT EXISTS support_tickets_waiting_idx ON support_tickets (last_message_at, id) WHERE status = 2;
-- view=closed: newest first (backwards); the retention sweep reads it oldest first.
CREATE INDEX IF NOT EXISTS support_tickets_closed_idx ON support_tickets (closed_at, id) WHERE status = 3;
-- view=mine.
CREATE INDEX IF NOT EXISTS support_tickets_assignee_idx ON support_tickets (assigned_to, last_message_at, id)
  WHERE status <> 3 AND assigned_to IS NOT NULL;
-- The open-request cap at filing, and the sweep's purged accounts.
CREATE INDEX IF NOT EXISTS support_tickets_user_open_idx ON support_tickets (user_id) WHERE status <> 3;
-- ?tag= on any view.
CREATE INDEX IF NOT EXISTS support_tickets_tags_idx ON support_tickets USING gin (tags) WHERE tags <> '{}';
-- A resend of the same filing.
CREATE UNIQUE INDEX IF NOT EXISTS support_tickets_client_key ON support_tickets (user_id, client_id) WHERE client_id IS NOT NULL;

-- ─── support_messages ─────────────────────────────────────────────────────
ALTER TABLE support_messages
  ADD COLUMN IF NOT EXISTS kind      smallint NOT NULL DEFAULT 1 CHECK (kind IN (1, 2)),
  ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE support_messages
  ADD CONSTRAINT support_messages_note_by_staff CHECK (kind = 1 OR author_admin IS NOT NULL);

COMMENT ON TABLE support_messages IS
  'kind: 1 message, 2 internal note (staff only, never shown to the user). author_admin NULL = written by the request''s user. attachments: unused (text only). client_id: the sender''s id of the message (a resend is the same message). Time = id_time(id).';

CREATE UNIQUE INDEX IF NOT EXISTS support_messages_client_key ON support_messages (ticket_id, client_id) WHERE client_id IS NOT NULL;

-- ─── Saved replies and tags ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS support_replies (
  id          bigint      PRIMARY KEY,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  integer     REFERENCES admin_users (id),
  category    smallint    CHECK (category BETWEEN 1 AND 7),
  sort        smallint    NOT NULL DEFAULT 0 CHECK (sort BETWEEN -1000 AND 1000),
  title       text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  body        jsonb       NOT NULL CHECK (jsonb_typeof(body) = 'object' AND body <> '{}'::jsonb)
);
COMMENT ON TABLE support_replies IS
  'Saved replies the panel offers in a request''s composer. category NULL = every category. body: {"<locale>": text of at most 4000 characters}, at least one locale; {name} is the person''s display name, filled in by the panel. Time = id_time(id).';
CREATE INDEX IF NOT EXISTS support_replies_order_idx ON support_replies (sort, id);

CREATE TABLE IF NOT EXISTS support_tags (
  id          smallint    GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  active      boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  name        text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32 AND name !~ '[[:cntrl:]]')
);
COMMENT ON TABLE support_tags IS
  'Labels staff put on requests (support_tickets.tags). Never deleted: turned off (active false) and kept on the requests that carry them.';
CREATE UNIQUE INDEX IF NOT EXISTS support_tags_name_key ON support_tags (lower(name));

-- ─── Settings ─────────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('support.settings', '{"default_hours": 24, "category_hours": {"safety": 4}, "auto_close_days": 7, "max_open": 3}'),
  ('retention.support_closed_days', '730')
ON CONFLICT (key) DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    -- Not subject, body or client_id: what people wrote stays out of analysis.
    GRANT SELECT (store, locale, due_at, first_response_at, closed_reason, rev, tags) ON support_tickets TO app_ro;
    GRANT SELECT (kind) ON support_messages TO app_ro;
    GRANT SELECT (id, active, created_at, name) ON support_tags TO app_ro;
    -- support_replies: none (staff texts, no analysis need).
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
