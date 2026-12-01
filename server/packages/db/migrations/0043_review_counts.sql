-- 0043 - Statistics: the review counts of the dashboard leave out what their queues leave out.
--
-- The photo and text queues (/moderation/photos, /moderation/texts) list no
-- item of a deleted or purged account (users.status 7, 8); stats_live counted
-- them, so the dashboard could show photos waiting while the queue was empty.
-- Each count now joins users with the queue's filter (users' primary key per
-- row, within the same cap). The other queue figures already match their
-- queues: reports, appeals and support requests are listed whatever their
-- owner's state. Same function otherwise (CREATE OR REPLACE keeps its owner
-- and grants: EXECUTE for app_maint only). No table, index or row changes.

-- ─── Live counts (stats/live, once a minute) ──────────────────────────────
CREATE OR REPLACE FUNCTION stats_live(p_cap integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_lo  bigint := id_floor(v_day::timestamp AT TIME ZONE 'UTC');
  v_cap integer := greatest(coalesce(p_cap, 10000), 1) + 1;
BEGIN
  RETURN jsonb_build_object(
    'day', v_day::text,
    'signups', (SELECT count(*) FROM users u WHERE u.id >= v_lo AND (u.flags & 1) = 0),
    'matches', (SELECT count(*) FROM matches m WHERE m.id >= v_lo
                   AND m.user_lo NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                   AND m.user_hi NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'calls', (SELECT count(*) FROM calls c WHERE c.id >= v_lo
                 AND c.caller_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                 AND c.callee_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'callsAnswered', (SELECT count(*) FROM calls c WHERE c.id >= v_lo AND c.outcome = 1
                         AND c.caller_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)
                         AND c.callee_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    'reports', (SELECT count(*) FROM reports r WHERE r.id >= v_lo AND r.reporter_id IS NOT NULL
                   AND r.reporter_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0)),
    -- The photo and text queues leave deleted and purged accounts out (users.status 7, 8): so do their counts.
    'photos', (SELECT count(*) FROM (SELECT 1 FROM photos p JOIN users u ON u.id = p.user_id
                                      WHERE p.status = 2 AND u.status NOT IN (7, 8) LIMIT v_cap) q),
    'texts', (SELECT count(*) FROM (SELECT x.user_id FROM (
                 SELECT p.user_id FROM profiles p JOIN users u ON u.id = p.user_id AND u.status NOT IN (7, 8)
                  WHERE p.text_state = 1 AND (p.about IS NOT NULL OR p.job_title IS NOT NULL)
                 UNION
                 SELECT pp.user_id FROM profile_prompts pp JOIN users u ON u.id = pp.user_id AND u.status NOT IN (7, 8)
                  WHERE pp.status = 1) x LIMIT v_cap) q),
    'reportsOpen', (SELECT count(*) FROM (SELECT 1 FROM reports r WHERE r.status IN (1, 2) LIMIT v_cap) q),
    'reportsUrgent', (SELECT count(*) FROM (SELECT 1 FROM reports r WHERE r.status IN (1, 2) AND r.reason IN (6, 8) LIMIT v_cap) q),
    'appeals', (SELECT count(*) FROM (SELECT 1 FROM appeals a WHERE a.status = 1 LIMIT v_cap) q),
    'tickets', (SELECT count(*) FROM (SELECT 1 FROM support_tickets s WHERE s.status = 1 LIMIT v_cap) q),
    'revenue', coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency', g.currency, 'micros', g.micros::text, 'estimated', g.estimated) ORDER BY g.currency)
        FROM (SELECT e.currency::text AS currency, sum(e.amount_micros) AS micros, bool_or(e.amount_estimated) AS estimated
                FROM store_events e JOIN store_purchases p ON p.id = e.purchase_id
               WHERE e.id >= v_lo AND e.amount_micros IS NOT NULL AND e.event <> 10 AND NOT p.is_test
                 AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT t.id FROM users t WHERE (t.flags & 1) <> 0))
               GROUP BY e.currency) g), '[]'::jsonb));
END;
$$;
