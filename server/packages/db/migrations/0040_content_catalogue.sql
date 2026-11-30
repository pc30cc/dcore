-- 0040 - The field and prompt catalogues edited in the admin panel.
--
-- - profile_field_defs: a number field's range and unit, a revision for the
--   panel's stale-edit check, and the rules the panel keeps, held here too: a
--   filter is public and is a choice field or the height field; a paid filter
--   is a filter; a short-text field is private; a field asked at sign-up is
--   neither sensitive nor a country; one field at most is the height filter.
--   A filter slot is given once and kept for the field's life (a slot never
--   names another field), so the slot and column checks no longer ask for a
--   filter. The key and the type never change, a private field never becomes
--   public, a sensitive one never stops being sensitive, a slot never moves.
-- - purge_unconsented: set when a field becomes sensitive; the worker then
--   deletes the answers of people without the sensitive-fields consent and
--   clears it.
-- - Existing filters stay paid (every filter needed the paid feature until now).
-- - prompt_defs: who changed it and a revision.
-- - profile_card(): answers to a prompt that is turned off leave the card.
-- - field_values_ro: only fields that are on (a field turned off is out of
--   every analysis, whatever its class).
-- - discovery_sync(): only filters reach discovery (attrs, height_cm), so a
--   field made private or no longer a filter leaves the deck's columns on the
--   next walk although it keeps its slot; the height filter is never a
--   sensitive field (the analytics role reads discovery.height_cm).
-- - profile_field_values_field_idx: a field's answers counted exactly for the
--   sensitive confirm. On a large database build it by hand first with CREATE
--   INDEX CONCURRENTLY under the same name (the file says IF NOT EXISTS).

-- ─── profile_field_defs ───────────────────────────────────────────────────
ALTER TABLE profile_field_defs
  ADD COLUMN num_min           integer,
  ADD COLUMN num_max           integer,
  ADD COLUMN unit              text,
  ADD COLUMN rev               integer NOT NULL DEFAULT 1,
  ADD COLUMN purge_unconsented boolean NOT NULL DEFAULT false;

ALTER TABLE profile_field_defs DROP CONSTRAINT profile_field_defs_slot;
ALTER TABLE profile_field_defs DROP CONSTRAINT profile_field_defs_column;

-- Until now every filter needed the paid feature: filters made before the switch had an effect keep that.
UPDATE profile_field_defs SET is_premium_filter = true WHERE is_filterable AND NOT is_premium_filter;

ALTER TABLE profile_field_defs
  ADD CONSTRAINT profile_field_defs_slot CHECK (filter_slot IS NULL OR type IN (1, 2)),
  ADD CONSTRAINT profile_field_defs_column CHECK (discovery_column IS NULL OR type = 4),
  ADD CONSTRAINT profile_field_defs_range CHECK (
        (num_min IS NULL AND num_max IS NULL)
     OR (type = 4 AND num_min IS NOT NULL AND num_max IS NOT NULL
         AND num_min < num_max AND num_min >= -1000000 AND num_max <= 1000000)),
  ADD CONSTRAINT profile_field_defs_unit CHECK (unit IS NULL OR (type = 4 AND unit IN ('cm'))),
  ADD CONSTRAINT profile_field_defs_rev CHECK (rev > 0),
  ADD CONSTRAINT profile_field_defs_required CHECK (NOT is_required OR (NOT is_sensitive AND type <> 5)),
  ADD CONSTRAINT profile_field_defs_text_private CHECK (type <> 3 OR NOT is_public),
  ADD CONSTRAINT profile_field_defs_filter_public CHECK (NOT is_filterable OR is_public),
  ADD CONSTRAINT profile_field_defs_filter_kind CHECK (
        NOT is_filterable OR type IN (1, 2) OR (type = 4 AND discovery_column IS NOT DISTINCT FROM 'height_cm')),
  ADD CONSTRAINT profile_field_defs_premium CHECK (NOT is_premium_filter OR is_filterable),
  ADD CONSTRAINT profile_field_defs_purge CHECK (NOT purge_unconsented OR is_sensitive),
  ADD CONSTRAINT profile_field_defs_height_sensitive CHECK (discovery_column IS NULL OR NOT is_sensitive);

CREATE UNIQUE INDEX IF NOT EXISTS profile_field_defs_discovery_column_key
  ON profile_field_defs (discovery_column) WHERE discovery_column IS NOT NULL;

-- GET /v1/admin/fields/{id}/impact: a field's answers (and the consent probe's user_id), read index-only.
CREATE INDEX IF NOT EXISTS profile_field_values_field_idx ON profile_field_values (field_id, user_id);

-- What never changes once saved; refused for every writer (the panel refuses first, with its own words).
CREATE OR REPLACE FUNCTION profile_field_defs_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_rule text;
BEGIN
  IF NEW.key IS DISTINCT FROM OLD.key THEN
    v_rule := 'key_fixed';
  ELSIF NEW.type IS DISTINCT FROM OLD.type THEN
    v_rule := 'kind_fixed';
  ELSIF OLD.is_sensitive AND NOT NEW.is_sensitive THEN
    v_rule := 'sensitive_fixed';
  ELSIF NOT OLD.is_public AND NEW.is_public THEN
    v_rule := 'private_fixed';
  ELSIF OLD.filter_slot IS NOT NULL AND NEW.filter_slot IS DISTINCT FROM OLD.filter_slot THEN
    v_rule := 'slot_fixed';
  END IF;
  IF v_rule IS NOT NULL THEN
    RAISE EXCEPTION 'profile field % cannot change that way (%)', OLD.id, v_rule
      USING ERRCODE = 'check_violation', HINT = v_rule;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profile_field_defs_rules ON profile_field_defs;
CREATE TRIGGER profile_field_defs_rules
  BEFORE UPDATE ON profile_field_defs
  FOR EACH ROW EXECUTE FUNCTION profile_field_defs_rules();

COMMENT ON TABLE profile_field_defs IS
  'The panel''s field catalog. type: 1 single choice, 2 multiple choice, 3 short text, 4 number, 5 country. options: [{"id": 1-255, "i18n": {...}, "active": true}]; an option id is never reused and an option is turned off, never removed. num_min/num_max: a number field''s range (both or neither); unit: cm or NULL. filter_slot: given the first time a choice field becomes a filter and kept for the field''s life, so a slot never names another field; its options are copied into discovery.attrs as slot * 256 + option id while the field is an active filter. discovery_column: the number copied to that discovery column while the field is an active filter (one field at most, never a sensitive one). A filter is public and is a choice field or the height field; a paid filter (is_premium_filter) needs the advanced filters feature; a short-text field is private; a field asked at sign-up is neither sensitive nor a country. key and type never change, a private field never becomes public. is_sensitive: a GDPR special category (religion, ...), stored only with explicit consent (user_consents kind 4) and never readable by the analytics role; it only goes from false to true, and then purge_unconsented stays set until the worker deleted the answers of people without that consent. rev: bumped by every panel edit but a reorder (the panel''s stale-edit check). A change here does not touch the people who use the field: the admin route announces the configuration, coalesces a catalogue version bump (cfg:catv, part of the card cache key) and arms the debounced maint/fields-resync job, which runs discovery_resync() over the discovery table.';

-- ─── prompt_defs ──────────────────────────────────────────────────────────
ALTER TABLE prompt_defs
  ADD COLUMN updated_by integer REFERENCES admin_users (id),
  ADD COLUMN rev        integer NOT NULL DEFAULT 1 CONSTRAINT prompt_defs_rev CHECK (rev > 0);

COMMENT ON TABLE prompt_defs IS
  'kind: 1 text answer, 2 voice answer (P1). An answer to a prompt that is off (is_active false) leaves every card; its author still sees it. rev: bumped by every panel edit but a reorder (the panel''s stale-edit check).';

-- ─── Cards: answers to a prompt that is off leave the card (0013, one join added) ──
CREATE OR REPLACE FUNCTION profile_card(p_user bigint) RETURNS jsonb
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'v', p.version,
           'name', p.display_name,
           'age', CASE WHEN p.hide_age THEN NULL ELSE extract(year FROM age(current_date, u.birth_date))::integer END,
           'gender', u.gender,
           'verified', u.is_verified,
           'intention', p.intention,
           'job', CASE WHEN p.text_state = 2 THEN p.job_title END,
           'about', CASE WHEN p.text_state = 2 THEN p.about END,
           'city', CASE WHEN l.travel_until > now() THEN l.travel_city_id ELSE l.home_city_id END,
           'traveling', CASE WHEN l.travel_until > now() THEN true END,
           'hd', p.hide_distance,
           'so', p.show_online,
           'photos', coalesce((SELECT jsonb_agg(jsonb_build_object('id', ph.id::text, 'w', ph.width, 'h', ph.height,
                                                                   'bh', ph.blurhash, 'bv', ph.blob_ver)
                                                ORDER BY ph.position)
                                 FROM photos ph WHERE ph.user_id = u.id AND ph.status = 3), '[]'),
           'prompts', coalesce((SELECT jsonb_agg(jsonb_build_object('p', pp.prompt_id, 'a', pp.answer, 'ms', pp.audio_ms)
                                                 ORDER BY pp.position)
                                  FROM profile_prompts pp JOIN prompt_defs d ON d.id = pp.prompt_id
                                 WHERE pp.user_id = u.id AND pp.status = 2 AND d.is_active), '[]'),
           'fields', coalesce((SELECT jsonb_agg(jsonb_build_object('f', v.field_id, 'o', v.opt, 'os', v.opts,
                                                                   'n', v.num, 't', v.txt)
                                                ORDER BY f.sort, f.id)
                                 FROM profile_field_values v JOIN profile_field_defs f ON f.id = v.field_id
                                WHERE v.user_id = u.id AND f.is_public AND f.is_active), '[]')))
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN user_locations l ON l.user_id = u.id
   WHERE u.id = p_user
     AND u.status IN (3, 4)
$$;

-- ─── discovery_sync: only filters reach the deck's columns (0035, three tests added) ──
-- A slot is kept for the field's life (above), so a field made private or no
-- longer a filter still holds one: its answers leave attrs and height_cm here
-- (the debounced walk writes the change), and deck scoring, which reads
-- attrs, never ranks on them.
CREATE OR REPLACE FUNCTION discovery_sync(p_user bigint) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  SELECT u.birth_date,
         coalesce(u.last_active_on, (id_time(u.id) AT TIME ZONE 'UTC')::date)       AS active_on,
         p.version                                                                 AS profile_ver,
         u.gender, pr.interested_in, pr.age_min, pr.age_max, pr.intents,
         ((CASE WHEN u.is_verified THEN 1 ELSE 0 END)
          | (CASE WHEN p.incognito THEN 2 ELSE 0 END)
          | (CASE WHEN p.hide_distance THEN 4 ELSE 0 END)
          | (CASE WHEN (u.flags & 1) <> 0 THEN 8 ELSE 0 END))::smallint            AS flags,
         p.completeness,
         CASE WHEN l.travel_until > now() THEN l.travel_h3 ELSE l.home_h3 END      AS h3_r7,
         CASE WHEN l.travel_until > now() THEN l.travel_geo ELSE l.home_geo END    AS geo,
         CASE WHEN l.travel_until > now() THEN l.travel_country ELSE l.country END AS country,
         CASE WHEN l.travel_until > now() THEN l.travel_city_id ELSE l.home_city_id END AS city_id,
         (SELECT least(greatest(v.num, 0), 32767)::smallint
            FROM profile_field_values v JOIN profile_field_defs f ON f.id = v.field_id
           WHERE v.user_id = u.id AND f.discovery_column = 'height_cm' AND f.is_active AND f.is_filterable
           LIMIT 1)                                                                AS height_cm,
         coalesce((SELECT array_agg(DISTINCT s.code ORDER BY s.code)
                     FROM (SELECT (f.filter_slot * 256 + v.opt)::smallint AS code
                             FROM profile_field_values v JOIN profile_field_defs f ON f.id = v.field_id
                            WHERE v.user_id = u.id AND f.filter_slot IS NOT NULL AND f.is_active AND f.is_filterable AND v.opt IS NOT NULL
                           UNION ALL
                           SELECT (f.filter_slot * 256 + o.opt)::smallint
                             FROM profile_field_values v JOIN profile_field_defs f ON f.id = v.field_id
                                  CROSS JOIN LATERAL unnest(v.opts) AS o(opt)
                            WHERE v.user_id = u.id AND f.filter_slot IS NOT NULL AND f.is_active AND f.is_filterable) s),
                  '{}')                                                            AS attrs
    INTO r
    FROM users u
    JOIN profiles p        ON p.user_id = u.id
    JOIN preferences pr    ON pr.user_id = u.id
    JOIN user_locations l  ON l.user_id = u.id
   WHERE u.id = p_user
     AND user_listable(u.status, u.is_shadowbanned, 1)
     AND p.mode_match
     -- The photo minimum (GET /v1/config limits.photosMin): approved photos only.
     AND (SELECT count(*) FROM photos ph WHERE ph.user_id = u.id AND ph.status = 3) >= 2;

  IF NOT FOUND THEN
    DELETE FROM discovery WHERE user_id = p_user;
    RETURN;
  END IF;

  INSERT INTO discovery AS d (user_id, h3_r7, birth_date, active_on, profile_ver, city_id, gender,
                              interested_in, age_min, age_max, intents, flags, completeness, height_cm,
                              country, geo, attrs)
  VALUES (p_user, r.h3_r7, r.birth_date, r.active_on, r.profile_ver, r.city_id, r.gender,
          r.interested_in, r.age_min, r.age_max, r.intents, r.flags, r.completeness, r.height_cm,
          r.country, r.geo, r.attrs)
  ON CONFLICT (user_id) DO UPDATE
     SET h3_r7 = EXCLUDED.h3_r7, birth_date = EXCLUDED.birth_date, active_on = greatest(d.active_on, EXCLUDED.active_on),
         profile_ver = EXCLUDED.profile_ver, city_id = EXCLUDED.city_id, gender = EXCLUDED.gender,
         interested_in = EXCLUDED.interested_in, age_min = EXCLUDED.age_min, age_max = EXCLUDED.age_max,
         intents = EXCLUDED.intents, flags = EXCLUDED.flags, completeness = EXCLUDED.completeness,
         height_cm = EXCLUDED.height_cm, country = EXCLUDED.country, geo = EXCLUDED.geo, attrs = EXCLUDED.attrs
   -- No write when nothing changed (geo is a function of h3_r7).
   WHERE (d.h3_r7, d.birth_date, d.profile_ver, d.city_id, d.gender, d.interested_in, d.age_min, d.age_max,
          d.intents, d.flags, d.completeness, d.height_cm, d.country, d.attrs)
         IS DISTINCT FROM
         (EXCLUDED.h3_r7, EXCLUDED.birth_date, EXCLUDED.profile_ver, EXCLUDED.city_id, EXCLUDED.gender,
          EXCLUDED.interested_in, EXCLUDED.age_min, EXCLUDED.age_max, EXCLUDED.intents, EXCLUDED.flags,
          EXCLUDED.completeness, EXCLUDED.height_cm, EXCLUDED.country, EXCLUDED.attrs);
END;
$$;

-- ─── The analytics view of field values: fields that are on, not sensitive ──
CREATE OR REPLACE VIEW field_values_ro WITH (security_barrier) AS
  SELECT v.user_id, v.field_id, v.num, v.opt, v.opts
    FROM profile_field_values v
    JOIN profile_field_defs f ON f.id = v.field_id
   WHERE NOT f.is_sensitive AND f.is_active;

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (num_min, num_max, unit, rev, purge_unconsented) ON profile_field_defs TO app_ro;
    GRANT SELECT (updated_by, rev) ON prompt_defs TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
END
$grants$;
