-- 0086 - The app's crash reports, kept grouped by fault.
--
-- - app_faults: one row per fault. A fault is a kind (a crash, an app that
--   stopped answering, a native crash, no memory left) with the top frames
--   that are not the platform's, without their line numbers; the API makes
--   that into its fingerprint. The row holds the error's class, the frame it
--   is named after, first and last seen, how many reports, the first and the
--   newest build, and "solved in build N", which a report of build N or a
--   newer one takes back by itself (returned_at).
-- - app_fault_builds and app_fault_days: its reports per build and per UTC
--   day.
-- - app_fault_facets: its reports per phone model, Android version, screen
--   and store. A fault keeps at most 100 values of each; the reports past
--   them are counted under the empty value.
-- - app_fault_samples: its newest five stacks, as the API cleaned them:
--   class and method names with line numbers, never a message or a text.
-- - app_crash_note(...): one report, in one statement of the API. At most 100
--   new faults are taken in an hour (a flood of made-up stacks cannot fill
--   the tables; the reports of known faults still count), and none where the
--   API says that the address behind it added its share of them.
-- - audit_log.target_type gains 26 (app fault).
-- - app_config: crash.reports {enabled, per_day, keep_days} (on, 5, 90).
-- - Grants: app_rw reads and writes the five tables (0009's default
--   privileges, granted again here) and runs the function; app_ro reads them.
--
-- Nothing in these tables is about a person: a report carries no account,
-- session, device key, address or text, and no column could hold one. So
-- they are in no account purge, data export or legal hold. The daily
-- maint/crash-sweep deletes what is older than keep_days.
--
-- The runner wraps the file in one transaction. The tables are new and
-- empty; one app_config row. Running it again changes nothing.

-- ─── The faults ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS app_faults (
  id                 bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fingerprint        bytea       NOT NULL CONSTRAINT app_faults_fingerprint_key UNIQUE CHECK (octet_length(fingerprint) = 16),
  kind               smallint    NOT NULL CHECK (kind BETWEEN 1 AND 4),
  error              text        CHECK (char_length(error) BETWEEN 1 AND 200),
  place              text        CHECK (char_length(place) BETWEEN 1 AND 320),
  reports            bigint      NOT NULL DEFAULT 1 CHECK (reports > 0),
  low_memory         bigint      NOT NULL DEFAULT 0 CHECK (low_memory >= 0),
  first_seen_at      timestamptz NOT NULL,
  last_seen_at       timestamptz NOT NULL,
  added_at           timestamptz NOT NULL DEFAULT now(),
  first_build        integer     NOT NULL CHECK (first_build > 0),
  last_build         integer     NOT NULL,
  last_build_reports bigint      NOT NULL DEFAULT 1 CHECK (last_build_reports > 0),
  solved_build       integer     CHECK (solved_build > 0),
  solved_at          timestamptz,
  solved_by          integer     REFERENCES admin_users (id) ON DELETE SET NULL,
  returned_at        timestamptz,
  CONSTRAINT app_faults_builds CHECK (last_build >= first_build),
  CONSTRAINT app_faults_solved CHECK ((solved_build IS NULL) = (solved_at IS NULL) AND (solved_build IS NOT NULL OR (solved_by IS NULL AND returned_at IS NULL)))
);

-- The panel's list: the faults of the newest build first, the most reported of a build first.
CREATE INDEX IF NOT EXISTS app_faults_list_idx ON app_faults (last_build DESC, last_build_reports DESC, id DESC);
-- The new faults of the last hour (app_crash_note's limit).
CREATE INDEX IF NOT EXISTS app_faults_added_idx ON app_faults (added_at);
CREATE INDEX IF NOT EXISTS app_faults_solved_by_idx ON app_faults (solved_by) WHERE solved_by IS NOT NULL;

COMMENT ON TABLE app_faults IS
  'One row per fault of the app, from POST /v1/events/crash. kind: 1 crash, 2 anr, 3 native, 4 memory. fingerprint: 16 bytes of a SHA-256 of the kind, the error''s class and the top frames that are not the platform''s, without line numbers. error: the class of the exception a crash ends in, never its message. place: the frame the fault is named after, or the screen (one word) when a report carries no frame. reports: every report since the first; low_memory: those of phones short of memory. first_seen_at, last_seen_at: by the reports'' own times; added_at: when the row was written. last_build_reports: the reports of last_build. solved_build: the build it was said to be solved in (solved_at, solved_by); returned_at: a report of that build or a newer one came after. Nothing about a person. Deleted when last_seen_at is older than crash.reports keep_days (maint/crash-sweep).';

CREATE TABLE IF NOT EXISTS app_fault_builds (
  fault_id      bigint      NOT NULL REFERENCES app_faults (id) ON DELETE CASCADE,
  build         integer     NOT NULL CHECK (build > 0),
  name          text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  reports       bigint      NOT NULL DEFAULT 1 CHECK (reports > 0),
  last_seen_at  timestamptz NOT NULL,
  PRIMARY KEY (fault_id, build)
);

-- The faults of one build, and the builds that reported any.
CREATE INDEX IF NOT EXISTS app_fault_builds_build_idx ON app_fault_builds (build DESC, reports DESC, fault_id DESC);

COMMENT ON TABLE app_fault_builds IS
  'A fault''s reports per build of the app: build is the version code, name the version name as the app sent it. Nothing about a person.';

CREATE TABLE IF NOT EXISTS app_fault_days (
  fault_id  bigint  NOT NULL REFERENCES app_faults (id) ON DELETE CASCADE,
  day       date    NOT NULL,
  reports   bigint  NOT NULL DEFAULT 1 CHECK (reports > 0),
  PRIMARY KEY (fault_id, day)
);

-- Every fault's reports of a day (the list's figures) and the sweep.
CREATE INDEX IF NOT EXISTS app_fault_days_day_idx ON app_fault_days (day);

COMMENT ON TABLE app_fault_days IS
  'A fault''s reports per UTC day, by the day the app says it happened. Nothing about a person.';

CREATE TABLE IF NOT EXISTS app_fault_facets (
  fault_id      bigint      NOT NULL REFERENCES app_faults (id) ON DELETE CASCADE,
  facet         smallint    NOT NULL CHECK (facet BETWEEN 1 AND 4),
  value         text        NOT NULL CHECK (char_length(value) <= 100),
  reports       bigint      NOT NULL DEFAULT 1 CHECK (reports > 0),
  last_seen_at  timestamptz NOT NULL,
  PRIMARY KEY (fault_id, facet, value)
);

COMMENT ON TABLE app_fault_facets IS
  'Where a fault happens, as counts. facet: 1 phone, 2 android, 3 screen, 4 store. value: the maker and model, the Android version, the app''s own name of the screen, or the store''s code; empty: every value past the 100 a fault keeps of a facet. A value the app did not send is not counted. Nothing about a person.';

CREATE TABLE IF NOT EXISTS app_fault_samples (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fault_id      bigint      NOT NULL REFERENCES app_faults (id) ON DELETE CASCADE,
  happened_at   timestamptz NOT NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),
  build         integer     NOT NULL CHECK (build > 0),
  build_name    text        NOT NULL CHECK (char_length(build_name) BETWEEN 1 AND 40),
  store         smallint    NOT NULL CHECK (store IN (1, 2)),
  phone         text        CHECK (char_length(phone) BETWEEN 1 AND 100),
  android       text        CHECK (char_length(android) BETWEEN 1 AND 20),
  screen        text        CHECK (char_length(screen) BETWEEN 1 AND 60),
  free_mb       integer     CHECK (free_mb >= 0),
  low_memory    boolean     NOT NULL,
  open_seconds  integer     CHECK (open_seconds >= 0),
  stack         text        NOT NULL CHECK (octet_length(stack) <= 16384)
);

CREATE INDEX IF NOT EXISTS app_fault_samples_fault_idx ON app_fault_samples (fault_id, id DESC);

COMMENT ON TABLE app_fault_samples IS
  'A fault''s newest five stacks, each with the phone it came from. store: 1 play, 2 bazaar. stack: one frame a line, class and method names with line numbers as the build carries them (shrunk names); everything else was dropped before it was stored (empty: the report had no frame). free_mb: free memory of the phone then; open_seconds: how long the app had been open. NULL: the app did not say. Nothing about a person.';

-- ─── One report ───────────────────────────────────────────────────────────
-- Counts one report and answers the fault it belongs to (noted_id), whether
-- that fault is new: added, or back after "solved", within the last seven
-- days (noted_new; the alert watches those), and whether this very report
-- added it (noted_added). No row: the fault is not known, and the last hour
-- took 100 new ones already or p_may_add is false, so nothing was kept.
CREATE OR REPLACE FUNCTION app_crash_note(
  p_fingerprint bytea, p_kind smallint, p_error text, p_place text,
  p_build integer, p_build_name text, p_store smallint, p_at timestamptz,
  p_phone text, p_android text, p_screen text,
  p_free_mb integer, p_low_memory boolean, p_open_seconds integer, p_stack text,
  p_may_add boolean
) RETURNS TABLE (noted_id bigint, noted_new boolean, noted_added boolean)
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  c_new_hourly CONSTANT integer := 100;
  c_values     CONSTANT integer := 100;
  c_samples    CONSTANT integer := 5;
  c_new_for    CONSTANT interval := interval '7 days';
  v_at    timestamptz := least(p_at, now());
  v_id    bigint;
  v_new   boolean;
  v_added boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_faults f WHERE f.fingerprint = p_fingerprint)
     AND (NOT p_may_add OR (SELECT count(*) FROM app_faults f WHERE f.added_at > now() - interval '1 hour') >= c_new_hourly) THEN
    RETURN;
  END IF;

  -- The fault's row is locked from here to the end of the statement, so two
  -- reports of one fault count one after the other.
  INSERT INTO app_faults AS f (fingerprint, kind, error, place, low_memory, first_seen_at, last_seen_at, first_build, last_build)
  VALUES (p_fingerprint, p_kind, p_error, p_place, CASE WHEN p_low_memory THEN 1 ELSE 0 END, v_at, v_at, p_build, p_build)
  ON CONFLICT ON CONSTRAINT app_faults_fingerprint_key DO UPDATE
     SET reports            = f.reports + 1,
         low_memory         = f.low_memory + excluded.low_memory,
         first_seen_at      = least(f.first_seen_at, excluded.first_seen_at),
         last_seen_at       = greatest(f.last_seen_at, excluded.last_seen_at),
         first_build        = least(f.first_build, p_build),
         last_build         = greatest(f.last_build, p_build),
         last_build_reports = CASE WHEN p_build > f.last_build THEN 1 WHEN p_build = f.last_build THEN f.last_build_reports + 1 ELSE f.last_build_reports END,
         returned_at        = CASE WHEN f.returned_at IS NULL AND p_build >= f.solved_build THEN now() ELSE f.returned_at END
  RETURNING f.id, greatest(f.added_at, f.returned_at) > now() - c_new_for, f.reports = 1 INTO v_id, v_new, v_added;

  INSERT INTO app_fault_builds AS b (fault_id, build, name, last_seen_at)
  VALUES (v_id, p_build, p_build_name, v_at)
  ON CONFLICT (fault_id, build) DO UPDATE
     SET reports = b.reports + 1, name = excluded.name, last_seen_at = greatest(b.last_seen_at, excluded.last_seen_at);

  INSERT INTO app_fault_days AS d (fault_id, day)
  VALUES (v_id, (v_at AT TIME ZONE 'UTC')::date)
  ON CONFLICT (fault_id, day) DO UPDATE SET reports = d.reports + 1;

  INSERT INTO app_fault_facets AS x (fault_id, facet, value, last_seen_at)
  SELECT v_id, v.facet,
         CASE WHEN EXISTS (SELECT 1 FROM app_fault_facets o WHERE o.fault_id = v_id AND o.facet = v.facet AND o.value = v.value)
                OR (SELECT count(*) FROM app_fault_facets o WHERE o.fault_id = v_id AND o.facet = v.facet) < c_values
              THEN v.value ELSE '' END,
         v_at
    FROM (VALUES (1::smallint, p_phone), (2::smallint, p_android), (3::smallint, p_screen), (4::smallint, p_store::text)) AS v (facet, value)
   WHERE v.value <> ''
  ON CONFLICT (fault_id, facet, value) DO UPDATE
     SET reports = x.reports + 1, last_seen_at = greatest(x.last_seen_at, excluded.last_seen_at);

  -- A fault that floods in keeps a new stack every ten minutes, and the first of a newer build at once.
  IF (SELECT count(*) < c_samples OR max(s.added_at) < now() - interval '10 minutes' OR max(s.build) < p_build
        FROM app_fault_samples s WHERE s.fault_id = v_id) THEN
    INSERT INTO app_fault_samples (fault_id, happened_at, build, build_name, store, phone, android, screen, free_mb, low_memory, open_seconds, stack)
    VALUES (v_id, v_at, p_build, p_build_name, p_store, nullif(p_phone, ''), nullif(p_android, ''), nullif(p_screen, ''), p_free_mb, p_low_memory, p_open_seconds, p_stack);
    DELETE FROM app_fault_samples s
     WHERE s.fault_id = v_id
       AND s.id NOT IN (SELECT k.id FROM app_fault_samples k WHERE k.fault_id = v_id ORDER BY k.id DESC LIMIT c_samples);
  END IF;

  noted_id := v_id;
  noted_new := v_new;
  noted_added := v_added;
  RETURN NEXT;
END
$$;

COMMENT ON FUNCTION app_crash_note(bytea, smallint, text, text, integer, text, smallint, timestamptz, text, text, text, integer, boolean, integer, text, boolean) IS
  'One crash report counted: its fault (by fingerprint), build, day, facets and, for the newest few, its stack. A time in the future counts as now. Answers the fault, whether it is new or back within seven days, and whether this report added it; no row when it is not known and the last hour took 100 new faults already or p_may_add is false.';

-- ─── Audit target ─────────────────────────────────────────────────────────
COMMENT ON COLUMN audit_log.target_type IS
  '0 none, 1 user, 2 photo, 3 report, 4 appeal, 5 purchase, 6 config, 7 admin, 8 campaign, 9 ticket, 10 verification, 11 message (via a report), 12 feature flag, 13 i18n string, 14 product, 15 plan, 16 legal hold, 17 banned term, 18 device ban, 19 profile field, 20 prompt, 21 support reply, 22 support tag, 23 storage, 24 announcement, 25 help article, 26 app fault.';

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('crash.reports', '{"enabled": true, "per_day": 5, "keep_days": 90}')
ON CONFLICT (key) DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app_crash_note(bytea, smallint, text, text, integer, text, smallint, timestamptz, text, text, text, integer, boolean, integer, text, boolean) FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON app_faults, app_fault_builds, app_fault_days, app_fault_facets, app_fault_samples TO app_rw;
    GRANT EXECUTE ON FUNCTION app_crash_note(bytea, smallint, text, text, integer, text, smallint, timestamptz, text, text, text, integer, boolean, integer, text, boolean) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT ON app_faults, app_fault_builds, app_fault_days, app_fault_facets, app_fault_samples TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
