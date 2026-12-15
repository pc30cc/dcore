-- 0072 - Retention past the messages partitions, the daily sweeps that
-- queue overdue timers again, a write-behind row's past partition, and the
-- moment a report's chat evidence counts as copied.
--
-- matches.purged_at: when the unmatch purge deleted the conversation's
-- messages and calls (set by that purge's own statement). NULL on every row
-- this migration finds: nothing is backfilled; the daily sweep queues the
-- purge of an old ended conversation once more, and that run sets it.
--
-- Indexes:
-- - messages_media_id_idx: the image and voice rows (kinds 2 and 3) in id
--   order with their conversation and media id, which the partitions job
--   reads in keyset chunks of 1,000 from an expired month before it drops
--   that month (it deletes their files first). An index-only scan of one
--   partition, never a scan of its other rows.
-- - messages_unsend_id_idx: the unsend rows (kind 8) in id order with their
--   conversation, target and sender: the daily sweep reads the unsends of
--   one week past the body window, and its deep pass (once in 30 days) walks
--   the older ones back to the messages' retention in keyset steps; each
--   target's flags are checked by its primary key. The existing
--   messages_unsent_ref_idx (0020) is keyed by conversation and cannot serve
--   a range of ids.
-- - reports_evidence_wait_idx: the reports whose chat evidence the sweep can
--   still complete (open, status 1 or 2, with a reporter, evidence_at NULL),
--   by conversation: the unmatch purge waits only for those, and the daily
--   sweep sets evidence_at on the ones whose every chat filing has its
--   snapshot. A closed report, or one without a reporter, never holds a purge.
-- - matches_ended_idx: unmatched and blocked conversations (states 2 and 3)
--   not purged yet, by the time they ended: the daily sweep of unmatch
--   purges that are overdue, newest first. A purged conversation leaves the
--   index.
--
-- partition_create(parent, ts) (0001) treats a partition that another
-- session made at the same moment as made: its CREATE TABLE or ATTACH
-- failing with duplicate_table, or unique_violation (the catalog's unique
-- index, when this session's CREATE waited for the other's to commit), reads
-- as "already there" once the partition is found; otherwise the error stands. Only that
-- handler is new; the body, settings and grants are 0001's. Both callers
-- (partitions_maintain() and partition_ensure_for()) go through it and keep
-- their lock_not_available handler (ensure_deferred).
--
-- partition_outside(parent, ts): whether no partition of a registered
-- parent will ever hold ts: NULL, older than now minus the parent's
-- retention (no lower bound without one), or past the last period
-- partitions_maintain() makes (now plus `premake` periods). A read of the
-- registry (STABLE, invoker's rights; EXECUTE stays PUBLIC's): the
-- write-behind writers ask it before they give a row up.
--
-- partition_ensure_for(parent, ts): the one partition of a registered parent
-- that holds ts, made unless partition_outside() says no partition will
-- (`outside`). For a write-behind row of a past period (the worker was down
-- longer than `premake`), which partitions_maintain() never makes. Same
-- rights and lock timeout as partitions_maintain(): SECURITY DEFINER with
-- its search_path pinned, EXECUTE for app_maint only.
--
-- report_evidence_chat_kept(evidence): the evidence with only the chat
-- snapshots whose filing (`filingId`) is still among its items (`reportId`;
-- items are capped at the newest 20 by report_evidence_append()), and of the
-- snapshots that name no filing, the newest 20. Evidence with no items array
-- (report_file always writes one) keeps the newest 20 snapshots that name a
-- filing. IMMUTABLE, a function of its argument only; EXECUTE stays
-- PUBLIC's, as report_evidence_append()'s, which calls it (0073).
--
-- report_chat_evidence() no longer sets evidence_at (neither when it copies
-- nor when the filing was copied before): the evidence job sets it once the
-- filing's snapshot and its files (voice and photo messages) are copied. It
-- keeps the chat snapshots through report_evidence_chat_kept(). Same
-- signature, so its grants stay.
--
-- No other grant changes: app_rw already reads messages, matches and
-- reports, updates matches and deletes calls (0009); app_ro gains nothing
-- (its column grants name the columns of 0009, not purged_at).
--
-- The runner wraps the file in one transaction, so the indexes are built in
-- place (no CONCURRENTLY), holding a SHARE lock on their table until COMMIT.
-- The messages indexes come first; the column and the index on matches come
-- last, so the ACCESS EXCLUSIVE lock the column takes on matches is held
-- only from there to COMMIT. The indexes on the partitioned messages are
-- created on every partition, and the partitions made later inherit them.
-- On a database whose messages, matches or reports are large, add the
-- column and build each index by hand first under the same name
-- (CONCURRENTLY; for messages one index per partition, then CREATE INDEX ON
-- ONLY messages and ALTER INDEX ... ATTACH PARTITION; for
-- reports_evidence_wait_idx, drop an earlier build of it with another
-- predicate first): every statement here says IF NOT EXISTS or OR REPLACE
-- and then skips or repeats it. Running the file again changes nothing.

CREATE INDEX IF NOT EXISTS messages_media_id_idx ON messages (id) INCLUDE (match_id, ref_id) WHERE kind IN (2, 3);

CREATE INDEX IF NOT EXISTS messages_unsend_id_idx ON messages (id) INCLUDE (match_id, ref_id, sender_id) WHERE kind = 8;

CREATE INDEX IF NOT EXISTS reports_evidence_wait_idx ON reports (match_id)
  WHERE status IN (1, 2) AND reporter_id IS NOT NULL AND evidence_at IS NULL;

-- ─── A partition made by two sessions at once ─────────────────────────────
CREATE OR REPLACE FUNCTION partition_create(p_parent text, p_ts timestamptz) RETURNS text
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_reg   partitioned_tables;
  v_from  timestamptz;
  v_to    timestamptz;
  v_name  text;
  v_with  text := '';
BEGIN
  SELECT * INTO STRICT v_reg FROM partitioned_tables WHERE parent = p_parent;
  v_from := partition_period_start(v_reg.period, p_ts);
  -- Add the length in UTC so a month is a calendar month whatever the session's TimeZone.
  v_to := ((v_from AT TIME ZONE 'UTC') + partition_period_length(v_reg.period)) AT TIME ZONE 'UTC';
  v_name := format('%s_p%s', p_parent, to_char(v_from AT TIME ZONE 'UTC', 'YYYYMMDD'));
  IF to_regclass(format('part.%I', v_name)) IS NOT NULL THEN
    RETURN v_name;
  END IF;
  IF cardinality(v_reg.reloptions) > 0 THEN
    v_with := format(' WITH (%s)', array_to_string(v_reg.reloptions, ', '));
  END IF;
  BEGIN
    EXECUTE format('CREATE TABLE part.%I (LIKE public.%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)%s',
                   v_name, p_parent, v_with);
    EXECUTE format('ALTER TABLE public.%I ATTACH PARTITION part.%I FOR VALUES FROM (%s) TO (%s)',
                   p_parent, v_name, id_floor(v_from), id_floor(v_to));
  EXCEPTION WHEN duplicate_table OR unique_violation THEN
    -- Another session made it at the same moment (created and attached in one transaction): there now, or the error stands.
    IF to_regclass(format('part.%I', v_name)) IS NULL THEN
      RAISE;
    END IF;
  END;
  RETURN v_name;
END;
$$;

-- ─── The partition of one row ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION partition_outside(p_parent text, p_ts timestamptz) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN (SELECT p_ts IS NULL
                 OR partition_period_start(t.period, p_ts) > partition_period_start(t.period,
                      ((now() AT TIME ZONE 'UTC') + t.premake * partition_period_length(t.period)) AT TIME ZONE 'UTC')
                 OR (t.retention IS NOT NULL AND p_ts < now() - t.retention)
            FROM partitioned_tables t
           WHERE t.parent = p_parent);

COMMENT ON FUNCTION partition_outside(text, timestamptz) IS
  'Whether no partition of a registered parent will ever hold the given time: NULL, older than the parent''s retention, or past the last period partitions_maintain() makes (now plus premake periods). NULL for a parent that is not registered.';

CREATE OR REPLACE FUNCTION partition_ensure_for(p_parent text, p_ts timestamptz) RETURNS TABLE (action text, partition_name text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  SET lock_timeout = '200ms'
AS $$
DECLARE
  v_reg  partitioned_tables;
BEGIN
  SELECT * INTO STRICT v_reg FROM partitioned_tables WHERE parent = p_parent;
  IF partition_outside(v_reg.parent, p_ts) THEN
    action := 'outside';
    partition_name := v_reg.parent;
    RETURN NEXT;
    RETURN;
  END IF;
  BEGIN
    action := 'ensure';
    partition_name := partition_create(v_reg.parent, p_ts);
  EXCEPTION WHEN lock_not_available THEN
    action := 'ensure_deferred';
    partition_name := v_reg.parent;
  END;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION partition_ensure_for(text, timestamptz) IS
  'The partition of a registered parent that holds the given time, made if missing (ensure; ensure_deferred after a lock timeout) when the time lies within the retention and no later than the last period partitions_maintain() makes; nothing otherwise (outside).';

REVOKE ALL ON FUNCTION partition_ensure_for(text, timestamptz) FROM PUBLIC;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_maint') THEN
    GRANT EXECUTE ON FUNCTION partition_ensure_for(text, timestamptz) TO app_maint;
  ELSE
    RAISE NOTICE 'role app_maint does not exist: grants skipped (development database?)';
  END IF;
END
$grant$;

-- ─── The chat snapshots a report keeps ────────────────────────────────────
CREATE OR REPLACE FUNCTION report_evidence_chat_kept(p_evidence jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE WHEN jsonb_typeof(p_evidence -> 'chat') = 'array' THEN
           jsonb_set(p_evidence, '{chat}', coalesce(
             (SELECT jsonb_agg(s.value ORDER BY s.n)
                FROM (SELECT c.value, c.n, c.value ->> 'filingId' AS filing,
                             row_number() OVER (PARTITION BY (c.value ->> 'filingId') IS NULL ORDER BY c.n DESC) AS newer
                        FROM jsonb_array_elements(p_evidence -> 'chat') WITH ORDINALITY AS c(value, n)) s
               WHERE CASE WHEN s.filing IS NULL OR jsonb_typeof(p_evidence -> 'items') IS DISTINCT FROM 'array' THEN s.newer <= 20
                          ELSE s.filing IN (SELECT i.value ->> 'reportId'
                                              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_evidence -> 'items') = 'array'
                                                                             THEN p_evidence -> 'items' ELSE '[]'::jsonb END) i) END),
             '[]'::jsonb))
         ELSE p_evidence END;

COMMENT ON FUNCTION report_evidence_chat_kept(jsonb) IS
  'A report''s evidence with only the chat snapshots whose filing (filingId) is still among its items (reportId; with no items array, the newest 20 that name a filing), and the newest 20 of the snapshots that name no filing; evidence without a chat array as it is.';

-- ─── Chat evidence of a report: evidence_at left to the evidence job ──────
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
      FROM (SELECT r.id, r.from_id, r.status, r.body FROM message_requests r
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

COMMENT ON FUNCTION report_chat_evidence(bigint, bigint, bigint, bigint[], integer, jsonb) IS
  'The chat evidence of one report filing (the messages it names and the conversation''s last messages before it, or the target''s requests), copied once into reports.evidence, which keeps the snapshots of the filings it still lists (report_evidence_chat_kept). evidence_at is the evidence job''s to set, once the filing''s files are copied too.';

-- ─── The purge mark on matches (last: its ACCESS EXCLUSIVE lock is held from here to COMMIT) ─
ALTER TABLE matches ADD COLUMN IF NOT EXISTS purged_at timestamptz;

COMMENT ON COLUMN matches.purged_at IS
  'When the unmatch purge deleted the conversation''s messages and calls (NULL: not purged, or ended before 0072 and not purged since).';

CREATE INDEX IF NOT EXISTS matches_ended_idx ON matches (ended_at) WHERE state IN (2, 3) AND purged_at IS NULL;
