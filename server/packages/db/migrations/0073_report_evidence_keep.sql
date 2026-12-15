-- 0073 - A report's evidence keeps its other parts when a filing is merged into it.
--
-- report_evidence_append (0016) rebuilt the evidence as {"v", "items"} only.
-- report_file merges a further filing of the same person by the same reporter
-- into the open report through it (ON CONFLICT ... evidence =
-- report_evidence_append(r.evidence, ...)), so the merge dropped every other
-- part of the evidence: the chat copied by report_chat_evidence ("chat"), and
-- with it the only record of the report's copies of voice and photo messages.
-- When the new filing needed no chat of its own, evidence_at stayed set and
-- nothing copied the chat again.
--
-- The function now keeps every other key of the evidence it is given and
-- replaces only "v" and "items" (the newest 20 items, as before); of the chat,
-- it keeps the snapshots whose filing is still among those items (and the
-- newest 20 of any that name no filing: report_evidence_chat_kept, 0072), so
-- the chat is bounded as the items are. Evidence that is not an object starts
-- empty, as before. Same signature, volatility and grants (CREATE OR REPLACE
-- keeps them); callers are unchanged. Running it again changes nothing.

CREATE OR REPLACE FUNCTION report_evidence_append(p_evidence jsonb, p_items jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN report_evidence_chat_kept(
           (CASE WHEN jsonb_typeof(p_evidence) = 'object' THEN p_evidence ELSE '{}'::jsonb END)
           || jsonb_build_object(
                'v', 1,
                'items', coalesce((SELECT jsonb_agg(e.value ORDER BY e.n)
                                     FROM (SELECT x.value, x.n, count(*) OVER () AS total
                                             FROM jsonb_array_elements(coalesce(p_evidence -> 'items', '[]'::jsonb)
                                                                       || coalesce(p_items, '[]'::jsonb)) WITH ORDINALITY AS x(value, n)) e
                                    WHERE e.n > e.total - 20), '[]'::jsonb)));

COMMENT ON FUNCTION report_evidence_append(jsonb, jsonb) IS
  'A report''s evidence with filings appended: {"v": 1, "items": [...]} (the newest 20 items) over every other part the evidence already holds, which a merge keeps; its chat keeps the snapshots of those items'' filings (report_evidence_chat_kept).';
