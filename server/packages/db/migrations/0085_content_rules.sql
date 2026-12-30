-- 0085 - The rules of what people may put up: banned words with a severity
-- for each place.
--
-- - banned_terms: a word (term, match_kind, locale) may now have a row per
--   severity, each with the places (scope bits) it applies in: refused in a
--   profile, asked about in a message. banned_terms_key takes the scope in,
--   and one unique index per place keeps two rows of a word from naming the
--   same place. The rows there are stay as they are: a word that had one row
--   still has one. banned_terms_key keeps its name, so an API that predates
--   this (it inserts ON CONFLICT ON CONSTRAINT banned_terms_key) still adds
--   words; one that names a place the word already has meets a unique
--   violation, which it answers as "this term exists".
--
-- The runner wraps the file in one transaction. A second run changes
-- nothing: the key is replaced only while it lacks the scope, and the
-- indexes are made only while missing.

-- ─── Banned words: a severity for each place ──────────────────────────────
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                  WHERE c.conrelid = 'public.banned_terms'::regclass AND c.conname = 'banned_terms_key' AND cardinality(c.conkey) = 4) THEN
    ALTER TABLE banned_terms DROP CONSTRAINT IF EXISTS banned_terms_key;
    ALTER TABLE banned_terms ADD CONSTRAINT banned_terms_key UNIQUE NULLS NOT DISTINCT (term, match_kind, locale, scope);
  END IF;
END
$key$;

-- A word has at most one severity in a place: one index per scope bit.
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_name_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 1) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_about_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 2) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_prompts_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 4) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_messages_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 8) <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS banned_terms_job_key ON banned_terms (term, match_kind, locale) NULLS NOT DISTINCT WHERE (scope & 16) <> 0;

COMMENT ON TABLE banned_terms IS
  'A word (term, match_kind, locale) has one row per severity, with the places it applies in; no place is in two rows of a word. match_kind: 1 substring, 2 whole word, 3 regular expression (RE2 syntax, checked by the API). severity: 1 ask "are you sure?", 2 allow and flag for review, 3 refuse. scope bitmask: 1 name, 2 about, 4 prompts, 8 messages, 16 job title.';
COMMENT ON COLUMN banned_terms.scope IS
  'Bitmask: 1 name, 2 about, 4 prompts, 8 messages, 16 job title. 4 covers a prompt answer and the opening question.';
