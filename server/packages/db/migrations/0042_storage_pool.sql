-- 0042 - Storage pool: the deployment's own store (member 0, the primary) and
-- the stores added in the panel (mirrors), where each one is, its sync state,
-- and the deletes owed to each store until they are proven.
--
-- - storage_members, storage_pool, storage_places, storage_member_state: the
--   members, the pool row (deployment id, primary, revision), the canonical
--   places each member holds, and the worker's state per member. Member 0 and
--   the pool row are seeded; nothing else is.
-- - storage_deletes (one head per photo) and storage_delete_targets (one row
--   per member still owed that head's delete): the deletion ledger. It is
--   written only by storage_ledger_add(), inside the statement that deletes
--   or rejects the photo row or hides the account: deletePhoto's CTE,
--   account_purge_photos(), photo_decide() (both replaced below with their
--   earlier bodies plus the ledger lines) and the users_storage_status
--   trigger. A target leaves only by a proof; a head only in a later
--   statement, once no target refers to it (no cascade).
-- - storage_recopy: accounts visible again (a lift, a restore), whose served
--   photos are queued to the mirrors.
-- - storage_served(): the one rule of what a mirror holds.
-- - audit_log.target_type gains 23 (storage).
--
-- The users trigger runs inside every statement that changes an account's
-- status and works only on a move into 5 or 6, or from 5, 6 or 7 into 1-4 (one
-- lookup of the account's photos by photos_user_position_key, a few ledger
-- rows per mirror). A later migration that changes the status of many
-- accounts at once writes that many ledger or re-copy rows in its statement.
--
-- The runner wraps the file in one transaction. Every table is new (empty),
-- so nothing here rewrites existing rows.

-- ─── Members ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_members (
  id           smallint    PRIMARY KEY CHECK (id >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   integer     REFERENCES admin_users (id),
  kind         smallint    NOT NULL CHECK (kind IN (1, 2)),
  preset       smallint    NOT NULL DEFAULT 1 CHECK (preset BETWEEN 1 AND 4),
  status       smallint    NOT NULL DEFAULT 1 CHECK (status BETWEEN 1 AND 5),
  ever_on      boolean     NOT NULL DEFAULT false,
  copies_until timestamptz,
  name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name !~ '[[:cntrl:]]'),
  location     jsonb       NOT NULL CHECK (jsonb_typeof(location) = 'object'),
  encrypt      boolean     NOT NULL DEFAULT false,
  copies       smallint    NOT NULL DEFAULT 1 CHECK (copies IN (1, 2)),
  settings     jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  fingerprints jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fingerprints) = 'object'),
  secrets      bytea,
  data_key     bytea,
  -- Only member 0 reads its settings from the environment.
  CONSTRAINT storage_members_env CHECK ((id = 0) = coalesce(location->>'source' = 'env', false)),
  -- A panel member keeps sealed secrets until it is removed (a retired deployment store has none).
  CONSTRAINT storage_members_sealed CHECK (id = 0 OR status = 4 OR coalesce(location->>'source' = 'env-old', false) OR secrets IS NOT NULL),
  -- An encrypted member keeps its data key until it is removed or abandoned (crypto-shred).
  CONSTRAINT storage_members_key CHECK (NOT encrypt OR status IN (4, 5) OR data_key IS NOT NULL),
  CONSTRAINT storage_members_env_plain CHECK (id <> 0 OR (NOT encrypt AND copies = 1))
);

COMMENT ON TABLE storage_members IS
  'Object stores of the pool. id 0 = the deployment''s own store (settings and keys from its environment; the primary in St1). kind: 1 s3, 2 ftp. preset: 1 generic, 2 r2, 3 arvan, 4 minio. status: 1 off (no copies; still owed the deletes of photos it may hold), 2 on, 3 emptying, 4 removed (verified empty or confirmed wiped or the same store; secrets wiped, row kept for the audit), 5 abandoned (given up after 14 days of failure with unchanged keys and settings: credentials and location kept, data key wiped; owed deletes retried weekly unless shredded; also a retired deployment store, location source env-old). copies: 1 all sizes, 2 largest only. ever_on: was turned on at least once (only those, and the primary, are owed deletes). copies_until: when it stopped receiving copies (turn-off + 2 minutes, a move for a retired store); a photo whose id time is later is not owed to it; NULL while on. location: where it is, never changed (ftp: an absolute folder; canon = the canonical place string). encrypt: objects sealed under data_key (immutable). fingerprints: the access key id plain; every secret and the location keyed. secrets, data_key: sealed under PROVIDER_KEYS, purposes storage.<id>.secrets.<field> (a JSON map of sealed fields) and storage.<id>.data.';

-- Names are unique among the members that are not removed.
CREATE UNIQUE INDEX IF NOT EXISTS storage_members_name_key ON storage_members (lower(name)) WHERE status <> 4;

INSERT INTO storage_members (id, kind, preset, status, ever_on, name, location)
VALUES (0, 1, 1, 2, true, 'deployment', '{"source": "env"}')
ON CONFLICT (id) DO NOTHING;

-- ─── The pool ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_pool (
  id            smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  deployment_id text        NOT NULL CHECK (deployment_id ~ '^[0-9a-f]{32}$'),
  primary_id    smallint    NOT NULL DEFAULT 0 REFERENCES storage_members (id),
  rev           bigint      NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    integer     REFERENCES admin_users (id)
);

COMMENT ON TABLE storage_pool IS
  'One row. deployment_id: random, names this installation in every identity mark it writes. primary_id: the store phones upload to and the media origin reads (always 0 until a later migration adds switching); every rule about "the primary" reads it. rev: moves on every storage change made in the panel, and when the worker records a new mark, trust anchor or tested settings version.';

-- gen_random_uuid() is core since PostgreSQL 13: 122 random bits.
INSERT INTO storage_pool (id, deployment_id)
VALUES (1, replace(gen_random_uuid()::text, '-', ''))
ON CONFLICT (id) DO NOTHING;

-- ─── Places ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_places (
  place     text     PRIMARY KEY CHECK (place ~ '^[0-9a-f]{64}$'),
  member_id smallint NOT NULL REFERENCES storage_members (id),
  role      smallint NOT NULL CHECK (role BETWEEN 1 AND 3)
);

COMMENT ON TABLE storage_places IS
  'Where each member is, one row per bucket or folder: place = SHA-256 of the canonical place (s3: host, port, path prefix, bucket; ftp: host, port, absolute folder). A place belongs to one member that is not removed. role: 1 private bucket, 2 media bucket, 3 folder. Member 0''s rows (both endpoints) are rewritten by the worker at every start; on a move or a changed place its previous rows pass to the retired member.';

CREATE INDEX IF NOT EXISTS storage_places_member_idx ON storage_places (member_id);

-- ─── The worker's state per member ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_member_state (
  member_id           smallint    PRIMARY KEY REFERENCES storage_members (id),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  mark                text        CHECK (mark ~ '^[0-9a-f]{32}$'),
  mark_seen_version   text,
  places_hash         text,
  cert_seen           text,
  cert_pem            text,
  tested_version      text,
  on_rev              bigint,
  synced_at           timestamptz,
  synced_from         smallint,
  walk_started_at     timestamptz,
  dirty_at            timestamptz,
  dirty_reason        smallint    CHECK (dirty_reason BETWEEN 1 AND 3),
  walk_needed_at      timestamptz,
  walk_reason         smallint    CHECK (walk_reason BETWEEN 1 AND 4),
  failing_since       timestamptz,
  last_ok_at          timestamptz,
  ok_settings_version text,
  bucket_verdict      jsonb,
  walk                jsonb,
  last_test           jsonb,
  last_check          jsonb,
  last_sweep          jsonb,
  notice              jsonb
);

COMMENT ON TABLE storage_member_state IS
  'Written by the worker (the API only clears readiness and records on_rev at turn-on); never announced, except mark, cert_pem and tested_version, whose writes bump storage_pool.rev. mark: the identity mark written into the store (st-id/<deployment>.<mark>), also the positive control of every absence proof; mark_seen_version: the settings version under which it was last seen (a new mark is refused under another). places_hash: member 0 only, the places its mark was confirmed at. cert_seen: the certificate an FTPS server presented at the last Test (public, never sent to the panel); cert_pem: the one the owner''s pasted fingerprint matched. tested_version: the settings version of the last passing Test (another one = needs a Test). on_rev: the pool rev that turned it on. synced_at/synced_from/walk_started_at: the last complete sync walk without a page failure. dirty_at/dirty_reason: the repair set has entries (1 copy failed, 2 check missing, 3 check mismatch). walk_needed_at/walk_reason: only a full sync walk can repair (1 enqueue failed, 2 repair set over its cap, 3 repair set lost, 4 primary moved); cleared by a sync walk started after it. failing_since: first failed call after the last success; ok_settings_version: the settings version of the last successful call. bucket_verdict: {at, versioning, objectLock} per bucket. walk: {id, mode sync|repair|orphans|empty, startedAt, cursor, scanned, copied, skipped, sourceMissing, failed, deleted, held, done, endedAt, error}. last_test: {at, ok, settingsVersion, steps, listMode, rateCodes, dedicated}. last_check: {at, sampled, missing, mismatched, sourceMissing, heldMissing, heldRestored}. last_sweep: {at, ok, skipped, tmpStuck}. notice: {code moved|place_changed|location_conflict|primary_versioning|orphan_brake|held_missing, at, count}.';

INSERT INTO storage_member_state (member_id) VALUES (0) ON CONFLICT DO NOTHING;

-- ─── The deletion ledger ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_deletes (
  photo_id   bigint      PRIMARY KEY,
  user_id    bigint,
  blob_ver   smallint    NOT NULL CHECK (blob_ver > 0),
  kind       smallint    NOT NULL CHECK (kind IN (1, 2)),
  sha256     jsonb       CHECK (sha256 IS NULL OR jsonb_typeof(sha256) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE storage_deletes IS
  'Deletes owed to stores, one head per photo: every stored size of versions 1..blob_ver (and u/<id> on the primary for kind 1). kind: 1 gone (the photo row was deleted, written in that statement), 2 rejected or hidden (the row stays: a rejected photo, or a photo of a suspended or banned account; mirrors only). user_id: the person, for legal holds: a held head is never acted on (kind 1) or only once the primary holds its copies (kind 2); set to NULL once every open target is on an abandoned or retired member and no hold names the person (then treated as not held). sha256: {size: hex} of the primary''s variants, recorded when the head is first seen held; a held object is restored only with matching bytes. A head goes, in its own statement, when its last target is proven.';

CREATE INDEX IF NOT EXISTS storage_deletes_user_idx ON storage_deletes (user_id, photo_id) WHERE user_id IS NOT NULL;

-- No cascade from a head: a target written at the moment a head is deleted
-- makes that delete fail (23503) instead of vanishing with it.
CREATE TABLE IF NOT EXISTS storage_delete_targets (
  member_id  smallint    NOT NULL REFERENCES storage_members (id),
  photo_id   bigint      NOT NULL REFERENCES storage_deletes (photo_id) ON DELETE NO ACTION,
  not_before timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  attempts   integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error smallint    CHECK (last_error BETWEEN 1 AND 13),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, photo_id)
);

COMMENT ON TABLE storage_delete_targets IS
  'One store still owed one head''s delete. Leaves only by a proven delete, a verified empty walk, an owner-confirmed wipe or same store (audited) or a crypto-shred at abandon (audited); never by a timeout or an error. No cascade from the head: a head is deleted only when no target refers to it. not_before: the grace after the row change, then a 5-minute claim lease, then the member''s own back-off; a held kind-1 head (or a held kind-2 head whose primary copy is missing) moves it a day ahead without counting an attempt.';

COMMENT ON COLUMN storage_delete_targets.last_error IS
  'Why the last attempt proved nothing: 1 not proven, 2 connection, 3 auth, 4 rate or auth, 5 bucket missing, 6 clock skew, 7 throttled, 8 redirect refused, 9 versioning or object lock, 10 mark missing, 11 temporary file left, 12 deadline, 13 other.';

CREATE INDEX IF NOT EXISTS storage_delete_targets_due_idx ON storage_delete_targets (member_id, not_before);
CREATE INDEX IF NOT EXISTS storage_delete_targets_photo_idx ON storage_delete_targets (photo_id);
-- A member's oldest open target (the tick's alert, the page) is the first entry here, never a scan of its targets.
CREATE INDEX IF NOT EXISTS storage_delete_targets_age_idx ON storage_delete_targets (member_id, created_at);

-- ─── Re-copy requests ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS storage_recopy (
  user_id    bigint      PRIMARY KEY,
  not_before timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE storage_recopy IS
  'Accounts whose photos became visible again (a lift of a suspension or ban, a restore): their served photos are queued to every mirror that is on, then the row is deleted. not_before: a 5-minute claim lease.';

CREATE INDEX IF NOT EXISTS storage_recopy_due_idx ON storage_recopy (not_before);

-- ─── What a mirror holds ──────────────────────────────────────────────────
-- Variants of a photo in review (2) or approved (3) that were written
-- (width set), of an account in status 1-4; a photo in review labelled
-- nudity (1) or possible minor (8) waits for a human.
CREATE OR REPLACE FUNCTION storage_served(p_status smallint, p_width smallint, p_flags smallint, p_account smallint)
  RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN p_status IN (2, 3) AND p_width IS NOT NULL AND p_account BETWEEN 1 AND 4
     AND NOT (p_status = 2 AND (p_flags & 9) <> 0);

COMMENT ON FUNCTION storage_served(smallint, smallint, smallint, smallint) IS
  'Whether a photo''s variants belong on the mirrors: photo status, width, mod_flags and the account''s status. NULL when the account status is NULL (a caller coalesces).';

-- ─── The one writer of the ledger ─────────────────────────────────────────
-- Heads and their targets, in the caller's statement. Owed to every member
-- not removed that may hold the photo (the primary, or turned on once and
-- not stopped before the photo existed); kind 2 minus the primary. An
-- existing head keeps kind 1 over 2 and the greatest blob version, takes the
-- person again when the tick had cleared it, and keeps its SHA-256 record
-- (p_sha256, aligned with p_photos, fills one that is missing).
CREATE OR REPLACE FUNCTION storage_ledger_add(
  p_kind   smallint,
  p_user   bigint,
  p_photos bigint[],
  p_vers   smallint[],
  p_sha256 jsonb[] DEFAULT NULL
) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_primary smallint;
  v_n       integer;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN (1, 2)
     OR p_photos IS NULL OR p_vers IS NULL
     OR cardinality(p_photos) <> cardinality(p_vers)
     OR (p_sha256 IS NOT NULL AND cardinality(p_sha256) <> cardinality(p_photos)) THEN
    RAISE EXCEPTION 'storage_ledger_add: bad arguments' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF cardinality(p_photos) = 0 THEN
    RETURN 0;
  END IF;
  SELECT primary_id INTO v_primary FROM storage_pool WHERE id = 1;
  IF p_kind = 2 AND NOT EXISTS (SELECT 1 FROM storage_members m
                                 WHERE m.status <> 4 AND m.ever_on AND m.id <> v_primary
                                   AND NOT (m.status = 5 AND m.encrypt AND m.data_key IS NULL)) THEN
    RETURN 0;  -- no mirror ever held anything: no head, no target
  END IF;

  -- One row per photo (a repeated id keeps its greatest version and first hash).
  INSERT INTO storage_deletes AS d (photo_id, user_id, blob_ver, kind, sha256)
  SELECT u.id, p_user, max(u.ver), p_kind, (array_agg(u.sha) FILTER (WHERE u.sha IS NOT NULL))[1]
    FROM unnest(p_photos, p_vers, coalesce(p_sha256, array_fill(NULL::jsonb, ARRAY[cardinality(p_photos)]))) AS u(id, ver, sha)
   GROUP BY u.id
  ON CONFLICT (photo_id) DO UPDATE
     SET kind = least(d.kind, EXCLUDED.kind),
         blob_ver = greatest(d.blob_ver, EXCLUDED.blob_ver),
         user_id = coalesce(d.user_id, EXCLUDED.user_id),
         sha256 = coalesce(d.sha256, EXCLUDED.sha256);

  INSERT INTO storage_delete_targets (member_id, photo_id)
  SELECT m.id, u.id
    FROM (SELECT DISTINCT x.id FROM unnest(p_photos) AS x(id)) AS u
    JOIN storage_members m
      ON m.status <> 4 AND (m.id = v_primary OR m.ever_on)
     -- A crypto-shredded member (abandoned, its data key wiped) holds nothing anyone can read: it is owed nothing.
     AND NOT (m.status = 5 AND m.encrypt AND m.data_key IS NULL)
     AND (m.copies_until IS NULL OR id_time(u.id) <= m.copies_until)
   WHERE p_kind = 1 OR m.id <> v_primary
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;   -- a head left without a target (every member excluded) is removed by the tick
END;
$$;

COMMENT ON FUNCTION storage_ledger_add(smallint, bigint, bigint[], smallint[], jsonb[]) IS
  'Writes deletion heads and their targets (kind 1 gone: every member that may hold the photo, the primary included; kind 2 rejected or hidden: the mirrors only). Returns the number of targets written.';

-- ─── Hidden and visible again ─────────────────────────────────────────────
-- An account that is hidden (suspended, banned) leaves the mirrors; one that
-- becomes visible again (a lift, a restore) is queued for copies. Every path
-- that changes users.status reaches this, inside its own statement.
CREATE OR REPLACE FUNCTION storage_account_status() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids  bigint[];
  v_vers smallint[];
BEGIN
  IF NEW.status IN (5, 6) AND OLD.status NOT IN (5, 6) THEN
    SELECT array_agg(p.id), array_agg(p.blob_ver) INTO v_ids, v_vers
      FROM photos p WHERE p.user_id = NEW.id AND p.status IN (2, 3) AND p.width IS NOT NULL;
    IF v_ids IS NOT NULL THEN
      PERFORM storage_ledger_add(2::smallint, NEW.id, v_ids, v_vers);
    END IF;
  ELSIF NEW.status BETWEEN 1 AND 4 AND OLD.status IN (5, 6, 7) THEN
    INSERT INTO storage_recopy (user_id) VALUES (NEW.id)
    ON CONFLICT (user_id) DO UPDATE SET not_before = least(storage_recopy.not_before, now());
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_storage_status ON users;
CREATE TRIGGER users_storage_status
  AFTER UPDATE OF status ON users
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION storage_account_status();

-- ─── Walks owed ───────────────────────────────────────────────────────────
-- The narrow writer used when copies could not even be queued (or the repair
-- set is full or lost): only a full sync walk repairs that.
CREATE OR REPLACE FUNCTION storage_mark_dirty(p_members smallint[], p_reason smallint) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE storage_member_state
     SET walk_needed_at = now(), walk_reason = p_reason, updated_at = now()
   WHERE member_id = ANY (p_members);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- ─── account_purge_photos (0012) with the ledger ──────────────────────────
-- Unchanged but for the ledger: the rows it deletes are owed to every store
-- that may hold them (kind 1), in the same statement. Returns the count.
CREATE OR REPLACE FUNCTION account_purge_photos(p_user bigint, p_photos bigint[]) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_n    integer;
  v_ids  bigint[];
  v_vers smallint[];
BEGIN
  WITH gone AS (
    DELETE FROM photos p
     USING users u
     WHERE u.id = p_user AND u.status = 8
       AND p.user_id = p_user AND p.id = ANY (p_photos)
    RETURNING p.id, p.blob_ver
  )
  SELECT count(*)::integer, array_agg(g.id), array_agg(g.blob_ver) INTO v_n, v_ids, v_vers FROM gone g;
  IF v_n > 0 THEN
    PERFORM storage_ledger_add(1::smallint, p_user, v_ids, v_vers);
  END IF;
  RETURN v_n;
END;
$$;

-- ─── photo_decide (0027) with the ledger ──────────────────────────────────
-- Unchanged but for the ledger lines after the UPDATE of photos: a rejection
-- of a photo in review or approved owes its copies' delete to the mirrors
-- (kind 2); an approval of a rejected photo removes its kind-2 targets, then
-- its head, so the copies the route queues stay.
CREATE OR REPLACE FUNCTION photo_decide(
  p_photo       bigint,
  p_admin       integer,
  p_approve     boolean,
  p_reason      smallint,
  p_action_id   bigint,
  p_reason_text text,
  p_expect      smallint
) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_user       bigint;
  v_status     smallint;
  v_reason     smallint;
  v_position   smallint;
  v_blob       smallint;
  v_locale     text;
  v_new_status smallint;
  v_new_reason smallint;
  v_action     bigint;
BEGIN
  SELECT ph.user_id, ph.status, ph.reject_reason, ph.position, ph.blob_ver, u.locale
    INTO v_user, v_status, v_reason, v_position, v_blob, v_locale
    FROM photos ph JOIN users u ON u.id = ph.user_id
   WHERE ph.id = p_photo AND u.status <> 8
     FOR UPDATE OF ph;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'missing');
  END IF;
  IF v_status = 1 THEN
    RETURN jsonb_build_object('outcome', 'processing');
  END IF;
  IF NOT p_approve AND p_reason IS NULL THEN
    RAISE EXCEPTION 'photo_decide: a rejection needs a reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (p_approve AND v_status = 3) OR (NOT p_approve AND v_status = 4 AND v_reason = p_reason) THEN
    RETURN jsonb_strip_nulls(jsonb_build_object(
      'outcome', 'unchanged', 'photoId', p_photo::text, 'userId', v_user::text,
      'status', v_status, 'rejectReason', v_reason, 'locale', v_locale));
  END IF;
  IF p_expect IS NOT NULL AND v_status <> p_expect THEN
    RETURN jsonb_strip_nulls(jsonb_build_object(
      'outcome', 'decided_elsewhere', 'photoId', p_photo::text, 'userId', v_user::text,
      'status', v_status, 'rejectReason', v_reason, 'locale', v_locale));
  END IF;

  v_new_status := CASE WHEN p_approve THEN 3 ELSE 4 END;
  v_new_reason := CASE WHEN p_approve THEN NULL ELSE p_reason END;
  UPDATE photos
     SET status = v_new_status, reject_reason = v_new_reason, decided_at = now(), decided_by = p_admin
   WHERE id = p_photo;

  IF NOT p_approve AND v_status IN (2, 3) THEN
    PERFORM storage_ledger_add(2::smallint, v_user, ARRAY[p_photo], ARRAY[v_blob]);
  ELSIF p_approve AND v_status = 4
        -- Only a photo served again leaves the ledger here: approved while its account is suspended or banned it is
        -- still owed off the mirrors (the ban's targets stay; a lift brings the copies back).
        AND EXISTS (SELECT 1 FROM photos p JOIN users u ON u.id = p.user_id
                     WHERE p.id = p_photo AND coalesce(storage_served(p.status, p.width, p.mod_flags, u.status), false)) THEN
    DELETE FROM storage_delete_targets t USING storage_deletes d
     WHERE d.photo_id = p_photo AND d.kind = 2 AND t.photo_id = d.photo_id;
    DELETE FROM storage_deletes d
     WHERE d.photo_id = p_photo AND d.kind = 2
       AND NOT EXISTS (SELECT 1 FROM storage_delete_targets t WHERE t.photo_id = d.photo_id);
  END IF;

  IF NOT p_approve THEN
    INSERT INTO moderation_actions (id, user_id, admin_id, kind, reason_code, reason_text, note)
    VALUES (p_action_id, v_user, p_admin, 6, p_reason, p_reason_text, 'photo ' || p_photo);
    v_action := p_action_id;
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'decided',
    'photoId', p_photo::text,
    'userId', v_user::text,
    'position', v_position,
    'blobVer', v_blob,
    'locale', v_locale,
    'before', jsonb_strip_nulls(jsonb_build_object('status', v_status, 'rejectReason', v_reason)),
    'after', jsonb_strip_nulls(jsonb_build_object('status', v_new_status, 'rejectReason', v_new_reason)),
    'actionId', v_action::text);
END
$$;

-- ─── Audit target ─────────────────────────────────────────────────────────
COMMENT ON COLUMN audit_log.target_type IS
  '0 none, 1 user, 2 photo, 3 report, 4 appeal, 5 purchase, 6 config, 7 admin, 8 campaign, 9 ticket, 10 verification, 11 message (via a report), 12 feature flag, 13 i18n string, 14 product, 15 plan, 16 legal hold, 17 banned term, 18 device ban, 19 profile field, 20 prompt, 21 support reply, 22 support tag, 23 storage.';

-- ─── Grants ───────────────────────────────────────────────────────────────
-- The functions run with the caller's rights (the caller also needs the DML,
-- which app_rw has on the new tables through 0009's default privileges).
-- account_purge_photos and photo_decide keep their grants (CREATE OR REPLACE).
REVOKE ALL ON FUNCTION storage_ledger_add(smallint, bigint, bigint[], smallint[], jsonb[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION storage_mark_dirty(smallint[], smallint) FROM PUBLIC;
REVOKE ALL ON FUNCTION storage_account_status() FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    -- Never secrets, data_key, location, fingerprints, places, certificates, the ledger or re-copy rows (user ids).
    GRANT SELECT (id, kind, preset, status, ever_on, encrypt, copies, created_at) ON storage_members TO app_ro;
    GRANT SELECT (member_id, synced_at, dirty_at, dirty_reason, walk_needed_at) ON storage_member_state TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    GRANT EXECUTE ON FUNCTION storage_ledger_add(smallint, bigint, bigint[], smallint[], jsonb[]) TO app_rw;
    GRANT EXECUTE ON FUNCTION storage_mark_dirty(smallint[], smallint) TO app_rw;
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
